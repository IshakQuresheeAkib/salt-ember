import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DEFAULT_STORE_SETTINGS, isStoreOpenNow } from "../shared/menu.ts";
import {
  computeDeliveryFee,
  isValidOrderCode,
  validateCreateOrderInput,
} from "../shared/orders.ts";

const ORIGIN = "http://localhost:3000";
const OPEN_TIME = new Date("2026-12-12T06:00:00Z"); // Sat 12:00 Asia/Dhaka
const CLOSED_FRI_TIME = new Date("2026-12-11T07:59:00Z"); // Fri 13:59 Asia/Dhaka

function makeMemoryOrderStore(seed = {}) {
  const settings = { ...DEFAULT_STORE_SETTINGS, ...(seed.settings ?? {}) };
  const catalog = new Map(
    (seed.items ?? [
      {
        id: "starter-1",
        name: "Beef Nachos",
        basePriceBdt: 380,
        isAvailable: true,
        categoryActive: true,
        variants: [],
      },
      {
        id: "pizza-1",
        name: "BBQ Chicken Pizza",
        basePriceBdt: 850,
        isAvailable: true,
        categoryActive: true,
        variants: [
          { id: "var-10", label: '10"', priceBdt: 850, isAvailable: true },
          { id: "var-12", label: '12"', priceBdt: 1000, isAvailable: true },
        ],
      },
      {
        id: "sold-out-1",
        name: "Sold Out Steak",
        basePriceBdt: 1500,
        isAvailable: false,
        categoryActive: true,
        variants: [],
      },
    ]).map((item) => [item.id, item]),
  );

  const customers = new Map();
  const orders = new Map(); // orderCode -> internal order record
  let eventSeq = 1;
  let seq = 1;

  function toPublic(o) {
    return {
      orderCode: o.orderCode,
      customerName: o.customerName,
      customerPhoneDisplay: o.customerPhoneDisplay,
      isSylhetCityCorp: o.isSylhetCityCorp,
      sccWardNumber: o.sccWardNumber,
      deliveryAddress: o.deliveryAddress,
      deliveryNotes: o.deliveryNotes,
      status: o.status,
      cancelReason: o.cancelReason,
      subtotalBdt: o.subtotalBdt,
      deliveryFeeBdt: o.deliveryFeeBdt,
      totalBdt: o.totalBdt,
      deliveryFeePendingCall: o.deliveryFeePendingCall,
      paymentMethod: "cod",
      paidAt: o.paidAt ? o.paidAt.toISOString() : null,
      pendingExpiresAt: o.pendingExpiresAt.toISOString(),
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
      items: o.items,
      events: o.events,
    };
  }

  return {
    settings,
    orders,
    async getSettings() {
      return settings;
    },
    async createOrderTransaction(input, meta, now, generateCode) {
      let customer = customers.get(input.customerPhoneE164);
      if (!customer) {
        customer = { id: `cust-${seq++}`, phoneE164: input.customerPhoneE164 };
        customers.set(input.customerPhoneE164, customer);
      }

      for (const existing of orders.values()) {
        if (
          existing.customerId === customer.id &&
          existing.idempotencyKey === input.idempotencyKey
        ) {
          if (existing.requestHash === meta.requestHash) {
            return { kind: "deduplicated", order: toPublic(existing), orderId: existing.id };
          }
          return { kind: "idempotency_conflict" };
        }
      }

      const openState = isStoreOpenNow(settings, now);
      if (!openState.isOpen) {
        return { kind: "store_closed", message: openState.message };
      }

      // Lazy-expire pending orders past 45m
      for (const existing of orders.values()) {
        if (
          existing.customerId === customer.id &&
          existing.status === "pending" &&
          existing.pendingExpiresAt.getTime() <= now.getTime()
        ) {
          existing.status = "cancelled";
          existing.cancelReason = "Expired (unconfirmed)";
          existing.updatedAt = now;
          existing.events.push({
            id: eventSeq++,
            actorType: "system",
            fromStatus: "pending",
            toStatus: "cancelled",
            note: "Expired (unconfirmed)",
            createdAt: now.toISOString(),
          });
        }
      }

      const pendingCount = [...orders.values()].filter(
        (o) => o.customerId === customer.id && o.status === "pending",
      ).length;
      if (pendingCount >= 3) {
        return { kind: "too_many_pending" };
      }

      const pricedItems = [];
      const drifted = [];
      for (const line of input.items) {
        const dbItem = catalog.get(line.menuItemId);
        if (!dbItem || !dbItem.isAvailable || !dbItem.categoryActive) {
          return { kind: "item_unavailable", itemId: line.menuItemId };
        }

        let unitPriceBdt = dbItem.basePriceBdt;
        let variantLabel = null;
        if (dbItem.variants.length > 0) {
          const variant = dbItem.variants.find((v) => v.id === line.variantId);
          if (!variant || !variant.isAvailable) {
            return { kind: "item_unavailable", itemId: line.menuItemId };
          }
          unitPriceBdt = variant.priceBdt;
          variantLabel = variant.label;
        } else if (line.variantId !== null) {
          return { kind: "item_unavailable", itemId: line.menuItemId };
        }

        if (
          line.expectedUnitPriceBdt !== null &&
          line.expectedUnitPriceBdt !== unitPriceBdt
        ) {
          drifted.push({
            menuItemId: dbItem.id,
            variantId: line.variantId,
            name: dbItem.name,
            variantLabel,
            expectedUnitPriceBdt: line.expectedUnitPriceBdt,
            actualUnitPriceBdt: unitPriceBdt,
          });
        }

        pricedItems.push({
          id: `oi-${seq++}`,
          menuItemId: dbItem.id,
          dishNameSnapshot: dbItem.name,
          variantLabelSnapshot: variantLabel,
          unitPriceBdt,
          quantity: line.quantity,
          lineTotalBdt: unitPriceBdt * line.quantity,
        });
      }

      const subtotalBdt = pricedItems.reduce((sum, i) => sum + i.lineTotalBdt, 0);
      const { deliveryFeeBdt, deliveryFeePendingCall } = computeDeliveryFee(
        subtotalBdt,
        input.isSylhetCityCorp,
        settings,
      );
      if (
        drifted.length > 0 ||
        (input.expectedSubtotalBdt !== null && input.expectedSubtotalBdt !== subtotalBdt) ||
        (input.expectedDeliveryFeeBdt !== null &&
          input.expectedDeliveryFeeBdt !== deliveryFeeBdt)
      ) {
        return {
          kind: "price_changed",
          expectedSubtotalBdt: input.expectedSubtotalBdt,
          actualSubtotalBdt: subtotalBdt,
          actualDeliveryFeeBdt: deliveryFeeBdt,
          actualTotalBdt: subtotalBdt + deliveryFeeBdt,
          items: drifted,
        };
      }

      if (subtotalBdt < settings.minOrderBdt) {
        return { kind: "min_order_not_met", minOrderBdt: settings.minOrderBdt };
      }

      const orderCode = generateCode();
      const record = {
        id: `ord-${seq++}`,
        orderCode,
        customerId: customer.id,
        idempotencyKey: input.idempotencyKey,
        requestHash: meta.requestHash,
        customerName: input.customerName,
        customerPhoneE164: input.customerPhoneE164,
        customerPhoneDisplay: input.customerPhoneDisplay,
        isSylhetCityCorp: input.isSylhetCityCorp,
        sccWardNumber: input.sccWardNumber,
        deliveryAddress: input.deliveryAddress,
        deliveryNotes: input.deliveryNotes,
        status: "pending",
        cancelReason: null,
        subtotalBdt,
        deliveryFeeBdt,
        totalBdt: subtotalBdt + deliveryFeeBdt,
        deliveryFeePendingCall,
        paidAt: null,
        pendingExpiresAt: new Date(now.getTime() + 45 * 60 * 1000),
        alertedAt: null,
        alertError: null,
        createdAt: now,
        updatedAt: now,
        items: pricedItems,
        events: [
          {
            id: eventSeq++,
            actorType: "customer",
            fromStatus: null,
            toStatus: "pending",
            note: null,
            createdAt: now.toISOString(),
          },
        ],
      };
      orders.set(orderCode, record);
      return { kind: "created", order: toPublic(record), orderId: record.id };
    },
    async recordAlertOutcome(orderId, outcome, at) {
      for (const o of orders.values()) {
        if (o.id === orderId) {
          if (outcome.ok) {
            o.alertedAt = at;
            o.alertError = null;
          } else {
            o.alertError = outcome.error;
          }
        }
      }
    },
    async findPublicOrder(orderCode, phoneE164, now) {
      const o = orders.get(orderCode);
      if (!o || o.customerPhoneE164 !== phoneE164) return null;
      if (o.status === "pending" && o.pendingExpiresAt.getTime() <= now.getTime()) {
        o.status = "cancelled";
        o.cancelReason = "Expired (unconfirmed)";
        o.updatedAt = now;
        o.events.push({
          id: eventSeq++,
          actorType: "system",
          fromStatus: "pending",
          toStatus: "cancelled",
          note: "Expired (unconfirmed)",
          createdAt: now.toISOString(),
        });
      }
      return toPublic(o);
    },
    async cancelOrderByCustomer(orderCode, phoneE164, reason, now) {
      const o = orders.get(orderCode);
      if (!o || o.customerPhoneE164 !== phoneE164) return { kind: "not_found" };
      if (o.status !== "pending") return { kind: "cannot_cancel", status: o.status };
      o.status = "cancelled";
      o.cancelReason = reason || "Cancelled by customer";
      o.updatedAt = now;
      o.events.push({
        id: eventSeq++,
        actorType: "customer",
        fromStatus: "pending",
        toStatus: "cancelled",
        note: o.cancelReason,
        createdAt: now.toISOString(),
      });
      return { kind: "cancelled", order: toPublic(o) };
    },
  };
}

