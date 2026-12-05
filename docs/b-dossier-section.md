# Architecture dossier evidence — Area B: Secure

Owner: Nattapat Lertsiritam. This section records security implementation and
validation for the local two-service milestone. Architecture and test attribution
are recorded in [OWNERS](../OWNERS.md) and the dated handoffs.

## Security boundaries

| Decision | Rationale and evidence |
| --- | --- |
| Use Keycloak OIDC authorization code with PKCE and keep sessions on the server | Keycloak authenticates the user. The browser carries an opaque session ID. The application verifies the tokens, keeps the session material server-side, and rotates the application session on refresh. Live acceptance covered token rotation, stale session replay rejection, and application logout. [Onboarding handoff](keycloak-onboarding-handoff.md) |
| Bind a verified issuer and subject to an existing role and domain ID | A user may have one Keycloak identity and a separate application record. The trusted binding preserves ownership of historical bookings, wallets and notifications. Email does not establish ownership. New users can create a customer or provider profile after Keycloak signup. Admin provisioning is separate. [Authentication handoff](b-authentication-handoff.md) · [Authorized local cutover](validation/a-local-cutover-2026-11-12.md) |
| Validate JWTs at each receiving service and check ownership for each resource | The receiver checks the signature, issuer, time claims, audience and authorization for the operation. A valid user token only identifies the caller. The business check still limits inbox, wallet and payment-intent access to the appropriate owner or participant. [Live Keycloak validation](validation/a-b-live-keycloak-2026-11-10.md) |
| Use separate browser, Booking and gateway authority | Booking can send internal provisioning commands. The simulated gateway alone can authenticate its payment callback. A browser session cannot gain those permissions by forwarding role or user headers. [Live Keycloak validation](validation/a-b-live-keycloak-2026-11-10.md) · [Authenticated Compose handoff](e-authenticated-compose-handoff.md) |

## Inherited ownership finding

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

## Verification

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

## Dependency advisory disposition — 5 December 2026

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

## Contribution and defence

B supplied the Keycloak realm, identity and verifier foundations. A integrated
and verified real onboarding, authenticated callers, and the local cutover with
the team. Codex assisted the preparation of this evidence summary. Each
contributor should use the linked records when explaining their own work and
review their attribution in the final team dossier.
