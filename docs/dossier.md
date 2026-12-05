# Bangkok Homeservice architecture dossier

DES428 · Web Services and Service Architecture
Submission review copy · Evidence baseline: `1496208`, 5 December 2026 (Bangkok)

Bangkok Homeservice is a marketplace for booking home services. The inherited Next.js application stored booking, notifications and financial data in SQLite. The migration extracts Notifications and Payments & Wallet into separate services with independently owned PostgreSQL databases. Booking remains in the monolith and coordinates work across the financial boundary. The repository’s [ownership record](../OWNERS.md) maps Areas A–E to the team members and their contributions.

## 1. System map

```mermaid
flowchart LR
    Browser -->|HTTPS| Gateway[nginx / TLS ingress]
    Gateway -->|Web and API routes| Mono[Next.js / Booking]
    Gateway -->|Selected API routes| Pay[Payments & Wallet]
    Gateway -->|Selected API routes| Notify[Notifications]
    Browser -->|OIDC redirects| KC[Keycloak]
    Mono -->|OIDC and token exchange| KC
    KC --> KP[(Keycloak PostgreSQL)]
    Mono --> SQL[(Booking SQLite and local sidecars)]
    Mono -->|Authenticated calls| Pay
    Mono -->|Authenticated reads| Notify
    Pay --- PP[(Payments PostgreSQL)]
    Notify --- NP[(Notifications PostgreSQL)]
    Mono <-->|Publish and consume| MQ[RabbitMQ]
    Pay <-->|Outbox relay and wallet consumer| MQ
    MQ -->|Notifications consumer| Notify
    Mono -->|Telemetry| Obs[OpenTelemetry / Jaeger]
    Pay -->|Telemetry| Obs
    Notify -->|Telemetry| Obs
    Prom[Prometheus] -->|Scrapes| Pay
    Prom -->|Scrapes| Notify
    Graf[Grafana] -->|Queries| Prom
```

The service boxes group API and worker processes by data owner. The authenticated Compose deployment runs separate outbox and consumer processes and includes infrastructure and readiness dependencies. The map depicts the application boundaries rather than the individual containers.

| Boundary | What crosses it | Decision |
| --- | --- | --- |
| Browser → ingress | HTTPS requests and browser session identifiers | Ingress provides a common entry point while preserving the application’s URLs. |
| Ingress → application APIs | Routed requests, authenticated credentials and response status | nginx directs supported routes to the active owner. |
| Browser/application → Keycloak | OIDC redirects, authorization codes, tokens and discovery | Keycloak issues identity claims while the application maps the subject to its own domain identities. |
| Keycloak → identity database | Realm and identity state | The identity provider owns its persistence. |
| Booking → Payments & Wallet | Financial requests, command identities and outcomes | Booking coordinates the workflow while Payments applies financial state changes. |
| Monolith → Notifications | Authenticated inbox reads | Notifications resolves data from its owned inbox. |
| Each application owner → its database | Local transactions, domain records and recovery state | Each owner controls its own writes and schema. |
| Publishers and consumers ↔ RabbitMQ | Versioned events and delivery acknowledgements | The broker decouples durable business effects from downstream processing. |
| Application processes → telemetry backend | Spans and correlation context | Distributed traces follow requests and asynchronous work across owners. |
| Prometheus → services | Request and health metrics | Scraping measures the services through their metrics interfaces. |
| Grafana → Prometheus | Dashboard queries and time series | Dashboards query the metric store for rate, errors and latency. |

Sources: [service layout](../services/README.md), [authenticated deployment](e-authenticated-compose-handoff.md), [routing handoff](nginx-handoff.md).

## 2. Boundary decisions

**Notifications** owns inbox storage and notification delivery. Booking and provider workflows can produce events that become inbox entries. Catalog and provider rating aggregates remain with their existing owners. The local cutover evidence records migrated read comparisons and provides an input for assessing the seam against the original system.

**Payments & Wallet** owns payment intents, wallet ledger effects and financial command state. Booking retains booking state and slot holds. The two owners coordinate through authenticated commands and durable events, with reconciliation in the cutover process. The real HTTP financial-race suite and the local cutover record provide evidence for this boundary.

