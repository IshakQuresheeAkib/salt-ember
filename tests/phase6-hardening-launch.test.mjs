import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import menuSeed from "../shared/menu-seed.json" with { type: "json" };
import {
  DEFAULT_STORE_SETTINGS,
  isStoreOpenNow,
} from "../shared/menu.ts";
import {
  canTransitionOrderStatus,
  computeDeliveryFee,
  isPurchaseEligible,
} from "../shared/orders.ts";
import {
  auditCommercialImages,
  auditProductionEnv,
  probeLiveDeployment,
} from "../scripts/check-launch-readiness.mjs";

const ORIGIN = "https://saltandember.com";
const NOW = new Date("2026-12-12T08:00:00Z"); // Saturday 14:00 Asia/Dhaka (open)

function buildUnifiedMemoryBackend(adminRecord) {
  const categories = new Map(
    menuSeed.categories.map((c) => [
      c.id,
      {
        id: c.id,
        slug: c.slug,
        name: c.name,
        shortName: c.shortName ?? null,
        description: c.description,
        pageReference: c.pageReference,
        sortOrder: c.sortOrder,
        isActive: c.isActive,
      },
    ]),
  );

  const dishes = new Map(
    menuSeed.items.map((item) => [
      item.id,
      {
        id: item.id,
        categoryId: item.categoryId,
        slug: item.slug,
        name: item.name,
        description: item.description ?? null,
        portion: item.portion ?? null,
        basePriceBdt: item.basePriceBdt,
        imageUrl: item.imageUrl ?? null,
        isPopular: item.isPopular,
        isSpicy: item.isSpicy,
        isAvailable: item.isAvailable,
        sortOrder: item.sortOrder,
        variants: item.variants.map((v) => ({
          id: randomUUID(),
          label: v.label,
          priceBdt: v.priceBdt,
          isDefault: v.isDefault,
          isAvailable: true,
          sortOrder: v.sortOrder,
        })),
      },
    ]),
  );

  let settings = structuredClone(DEFAULT_STORE_SETTINGS);
  const admins = new Map([[adminRecord.email.toLowerCase(), { ...adminRecord }]]);
  const sessions = new Map();
  const customers = new Map(); // phoneE164 -> id
  const orders = new Map(); // id -> full order record
  const byIdem = new Map(); // `${customerId}:${idempotencyKey}` -> orderId
  let eventSeq = 1;

  const toPhoneDisplay = (e164) => (e164.startsWith("+88") ? e164.slice(3) : e164);

  const toPublicOrder = (o) => ({
    orderCode: o.orderCode,
    customerName: o.customerName,
    customerPhoneDisplay: toPhoneDisplay(o.customerPhoneE164),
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
  });

  const toAdminOrder = (o) => ({
    ...toPublicOrder(o),
    id: o.id,
    customerId: o.customerId,
    customerPhoneE164: o.customerPhoneE164,
    purchaseSentAt: o.purchaseSentAt ? o.purchaseSentAt.toISOString() : null,
    alertedAt: o.alertedAt ? o.alertedAt.toISOString() : null,
    alertError: o.alertError,
  });

  const loadMenu = async () => ({
    categories: [...categories.values()]
      .filter((c) => c.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder),
    items: [...dishes.values()].sort((a, b) => a.sortOrder - b.sortOrder),
    settings: structuredClone(settings),
    store: isStoreOpenNow(settings, NOW),
  });

  const adminAuthStore = {
    async findAdminByEmail(email) {
      return admins.get(email.toLowerCase()) ?? null;
    },
    async findSessionWithAdmin(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s) return null;
      const found = [...admins.values()].find((a) => a.id === s.adminId) ?? null;
      return found ? { session: { ...s }, admin: { ...found } } : null;
    },
    async recordFailedLogin() {
      return { failedAttempts: 0, lockedUntil: null };
    },
    async recordSuccessfulLogin() {},
    async createSession(session) {
      sessions.set(session.tokenHash, { ...session, revokedAt: null });
    },
    async revokeSession(tokenHash, at) {
      const s = sessions.get(tokenHash);
      if (s) s.revokedAt = at;
    },
    async updatePasswordAndRevokeOtherSessions() {},
  };

  const orderStore = {
    async getSettings() {
      return structuredClone(settings);
    },
    async createOrderTransaction(input, meta, now, generateCode) {
      let customerId = customers.get(input.customerPhoneE164);
      if (customerId) {
        const prevId = byIdem.get(`${customerId}:${input.idempotencyKey}`);
        if (prevId) {
          const prev = orders.get(prevId);
          if (prev.requestHash === meta.requestHash) {
            return { kind: "deduplicated", orderId: prev.id, order: toPublicOrder(prev) };
          }
          return { kind: "idempotency_conflict" };
        }
      }

      const open = isStoreOpenNow(settings, now);
      if (!open.isOpen) {
        return { kind: "store_closed", message: open.message };
      }

      const pricedLines = [];
      const drifted = [];
      for (const line of input.items) {
        const dish = dishes.get(line.menuItemId);
        const cat = dish ? categories.get(dish.categoryId) : null;
        if (!dish || !dish.isAvailable || !cat?.isActive) {
          return { kind: "item_unavailable", itemId: line.menuItemId };
        }
        let unitPriceBdt = dish.basePriceBdt;
        let variantLabel = null;
        if (dish.variants.length > 0) {
          const v = dish.variants.find((x) => x.id === line.variantId);
          if (!v || !v.isAvailable) {
            return { kind: "item_unavailable", itemId: line.menuItemId };
          }
          unitPriceBdt = v.priceBdt;
          variantLabel = v.label;
        }
        if (line.expectedUnitPriceBdt !== null && line.expectedUnitPriceBdt !== unitPriceBdt) {
          drifted.push({
            menuItemId: dish.id,
            variantId: line.variantId,
            name: dish.name,
            variantLabel,
            expectedUnitPriceBdt: line.expectedUnitPriceBdt,
            actualUnitPriceBdt: unitPriceBdt,
          });
        }
        pricedLines.push({
          id: randomUUID(),
          menuItemId: dish.id,
          dishNameSnapshot: dish.name,
          variantLabelSnapshot: variantLabel,
          unitPriceBdt,
          quantity: line.quantity,
          lineTotalBdt: unitPriceBdt * line.quantity,
        });
      }

      const subtotalBdt = pricedLines.reduce((s, l) => s + l.lineTotalBdt, 0);
      const { deliveryFeeBdt, deliveryFeePendingCall } = computeDeliveryFee(
        subtotalBdt,
        input.isSylhetCityCorp,
        settings,
      );
      const totalBdt = subtotalBdt + deliveryFeeBdt;

      if (
        drifted.length > 0 ||
        (input.expectedSubtotalBdt !== null && input.expectedSubtotalBdt !== subtotalBdt)
      ) {
        return {
          kind: "price_changed",
          expectedSubtotalBdt: input.expectedSubtotalBdt,
          actualSubtotalBdt: subtotalBdt,
          actualDeliveryFeeBdt: deliveryFeeBdt,
          actualTotalBdt: totalBdt,
          items: drifted,
        };
      }

      if (!customerId) {
        customerId = randomUUID();
        customers.set(input.customerPhoneE164, customerId);
      }

      const id = randomUUID();
      const orderCode = generateCode();
      const record = {
        id,
        orderCode,
        customerId,
        idempotencyKey: input.idempotencyKey,
        requestHash: meta.requestHash,
        customerName: input.customerName,
        customerPhoneE164: input.customerPhoneE164,
        isSylhetCityCorp: input.isSylhetCityCorp,
        sccWardNumber: input.sccWardNumber,
        deliveryAddress: input.deliveryAddress,
        deliveryNotes: input.deliveryNotes,
        status: "pending",
        cancelReason: null,
        subtotalBdt,
        deliveryFeeBdt,
        totalBdt,
        deliveryFeePendingCall,
        paidAt: null,
        pendingExpiresAt: new Date(now.getTime() + 45 * 60 * 1000),
        fbp: input.fbp,
        fbc: input.fbc,
        clientIp: meta.clientIp,
        userAgent: meta.userAgent,
        purchaseSentAt: null,
        alertedAt: null,
        alertError: null,
        createdAt: now,
        updatedAt: now,
        items: pricedLines,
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

      orders.set(id, record);
      byIdem.set(`${customerId}:${input.idempotencyKey}`, id);
      return { kind: "created", orderId: id, order: toPublicOrder(record) };
    },
    async recordAlertOutcome(orderId, outcome, at) {
      const o = orders.get(orderId);
      if (!o) return;
      if (outcome.ok) {
        o.alertedAt = at;
        o.alertError = null;
      } else {
        o.alertError = outcome.error;
      }
    },
    async findPublicOrder(orderCode, phoneE164) {
      const found = [...orders.values()].find(
        (o) => o.orderCode === orderCode && o.customerPhoneE164 === phoneE164,
      );
      return found ? toPublicOrder(found) : null;
    },
    async cancelOrderByCustomer(orderCode, phoneE164, reason, now) {
      const found = [...orders.values()].find(
        (o) => o.orderCode === orderCode && o.customerPhoneE164 === phoneE164,
      );
      if (!found) return { kind: "not_found" };
      if (found.status !== "pending") {
        return { kind: "cannot_cancel", status: found.status };
      }
      found.status = "cancelled";
      found.cancelReason = reason || "Cancelled by customer";
      found.updatedAt = now;
      found.events.push({
        id: eventSeq++,
        actorType: "customer",
        fromStatus: "pending",
        toStatus: "cancelled",
        note: found.cancelReason,
        createdAt: now.toISOString(),
      });
      return { kind: "cancelled", order: toPublicOrder(found) };
    },
  };

  const adminOrderStore = {
    async listOrders(filters, now) {
      const list = [...orders.values()]
        .filter((o) =>
          filters.status === "all"
            ? true
            : filters.status === "active"
              ? ["pending", "accepted", "rider_on_the_way"].includes(o.status)
              : o.status === filters.status,
        )
        .map(toAdminOrder);
      return {
        orders: list,
        pagination: { page: 1, limit: filters.limit, total: list.length, totalPages: 1 },
        counts: {
          pending: [...orders.values()].filter((o) => o.status === "pending").length,
          active: [...orders.values()].filter((o) =>
            ["pending", "accepted", "rider_on_the_way"].includes(o.status),
          ).length,
          unalerted: 0,
        },
        recentPending: [],
        serverTime: now.toISOString(),
      };
    },
    async getOrderById(orderId) {
      const o = orders.get(orderId);
      return o ? toAdminOrder(o) : null;
    },
    async transitionOrderStatus(orderId, nextStatus, opts, now) {
      const o = orders.get(orderId);
      if (!o) return { kind: "not_found" };
      if (!canTransitionOrderStatus(o.status, nextStatus)) {
        return { kind: "invalid_transition", from: o.status, to: nextStatus };
      }
      const prevStatus = o.status;
      const shouldFirePurchase =
        nextStatus === "accepted" && isPurchaseEligible(o.createdAt, o.purchaseSentAt, now);
      o.status = nextStatus;
      o.updatedAt = now;
      if (shouldFirePurchase) o.purchaseSentAt = now;
      o.events.push({
        id: eventSeq++,
        actorType: "admin",
        fromStatus: prevStatus,
        toStatus: nextStatus,
        note: opts.note ?? opts.reason ?? null,
        createdAt: now.toISOString(),
      });
      return {
        kind: "updated",
        order: toAdminOrder(o),
        shouldFirePurchase,
        metaContext: {
          phoneE164: o.customerPhoneE164,
          fbp: o.fbp,
          fbc: o.fbc,
          clientIp: o.clientIp ?? undefined,
          userAgent: o.userAgent || "SaltAndEmber/1.0",
        },
      };
    },
    async updateOrderPayment(orderId, paid, _adminId, now) {
      const o = orders.get(orderId);
      if (!o) return { kind: "not_found" };
      if (paid && o.status === "cancelled") return { kind: "cancelled_order" };
      o.paidAt = paid ? now : null;
      o.updatedAt = now;
      o.events.push({
        id: eventSeq++,
        actorType: "admin",
        fromStatus: o.status,
        toStatus: o.status,
        note: paid ? "Payment received (COD)" : "Payment marked unpaid",
        createdAt: now.toISOString(),
      });
      return { kind: "updated", order: toAdminOrder(o) };
    },
    async getAnalytics(range, _since, now) {
      const all = [...orders.values()];
      const nonCancelled = all.filter((o) => o.status !== "cancelled");
      const delivered = all.filter((o) => o.status === "delivered");
      const tally = (subset) => {
        const map = new Map();
        for (const o of subset) {
          for (const item of o.items) {
            const cur = map.get(item.dishNameSnapshot) ?? {
              dishName: item.dishNameSnapshot,
              menuItemId: item.menuItemId,
              quantity: 0,
              orderCount: 0,
              revenueBdt: 0,
            };
            cur.quantity += item.quantity;
            cur.orderCount += 1;
            cur.revenueBdt += item.lineTotalBdt;
            map.set(item.dishNameSnapshot, cur);
          }
        }
        return [...map.values()].sort((a, b) => b.quantity - a.quantity);
      };
      return {
        range,
        generatedAt: now.toISOString(),
        summary: {
          totalOrders: all.length,
          pendingOrders: all.filter((o) => o.status === "pending").length,
          acceptedOrders: all.filter((o) => o.status === "accepted").length,
          riderOnTheWayOrders: all.filter((o) => o.status === "rider_on_the_way").length,
          deliveredOrders: delivered.length,
          cancelledOrders: all.filter((o) => o.status === "cancelled").length,
          collectedRevenueBdt: nonCancelled
            .filter((o) => o.paidAt !== null)
            .reduce((s, o) => s + o.totalBdt, 0),
          pendingCodRevenueBdt: nonCancelled
            .filter((o) => o.paidAt === null)
            .reduce((s, o) => s + o.totalBdt, 0),
          deliveredRevenueBdt: delivered.reduce((s, o) => s + o.totalBdt, 0),
          averageOrderValueBdt:
            nonCancelled.length > 0
              ? Math.round(nonCancelled.reduce((s, o) => s + o.totalBdt, 0) / nonCancelled.length)
              : 0,
        },
        topOrderedDishes: tally(nonCancelled),
        topDeliveredDishes: tally(delivered),
      };
    },
  };

  const adminMenuStore = {
    async getFullMenu() {
      return {
        categories: [...categories.values()].sort((a, b) => a.sortOrder - b.sortOrder),
        items: [...dishes.values()].sort((a, b) => a.sortOrder - b.sortOrder),
      };
    },
    async createCategory() {
      throw new Error("unused");
    },
    async updateCategory() {
      throw new Error("unused");
    },
    async deleteCategory() {
      throw new Error("unused");
    },
    async createDish() {
      throw new Error("unused");
    },
    async updateDish(id, input) {
      const dish = dishes.get(id);
      if (!dish) return { kind: "not_found" };
      Object.assign(dish, input);
      return { kind: "ok", dish };
    },
    async deleteDish() {
      throw new Error("unused");
    },
    async setDishAvailability(id, isAvailable) {
      const dish = dishes.get(id);
      if (!dish) return { kind: "not_found" };
      dish.isAvailable = isAvailable;
      return { kind: "ok", dish };
    },
    async replaceDishVariants() {
      throw new Error("unused");
    },
    async getSettings() {
      return structuredClone(settings);
    },
    async updateSettings(next) {
      settings = structuredClone(next);
      return structuredClone(settings);
    },
  };

  return { loadMenu, adminAuthStore, orderStore, adminOrderStore, adminMenuStore };
}

