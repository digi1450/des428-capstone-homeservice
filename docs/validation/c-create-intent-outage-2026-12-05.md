# C/D real Payments outage during initial gateway booking — recorded validation, 5 December 2026

Branch `feat/c-create-intent-outage` from `main` at `6b80a46`. This answers the one open fault-coverage item in [D's evidence map](../d-area-d-evidence-map.md), closure decision 4: a **real Payments outage while a first gateway booking (create-intent) is pending**. These are the commands and results actually observed. Node v22, local PostgreSQL 16 (disposable), in-memory monolith SQLite.

```sh
TEST_DATABASE_URL=… node --test tests/integration/c-create-intent-outage.test.mjs
```

**Real components:**
- A's public booking route `POST /api/bookings`;
- A's composed Booking runtime (`configureBookingPaymentsRuntime`) with C's saga and its recovery scheduler;
- A's HTTP Payments client;
- A's Payments router and C's participant on PostgreSQL.

**The outage:** the Payments HTTP listener is **closed** (connection refused) and later re-opened on the same port, while the PostgreSQL data stays.

**Fixtures (as in A's composition tests):**
- auth is an explicit fixture verifier, not Keycloak;
- the saga uses short test backoffs (50–200 ms) so the run takes seconds. The production defaults are listed in the evidence map.
- In scenario 2 the reply is "lost" by a test wrapper that throws an unknown outcome **after** the real create call has committed.

## Results: 4 pass / 0 fail on each of 4 consecutive runs (≈1.9–2.0 s each); monolith suite 304 pass

| Scenario | Observed |
|---|---|
| 1. Payments down for a **shorter** time than the create budget | The first request returns `503 BOOKING_PENDING` with the order id. The saga is `INTENT_CREATE_PENDING`, **slot holds are kept**, and there is no intent in Payments. A client retry with the same Idempotency-Key returns the same order (one saga row). Recovery rounds keep retrying against the closed port (attempts ≥ 2). After restore, the saga is `COMPLETED`, there is **exactly one intent**, and the `create_command_id` is unchanged. The same key then returns the original 201 with the same order, and provisioning becomes `activated`. |
| 2. Payments **commits** the intent but the reply is lost | Booking answers 503 pending and does not guess (`INTENT_CREATE_PENDING`), while Payments already holds one intent. Recovery reuses the saved key, the saga reaches `COMPLETED`, and there is still **one intent** and one stored create command. |
| 3. Payments down for **longer** than the create budget (`maxCreateAttempts=2`) | The saga moves to `COMPENSATION_PENDING` and stays there while Payments is down, and **holds are NOT released** before Payments confirms. After restore it is `CANCELLED`, holds are 0, there is no intent ever, and provisioning has an absent-create `fenced` row. A late create with the same command is refused, still with no intent. The same booking key returns `409 BOOKING_SETUP_FAILED`. |

## Limits

- Fixture auth (no Keycloak), and one Node process for Booking and Payments, with the outage simulated by closing the Payments listener.
- No process crash: E's #61 covers crashes, redelivery and restart. No Compose or 16-service stack.
- Short test backoffs. The production retry budget is a separate D/A/C confirmation (see the [retry-budget proposal](../c-retry-budget-proposal.md)).

## D integration verification — 5 December 2026

Re-ran against Area A's merged Beat 1 baseline (`5c264dc`) using Node v22.23.4
and disposable PostgreSQL 16: 4 passed, 0 failed, 0 skipped. The short-outage and
lost-reply cases now assert that every observed create attempt uses the original
command ID. The check is included in the Financial caller and HTTP boundary
workflow.
