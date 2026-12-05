// Must be the first import: in-memory monolith SQLite.
import { freshBoot, getDb } from "../../bangkok-homeservice/test-helpers/boot.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { call } from "../../bangkok-homeservice/test-helpers/call.js";
import { loginSeededCustomer, loginSeededProvider, futureWeekday } from "../../bangkok-homeservice/test-helpers/auth.js";
import * as bookings from "../../bangkok-homeservice/app/api/bookings/route.js";
import { configureBookingPaymentsRuntime } from "../../bangkok-homeservice/lib/modules/booking/payment-runtime.js";
import { createPaymentsClient, PaymentOutcomeUnknownError } from "../../bangkok-homeservice/lib/modules/payments/client.js";
import { createDatabase } from "../../services/payments-wallet/src/database.js";
import { migrate } from "../../services/payments-wallet/src/migrations.js";
import { createPaymentsRuntime } from "../../services/payments-wallet/src/runtime.js";
import { HttpError } from "../../services/payments-wallet/src/errors.js";

// Area C × D: a REAL Payments outage during the FIRST gateway booking (create-intent), the one
// fault path D's evidence map lists as not yet demonstrated. Real pieces: A's public booking route,
// A's composed Booking runtime + C saga/recovery scheduler, A's HTTP Payments client, A's Payments
// router + C participant on PostgreSQL. The outage is the Payments HTTP listener being CLOSED
// (connection refused) and later re-opened on the same port; the PostgreSQL data survives.
// Auth is an explicit fixture verifier (B's Keycloak path is covered by the authenticated-stack
// suites). Opt-in, DISPOSABLE PostgreSQL only: TEST_DATABASE_URL.
const url = process.env.TEST_DATABASE_URL;