async function startServer(options) {
  const { createApp } = await import("../backend/dist/server.js");
  const app = createApp(options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("shared/orders validates SCC Ward 1-42, Outside-SCC, Bengali phone digits, and delivery fees", () => {
  const scc = validateCreateOrderInput({
    idempotencyKey: "11111111-1111-4111-8111-111111111111",
    customerName: "Rahim Uddin",
    customerPhone: "০১৭১২-৩৪৫৬৭৮",
    isSylhetCityCorp: true,
    sccWardNumber: 12,
    deliveryAddress: "House 14, Zindabazar, Sylhet",
    items: [{ menuItemId: "starter-1", quantity: 2, expectedUnitPriceBdt: 380 }],
    expectedSubtotalBdt: 760,
  });
  assert.equal(scc.ok, true);
  assert.equal(scc.data.customerPhoneE164, "+8801712345678");
  assert.equal(scc.data.sccWardNumber, 12);

  const outside = validateCreateOrderInput({
    idempotencyKey: "22222222-2222-4222-8222-222222222222",
    customerName: "Karim Mia",
    customerPhone: "01812345678",
    isSylhetCityCorp: false,
    sccWardNumber: null,
    deliveryAddress: "Tilagor Road, Outside SCC",
    items: [{ menuItemId: "starter-1", quantity: 1 }],
  });
  assert.equal(outside.ok, true);
  assert.equal(outside.data.sccWardNumber, null);

  assert.equal(
    validateCreateOrderInput({
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      customerName: "Bad Ward",
      customerPhone: "01712345678",
      isSylhetCityCorp: false,
      sccWardNumber: 5,
      deliveryAddress: "Some street 123",
      items: [{ menuItemId: "starter-1", quantity: 1 }],
    }).ok,
    false,
  );

  assert.deepEqual(computeDeliveryFee(500, true, DEFAULT_STORE_SETTINGS), {
    deliveryFeeBdt: 60,
    deliveryFeePendingCall: false,
  });
  assert.deepEqual(
    computeDeliveryFee(1500, true, { sccDeliveryFeeBdt: 60, freeDeliveryMinBdt: 1200 }),
    { deliveryFeeBdt: 0, deliveryFeePendingCall: false },
  );
  assert.deepEqual(computeDeliveryFee(500, false, DEFAULT_STORE_SETTINGS), {
    deliveryFeeBdt: 0,
    deliveryFeePendingCall: true,
  });
});

test("POST /api/orders enforces pricing, hours, Turnstile, idempotency, outside-SCC, Telegram/Meta side effects, lookup & cancel", async () => {
  let clock = OPEN_TIME;
  const store = makeMemoryOrderStore();
  const telegramCalls = [];
  const metaCalls = [];
  const sideEffects = [];
  let turnstileAllow = true;
  let telegramShouldFail = false;

  const srv = await startServer({
    orderStore: store,
    allowedOrigins: [ORIGIN],
    now: () => clock,
    verifyTurnstile: async () => turnstileAllow,
    sendTelegramAlert: async (order) => {
      telegramCalls.push(order.orderCode);
      return telegramShouldFail
        ? { ok: false, error: "telegram timeout" }
        : { ok: true };
    },
    sendMetaOrderPlaced: async (order) => {
      metaCalls.push(order.orderCode);
    },
    onSideEffectsPromise: (p) => sideEffects.push(p),
  });

  const postOrder = (body, ip = "198.51.100.1") =>
    fetch(`${srv.baseUrl}/api/orders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": ip,
        "user-agent": "TestMobile/1.0",
      },
      body: JSON.stringify(body),
    });

  try {
    // 1. Turnstile rejected -> 403
    turnstileAllow = false;
    const blocked = await postOrder({
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      customerName: "Rahim",
      customerPhone: "01711111111",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "Zindabazar, Sylhet",
      items: [{ menuItemId: "starter-1", quantity: 1 }],
    }, "198.51.100.10");
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error, "TURNSTILE_FAILED");
    turnstileAllow = true;

    // 2. Store closed (Fri 13:59 Asia/Dhaka) -> 409 STORE_CLOSED
    clock = CLOSED_FRI_TIME;
    const closedRes = await postOrder({
      idempotencyKey: "11111111-1111-4111-8111-111111111112",
      customerName: "Rahim",
      customerPhone: "01711111112",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "Zindabazar, Sylhet",
      items: [{ menuItemId: "starter-1", quantity: 1 }],
    }, "198.51.100.11");
    assert.equal(closedRes.status, 409);
    assert.equal((await closedRes.json()).error, "STORE_CLOSED");
    clock = OPEN_TIME;

    // 3. Stale/tampered expected price -> 409 PRICE_CHANGED
    const priceChanged = await postOrder({
      idempotencyKey: "11111111-1111-4111-8111-111111111113",
      customerName: "Rahim",
      customerPhone: "01711111113",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "Zindabazar, Sylhet",
      items: [{ menuItemId: "starter-1", quantity: 2, expectedUnitPriceBdt: 100 }],
      expectedSubtotalBdt: 200,
    }, "198.51.100.12");
    assert.equal(priceChanged.status, 409);
    const priceBody = await priceChanged.json();
    assert.equal(priceBody.error, "PRICE_CHANGED");
    assert.equal(priceBody.actualSubtotalBdt, 760);

    // 4. Sold-out item -> 409 ITEM_UNAVAILABLE
    const soldOut = await postOrder({
      idempotencyKey: "11111111-1111-4111-8111-111111111114",
      customerName: "Rahim",
      customerPhone: "01711111114",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "Zindabazar, Sylhet",
      items: [{ menuItemId: "sold-out-1", quantity: 1 }],
    }, "198.51.100.13");
    assert.equal(soldOut.status, 409);
    assert.equal((await soldOut.json()).error, "ITEM_UNAVAILABLE");

    // 5. Valid SCC Ward 12 order with variant item -> 201 + Telegram + Meta
    const validPayload = {
      idempotencyKey: "11111111-1111-4111-8111-111111111115",
      customerName: "Rahim Uddin",
      customerPhone: "01712345678",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "House 14, Zindabazar, Sylhet",
      deliveryNotes: "Call at gate",
      items: [
        { menuItemId: "pizza-1", variantId: "var-12", quantity: 1, expectedUnitPriceBdt: 1000 },
        { menuItemId: "starter-1", quantity: 2, expectedUnitPriceBdt: 380 },
      ],
      expectedSubtotalBdt: 1760,
    };
    const createdRes = await postOrder(validPayload, "198.51.100.14");
    assert.equal(createdRes.status, 201);
    const createdBody = await createdRes.json();
    assert.equal(isValidOrderCode(createdBody.order.orderCode), true);
    assert.equal(createdBody.order.subtotalBdt, 1760);
    assert.equal(createdBody.order.deliveryFeeBdt, 60);
    assert.equal(createdBody.order.totalBdt, 1820);
    assert.equal(createdBody.order.deliveryFeePendingCall, false);
    await Promise.all(sideEffects);
    assert.deepEqual(telegramCalls, [createdBody.order.orderCode]);
    assert.deepEqual(metaCalls, [createdBody.order.orderCode]);
    assert.ok(store.orders.get(createdBody.order.orderCode).alertedAt instanceof Date);

    // 6. Idempotent identical retry -> 200 existing order, NO duplicate Telegram/Meta
    const retryRes = await postOrder(validPayload, "198.51.100.15");
    assert.equal(retryRes.status, 200);
    assert.equal((await retryRes.json()).order.orderCode, createdBody.order.orderCode);
    assert.equal(telegramCalls.length, 1);
    assert.equal(metaCalls.length, 1);

    // 7. Mutated cart with same idempotencyKey -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await postOrder(
      { ...validPayload, items: [{ menuItemId: "starter-1", quantity: 1, expectedUnitPriceBdt: 380 }], expectedSubtotalBdt: 380 },
      "198.51.100.16",
    );
    assert.equal(conflictRes.status, 409);
    assert.equal((await conflictRes.json()).error, "IDEMPOTENCY_CONFLICT");

    // 8. Outside-SCC order + Telegram failure still commits 201 and saves alertError
    telegramShouldFail = true;
    const outsideRes = await postOrder({
      idempotencyKey: "11111111-1111-4111-8111-111111111116",
      customerName: "Karim",
      customerPhone: "01812345678",
      isSylhetCityCorp: false,
      sccWardNumber: null,
      deliveryAddress: "Tilagor Road, Sylhet",
      items: [{ menuItemId: "starter-1", quantity: 1, expectedUnitPriceBdt: 380 }],
      expectedSubtotalBdt: 380,
    }, "198.51.100.17");
    assert.equal(outsideRes.status, 201);
    const outsideOrder = (await outsideRes.json()).order;
    assert.equal(outsideOrder.sccWardNumber, null);
    assert.equal(outsideOrder.deliveryFeeBdt, 0);
    assert.equal(outsideOrder.deliveryFeePendingCall, true);
    await Promise.all(sideEffects);
    assert.equal(store.orders.get(outsideOrder.orderCode).alertError, "telegram timeout");
    telegramShouldFail = false;

    // 9. GET /api/orders/:code?phone=... verifies phone match
    const wrongPhoneLookup = await fetch(
      `${srv.baseUrl}/api/orders/${createdBody.order.orderCode}?phone=01999999999`,
    );
    assert.equal(wrongPhoneLookup.status, 404);

    const okLookup = await fetch(
      `${srv.baseUrl}/api/orders/${createdBody.order.orderCode}?phone=${encodeURIComponent("০১৭১২-৩৪৫৬৭৮")}`,
    );
    assert.equal(okLookup.status, 200);
    assert.equal((await okLookup.json()).order.orderCode, createdBody.order.orderCode);

    // 10. Customer cancel works while pending, blocked once accepted
    const cancelRes = await fetch(
      `${srv.baseUrl}/api/orders/${createdBody.order.orderCode}/cancel`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ phone: "01712345678", reason: "Changed mind" }),
      },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).order.status, "cancelled");

    // Accepted order cannot be cancelled by customer
    store.orders.get(outsideOrder.orderCode).status = "accepted";
    const blockedCancel = await fetch(
      `${srv.baseUrl}/api/orders/${outsideOrder.orderCode}/cancel`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ phone: "01812345678" }),
      },
    );
    assert.equal(blockedCancel.status, 409);
    assert.equal((await blockedCancel.json()).error, "CANNOT_CANCEL");
  } finally {
    await srv.close();
  }
});

test("POST /api/orders enforces 3-pending limit with 45m lazy expiry and Telegram alert retries twice", async () => {
  const { sendTelegramOrderAlert } = await import("../backend/src/services/notifications.ts");
  let attempts = 0;
  const retryResult = await sendTelegramOrderAlert(
    {
      orderCode: "SE-ABC123",
      customerName: "Rahim",
      customerPhoneDisplay: "01712345678",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "Zindabazar",
      deliveryNotes: null,
      subtotalBdt: 380,
      deliveryFeeBdt: 60,
      totalBdt: 440,
      deliveryFeePendingCall: false,
      items: [{ dishNameSnapshot: "Beef Nachos", variantLabelSnapshot: null, quantity: 1, lineTotalBdt: 380 }],
    },
    {
      botToken: "fake-token",
      chatId: "12345",
      retryDelayMs: 1,
      fetchImpl: async () => {
        attempts += 1;
        if (attempts < 3) return new Response("fail", { status: 502 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  );
  assert.equal(retryResult.ok, true);
  assert.equal(attempts, 3);

  // Max 3 pending orders per phone (advance 11m between phone rate window if needed)
  let clock = OPEN_TIME;
  const store = makeMemoryOrderStore();
  const srv = await startServer({
    orderStore: store,
    allowedOrigins: [ORIGIN],
    now: () => clock,
    verifyTurnstile: async () => true,
    sendTelegramAlert: async () => ({ ok: true }),
    sendMetaOrderPlaced: async () => {},
  });

  const place = (idx, ip) =>
    fetch(`${srv.baseUrl}/api/orders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": ip,
      },
      body: JSON.stringify({
        idempotencyKey: `44444444-4444-4444-8444-44444444440${idx}`,
        customerName: "Repeat Buyer",
        customerPhone: "01799999999",
        isSylhetCityCorp: true,
        sccWardNumber: 1,
        deliveryAddress: "Amberkhana, Sylhet",
        items: [{ menuItemId: "starter-1", quantity: 1 }],
      }),
    });

  try {
    assert.equal((await place(1, "198.51.100.31")).status, 201);
    assert.equal((await place(2, "198.51.100.32")).status, 201);
    assert.equal((await place(3, "198.51.100.33")).status, 201);

    // Move clock 11 minutes so phone rate-limit window clears while 45m pending orders remain active
    clock = new Date(clock.getTime() + 11 * 60 * 1000);
    const fourth = await place(4, "198.51.100.34");
    assert.equal(fourth.status, 429);
    assert.equal((await fourth.json()).error, "TOO_MANY_PENDING_ORDERS");

    // Advance past 45m expiry -> lazy expiry cancels old pending orders, 5th succeeds
    clock = new Date(clock.getTime() + 36 * 60 * 1000);
    const fifth = await place(5, "198.51.100.35");
    assert.equal(fifth.status, 201);
  } finally {
    await srv.close();
  }
});

