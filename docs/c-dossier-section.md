# Architecture dossier — Area C: Keep data correct

Owner: Peerawit Amnartpanich. Evidence for every claim is linked in [the C evidence index](c-evidence-index.md); numbers come from the dated validation records. AI assistance is disclosed at the end.

## 1. The problem Area C solves

Extracting Payments & Wallet and Notifications gives the system **three owned stores**: monolith SQLite, Payments PostgreSQL and Notifications PostgreSQL. A booking, a payment, a completion or a cancellation now changes more than one store, and **no single transaction can cover them**. Without a design, the monolith's guarantees are silently lost:

- a booking is saved but its event is never sent (a **lost message**);
- an event is processed twice, sending two notifications or two wallets (a **duplicate effect**);
- a booking is cancelled while a late payment succeeds (**money kept for a cancelled booking**);
- a timeout is treated as failure while the other side actually committed (**double intent / double charge**).

Area C's goal: **never lose an event, never apply one twice, and never get money wrong**, while each service keeps its own data.

## 2. Design decisions and reasons

### D1 — Transactional outbox in both owners, not dual writes

**Decision.** A service writes its business change **and** the event row in the **same local transaction**. A separate relay publishes to RabbitMQ with publisher confirms and `mandatory`, then marks the row published. Each store has its own outbox: Booking SQLite `events`, Payments `outbox_events`.

**Why.** "Write the database, then publish" is a dual write. A crash between the two steps loses the event, and publishing first can announce a change that then rolls back. The outbox turns two writes into one atomic write plus a retryable copy. CDC would need a log-reading platform we do not run, and the outbox needs only tables we already own.

**Consequence.** Delivery is **at-least-once**: a relay crash after publish but before marking resends the event. D3 handles that. Relays take a lease so two relays never publish the same row at once.

**Evidence.** `kill -9` of the relay mid-stream: 5 events pending → 0 after restart, all delivered ([c-outbox-dedupe](validation/c-outbox-dedupe-2026-11-07.md)).

### D2 — Broker topology: one topic exchange, a quorum queue per consumer, a DLQ per queue

**Decision.**
- Topic exchange `homeservice.events`, with the routing key equal to the event type.
- Each consumer has its own durable **quorum** queue with a delivery limit.
- Dead letters go through a **direct** exchange to `<queue>.dlq`.

**Why.**
- Separate queues mean consumers never compete or block each other: Notifications being slow does not delay Booking's `payment.succeeded`.
- Quorum queues survive a broker restart.
- A per-queue DLQ (rather than one fanout) keeps every dead letter attributable to the consumer that rejected it, so a person can decide what to do with it.

### D3 — Idempotent consumers: dedupe row in the effect's transaction, ack after commit

**Decision.** Each consumer inserts `(consumer_name, event_id)` into `processed_events` **in the same transaction as its effect**, and acknowledges only after commit.
- A duplicate is skipped.
- A malformed or forged event, such as the wrong producer, is rejected straight to the DLQ.
- A transient failure is requeued.

**Why.** At-least-once delivery cannot be avoided cheaply, so correctness must come from the receiver. If the dedupe row were written separately, a crash between it and the effect would either lose the effect or repeat it. Acking before commit would lose the message on a crash. Scoping dedupe per consumer lets two consumers each process the same event once.

**Evidence.** Duplicate deliveries → 1 effect; 5 concurrent deliveries → 1 effect; consumer down → messages retained, processed once after restart ([c-wallet-provisioning](validation/c-wallet-provisioning-2026-11-07.md)). Lifecycle faults (broker cancel, incompatible topology) were found in review and fixed in #35.

### D4 — A saga orchestrated by Booking, not choreography

**Decision.** Gateway booking is a saga **owned and driven by Booking**:
- reserve the slot locally, then ask Payments to create the intent with a saved command key;
- then `COMPLETED`, or compensation;
- the state and every transition are stored durably (`booking_sagas`, `booking_saga_transitions`).

**Why orchestration.**
- **One owner of the end-to-end state.** Booking already owns the booking lifecycle and the slot hold, so the state of the workflow lives next to the invariant it protects. In choreography, "is this booking really set up?" would be spread across event handlers in two services.
- **Explicit compensation.** The undo (cancel the intent, then release the slot) has an order that matters (D6). Writing that order in one place is safer than hoping independent reactions arrive in the right sequence.
- **Visibility.** One table answers "where is booking N stuck?", which supports recovery and the consistency checker.
- **Small coupling cost.** The saga has two participants, so a central coordinator does not become a bottleneck.

**Trade-off.** Booking depends on Payments' command API, and an orchestrator is a component that must itself recover, so it uses a lease plus recovery (D9).

### D5 — An unknown outcome is not a failure

**Decision.** A timeout, a lost reply or a 5xx is classified as **unknown**. The saga stays pending and retries **with the same key**. It never compensates because of a single unknown.

