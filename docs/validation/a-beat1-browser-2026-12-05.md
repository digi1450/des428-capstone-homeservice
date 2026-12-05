# Area A — Beat 1 and browser acceptance

5 December 2026, Asia/Bangkok. Source base: `6b80a46` with the Beat 1 and booking form changes in this branch. Fresh synthetic data only. The earlier [authorized local cutover](a-local-cutover-2026-11-12.md) is separate evidence.

## How to repeat

```sh
bash scripts/beat1-happy-path.sh
```

The shell command runs against a new Node/Express, Next.js, Keycloak, RabbitMQ and PostgreSQL Compose project. All service calls are on the Docker project network through the repository's normal TLS ingress. The script creates fixture accounts and one gateway booking. It checks that the intent is activated, submits an authenticated simulated webhook, follows the event to the paid Booking state, completes with the customer's OTP, verifies the booking's notification, reads wallet/history and counts effects in Payments PostgreSQL. The expected ledger result is one charge and one payout. The demo's Compose resources are cleaned up on exit.

## First-run finding

One initial request returned HTTP 503 at booking creation while the stack was starting its business flow. The existing HTTP harness assumed the first attempt had to return 201. The Beat 1 driver now waits only on the explicit `BOOKING_PENDING` result, retries with the same request key, checks that the booking ID is preserved and fails if recovery exceeds the bounded retry window.

The original web form omitted `Idempotency-Key` and treated a saved-but-pending booking as a generic error. The form now retains a key for the same input, shows the saved order with a status message and provides a link to inspect it. Any terminal `BOOKING_SETUP_FAILED` response allows a fresh attempt with a new key.

## Browser route to verify

- Customer: Keycloak login → service detail → booking form → slot → simulated online payment → booking detail.
- Provider in a separate session: Keycloak login → incoming bookings → Confirm → Start → OTP → Complete → Wallet.
- Customer: compare the transaction-history endpoint and open Notifications. Check the notification for that booking, then mark it read.
- Compare the UI status with the order and ledger state. A screenshot is visual evidence for the tested layout and role, while the ledger and event checks establish persisted effects.

## Observed results

The final serial Beat 1 run completed successfully against a new authenticated
16-container Compose project. Its synthetic booking #8001 reached paid and
completed, the customer history contained the charge, the provider wallet
contained the payout and the customer received the rating-request notification.
The Payments PostgreSQL ledger contained one `charge` and one `payout_credit`
for that booking. The wrapper printed `PASS Beat 1` after cleanup.

A separate fresh stack used the same built application images for Chromium
149.0.7827.0 at 1280 × 900. Customer and provider signed in in separate contexts
through the Keycloak form. The browser submitted the booking form, clicked Pay now
(simulate), and observed paid status in Booking. It confirmed, started and completed
the provider's job with the customer OTP, verified accounting ready, read one charge
through the customer history API, and saw one payout of ฿545.70 for the ฿642.00 charge
in the Wallet page. The Notifications page showed the booking events. Mark read
succeeded and the rating request rendered as read. The harness observed zero
uncaught page errors. Wallet and Notifications screenshots were inspected for
the tested desktop viewport.

A separate browser scenario submitted a real synthetic booking, dropped the first
response in the browser harness, then allowed the retry to reach the server.
Both submissions carried the same key and resolved to the same order. The harness
presented a fixture `BOOKING_PENDING` response for that saved order to check the UI
status and detail link. This browser scenario exercises the retry and presentation
behavior. The injected pending response is not an observed real Payments outage.

Two earlier disposable boots were interrupted by RabbitMQ startup failures,
and one earlier browser harness lost the completion response body during the
automatic page reload. The final runs executed serially and checked the
persisted completion state after navigation. This record covers desktop Chrome,
the simulated gateway, and the stated customer/provider flow. The clean-clone
offline package and other demo beats are separate team deliverables.