test("Phase 6 E2E: full storefront -> COD checkout -> admin fulfillment -> analytics -> CMS price/sold-out/closed guards", async () => {
  assert.ok(
    fs.existsSync("backend/dist/server.js"),
    "backend/dist/server.js must be built before Phase 6 E2E test",
  );

  const { createApp } = await import("../backend/dist/server.js");
  const { hashPassword } = await import("../backend/src/auth/password.ts");

  const passwordHash = await hashPassword("Phase6AdminPass!2026");
  const backend = buildUnifiedMemoryBackend({
    id: randomUUID(),
    email: "owner@saltandember.com",
    name: "Owner",
    passwordHash,
    isActive: true,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
  });

  const sideEffects = [];
  const telegramAlerts = [];
  const metaOrderPlaced = [];
  const metaPurchases = [];
  let revalidations = 0;

  const app = createApp({
    checkHealth: async () => true,
    loadMenu: backend.loadMenu,
    adminAuthStore: backend.adminAuthStore,
    orderStore: backend.orderStore,
    adminOrderStore: backend.adminOrderStore,
    adminMenuStore: backend.adminMenuStore,
    verifyTurnstile: async (token) => token === "valid-turnstile",
    sendTelegramAlert: async (order) => {
      telegramAlerts.push(order.orderCode);
      return { ok: true };
    },
    sendMetaOrderPlaced: async (order) => {
      metaOrderPlaced.push(order.orderCode);
    },
    sendMetaPurchase: async (order) => {
      metaPurchases.push(order.orderCode);
    },
    revalidateMenu: async () => {
      revalidations += 1;
      return { ok: true };
    },
    onSideEffectsPromise: (p) => sideEffects.push(p),
    allowedOrigins: [ORIGIN],
    now: () => NOW,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Storefront loads full canonical catalog (14 categories, 136 dishes, 9 dual-priced)
    const menuRes = await fetch(`${baseUrl}/api/menu`);
    assert.equal(menuRes.status, 200);
    const menu = await menuRes.json();
    assert.equal(menu.categories.length, 14);
    assert.equal(menu.items.length, 136);
    assert.equal(menu.store.isOpen, true);

    const dualDish = menu.items.find((d) => d.variants.length === 2);
    const singleDish = menu.items.find((d) => d.variants.length === 0);
    assert.ok(dualDish && singleDish, "Expected both dual-variant and single-price dishes");

    const largeVariant = dualDish.variants[1];
    const expectedSubtotal = largeVariant.priceBdt + singleDish.basePriceBdt * 2;
    const idemKey = randomUUID();

    // 2. Customer submits SCC Ward 12 order with Bengali-digit BD phone
    const orderPayload = {
      idempotencyKey: idemKey,
      customerName: "Rafiq Hasan",
      customerPhone: "০১৭১২-৩৪৫৬৭৮",
      isSylhetCityCorp: true,
      sccWardNumber: 12,
      deliveryAddress: "House 14, Zindabazar, Sylhet",
      deliveryNotes: "Ring bell",
      turnstileToken: "valid-turnstile",
      expectedSubtotalBdt: expectedSubtotal,
      items: [
        {
          menuItemId: dualDish.id,
          variantId: largeVariant.id,
          quantity: 1,
          expectedUnitPriceBdt: largeVariant.priceBdt,
        },
        {
          menuItemId: singleDish.id,
          variantId: null,
          quantity: 2,
          expectedUnitPriceBdt: singleDish.basePriceBdt,
        },
      ],
    };

    const createRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify(orderPayload),
    });
    assert.equal(createRes.status, 201);
    const { order: sccOrder } = await createRes.json();
    assert.match(sccOrder.orderCode, /^SE-[0-9A-HJKMNP-TV-Z]{6}$/);
    assert.equal(sccOrder.subtotalBdt, expectedSubtotal);
    assert.equal(sccOrder.deliveryFeeBdt, 60);
    assert.equal(sccOrder.totalBdt, expectedSubtotal + 60);
    assert.equal(sccOrder.deliveryFeePendingCall, false);

    // 3. Idempotent retry returns 200 same order; mutated cart returns 409 conflict
    const retryRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify(orderPayload),
    });
    assert.equal(retryRes.status, 200);
    assert.equal((await retryRes.json()).order.orderCode, sccOrder.orderCode);

    const conflictRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ ...orderPayload, deliveryNotes: "Tampered" }),
    });
    assert.equal(conflictRes.status, 409);
    assert.equal((await conflictRes.json()).error, "IDEMPOTENCY_CONFLICT");

    // 4. Outside-SCC order sets deliveryFeePendingCall = true & deliveryFeeBdt = 0
    const outsideRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        customerName: "Sadia Islam",
        customerPhone: "+8801812345678",
        isSylhetCityCorp: false,
        sccWardNumber: null,
        deliveryAddress: "South Surma Highway, Sylhet",
        turnstileToken: "valid-turnstile",
        items: [{ menuItemId: singleDish.id, variantId: null, quantity: 1 }],
      }),
    });
    assert.equal(outsideRes.status, 201);
    const { order: outsideOrder } = await outsideRes.json();
    assert.equal(outsideOrder.deliveryFeeBdt, 0);
    assert.equal(outsideOrder.deliveryFeePendingCall, true);

    await Promise.all(sideEffects.splice(0));
    assert.deepEqual(telegramAlerts, [sccOrder.orderCode, outsideOrder.orderCode]);
    assert.deepEqual(metaOrderPlaced, [sccOrder.orderCode, outsideOrder.orderCode]);

    // 5. Admin logs in & fulfills SCC order through full lifecycle + COD payment
    const loginRes = await fetch(`${baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({
        email: "owner@saltandember.com",
        password: "Phase6AdminPass!2026",
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie").split(";")[0];

    const listRes = await fetch(`${baseUrl}/api/admin/orders?status=pending`, {
      headers: { Cookie: cookie },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.orders.length, 2);
    const adminScc = listBody.orders.find((o) => o.orderCode === sccOrder.orderCode);

    for (const nextStatus of ["accepted", "rider_on_the_way", "delivered"]) {
      const trRes = await fetch(`${baseUrl}/api/admin/orders/${adminScc.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
        body: JSON.stringify({ status: nextStatus }),
      });
      assert.equal(trRes.status, 200);
    }

    await Promise.all(sideEffects.splice(0));
    assert.deepEqual(metaPurchases, [sccOrder.orderCode], "Meta Purchase must fire strictly once on accepted");

    // Customer cannot cancel after accepted/delivered
    const lateCancel = await fetch(`${baseUrl}/api/orders/${sccOrder.orderCode}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ phone: "01712345678" }),
    });
    assert.equal(lateCancel.status, 409);

    // Admin marks Payment Received
    const payRes = await fetch(`${baseUrl}/api/admin/orders/${adminScc.id}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ paid: true }),
    });
    assert.equal(payRes.status, 200);

    // Customer tracks live order status & paid timestamp
    const trackRes = await fetch(
      `${baseUrl}/api/orders/${sccOrder.orderCode}?phone=01712345678`,
    );
    assert.equal(trackRes.status, 200);
    const tracked = (await trackRes.json()).order;
    assert.equal(tracked.status, "delivered");
    assert.ok(tracked.paidAt);
    assert.ok(tracked.events.length >= 5);

    // 6. Admin checks analytics totals
    const analyticsRes = await fetch(`${baseUrl}/api/admin/analytics?range=7d`, {
      headers: { Cookie: cookie },
    });
    assert.equal(analyticsRes.status, 200);
    const analytics = await analyticsRes.json();
    assert.equal(analytics.summary.totalOrders, 2);
    assert.equal(analytics.summary.deliveredOrders, 1);
    assert.equal(analytics.summary.collectedRevenueBdt, sccOrder.totalBdt);
    assert.equal(analytics.summary.pendingCodRevenueBdt, outsideOrder.totalBdt);
    assert.ok(analytics.topDeliveredDishes.length >= 2);

    // 7. Admin edits dish price -> triggers revalidation -> stale cart gets 409 PRICE_CHANGED
    const newPrice = singleDish.basePriceBdt + 150;
    const editDishRes = await fetch(`${baseUrl}/api/admin/dishes/${singleDish.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({
        categoryId: singleDish.categoryId,
        name: singleDish.name,
        slug: singleDish.slug,
        basePriceBdt: newPrice,
        isAvailable: true,
        isPopular: singleDish.isPopular,
        isSpicy: singleDish.isSpicy,
      }),
    });
    assert.equal(editDishRes.status, 200);

    const stalePriceRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        "X-Forwarded-For": "203.0.113.30",
      },
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        customerName: "Tariq",
        customerPhone: "01912345678",
        isSylhetCityCorp: true,
        sccWardNumber: 5,
        deliveryAddress: "Amberkhana, Sylhet",
        turnstileToken: "valid-turnstile",
        expectedSubtotalBdt: singleDish.basePriceBdt,
        items: [
          {
            menuItemId: singleDish.id,
            variantId: null,
            quantity: 1,
            expectedUnitPriceBdt: singleDish.basePriceBdt,
          },
        ],
      }),
    });
    assert.equal(stalePriceRes.status, 409);
    assert.equal((await stalePriceRes.json()).error, "PRICE_CHANGED");

    // 8. Admin toggles dish Sold Out -> customer checkout returns 409 ITEM_UNAVAILABLE
    const soldOutRes = await fetch(
      `${baseUrl}/api/admin/dishes/${singleDish.id}/availability`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
        body: JSON.stringify({ isAvailable: false }),
      },
    );
    assert.equal(soldOutRes.status, 200);

    const buySoldOutRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        "X-Forwarded-For": "203.0.113.30",
      },
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        customerName: "Tariq",
        customerPhone: "01912345678",
        isSylhetCityCorp: true,
        sccWardNumber: 5,
        deliveryAddress: "Amberkhana, Sylhet",
        turnstileToken: "valid-turnstile",
        items: [{ menuItemId: singleDish.id, variantId: null, quantity: 1 }],
      }),
    });
    assert.equal(buySoldOutRes.status, 409);
    assert.equal((await buySoldOutRes.json()).error, "ITEM_UNAVAILABLE");

    // 9. Admin forces store closed -> checkout returns 409 STORE_CLOSED
    const closeRes = await fetch(`${baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({
        ...DEFAULT_STORE_SETTINGS,
        storeStatusMode: "force_closed",
        closedMessage: "Closed for Eid",
      }),
    });
    assert.equal(closeRes.status, 200);

    const closedOrderRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: ORIGIN,
        "X-Forwarded-For": "203.0.113.40",
      },
      body: JSON.stringify({
        idempotencyKey: randomUUID(),
        customerName: "Tariq",
        customerPhone: "01912345678",
        isSylhetCityCorp: true,
        sccWardNumber: 5,
        deliveryAddress: "Amberkhana, Sylhet",
        turnstileToken: "valid-turnstile",
        items: [{ menuItemId: dualDish.id, variantId: largeVariant.id, quantity: 1 }],
      }),
    });
    assert.equal(closedOrderRes.status, 409);
    assert.equal((await closedOrderRes.json()).error, "STORE_CLOSED");
    assert.equal(revalidations, 3, "Every CMS/Settings write must trigger cache revalidation");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Phase 6 API hardening: JSON 404/400/413 handlers, no-store health, and no x-powered-by", async () => {
  const { createApp } = await import("../backend/dist/server.js");
  const app = createApp({ checkHealth: async () => true, allowedOrigins: [ORIGIN] });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.match(healthRes.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(healthRes.headers.get("x-powered-by"), null);

    const notFoundRes = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    assert.deepEqual(await notFoundRes.json(), { error: "NOT_FOUND" });

    const badJsonRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: "{not-valid-json",
    });
    assert.equal(badJsonRes.status, 400);
    assert.deepEqual(await badJsonRes.json(), { error: "INVALID_JSON" });

    const hugeBody = JSON.stringify({ pad: "x".repeat(300 * 1024) });
    const tooLargeRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN },
      body: hugeBody,
    });
    assert.equal(tooLargeRes.status, 413);
    assert.deepEqual(await tooLargeRes.json(), { error: "PAYLOAD_TOO_LARGE" });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Phase 6 deployment configs: Docker build args, Caddyfile protections, and backup/restore scripts", () => {
  const dockerfileWeb = fs.readFileSync("Dockerfile.web", "utf8");
  for (const arg of [
    "NEXT_PUBLIC_SITE_URL",
    "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
    "NEXT_PUBLIC_META_PIXEL_ID",
    "NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME",
  ]) {
    assert.match(dockerfileWeb, new RegExp(`ARG ${arg}`), `Dockerfile.web must declare ARG ${arg}`);
    assert.match(dockerfileWeb, new RegExp(`ENV ${arg}=\\$${arg}`), `Dockerfile.web must export ENV ${arg}`);
  }

  const compose = fs.readFileSync("docker-compose.yml", "utf8");
  assert.match(compose, /dockerfile:\s*Dockerfile\.backup/);
  assert.match(compose, /R2_BUCKET/);
  assert.match(compose, /R2_ENDPOINT/);
  assert.match(compose, /TRUST_PROXY_HOPS/);
  assert.match(compose, /NEXT_PUBLIC_TURNSTILE_SITE_KEY/);

  // Ensure postgres service does NOT publish any host port
  const pgBlock = compose.split(/\n  postgres:\n/)[1]?.split(/\n  pg-backup:\n/)[0] ?? "";
  assert.ok(pgBlock.length > 0);
  assert.doesNotMatch(pgBlock, /\bports:/, "postgres must stay internal to the Docker network");

  const caddy = fs.readFileSync("deploy/Caddyfile", "utf8");
  assert.match(caddy, /header -Server/);
  assert.match(caddy, /handle \/internal\/\*[\s\S]*respond 404/);
  assert.match(caddy, /handle \/api\/\*[\s\S]*X-Robots-Tag "noindex, nofollow"/);

  const backupScript = fs.readFileSync("deploy/backup.sh", "utf8");
  assert.ok(!backupScript.includes("\r\n"), "deploy/backup.sh must use Unix LF line endings");
  assert.match(backupScript, /set -eu/);
  assert.match(backupScript, /pg_dump -Fc/);
  assert.match(backupScript, /pg_restore --list/);
  assert.match(backupScript, /rclone copyto/);

  const restoreScript = fs.readFileSync("deploy/restore-drill.sh", "utf8");
  assert.ok(!restoreScript.includes("\r\n"), "deploy/restore-drill.sh must use Unix LF line endings");
  assert.match(restoreScript, /trap cleanup EXIT/);
  assert.match(restoreScript, /pg_restore --no-owner --no-acl --exit-on-error/);
  assert.match(restoreScript, /--from-r2/);

  assert.ok(fs.existsSync("deploy/LAUNCH_RUNBOOK.md"));
});