async function eventually(check, label, ms = 15000) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("real Payments outage during initial gateway booking (create-intent)", { skip: !url }, async (t) => {
  freshBoot();
  const sqlite = getDb();
  const db = createDatabase(url);
  await migrate(db);
  const caller = `outage|${randomUUID()}`;
  const customer = await loginSeededCustomer("nong@example.com");
  const provider = await loginSeededProvider("sparkle@example.com");
  const payments = createPaymentsRuntime({ database: db,
    authenticateService: async (req) => { if (req.get("authorization") !== "Bearer service-fixture") throw new HttpError(401, "service required"); return { service: "booking", callerId: caller }; },
    authenticate: async (req) => {
      const token = req.get("authorization");
      if (token === "Bearer customer-fixture") return { role: "customer", domainId: customer.id };
      if (token === "Bearer provider-fixture") return { role: "provider", domainId: provider.id };
      throw new HttpError(401, "user required");
    },
  });
  let server = null;
  let port = 0;
  const up = async () => { server = payments.app.listen(port, "127.0.0.1"); await once(server, "listening"); port = server.address().port; };
  const down = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); server = null; };
  await up();

  const client = createPaymentsClient({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 1000 });
  const createKeys = [];
  let loseCreateReply = false;
  const observed = { ...client, createIntent: async (input, credentials) => {
    createKeys.push(credentials.commandId);
    const result = await client.createIntent(input, credentials);
    if (loseCreateReply) { loseCreateReply = false; throw new PaymentOutcomeUnknownError("create", credentials.commandId, "timeout"); }
    return result;
  } };
  let composition = null;
  const compose = (sagaOptions) => {
    composition = configureBookingPaymentsRuntime({ paymentsClient: observed,
      serviceCredentials: async () => ({ token: "service-fixture" }),
      userCredentials: async (auth) => ({ token: auth.role === "provider" ? "provider-fixture" : "customer-fixture" }),
      sagaOptions: { baseBackoffMs: 50, maxBackoffMs: 200, leaseMs: 2000, retryAfterSeconds: 1, ...sagaOptions },
      recoveryIntervalMs: 50 });
    return composition;
  };
  const orders = [];
  t.after(async () => {
    if (composition) await composition.stop();
    if (server) await down();
    try {
      await db.query("DELETE FROM payment_commands WHERE caller_id=$1", [caller]);
      await db.query("DELETE FROM payment_provisioning WHERE caller_id=$1", [caller]);
      if (orders.length) await db.query("DELETE FROM payment_intents WHERE order_id = ANY($1::int[])", [orders]);
    } finally { await db.close(); }
  });

  const addressId = sqlite.prepare("SELECT id FROM addresses WHERE customer_id=? LIMIT 1").get(customer.id).id;
  const input = (weekday) => ({ provider_id: provider.id, address_id: addressId, service_date: futureWeekday(weekday), starting_time: "10:00",
    items: [{ service_id: 2, quantity: 1 }], payment_method: "gateway" });
  const place = (body, key) => call(bookings.POST, { token: customer.token, headers: { "Idempotency-Key": key }, body });
  const saga = (orderId) => sqlite.prepare("SELECT * FROM booking_sagas WHERE order_id=?").get(orderId);
  const holds = (orderId) => sqlite.prepare("SELECT count(*) AS n FROM slot_holds WHERE order_id=?").get(orderId).n;
  const intents = async (orderId) => (await db.query("SELECT id, status FROM payment_intents WHERE order_id=$1", [orderId])).rows;
  const ordersFor = (key) => sqlite.prepare("SELECT count(*) AS n FROM booking_sagas WHERE request_key=?").get(key).n;

  await t.test("1. outage shorter than the create budget: booking pending + holds kept, then exactly one intent after restore", async () => {
    compose({ maxCreateAttempts: 50 });
    const firstCreateAttempt = createKeys.length;
    const body = input(8), key = `outage-short:${randomUUID()}`;
    await down();
    const first = await place(body, key);
    assert.deepEqual([first.status, first.body.code], [503, "BOOKING_PENDING"], "a safe pending answer, not a failure");
    const orderId = first.body.order_id;
    orders.push(orderId);
    assert.equal(saga(orderId).state, "INTENT_CREATE_PENDING");
    assert.ok(holds(orderId) > 0, "slot holds kept while the outcome is unknown");
    const createId = saga(orderId).create_command_id;
    const again = await place(body, key);
    assert.deepEqual([again.status, again.body.order_id, ordersFor(key)], [503, orderId, 1], "a client retry resumes the same booking");
    composition.startRecovery();
    await new Promise((r) => setTimeout(r, 300)); // recovery rounds run against the closed port
    assert.equal(saga(orderId).state, "INTENT_CREATE_PENDING");
    assert.ok(saga(orderId).attempts >= 2, "recovery kept retrying during the outage");
    assert.deepEqual(await intents(orderId), []);
    await up();
    await eventually(() => saga(orderId).state === "COMPLETED", "saga completes after restore");
    assert.equal((await intents(orderId)).length, 1, "exactly one intent");
    assert.equal(saga(orderId).create_command_id, createId, "same create command throughout");
    const attemptedKeys = createKeys.slice(firstCreateAttempt);
    assert.ok(attemptedKeys.length >= 2, "initial attempt and recovery both reached the client");
    assert.deepEqual([...new Set(attemptedKeys)], [createId], "every attempt used the original command ID");
    const done = await place(body, key);
    assert.deepEqual([done.status, done.body.order.id, ordersFor(key)], [201, orderId, 1], "the original 201 for the same booking");
    await eventually(async () => (await db.query("SELECT state FROM payment_provisioning WHERE order_id=$1", [orderId])).rows[0]?.state === "activated", "activation");
    await composition.stop(); composition = null;
  });

  await t.test("2. Payments commits the intent but the reply is lost: recovery reuses the key, still one intent", async () => {
    compose({ maxCreateAttempts: 50 });
    const firstCreateAttempt = createKeys.length;
    const body = input(11), key = `outage-lost:${randomUUID()}`;
    loseCreateReply = true;
    const first = await place(body, key);
    assert.equal(first.status, 503);
    const orderId = first.body.order_id;
    orders.push(orderId);
    assert.equal((await intents(orderId)).length, 1, "Payments already committed it");
    assert.equal(saga(orderId).state, "INTENT_CREATE_PENDING", "Booking does not guess");
    composition.startRecovery();
    await eventually(() => saga(orderId).state === "COMPLETED", "saga completes");
    assert.equal((await intents(orderId)).length, 1, "the replay did not create a second intent");
    const createId = saga(orderId).create_command_id;
    const attemptedKeys = createKeys.slice(firstCreateAttempt);
    assert.ok(attemptedKeys.length >= 2, "recovery resent the committed create");
    assert.deepEqual([...new Set(attemptedKeys)], [createId], "the resend used the original command ID");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM payment_commands WHERE caller_id=$1 AND command_id=$2", [caller, createId])).rows[0].n, 1);
    await composition.stop(); composition = null;
  });

  await t.test("3. outage longer than the create budget: compensation waits, then fences; no intent, holds released once confirmed", async () => {
    const { saga: configuredSaga } = compose({ maxCreateAttempts: 2 });
    assert.equal(configuredSaga.maxCancelAttempts, 20);
    const body = input(14), key = `outage-long:${randomUUID()}`;
    await down();
    const first = await place(body, key);
    const orderId = first.body.order_id;
    orders.push(orderId);
    composition.startRecovery();
    await eventually(() => saga(orderId).state === "COMPENSATION_PENDING", "create budget exhausted -> compensation");
    await eventually(() => {
      const current = saga(orderId);
      assert.equal(current.state, "COMPENSATION_PENDING", "compensation must stay active beyond the old five-attempt limit");
      return current.attempts >= 5;
    }, "at least five unsuccessful compensation attempts before Payments returns");
    assert.ok(holds(orderId) > 0, "holds are NOT released before Payments confirms the fence");
    await up();
    await eventually(() => saga(orderId).state === "CANCELLED", "compensation confirmed after restore");
    assert.equal(holds(orderId), 0);
    assert.deepEqual(await intents(orderId), [], "no intent was ever created");
    const fence = (await db.query("SELECT state FROM payment_provisioning WHERE caller_id=$1 AND create_command_id=$2", [caller, saga(orderId).create_command_id])).rows[0];
    assert.equal(fence.state, "fenced", "absent-create fence recorded");
    // A late create for the same command (e.g. a delayed retry) can never commit now.
    await assert.rejects(client.createIntent({ order_id: orderId, customer_id: customer.id, provider_id: provider.id, amount_cents: 10700, currency: "THB", saga_id: saga(orderId).saga_id },
      { token: "service-fixture", commandId: saga(orderId).create_command_id }));
    assert.deepEqual(await intents(orderId), []);
    const after = await place(body, key);
    assert.deepEqual([after.status, after.body.code], [409, "BOOKING_SETUP_FAILED"]);
    await composition.stop(); composition = null;
  });
});