**Why.** After a timeout, Payments may have committed the intent. Treating it as failure would either compensate a booking whose intent exists, or create a second intent under a new key. Same-key retries make the participant replay the stored result, so the retry converges on the truth.

**Evidence.** Real Payments outage during the first booking:
- the booking answers `503 BOOKING_PENDING`, holds are kept, and after restore there is **exactly one intent** under the original key;
- a committed create with a lost reply still gives one intent ([create-intent outage](validation/c-create-intent-outage-2026-12-05.md)).

### D6 — Fence first, then cancel

**Decision.** Compensation first makes Payments record a **fence**: the intent is voided, or for an intent that does not exist yet an "absent-create" fence is written. Only after Payments confirms does Booking release the slot and mark the booking cancelled.

**Why.** Reversing the order opens a window where the slot is released but a late create or late payment still succeeds, and the customer is charged for a booking that no longer exists. Fencing at the money owner first closes that window. The absent-create fence matters because a create can arrive *after* the cancel when the network reorders retries.

**Evidence.** Outage longer than the create budget: `COMPENSATION_PENDING` with holds kept until Payments confirms, then `CANCELLED`, no intent ever, and a late create refused ([create-intent outage](validation/c-create-intent-outage-2026-12-05.md), scenario 3). In the activate/cancel/settle race, no round ended with both a fence and a charge ([c-payment-participant](validation/c-payment-participant-2026-11-07.md)).

### D7 — "Provisioned" is not "payable": a separate activation step

**Decision.** A created intent cannot be settled until Booking sends **activate** (same-key, durable, recovered), after the saga is `COMPLETED`. A coded 409 `PAYMENT_SETUP_CANCELLED` blocks activation; an uncoded conflict goes to reconciliation.

**Why.** Without activation, a customer could pay an intent whose booking was compensated in the meantime. The UI shows "payment pending" until activation is confirmed, and the settlement gate in Payments enforces it. Review of #29 found a stale-lease bug (a late success overwriting a newer fence). It was fixed with per-claim tokens (D9).

### D8 — Financial finalization: accounting pending until confirmed, holds kept on cancel

**Decision.**
- **Completion** commits locally with durable financial work in one SQLite transaction. Accounting shows **pending** until Payments confirms. A payout is credited only after a matching **succeeded** charge.
- **Cancellation** saves durable work and **keeps the order and slot holds** until Payments returns a safe result (voided / refunded / no_payment). Only then is it finalized atomically.
- Payments decides every command under an **order lock that the webhook also takes**, with a fixed lock order (command → provisioning → order). A ready cancellation writes an **order fence** that blocks any later settlement, activation or create.

**Why.**
- Completing locally keeps the provider's job state independent of Payments availability, while money waits for the money owner.
- Keeping holds on cancel avoids releasing a slot for a booking whose charge may still settle.
- Serializing completion, cancellation and settlement per order under one lock order makes "payout and refund for the same booking" impossible, without deadlocks.

**Evidence.**
- Races over real HTTP, 20 rounds per scenario, both orders, for new and legacy bookings: **never** both a payout and a refund, no payout before a charge, and no fenced booking keeping money. The checker found 0 violations ([race acceptance](validation/c-financial-race-acceptance-2026-11-12.md)).
- Payments stopped during cancellation, then restarted: one command, completed ([c-booking-finalization](validation/c-booking-finalization-2026-11-09.md)).
- Teammate review caught two real bugs in #48 (distinct-key race; absent-create binding to another order's key), fixed before merge.

### D9 — Leases with per-claim tokens for every recovery worker

**Decision.** Each recovery claim gets a unique token, and every result write requires that token. A worker whose lease expired cannot overwrite a newer claim's result or release its lease.

**Why.** Leases alone are not enough: a slow worker can finish after its lease expired and someone else took over. Without a token check, its late "success" overwrote a newer "cancelled". The regression tests reproduce that exact interleaving.

### D10 — Schema evolution: reviewed additive upgrades, never resets

**Decision.** New C tables are added to the monolith only through reviewed `UPGRADES` steps in `migrate.js`. An upgrade applies only to the exact previous schema fingerprint, runs atomically, and backfills where required. Anything unknown still stops startup.

**Why.** SQLite `ALTER TABLE ADD COLUMN` produces a different stored schema than a fresh create, which A's exact-schema startup guard rejects. Whole new tables, created with identical text, keep "upgraded file = fresh file". Real files written by older `main` commits were upgraded and preserved.

### D11 — Legacy open bookings: an audited binding, not fabricated history

**Decision.** Proposed by C and implemented by A: an old open gateway booking is linked to its imported intent by a **binding** created once, by the reviewed import step, from the audited manifest, plus a signed operator checkpoint. New-mode rules (settlement gate, fence, completion/cancellation) then apply to it unchanged.

**Why.** Generating fake saga or command history would make the audit trail lie and could collide with real keys. Adopting intents lazily at runtime would race with webhooks. Draining all old bookings before cutover was the simple fallback, but it needs a freeze window.

### D12 — A read-only consistency checker