| Seam | Claim | Alternative recorded in the seam analysis | Observed evidence | Accepted tradeoff |
| --- | --- | --- | --- | --- |
| Notifications | Area A identifies asynchronous inbox delivery as an early extraction seam | Catalog / Provider Profile extraction carries a rating-aggregation dependency and freshness requirements for price and schedule. The team kept those contexts in the monolith. | Migrated inbox reads passed in local cutover. Beat 1 verified completion and notification delivery in the separated stack. | A booking transaction can finish before its inbox message arrives |
| Payments & Wallet | Area A keeps financial writes with Payments and booking state with Booking | Separating Booking from Bidding would distribute the slot-hold invariant. The team kept the shared reservation transaction and extracted Payments. | Beat 1 recorded one charge and one payout. Beat 2 preserved holds during a Payments outage and released them after one cancellation completed. The C/D suite recorded 14 financial-race passes. | Network failures require pending state, stable command identity and recovery |

The alternatives and trade-offs summarize the team's recorded seam analysis. The observed runs exercised the implemented design. The seam owner should review the comparison and explain in the defence which observable invariant or dependency would change under each alternative.

Sources: [original seam analysis](../bangkok-homeservice/README.md#seam-analysis--what-extracts-first-and-why), [team migration decisions](migration-handoff.md#1-decisions-selected-by-the-project-lead), [Area A dossier material](a-dossier-section.md), [local cutover](validation/a-local-cutover-2026-11-12.md), [C/D race evidence](validation/c-financial-race-acceptance-2026-11-12.md).

## 3. Contracts

Existing web callers enter through the gateway and the monolith’s compatibility paths. Internal financial operations carry an authenticated caller identity and stable command context. New and imported legacy bookings have distinct financial references under the v1.1 contract. Replays preserve their command identity and outcome. A pending result allows the caller to check or retry according to the operation’s contract while durable recovery proceeds.

The event boundary has both producer and consumer obligations. Producers persist the event with the business change. Relays use broker acknowledgement before marking delivery progress. Consumers use durable event identity and commit their effects before acknowledging delivery. The ownership of inbox and ledger records provides a direct place to check effect counts.

Pact covers consumer/provider HTTP interactions for the extracted boundaries. Use the tracked Compose and workflow definitions when preparing the marker’s exact command and expected output. The reviewed contract tests and the full-stack acceptance exercise different parts of the interface.

Sources: [legacy v1.1 integration](legacy-v11-integration-handoff.md), [financial contract](financial-finalization-contract-handoff.md), [Pact and CI handoff](e-task3-ci-handoff.md).

## 4. Security model

Owner: Nattapat Lertsiritam. This section records security implementation and
validation for the local two-service milestone. Architecture and test attribution
are recorded in [OWNERS](../OWNERS.md) and the dated handoffs.

### Security boundaries

| Decision | Rationale and evidence |
| --- | --- |
| Use Keycloak OIDC authorization code with PKCE and keep sessions on the server | Keycloak authenticates the user. The browser carries an opaque session ID. The application verifies the tokens, keeps the session material server-side, and rotates the application session on refresh. Live acceptance covered token rotation, stale session replay rejection, and application logout. [Onboarding handoff](keycloak-onboarding-handoff.md) |
| Bind a verified issuer and subject to an existing role and domain ID | A user may have one Keycloak identity and a separate application record. The trusted binding preserves ownership of historical bookings, wallets and notifications. Email does not establish ownership. New users can create a customer or provider profile after Keycloak signup. Admin provisioning is separate. [Authentication handoff](b-authentication-handoff.md) · [Authorized local cutover](validation/a-local-cutover-2026-11-12.md) |
| Validate JWTs at each receiving service and check ownership for each resource | The receiver checks the signature, issuer, time claims, audience and authorization for the operation. A valid user token only identifies the caller. The business check still limits inbox, wallet and payment-intent access to the appropriate owner or participant. [Live Keycloak validation](validation/a-b-live-keycloak-2026-11-10.md) |
| Use separate browser, Booking and gateway authority | Booking can send internal provisioning commands. The simulated gateway alone can authenticate its payment callback. A browser session cannot gain those permissions by forwarding role or user headers. [Live Keycloak validation](validation/a-b-live-keycloak-2026-11-10.md) · [Authenticated Compose handoff](e-authenticated-compose-handoff.md) |

### Inherited ownership finding

The inherited monolith payment-intent **service** read delegated to a repository
lookup without an actor argument. The authorization fix in
[`4f869c1`](https://github.com/digi1450/des428-capstone-homeservice/commit/4f869c1)
requires an authenticated customer or provider who participates in the order.
The [regression](../bangkok-homeservice/test/area-b-inherited-intent-bola.test.js)
checks permitted participants and denies absent, unrelated and unauthorized
callers. This is before/after evidence at the service boundary. Public HTTP
exploitability of the inherited path was not demonstrated.

The extracted [Notifications](../services/notifications/test/area-b-http-ownership.test.js)
and [Payments](../services/payments-wallet/test/area-b-http-ownership.test.js)
HTTP suites check signed test JWTs and cross-account denial with fixture identity
and storage. The real Keycloak run supplies separate issuer, session and
cross-account evidence with actual components. It uses disposable accounts and
a simulated gateway. Logout invalidates the application session. The evidence
does not establish global revocation of issued access tokens.

### Verification

- On 5 December 2026, the inherited intent guards and both fixture HTTP
  ownership suites passed 4/4 on Node 22.23.4 against baseline `1496208`.
- The final code-bearing PR before the Area C dossier passed the hosted
  [OIDC/JWT boundary](https://github.com/digi1450/des428-capstone-homeservice/actions/runs/47521036426/job/145677223859),
  [real Keycloak PKCE and ownership](https://github.com/digi1450/des428-capstone-homeservice/actions/runs/47521036467/job/145677223720)
  and [authenticated 16-container acceptance](https://github.com/digi1450/des428-capstone-homeservice/actions/runs/47521036447/job/145677223559).
  Between that tested head and the audited baseline, only the Area C dossier was added.
- [Keycloak acceptance record](validation/a-b-live-keycloak-2026-11-10.md) records
  two fresh-realm runs and 11 assertion groups each. [Local cutover evidence](validation/a-local-cutover-2026-11-12.md)
  records identity continuity using the approved local dataset.

### Dependency advisory disposition — 5 December 2026

`npm audit --omit=dev --json` was run against the public npm registry for the
four lockfiles at `1496208`. These counts are flagged package entries and can
include transitive impacts of the same advisory.

| Lockfile | Critical | High | Moderate |
| --- | ---: | ---: | ---: |
| Monolith | 1 | 7 | 21 |
| Notifications | 0 | 0 | 0 |
| Payments & Wallet | 0 | 0 | 0 |
| Contracts | 0 | 0 | 0 |

The monolith locks Next.js 14.2.35, Zod 3.23.8, UUID 9.0.1 and OpenTelemetry
SDK Node 0.208.0. The scanner's proposed remediation for these paths includes
major updates. Review Next.js first with its nested CSS dependencies, then review
the coordinated OpenTelemetry packages, Zod and UUID. Track same-range
transitive fixes separately where the lockfile permits them. Any proposed
upgrade needs a fresh lockfile audit and the affected build, authorization,
business flow, and, for telemetry updates, trace checks.

The advisory review is complete for the milestone evidence. The package
upgrades are a separate remediation item before production release. The audit
did not scan base images, detect deployed exploitability, or certify releases.

### Contribution and defence

B supplied the Keycloak realm, identity and verifier foundations. A integrated
and verified real onboarding, authenticated callers, and the local cutover with
the team. Codex assisted the preparation of this evidence summary. Each
contributor should use the linked records when explaining their own work and
review their attribution in the final team dossier.

### Live demo and rubric coverage

Beat 3 uses a real Keycloak gateway token on a Booking-only Payments route and observes HTTP 401. The valid Booking control reaches lookup and receives 404 for a nonexistent operation. The fixture suites and live demo cover different parts of the authorization boundary. The evidence for the inherited defect is the service-level before/after check documented above.

Source: [merged Area B dossier section](b-dossier-section.md).

## 5. Consistency model

A committed business change and its outbox event share a transaction in the owning store. The relay may publish again if delivery progress could not be recorded. Consumers use a durable event identity to suppress duplicate effects. The payment-to-booking and notification flows should be traced to the owning stores when reporting evidence. Provider onboarding also reaches the Payments wallet consumer through RabbitMQ.

Booking orchestrates the financial saga. It persists pending work and the operation identity across process restarts. Financial transitions are applied by Payments, and Booking retains the guard that prevents a slot from being released while a cancellation outcome is uncertain. The finalization path supports retry and recovery using the same operation identity. Area C's dossier places the workflow state beside Booking's slot invariant and identifies explicit compensation order and visible progress as reasons for orchestration across the two participants.

The migration of existing financial state adds another source of uncertainty. The team rehearsed an approved local import with owner bindings, a signed operator checkpoint and read comparisons. The consistency checker reconciles owner data and broker state for that procedure. The C/D financial-race evidence recorded 14 passes and zero reported Payments consistency-checker violations in its tested scope.

Sources: [Area C dossier material](c-dossier-section.md), [C evidence index](c-evidence-index.md), [financial race evidence](validation/c-financial-race-acceptance-2026-11-12.md), [cutover evidence](validation/a-local-cutover-2026-11-12.md).

### Area C design and evidence record

The following decisions and trade-offs are reproduced from the [merged Area C dossier section](c-dossier-section.md), attributed to Peerawit Amnartpanich. Its linked evidence and AI-assistance record remain part of the source.

#### D1 — Transactional outbox in both owners, not dual writes

**Decision.** A service writes its business change **and** the event row in the **same local transaction**. A separate relay publishes to RabbitMQ with publisher confirms and `mandatory`, then marks the row published. Each store has its own outbox: Booking SQLite `events`, Payments `outbox_events`.

**Why.** "Write the database, then publish" is a dual write. A crash between the two steps loses the event, and publishing first can announce a change that then rolls back. The outbox turns two writes into one atomic write plus a retryable copy. CDC would need a log-reading platform we do not run, and the outbox needs only tables we already own.

**Consequence.** Delivery is **at-least-once**: a relay crash after publish but before marking resends the event. D3 handles that. Relays take a lease so two relays never publish the same row at once.

**Evidence.** `kill -9` of the relay mid-stream: 5 events pending → 0 after restart, all delivered ([c-outbox-dedupe](validation/c-outbox-dedupe-2026-11-07.md)).

#### D2 — Broker topology: one topic exchange, a quorum queue per consumer, a DLQ per queue

**Decision.**
- Topic exchange `homeservice.events`, with the routing key equal to the event type.
- Each consumer has its own durable **quorum** queue with a delivery limit.
- Dead letters go through a **direct** exchange to `<queue>.dlq`.

**Why.**
- Separate queues mean consumers never compete or block each other: Notifications being slow does not delay Booking's `payment.succeeded`.
- Quorum queues survive a broker restart.
- A per-queue DLQ (rather than one fanout) keeps every dead letter attributable to the consumer that rejected it, so a person can decide what to do with it.

#### D3 — Idempotent consumers: dedupe row in the effect's transaction, ack after commit

**Decision.** Each consumer inserts `(consumer_name, event_id)` into `processed_events` **in the same transaction as its effect**, and acknowledges only after commit.
- A duplicate is skipped.
- A malformed or forged event, such as the wrong producer, is rejected straight to the DLQ.
- A transient failure is requeued.

**Why.** At-least-once delivery cannot be avoided cheaply, so correctness must come from the receiver. If the dedupe row were written separately, a crash between it and the effect would either lose the effect or repeat it. Acking before commit would lose the message on a crash. Scoping dedupe per consumer lets two consumers each process the same event once.

**Evidence.** Duplicate deliveries → 1 effect; 5 concurrent deliveries → 1 effect; consumer down → messages retained, processed once after restart ([c-wallet-provisioning](validation/c-wallet-provisioning-2026-11-07.md)). Lifecycle faults (broker cancel, incompatible topology) were found in review and fixed in #35.

#### D4 — A saga orchestrated by Booking, not choreography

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

#### D5 — An unknown outcome is not a failure

**Decision.** A timeout, a lost reply or a 5xx is classified as **unknown**. The saga stays pending and retries **with the same key**. It never compensates because of a single unknown.

**Why.** After a timeout, Payments may have committed the intent. Treating it as failure would either compensate a booking whose intent exists, or create a second intent under a new key. Same-key retries make the participant replay the stored result, so the retry converges on the truth.

**Evidence.** Real Payments outage during the first booking:
- the booking answers `503 BOOKING_PENDING`, holds are kept, and after restore there is **exactly one intent** under the original key;
- a committed create with a lost reply still gives one intent ([create-intent outage](validation/c-create-intent-outage-2026-12-05.md)).

#### D6 — Fence first, then cancel

**Decision.** Compensation first makes Payments record a **fence**: the intent is voided, or for an intent that does not exist yet an "absent-create" fence is written. Only after Payments confirms does Booking release the slot and mark the booking cancelled.

**Why.** Reversing the order opens a window where the slot is released but a late create or late payment still succeeds, and the customer is charged for a booking that no longer exists. Fencing at the money owner first closes that window. The absent-create fence matters because a create can arrive *after* the cancel when the network reorders retries.

**Evidence.** Outage longer than the create budget: `COMPENSATION_PENDING` with holds kept until Payments confirms, then `CANCELLED`, no intent ever, and a late create refused ([create-intent outage](validation/c-create-intent-outage-2026-12-05.md), scenario 3). In the activate/cancel/settle race, no round ended with both a fence and a charge ([c-payment-participant](validation/c-payment-participant-2026-11-07.md)).

#### D7 — "Provisioned" is not "payable": a separate activation step

**Decision.** A created intent cannot be settled until Booking sends **activate** (same-key, durable, recovered), after the saga is `COMPLETED`. A coded 409 `PAYMENT_SETUP_CANCELLED` blocks activation; an uncoded conflict goes to reconciliation.

**Why.** Without activation, a customer could pay an intent whose booking was compensated in the meantime. The UI shows "payment pending" until activation is confirmed, and the settlement gate in Payments enforces it. Review of #29 found a stale-lease bug (a late success overwriting a newer fence). It was fixed with per-claim tokens (D9).

#### D8 — Financial finalization: accounting pending until confirmed, holds kept on cancel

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

#### D9 — Leases with per-claim tokens for every recovery worker

**Decision.** Each recovery claim gets a unique token, and every result write requires that token. A worker whose lease expired cannot overwrite a newer claim's result or release its lease.

**Why.** Leases alone are not enough: a slow worker can finish after its lease expired and someone else took over. Without a token check, its late "success" overwrote a newer "cancelled". The regression tests reproduce that exact interleaving.

#### D10 — Schema evolution: reviewed additive upgrades, never resets

**Decision.** New C tables are added to the monolith only through reviewed `UPGRADES` steps in `migrate.js`. An upgrade applies only to the exact previous schema fingerprint, runs atomically, and backfills where required. Anything unknown still stops startup.

**Why.** SQLite `ALTER TABLE ADD COLUMN` produces a different stored schema than a fresh create, which A's exact-schema startup guard rejects. Whole new tables, created with identical text, keep "upgraded file = fresh file". Real files written by older `main` commits were upgraded and preserved.

#### D11 — Legacy open bookings: an audited binding, not fabricated history

**Decision.** Proposed by C and implemented by A: an old open gateway booking is linked to its imported intent by a **binding** created once, by the reviewed import step, from the audited manifest, plus a signed operator checkpoint. New-mode rules (settlement gate, fence, completion/cancellation) then apply to it unchanged.

**Why.** Generating fake saga or command history would make the audit trail lie and could collide with real keys. Adopting intents lazily at runtime would race with webhooks. Draining all old bookings before cutover was the simple fallback, but it needs a freeze window.

#### D12 — A read-only consistency checker

**Decision.** `tools/consistency/c-check.mjs` reads one snapshot per owner (SQLite read-only, PostgreSQL `READ ONLY`, broker passive). It reports violations, attention items and pending items, with a `quiescent` mode for frozen writers.

**Why.** Distributed correctness must be checked across owners, not assumed. A read-only tool can safely run before freeze, after import and after rollback. It was used in the actual local cutover: 0 violations.

#### D13 — Why we stopped at two extracted services

We analysed the remaining modules by table ownership and synchronous coupling:
- **Catalog and Providers** are read inside Booking's reservation transaction (price, duration, approval, opening hours). Extracting them would put a network call or a stale copy on the booking path.
- **Identity** is already delegated to Keycloak; its remaining tables are foreign-key targets everywhere.
- **Bidding** must share the slot-hold transaction with Booking.
- **Reviews & Ratings** is the only clean seam, but the system has no scaling, ownership, release-cadence or isolation need it would solve. Extracting it would add eventual consistency to a feature that is currently immediate, change three contracts, need another migration, and exceed the configured 8 GB container ceilings.

We therefore chose not to extract further. The seam is documented for when one of those needs appears.

#### Trade-offs recorded by Area C

- **Eventual consistency is visible.** Users can see "payment pending", "accounting pending" and "cancellation pending". This is honest about unconfirmed money, but it is new UI state compared with the monolith.
- **More moving parts.** Relays, consumers, DLQs, recovery schedulers and leases all have to be operated and observed (Area E provides logs, metrics and traces for them).
- **Holds are kept longer during outages.** A cancellation during a Payments outage keeps the slot until Payments confirms, which favours money correctness over slot availability.
- **Manual recovery exists.** The composed Booking Payments runtime gives provisioning compensation up to 20 attempts. If it still cannot confirm a safe outcome, the saga enters `RECOVERY_PENDING` for operator review and keeps the slot holds. Activation and financial attention records can flag work that remains eligible for automatic retry. See the [Area D evidence map](d-area-d-evidence-map.md#d-closure--5-december-2026).

## 6. Failure model

| Failure | Expected behavior | Evidence to attach |
| --- | --- | --- |
| Reply lost after write | Replay uses the same operation identity and produces one effect | Area D fault fixtures and real webhook replay |
| Reply later than the caller deadline | Timeout and bounded retry policy leave recoverable work or a defined outcome | Area D slow-response fixture |
| Temporary Payments outage | Pending work survives a worker or application restart and resumes when Payments returns | December create-intent outage and existing cancellation recovery |
| Broker interruption | Workers report unready, reconnect and resume delivery | Authenticated full-stack acceptance |
| Stale bid races with acceptance | The conditional insert rejects the late bid | Two-connection SQLite regression |
| Relay/consumer process crash | Durable work survives configured crash windows with deduplicated effects | Area E recovery evidence |

The retry policy uses capped equal jitter. The December closure record increased the provisioning compensation budget to 20 attempts and recorded recovery beyond the earlier five-attempt limit. Record the fixture and real-service evidence separately when demonstrating each failure type. The final Beat 2 run should identify the failure, the observed recovery and the owning-store assertion for a single effect.

Sources: [Area D evidence map](d-area-d-evidence-map.md), [create-intent outage](validation/c-create-intent-outage-2026-12-05.md), [crash and recovery](validation/e-task5-fault-recovery-2026-11-10.md).

## 7. Operate and run

The root Compose configuration defines the runtime. The documented authenticated acceptance runner creates a disposable copy with generated TLS and test credentials. The 5 December rerun against `1496208` used telemetry acceptance and finished with exit code 0. It verified all 16 services, real Keycloak and protected flows, booking/payment/replay, cancellation recovery, broker reconnect, persistent restart and selected traces and dashboard queries. Retain a team-owned sanitized record of that run before citing it in the final submission.

Grafana displays request rate, 5xx rate and p95 latency for both extracted services. Jaeger traces from the rerun connected provider to wallet, webhook through the Payments outbox/relay to Booking, and completion to Notifications. The existing resource-budget report recorded a conservative 3.954 GB including observer and host allowances under its declared workload. The report gives the host size and test conditions.

### Clean clone and offline boot rehearsal

A fresh `git clone --no-local --no-hardlinks` at `1496208` ran the Beat 1 wrapper successfully. The runner built images and used new volumes. It confirmed activated payment setup, paid status via RabbitMQ, OTP completion, notification delivery, and exactly one charge and one payout in the owning Payments ledger.

A separate clone of the same commit used the cached application and infrastructure images, new volumes, an internal Docker network and an override that removed host port publications. After local authenticated configuration generation, Compose ran `up -d --no-build --pull never --wait --wait-timeout 240`. All 16 services were running, Compose reported the configured startup checks healthy, and `docker network inspect` confirmed `Internal=true`. Cleanup removed the rehearsal containers, network and volumes. This demonstrates startup with preloaded images and container egress disabled. Packaging and loading those images on a second machine and running the marker flows from that package remain to be rehearsed.

| Marker activity | Evidence or completion status |
| --- | --- |
| Fresh clone, startup and health | Fresh clone and cached-image offline startup verified at the evidence baseline. Repeat the final marker setup and seeded access at the final tag. |
| Beat 1, happy path | Wrapper passed from the fresh clone. Desktop Chromium acceptance is recorded separately. |
| Beat 2, failure recovery | Payments was stopped while cancelling a synthetic booking. Booking returned 202 and kept the slot holds through a Next.js restart. After Payments restarted, Booking completed the cancellation without a second request and released the holds. The Payments database contained exactly one ready cancellation command for the recovered booking. |
| Beat 3, auth rejection | Wrapper passed. A real Keycloak gateway token received HTTP 401 on the Booking-only Payments route. A valid Booking token querying a nonexistent operation received HTTP 404, confirming that the authorized caller reached lookup. |
| Beat 4, find the trace | Wrapper passed from the fresh clone. The Jaeger API verified parent-child edges for provider-to-wallet (13 spans), webhook-to-Booking (44) and completion-to-Notifications (43). |
| Offline package and recording | Cached-image internal-network startup passed. Rehearse the portable image package and attach the 8–12 minute team recording. |

Sources: [root README](../README.md), [full-stack runner](../tests/final-stack/README.md), [Beat 1 browser evidence](validation/a-beat1-browser-2026-12-05.md), [memory evidence](validation/e-task6-resource-budget-2026-11-10.md).

Beat 4 trace IDs from the rehearsal were `ea1db5a94e834f7fb1009f1af70e175e` (provider-to-wallet), `4f50f505b19b4447b86339fe83cc2589` (webhook-to-Booking) and `e565989074ea49d59c2a72d8c9cc3984` (completion-to-Notifications). Jaeger used in-memory storage and the disposable stack was removed, so these IDs identify the observed graphs in the run output.

All four demo scripts completed with exit code 0. Beats 1 and 4 ran from the pristine `1496208` clone. Beats 2 and 3 ran on the same baseline plus the local scripts and acceptance-runner changes that add those demo entry points.

### Area E delivery and operational evidence

**Ownership.** Nathaporn Prucksayanont owns Area E, including Compose integration, readiness, observability, Pact and CI. The links below point to the team’s agreed six-task checklist and the dated observations. The November runs establish their recorded workloads and failure windows. The 5 December runs cover the current source and the newly added marker entry points described above.

| Area E task | Result and boundary of evidence |
| --- | --- |
| 1. Logging and monitoring | The live acceptance found correlated HTTP and consumer JSON logs and queried request rate, HTTP 5xx rate and p95 latency for both extracted services. [Telemetry evidence](validation/e-task5-full-flow-2026-11-10.md) |
| 2. Distributed tracing | Beat 4 verified actual parent-child edges across both extracted boundaries. The recovery acceptance additionally followed durable work after a process restart. [Tracing and recovery evidence](validation/e-task5-fault-recovery-2026-11-10.md) |
| 3. Pact and CI | The Compose Pact command passed again on 5 December with exit code 0 and both provider suites passed. Five interactions cover the two providers. The tracked GitHub workflow runs the same command. The November act record identifies the specific jobs executed. [Pact coverage and commands](e-task3-ci-handoff.md) |
| 4. Docker and readiness | The authenticated stack ran all 16 services. The tests checked readiness over trusted TLS and retained data and sessions through a full restart. The offline rehearsal used fresh volumes and preloaded images. [Deployment evidence](validation/a-e-final-stack-2026-11-10.md) |
| 5. Reliability and integration | The November run checked process crashes between publish-confirm and progress marking, before consumer commit and after commit before acknowledgement. The current Beats also covered a real Payments outage and traced full-stack business flows. [Crash-window evidence](validation/e-task5-fault-recovery-2026-11-10.md) |
| 6. 8 GB resource budget | During the declared workload the simultaneous sampled peak was 2.430 GB and the conservative total with allowances was 3.954 GB against an 8.000 GB target. The Docker host had 16.376 GB of memory. [Resource measurement and scope](validation/e-task6-resource-budget-2026-11-10.md) |

The application publishes separate readiness from business transaction success. A healthy container confirms its configured check. The business probes still have to demonstrate user authentication, settlement, delivery and a correctly written ledger. During the broker interruption in the authenticated acceptance, all three independent workers became unready and reconnected after RabbitMQ restarted. The retained database and session state were then checked after restarting the full deployment. This sequence distinguishes “the process is running” from “the process can reach its dependency and resume work.”

An operator can start a request investigation in Grafana by checking whether the issue affects response time, error rate or request rate on either extracted service. Request and trace identifiers in structured logs narrow the investigation to a specific execution. Jaeger then provides parent-child relationships across HTTP, outbox relay and consumer spans. For example, the webhook trace connects the Payments write and relay to Booking’s eventual paid transition. An HTTP response from Payments alone cannot establish that Booking has consumed the event. Compare the consumer span with the owning-store effects when checking duplicate delivery.

Pact provides another layer of evidence. The client tests generate fresh interactions, then the providers verify those interactions against their own PostgreSQL test databases. Inbox and mark-read are verified for Notifications. Ready wallet, pending wallet and customer history are verified for Payments. This isolates response contract regressions from identity and broker setup. The green live Keycloak, replay, and trace checks supply evidence for those other boundaries.

On the measured load run, the four read stages used 5, 15, 30 and 5 clients and completed 12,132 reads without unexpected failures. At 30 clients the run recorded 5,398 reads, 89.54 requests per second and 388.71 ms p95. The workload also included 20 financial flows and crash/recovery checks. The sum of individual kernel high-water marks provides a conservative bound even if individual maxima occur at different times. Observer capacity and a host reserve are added explicitly. Image build memory, cold portable-image delivery and an entire 8 GB physical-machine qualification are outside this measured result.

### Reproduce the evidence

From the repository root in a Bash environment with Docker Compose v2, Node.js 22 or later, and OpenSSL:

```sh
bash scripts/beat1-happy-path.sh
bash scripts/beat2-failure-recovery.sh
bash scripts/beat3-auth-rejection.sh
bash scripts/beat4-find-the-trace.sh
```

Reserve the acceptance ports listed in the runner README before Beat 4. The scripts create test data in disposable projects and remove their own volumes when finished. Follow the local cutover evidence and the operator handoff for the persistent data workflow. The disposable demo scripts do not require the team’s historical source database or private receipts.

Pact reproduces the command in the tracked workflow. Choose a new project name per run and use that same name for teardown:

```sh
docker compose -p homeservice-e-pact-local -f docker-compose.pact.yml run --rm --build pact-tests
docker compose -p homeservice-e-pact-local -f docker-compose.pact.yml down --volumes --remove-orphans
```

Sources: [Area E checklist](e-task-checklist.md), [Pact workflow](../.github/workflows/pact-contracts.yml), [executed local act jobs](validation/e-task3-ci-2026-11-10.md), [full-stack runner](../tests/final-stack/README.md).

## Industrial landscape

| Concern | Project technology | Example at larger scale | Operating cost to assess |
| --- | --- | --- | --- |
| Gateway | nginx | Kong Gateway | Gateway replicas, policy changes and certificate rotation. [Kong Gateway docs](https://developer.konghq.com/gateway/) |
| Identity | Keycloak | Highly available Keycloak | Upgrades, signing-key rotation and identity database availability. [Keycloak deployment architectures](https://www.keycloak.org/high-availability/introduction) |
| Messaging | RabbitMQ | Multi-node RabbitMQ quorum queues | Broker disk and network replication, backlog monitoring and recovery. [RabbitMQ quorum queues](https://www.rabbitmq.com/docs/quorum-queues) |
| Consistency | PostgreSQL outbox and Booking orchestration | Debezium CDC for outbox publishing | Connector lifecycle, replication slot retention and schema evolution. [Debezium outbox event router](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html) |
| Resilience | Application retry and idempotency | Envoy timeouts and retry budgets | Proxy configuration and coordination with application retry policy. [Envoy HTTP routing](https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/http/http_routing) |
| Observability | OpenTelemetry, Prometheus, Grafana and Jaeger | OpenTelemetry Collectors with a distributed backend | Trace sampling, cardinality, storage retention and collector availability. [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) |
| Delivery | Docker Compose, Pact and GitHub Actions | Kubernetes and a deployment pipeline | Cluster operation, release automation and incident response. [Kubernetes overview](https://kubernetes.io/docs/concepts/overview/) |

These options describe operating costs at larger scale. The recorded workload was exercised against the Compose deployment. It supplies a baseline for discussing a separate cluster or a dedicated telemetry pipeline if the deployment’s throughput or availability requirements change.

## Before submission

- Have the Area A owner review the two seam comparisons and confirm the defence reasoning.
- Confirm the framework constraint with the lecturer. The brief names FastAPI and states its Express exception for Bangkok Ride. This Bangkok Homeservice implementation uses Express. Record any team-specific approval once verified.
- Re-run the four scripts at the final tag. Package the prebuilt images, rehearse the offline marker steps on a second machine and record the final demo. Verify the private repository share and the final tag against the submitted dossier.
- Each member completes their peer review and prepares for the live defence. Update the AI assistance line to reflect the final team record.

AI assistance was used to organize this dossier, summarize repository evidence and assist with implementation and test execution. See the source Area B and Area C disclosures and dated validation records for the scope of assistance in those contributions. The owners verify the final disclosure and defend the decisions and measurements for their work.
