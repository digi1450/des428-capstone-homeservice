# Area B — final defence and dependency remediation handoff

Status: 6 December 2026. The course milestone was closed by merged PR #91.
This follow-up is not production certification and does not change activation
flags, identity data, service permissions, secrets or dependency versions.

## Defence checklist

| Requirement | Evidence |
| --- | --- |
| Repeatable Keycloak realm, audience, roles and credentials | [B authentication handoff](b-authentication-handoff.md), [authenticated Compose](e-authenticated-compose-handoff.md) |
| Trusted issuer/subject to role/domain ID mapping | [Authentication handoff](b-authentication-handoff.md), [local cutover](validation/a-local-cutover-2026-11-12.md) |
| Browser/API/server component credentials, PKCE and opaque persistent session | [Onboarding handoff](keycloak-onboarding-handoff.md), [live acceptance](validation/a-b-live-keycloak-2026-11-10.md) |
| Receiving JWT verification and distinct user/Booking/gateway authority | [Area B dossier](b-dossier-section.md), [live acceptance](validation/a-b-live-keycloak-2026-11-10.md) |
| Ownership and inherited BOLA before/after | [Area B dossier](b-dossier-section.md), [fix 4f869c1](https://github.com/digi1450/des428-capstone-homeservice/commit/4f869c1) |
| Full-stack integration | [A–E acceptance](validation/a-e-final-stack-2026-11-10.md), [current status](current-area-status.md) |

For the oral defence, explain why a valid JWT is not sufficient to authorize
access to an object; why Keycloak sub cannot replace a domain integer ID; why
the Booking principal must remain stable across refresh; and why separate
gateway authority prevents a browser or Booking token from settling payments.
Explain that logout invalidates an application session, not all issued tokens.

From a disposable clean clone with the prerequisites in the root README:
`bash scripts/beat3-auth-rejection.sh`. The expected result is HTTP 401 for
a real gateway token against a Booking-only endpoint and HTTP 404 for an
authorized Booking request for a nonexistent operation. Do not present this
as the inherited BOLA exploit. The latter was demonstrated at a service
boundary, not as a public HTTP exploit.

## Production dependency follow-up

The 5 December audit recorded 1 critical, 7 high and 21 moderate flagged
monolith package entries; the other three lockfiles recorded zero. These
are historical counts, not today's scan or independent vulnerabilities.
The isolated review workflow captures fresh audit JSON for all four lockfiles,
attempts a non-force lockfile-only remediation on the disposable runner, and
tests the candidate monolith with Node 22, serial tests and production build.
It does not push the candidate or automatically merge it. A successful
workflow does not imply a clean audit or full-stack acceptance.

Review the artifact's candidate patch and before/after advisory paths. If
there are useful compatible changes, commit the reviewed lockfile in a
separate code PR. Prioritize Next.js and nested CSS dependencies, then align
OpenTelemetry SDK/exporter versions and test traces; assess Zod and UUID
separately. Do not run npm audit fix --force. Major changes require explicit
migration and compatibility review with A/E, including supported Node
versions and production container build.

Before accepting any actual dependency update:
- Fresh audit of the committed lockfiles; document remaining advisories.
- Serial monolith and service suites, production build, OIDC/JWT and ownership CI.
- Real Keycloak/PKCE, cross-user denial, webhook isolation, stable caller/replay
  and authenticated full-stack acceptance on the exact candidate.
- Browser/API/server-component flow and telemetry checks where affected.
- Review base-image advisories separately; no claim of deployed exploitability.

## Validation boundary

This handoff and workflow were prepared with AI assistance. The local authoring
environment has Node/npm but no Docker and could not resolve GitHub or the npm
registry. No fresh npm audit, candidate install, live Keycloak run or production
remediation has been executed locally in this follow-up. Hosted workflow
results must be checked separately. No production package upgrade is claimed.