**Decision.** `tools/consistency/c-check.mjs` reads one snapshot per owner (SQLite read-only, PostgreSQL `READ ONLY`, broker passive). It reports violations, attention items and pending items, with a `quiescent` mode for frozen writers.

**Why.** Distributed correctness must be checked across owners, not assumed. A read-only tool can safely run before freeze, after import and after rollback. It was used in the actual local cutover: 0 violations.

### D13 — Why we stopped at two extracted services

We analysed the remaining modules by table ownership and synchronous coupling:
- **Catalog and Providers** are read inside Booking's reservation transaction (price, duration, approval, opening hours). Extracting them would put a network call or a stale copy on the booking path.
- **Identity** is already delegated to Keycloak; its remaining tables are foreign-key targets everywhere.
- **Bidding** must share the slot-hold transaction with Booking.
- **Reviews & Ratings** is the only clean seam, but the system has no scaling, ownership, release-cadence or isolation need it would solve. Extracting it would add eventual consistency to a feature that is currently immediate, change three contracts, need another migration, and exceed the configured 8 GB container ceilings.

We therefore chose not to extract further. The seam is documented for when one of those needs appears.

## 3. Trade-offs we accepted

- **Eventual consistency is visible.** Users can see "payment pending", "accounting pending" and "cancellation pending". This is honest about unconfirmed money, but it is new UI state compared with the monolith.
- **More moving parts.** Relays, consumers, DLQs, recovery schedulers and leases all have to be operated and observed (Area E provides logs, metrics and traces for them).
- **Holds are kept longer during outages.** A cancellation during a Payments outage keeps the slot until Payments confirms, which favours money correctness over slot availability.
- **Manual recovery exists.** The composed Booking Payments runtime gives provisioning compensation up to 20 attempts. If it still cannot confirm a safe outcome, the saga enters `RECOVERY_PENDING` for operator review and keeps the slot holds. Activation and financial attention records can flag work that remains eligible for automatic retry. See the [Area D evidence map](d-area-d-evidence-map.md#d-closure--5-december-2026).

## 4. Limits of the evidence

- Race and outage tests use fixture authentication (B's real Keycloak path is proven separately). Booking interleavings run in one Node process, and outages are simulated by closing the Payments listener, not by a Compose-level kill (E #61 covers real process crashes).
- Outcome counts come from recorded runs, typically 2–4 repetitions of 20 rounds. They are strong regression evidence, not a probability proof.
- A replay returns identical **content** with a different JSON key order, because results are stored as JSONB. Clients parse JSON, so this is harmless and documented.

## 5. Short answers to the expected defence questions

1. **Why an outbox?** It removes the dual write. A change and its event commit together, so a crash can delay the event but never lose it.
2. **What does at-least-once + idempotent consumers guarantee?** Every committed event eventually reaches each consumer, and each consumer applies it once. It does not guarantee ordering across event types or instant delivery.
3. **Why dedupe in the same transaction, and what if the ack is lost?** So the effect and its "done" mark cannot diverge. If the ack is lost, the broker redelivers and the dedupe row makes the redelivery a no-op.
4. **Why orchestration?** One owner (Booking) holds the workflow state next to the slot invariant, compensation order is explicit, and progress is visible. With two participants, central coordination costs little.
5. **Why is a timeout "unknown"?** Because the other side may have committed. Retrying with the same key returns the real result instead of guessing.
6. **Why fence first?** Releasing the slot first leaves a window for a late create or payment to charge a cancelled booking. Fencing at the money owner closes it.
7. **Why accounting pending and holds kept?** Money is confirmed only by its owner. Releasing slots or crediting before confirmation risks paying or refunding against an unsettled state.
8. **Why per-claim lease tokens?** An expired worker can still finish late, and only a token check stops it from overwriting a newer decision.
9. **How do you know you never pay and refund the same booking?** Payments serializes all three operations per order under one lock and order fence. Real-HTTP races, 20 rounds per scenario in both orders, never produced both. Limit: recorded runs, fixture auth.
10. **What did review catch?** #29 (stale lease, code-only fence), #30/#35 (consumer lifecycle), #48 (distinct-key race, absent-create binding), #78 (checker rule for completed bookings). All were fixed with regression tests.

## 6. Contribution and AI-assistance disclosure

- **Contribution:** the outbox, relays, consumers and dedupe; the provisioning saga, compensation and activation; the Payments participant; financial operations and Booking finalization with recovery; wallet provisioning; consumer lifecycle fixes; the legacy-binding proposal; the consistency checker; the race and outage acceptance tests; and this section. See the PRs listed in `OWNERS.md` and [the C evidence index](c-evidence-index.md).
- **AI assistance:** implementation, tests and documentation for Area C, including drafting this section's reasoning, were produced with an AI coding assistant (Claude, via Claude Code). The lecturer permitted AI-drafted reasoning for this deliverable. The owner reviewed the work and is responsible for it. Teammate reviews (A, D, E) found and corrected real defects, as listed in §5.10.
