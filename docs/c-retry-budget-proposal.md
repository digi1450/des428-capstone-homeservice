# C proposal — retry budgets for D/A confirmation (5 December 2026)

Status: **C proposal for D's closure decision 5** in [the Area D evidence map](d-area-d-evidence-map.md). No value is changed by this document; D confirms the budgets (or agreed changes) with A/C and records the acceptance. The windows below are computed from the code's formula (`retryDelay`: capped exponential, equal jitter 50–100 %), not measured.

## Current defaults and what they mean in time

| Path | Default | Effective window | C assessment |
|---|---|---|---|
| Payments HTTP clients (provisioning, financial) | `timeoutMs = 2000` | Each attempt is bounded at 2 s. A timeout is an **unknown** outcome and is retried with the same key, never treated as a failure. | **Keep.** The measured p95 of the whole request under the declared load is 47.87 ms (warm), 211.63 ms (steady) and 388.71 ms (peak, 30 clients), so 2 s is well above the peak p95 ([E task 6](validation/e-task6-resource-budget-2026-11-10.md)) and still bounds a user request. |
| Saga / financial backoff | `baseBackoffMs = 1000`, `maxBackoffMs = 30000` | 1st retry after 0.5–1 s, capped at 15–30 s | **Keep.** The cap stops a long outage from hammering a recovering Payments, and jitter spreads many sagas apart. |
| Recovery scheduler | `recoveryIntervalMs = 2000` (`startSagaRecovery` 2000) | Due work is picked up within ~2 s | **Keep.** It does not overlap (one round at a time). |
| Create attempts | `maxCreateAttempts = 5` | Backoff before the 5th attempt: **7.5–15 s**, plus up to 5 × 2 s timeouts. Then compensation starts. | **Keep.** The customer is waiting (503 `BOOKING_PENDING` + `Retry-After`) and slots are held. Giving up after ~10–25 s of a confirmed outage and compensating safely is the better trade than holding slots for minutes. Evidence: [create-intent outage run](validation/c-create-intent-outage-2026-12-05.md), scenario 3. |
| Cancel (compensation) attempts | `maxCancelAttempts = 5` | Backoff before the 5th attempt: **7.5–15 s**. Then the saga moves to `RECOVERY_PENDING`. | **Change: raise to 20** (225–451 s of backoff before the last attempt, i.e. ~4–8 minutes). Reason below. |
| Activation | `activateEscalateAfter = 5` | Never gives up. One attention row at attempt 5, then keeps retrying with the same key. | **Keep.** Escalation is visibility only. |
| Financial work | `escalateAfter = 5` (401/403 immediately) | Same as activation | **Keep.** |
| Leases | `leaseMs = 15000` | A crashed worker's claim is taken over after 15 s; stale results are discarded by the claim token | **Keep.** 15 s is longer than one bounded attempt (≤ 2 s timeout + local transaction), so a live worker is never pre-empted. |

## Why only `maxCancelAttempts` should change

`RECOVERY_PENDING` is **not** retried automatically: `ACTIVE = [INTENT_CREATE_PENDING, COMPENSATION_PENDING]` in `saga.js`. A saga that reaches it waits for a person, and its slot holds stay reserved.

With the current 5 attempts, any Payments outage longer than roughly 15 s during compensation moves sagas into manual recovery: a container restart, a deploy or a database failover. Retrying compensation longer is safe:

- it reuses the same cancel key;
- Payments' absent-create fence makes a late create harmless;
- the backoff is capped at 30 s, so the extra load is bounded.

The cost is that slots stay held a few minutes longer during a long outage. They are held anyway while the outcome is unknown, so this is no worse than today.

Proposed: `maxCancelAttempts: 20` in the composition's `sagaOptions`, plus a test that a 1–2 minute outage during compensation ends `CANCELLED` without `RECOVERY_PENDING`.

`maxCreateAttempts` stays low on purpose: during create, a customer is waiting, and giving up early is safe because compensation (fence-first) follows.

## Decisions requested

1. **D:** accept the "Keep" rows as the configured budget, with the rationale above.
2. **D + A:** agree to raise `maxCancelAttempts` to 20, or keep 5 and document that a Payments outage over ~15 s during compensation needs operator recovery.
3. Record the outcome in the D evidence map (closure decision 5).