test("Phase 3 storefront UX wires 90%-width Add to Dish, lazy My Orders modal, and /order/[code] tracker", () => {
  const card = fs.readFileSync("components/food-menu-card.tsx", "utf8");
  assert.match(card, /Add to Dish/);
  assert.match(card, /w-\[90%\]/);
  assert.match(card, /Sold Out/);

  const cartProvider = fs.readFileSync("components/ordering/cart-provider.tsx", "utf8");
  assert.match(cartProvider, /next\/dynamic/);
  assert.match(cartProvider, /ssr:\s*false/);

  const header = fs.readFileSync("components/header.tsx", "utf8");
  assert.match(header, /MyOrdersNavButton/);

  const mobileNav = fs.readFileSync("components/mobile-bottom-nav.tsx", "utf8");
  assert.match(mobileNav, /MyOrdersNavButton/);

  const orderPage = fs.readFileSync("app/order/[code]/page.tsx", "utf8");
  assert.match(orderPage, /\/api\/orders\//);
  assert.match(orderPage, /Cancel Order/);

  const orderLayout = fs.readFileSync("app/order/layout.tsx", "utf8");
  assert.match(orderLayout, /index:\s*false/);

  const nextConfig = fs.readFileSync("next.config.ts", "utf8");
  assert.match(nextConfig, /\/order\/:path\*/);
});

test("Phase 3 review hardening: Turnstile before phone rate limit, delivery fee drift, idempotent retry after close, non-retryable 4xx Telegram, and UX guards", async () => {
  const { sendTelegramOrderAlert, verifyTurnstileToken } = await import(
    "../backend/src/services/notifications.ts"
  );

  // 1. Telegram skips retries on 4xx (except 429)
  let tg400Attempts = 0;
  const tg400 = await sendTelegramOrderAlert(
    {
      orderCode: "SE-400ERR",
      customerName: "Rahim",
      customerPhoneDisplay: "01712345678",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "Zindabazar",
      deliveryNotes: null,
      subtotalBdt: 380,
      deliveryFeeBdt: 60,
      totalBdt: 440,
      deliveryFeePendingCall: false,
      items: [{ dishNameSnapshot: "Beef Nachos", variantLabelSnapshot: null, quantity: 1, lineTotalBdt: 380 }],
    },
    {
      botToken: "bad-token",
      chatId: "12345",
      retryDelayMs: 1,
      fetchImpl: async () => {
        tg400Attempts += 1;
        return new Response("unauthorized", { status: 401 });
      },
    },
  );
  assert.equal(tg400.ok, false);
  assert.equal(tg400Attempts, 1, "Non-429 4xx Telegram errors must not be retried");

  // 2. Turnstile fails closed in production when secret key missing
  const prevEnv = process.env.NODE_ENV;
  const prevSecret = process.env.TURNSTILE_SECRET_KEY;
  const prevDisabled = process.env.TURNSTILE_DISABLED;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.TURNSTILE_SECRET_KEY;
    delete process.env.TURNSTILE_DISABLED;
    assert.equal(await verifyTurnstileToken("any-token", "1.2.3.4"), false);
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevSecret !== undefined) process.env.TURNSTILE_SECRET_KEY = prevSecret;
    else delete process.env.TURNSTILE_SECRET_KEY;
    if (prevDisabled !== undefined) process.env.TURNSTILE_DISABLED = prevDisabled;
    else delete process.env.TURNSTILE_DISABLED;
  }

  // 3. Backend route hardening checks
  let clock = OPEN_TIME;
  const store = makeMemoryOrderStore({ settings: { minOrderBdt: 300, sccDeliveryFeeBdt: 80 } });
  let turnstileAllow = false;
  const pendingSideEffects = [];

  const srv = await startServer({
    orderStore: store,
    allowedOrigins: [ORIGIN],
    now: () => clock,
    verifyTurnstile: async () => turnstileAllow,
    sendTelegramAlert: async () => ({ ok: true }),
    sendMetaOrderPlaced: async () => {},
    onSideEffectsPromise: (p) => pendingSideEffects.push(p),
  });

  try {
    // 3a. CSRF rejected on POST /api/orders and POST /api/orders/:code/cancel
    const badCsrf = await fetch(`${srv.baseUrl}/api/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({}),
    });
    assert.equal(badCsrf.status, 403);

    // 3b. 4 failed Turnstile requests targeting victim phone MUST NOT exhaust victim's phone rate limit
    turnstileAllow = false;
    for (let i = 1; i <= 4; i++) {
      const blocked = await fetch(`${srv.baseUrl}/api/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-forwarded-for": `198.51.100.${50 + i}`,
        },
        body: JSON.stringify({
          idempotencyKey: `55555555-5555-4555-8555-55555555550${i}`,
          customerName: "Victim",
          customerPhone: "01755555555",
          isSylhetCityCorp: true,
          sccWardNumber: 12,
          deliveryAddress: "Zindabazar, Sylhet",
          items: [{ menuItemId: "starter-1", quantity: 1 }],
        }),
      });
      assert.equal(blocked.status, 403);
    }

    // Victim submits valid Turnstile -> must succeed (201), NOT 429 RATE_LIMITED!
    turnstileAllow = true;
    const victimPayload = {
      idempotencyKey: "55555555-5555-4555-8555-555555555599",
      customerName: "Victim",
      customerPhone: "01755555555",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "Zindabazar, Sylhet",
      items: [{ menuItemId: "starter-1", quantity: 1, expectedUnitPriceBdt: 380 }],
      expectedSubtotalBdt: 380,
      expectedDeliveryFeeBdt: 80,
    };
    const victimOk = await fetch(`${srv.baseUrl}/api/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": "198.51.100.60" },
      body: JSON.stringify(victimPayload),
    });
    assert.equal(victimOk.status, 201);
    const victimOrder = (await victimOk.json()).order;
    await Promise.all(pendingSideEffects);

    // 3c. Idempotent retry AFTER store closes still returns 200 existing order
    clock = CLOSED_FRI_TIME;
    const retryAfterClose = await fetch(`${srv.baseUrl}/api/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": "198.51.100.61" },
      body: JSON.stringify(victimPayload),
    });
    assert.equal(retryAfterClose.status, 200);
    assert.equal((await retryAfterClose.json()).order.orderCode, victimOrder.orderCode);
    clock = OPEN_TIME;

    // 3d. Delivery fee drift (client expected 60, server live fee is 80) -> 409 PRICE_CHANGED
    const feeDrift = await fetch(`${srv.baseUrl}/api/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": "198.51.100.62" },
      body: JSON.stringify({
        idempotencyKey: "55555555-5555-4555-8555-555555555588",
        customerName: "Fee Check",
        customerPhone: "01766666666",
        isSylhetCityCorp: true,
        sccWardNumber: 10,
        deliveryAddress: "Zindabazar, Sylhet",
        items: [{ menuItemId: "starter-1", quantity: 1, expectedUnitPriceBdt: 380 }],
        expectedSubtotalBdt: 380,
        expectedDeliveryFeeBdt: 60,
      }),
    });
    assert.equal(feeDrift.status, 409);
    const driftBody = await feeDrift.json();
    assert.equal(driftBody.error, "PRICE_CHANGED");
    assert.equal(driftBody.actualDeliveryFeeBdt, 80);

    // 3e. GET /api/orders/:code lazily expires pending order after 45m
    clock = new Date(OPEN_TIME.getTime() + 46 * 60 * 1000);
    const expiredLookup = await fetch(
      `${srv.baseUrl}/api/orders/${victimOrder.orderCode}?phone=01755555555`,
    );
    assert.equal(expiredLookup.status, 200);
    assert.equal((await expiredLookup.json()).order.status, "cancelled");
  } finally {
    await srv.close();
  }

  // 4. Static invariants on DB locking, non-mutating customer upsert, and UX fixes
  const ordersSrc = fs.readFileSync("backend/src/routes/orders.ts", "utf8");
  assert.match(ordersSrc, /\.for\("update"\)/, "DB order store must lock rows with FOR UPDATE");

  const checkoutSrc = fs.readFileSync("components/ordering/checkout-form.tsx", "utf8");
  assert.match(checkoutSrc, /expectedDeliveryFeeBdt/);
  assert.match(checkoutSrc, /Select your ward/);
  assert.match(checkoutSrc, /text-base sm:text-sm/);

  const modalSrc = fs.readFileSync("components/ordering/my-orders-modal.tsx", "utf8");
  assert.match(modalSrc, /handleClose/);
  assert.match(modalSrc, /document\.body\.style\.overflow/);

  const orderPageSrc = fs.readFileSync("app/order/[code]/page.tsx", "utf8");
  assert.match(orderPageSrc, /res\.status === 404/);
});
