# Architecture dossier evidence — Area A: Extract and route

Owner: Thumathorn Rungratana. This section indexes the extraction decisions, implementation and validation for the final team dossier. It separates application boundaries from infrastructure and ties the observations to specific runs.

## Before and after

Before extraction, Next.js owned the web routes and ran the application modules against a single SQLite database. Notifications, payment intents, transactions, provider wallets and webhook receipts shared that deployment with orders and slot holds.

```mermaid
flowchart LR
  Users[Customer, provider and admin] -->|HTTPS| Edge[nginx]
  Edge --> Web[Next.js web and retained domain modules]
  Web --> BookDB[(SQLite: booking, bidding, catalog, profiles)]
  Web -->|Authenticated HTTP| Pay[Payments & Wallet]
  Web -->|Authenticated HTTP| Notes[Notifications]
  Pay --> PayDB[(Payments PostgreSQL)]
  Notes --> NotesDB[(Notifications PostgreSQL)]
  Web -->|Booking events via outbox relay| Bus[RabbitMQ]
  Pay -->|Payment events via outbox relay| Bus
  Bus -->|Payment result| Web
  Bus -->|Notification events| Notes
  Web -->|OIDC| IdP[Keycloak]
```

The business extraction count is two. The application still owns Booking, Bidding, Catalog, Provider Profile, Reviews and app identity/profile integration. Keycloak owns login and token issuance. Workers and observability components support the business deployments. [Current area status](current-area-status.md) and [authenticated deployment handoff](e-authenticated-compose-handoff.md) describe the operating modes.

## Boundary and ownership record

| Boundary | What crosses | Ownership and trade-off |
| --- | --- | --- |
| Web → Notifications | Owner-scoped inbox reads and mark-read commands over authenticated HTTP | Notifications owns recipient mapping, inbox rows and read state. A broker consumer records durable inbox effects. The booking transaction can finish before the notification appears. |
| Web → Payments & Wallet | Payment intent and activation commands, financial finalization, authorized payment simulation, wallet and transaction reads | Payments owns intents, ledger entries, wallet balances and webhook receipts. Booking owns order state and slot holds. Network failures require a pending state, stable command identity and recovery. |
| Booking / Payments → RabbitMQ → consumers | Durable booking and payment events, event IDs and trace context | Owners write their own outbox alongside business state. The receiving owner applies the effect and records deduplication. Delivery can happen after the originating request returns. |
| Browser → nginx → Next.js | Existing web paths, UI and authenticated browser sessions | The UI keeps its original route surface. Next.js uses the appropriate service client for both route handlers and server-rendered pages. |

The original [seam analysis](../bangkok-homeservice/README.md#seam-analysis--what-extracts-first-and-why) identifies asynchronous Notifications and the Payments webhook as early extraction candidates. The current two-service scope preserves Booking and Bidding's shared transaction for bid acceptance and slot reservation. Catalog and Provider reads are used during reservation. Reviews still checks booking ownership and completion and feeds rating updates; the team's earlier read-side prototypes used synthetic data. Moving Catalog and Provider writes into separate deployments would require freshness rules for price and schedule. Search optimization can start within the Catalog boundary.

## Evidence to cite

| Claim | Recorded observation | Source |
| --- | --- | --- |
| Notifications and Payments serve authenticated traffic through separate data owners | Authenticated runs exercised protected inbox and wallet reads, payment settlement, booking updates and notifications | [Authenticated 16-container acceptance](validation/a-e-final-stack-2026-11-10.md) |
| Existing data can move without an application overwriting its retired source | Backups restored and fingerprints matched. Both owner imports and the signed checkpoint passed. Nine Keycloak logins and migrated inbox, wallet, history and booking reads were checked. | [Authorized local cutover](validation/a-local-cutover-2026-11-12.md) |
| The application handles an unconfirmed Payments result | During a disposable-stack Payments outage, cancellation stayed pending and retained holds. After recovery, the same command completed and holds were released. | [Recovery run](validation/e-task5-fault-recovery-2026-11-10.md) |
| Effects remain consistent across the new boundary | The authenticated stack recorded exactly one charge and one payout on completion, and exactly one charge and refund on cancellation. | [Owning-store ledger checks](validation/a-e-final-stack-2026-11-10.md#observed-checks) |
| The happy path can be demonstrated on synthetic data | Follow [Beat 1](../README.md#beat-1--happy-path) for the current command and expected output. | [Area A acceptance run](validation/a-beat1-browser-2026-12-05.md) |

See [OWNERS.md](../OWNERS.md) and [implementation history](project-status.md#merged-a-work) for attribution and PRs. The dated local cutover used the legacy data set; the Beat 1 and browser exercise is separate and uses synthetic data and a simulated gateway. Add the owner's own reasoning and the team's AI-use disclosure in the final dossier.