test("Phase 6 launch gate script audits commercial images, production env, and live HTTPS endpoints", async () => {
  const seedAudit = auditCommercialImages(menuSeed.items);
  assert.equal(seedAudit.totalItems, 136);
  assert.equal(seedAudit.passed, false);
  assert.equal(seedAudit.offendingCount, 124);

  const cleanAudit = auditCommercialImages([
    { id: "dish-1", name: "Steak", imageUrl: "https://res.cloudinary.com/demo/image/upload/steak.webp" },
    { id: "dish-2", name: "Soup", imageUrl: "/images/food/soup.webp" },
  ]);
  assert.equal(cleanAudit.passed, true);
  assert.equal(cleanAudit.offendingCount, 0);

  const badEnv = auditProductionEnv({
    NEXT_PUBLIC_SITE_URL: "https://salt-ember.vercel.app",
    SITE_DOMAIN: "localhost",
    POSTGRES_PASSWORD: "salt_ember_dev",
    REVALIDATE_SECRET: "short",
    META_TEST_EVENT_CODE: "TEST123",
  });
  assert.equal(badEnv.passed, false);
  assert.ok(badEnv.errors.length >= 5);

  const goodEnv = auditProductionEnv({
    NEXT_PUBLIC_SITE_URL: "https://saltandember.com",
    SITE_DOMAIN: "saltandember.com",
    POSTGRES_PASSWORD: "a1b2c3d4e5f6g7h8i9j0k1l2",
    REVALIDATE_SECRET: "0123456789abcdef0123456789abcdef",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0x4AAAAAAA_site_key",
    TURNSTILE_SECRET_KEY: "0x4AAAAAAA_secret_key",
    TELEGRAM_BOT_TOKEN: "123:abc",
    TELEGRAM_CHAT_ID: "-100123",
    NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME: "saltember",
    CLOUDINARY_API_KEY: "1234567890",
    CLOUDINARY_API_SECRET: "secret_xyz",
    R2_BUCKET: "salt-ember-backups",
    R2_ENDPOINT: "https://abc.r2.cloudflarestorage.com",
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "secret",
  });
  assert.equal(goodEnv.passed, true);
  assert.equal(goodEnv.errors.length, 0);
  assert.equal(goodEnv.warnings.length, 0);

  // Mock HTTPS live probe
  const mockFetch = async (url, init) => {
    const pathname = new URL(url).pathname;
    if (pathname === "/") {
      return new Response(
        '<html><script type="application/ld+json">{"@type":"Restaurant"}</script><script type="application/ld+json">{"@type":"Menu"}</script></html>',
        {
          status: 200,
          headers: {
            "x-content-type-options": "nosniff",
            "x-frame-options": "DENY",
            "referrer-policy": "strict-origin-when-cross-origin",
            "strict-transport-security": "max-age=31536000; includeSubDomains",
          },
        },
      );
    }
    if (pathname === "/healthz") return Response.json({ ok: true });
    if (pathname === "/api/health") {
      return Response.json({ ok: true, db: "up" }, { headers: { "cache-control": "no-store" } });
    }
    if (pathname === "/api/menu") {
      return Response.json({
        categories: [{ id: "steaks" }],
        items: [{ id: "ribeye", name: "Ribeye", imageUrl: "https://res.cloudinary.com/demo/ribeye.webp" }],
      });
    }
    if (pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /admin\nDisallow: /api\nDisallow: /internal\nDisallow: /order\n");
    }
    if (pathname === "/sitemap.xml") {
      return new Response('<?xml version="1.0"?><urlset></urlset>');
    }
    if (pathname === "/internal/revalidate" && init?.method === "POST") {
      return new Response("Not Found", { status: 404 });
    }
    if (pathname === "/admin/login") {
      return new Response("<html>Login</html>", {
        status: 200,
        headers: { "x-robots-tag": "noindex, nofollow" },
      });
    }
    return new Response("Not Found", { status: 404 });
  };

  const probe = await probeLiveDeployment("https://saltandember.com", mockFetch);
  assert.equal(probe.passed, true, JSON.stringify(probe.checks));
});
