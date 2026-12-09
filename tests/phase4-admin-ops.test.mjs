import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  canTransitionOrderStatus,
  isPurchaseEligible,
  isValidAnalyticsRange,
  isValidOrderStatus,
  isValidUuid,
} from "../shared/orders.ts";

const ORIGIN = "http://localhost:3000";
const NOW = new Date("2026-12-12T08:00:00Z"); // Sat 14:00 Asia/Dhaka

function makeMemoryAdminAuthStore(admin) {
  const admins = new Map([[admin.email.toLowerCase(), { ...admin }]]);
  const sessions = new Map();
  return {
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
}

function makeMemoryAdminOrderStore(initialOrders = []) {
  const orders = new Map(initialOrders.map((o) => [o.id, structuredClone(o)]));
  let nextEventId = 100;

  function toAdminDto(o) {
    return {
      id: o.id,
      orderCode: o.orderCode,
      customerId: o.customerId,
      customerName: o.customerName,
      customerPhoneDisplay: o.customerPhoneDisplay,
      customerPhoneE164: o.customerPhoneE164,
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
      purchaseSentAt: o.purchaseSentAt ? o.purchaseSentAt.toISOString() : null,
      alertedAt: o.alertedAt ? o.alertedAt.toISOString() : null,
      alertError: o.alertError,
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
      items: o.items,
      events: o.events,
    };
  }

  function expireOverdue(now) {
    for (const o of orders.values()) {
      if (o.status === "pending" && o.pendingExpiresAt.getTime() <= now.getTime()) {
        o.status = "cancelled";
        o.cancelReason = "Expired (unconfirmed)";
        o.updatedAt = now;
        o.events.push({
          id: nextEventId++,
          actorType: "system",
          fromStatus: "pending",
          toStatus: "cancelled",
          note: "Expired (unconfirmed)",
          createdAt: now.toISOString(),
        });
      }
    }
  }

  function isUnalerted(o, now) {
    return (
      o.alertError !== null ||
      (o.alertedAt === null && now.getTime() - o.createdAt.getTime() >= 15_000)
    );
  }

  return {
    orders,
    async listOrders(filters, now) {
      expireOverdue(now);
      const all = [...orders.values()].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );

      const counts = {
        pending: all.filter((o) => o.status === "pending").length,
        active: all.filter((o) =>
          o.status === "pending" || o.status === "accepted" || o.status === "rider_on_the_way",
        ).length,
        unalerted: all.filter((o) => isUnalerted(o, now)).length,
      };
      const recentPending = all
        .filter((o) => o.status === "pending")
        .slice(0, 20)
        .map((o) => ({
          id: o.id,
          orderCode: o.orderCode,
          customerName: o.customerName,
          totalBdt: o.totalBdt,
        }));

      let filtered = all;
      if (filters.status === "active") {
        filtered = filtered.filter(
          (o) =>
            o.status === "pending" ||
            o.status === "accepted" ||
            o.status === "rider_on_the_way",
        );
      } else if (filters.status && filters.status !== "all") {
        filtered = filtered.filter((o) => o.status === filters.status);
      }

      if (filters.since) {
        filtered = filtered.filter((o) => o.createdAt.getTime() >= filters.since.getTime());
      }
      if (filters.unalertedOnly) {
        filtered = filtered.filter((o) => isUnalerted(o, now));
      }
      if (filters.q) {
        const needle = filters.q.toLowerCase();
        filtered = filtered.filter(
          (o) =>
            o.orderCode.toLowerCase().includes(needle) ||
            o.customerName.toLowerCase().includes(needle) ||
            o.customerPhoneE164.toLowerCase().includes(needle) ||
            o.customerPhoneDisplay.toLowerCase().includes(needle),
        );
      }

      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / filters.limit));
      const start = (filters.page - 1) * filters.limit;
      const pageItems = filtered.slice(start, start + filters.limit).map(toAdminDto);

      return {
        orders: pageItems,
        pagination: {
          page: filters.page,
          limit: filters.limit,
          total,
          totalPages,
        },
        counts,
        recentPending,
        serverTime: now.toISOString(),
      };
    },

    async getOrderById(orderId, now) {
      expireOverdue(now);
      const found = orders.get(orderId);
      return found ? toAdminDto(found) : null;
    },

    async transitionOrderStatus(orderId, nextStatus, opts, now) {
      expireOverdue(now);
      const o = orders.get(orderId);
      if (!o) return { kind: "not_found" };
      if (!canTransitionOrderStatus(o.status, nextStatus)) {
        return { kind: "invalid_transition", from: o.status, to: nextStatus };
      }

      const fromStatus = o.status;
      o.status = nextStatus;
      o.updatedAt = now;
      if (nextStatus === "cancelled") {
        o.cancelReason = opts.reason || "Cancelled by admin";
      }

      let shouldFirePurchase = false;
      if (nextStatus === "accepted" && isPurchaseEligible(o.createdAt, o.purchaseSentAt, now)) {
        o.purchaseSentAt = now;
        shouldFirePurchase = true;
      }

      o.events.push({
        id: nextEventId++,
        actorType: "admin",
        fromStatus,
        toStatus: nextStatus,
        note: nextStatus === "cancelled" ? o.cancelReason : (opts.note ?? null),
        createdAt: now.toISOString(),
      });

      return {
        kind: "updated",
        order: toAdminDto(o),
        shouldFirePurchase,
        metaContext: {
          phoneE164: o.customerPhoneE164,
          fbp: o.fbp ?? null,
          fbc: o.fbc ?? null,
          clientIp: o.clientIp ?? undefined,
          userAgent: o.userAgent ?? "SaltAndEmber/1.0",
        },
      };
    },

    async updateOrderPayment(orderId, paid, _adminId, now) {
      expireOverdue(now);
      const o = orders.get(orderId);
      if (!o) return { kind: "not_found" };
      if (paid && o.status === "cancelled") {
        return { kind: "cancelled_order" };
      }
      const wasPaid = o.paidAt !== null;
      if (wasPaid !== paid) {
        o.paidAt = paid ? now : null;
        o.updatedAt = now;
        o.events.push({
          id: nextEventId++,
          actorType: "admin",
          fromStatus: o.status,
          toStatus: o.status,
          note: paid ? "Payment received (COD)" : "Payment marked unpaid",
          createdAt: now.toISOString(),
        });
      }
      return { kind: "updated", order: toAdminDto(o) };
    },

    async getAnalytics(range, since, now) {
      expireOverdue(now);
      const inWindow = [...orders.values()].filter(
        (o) => !since || o.createdAt.getTime() >= since.getTime(),
      );

      let pendingOrders = 0;
      let acceptedOrders = 0;
      let riderOnTheWayOrders = 0;
      let deliveredOrders = 0;
      let cancelledOrders = 0;
      let collectedRevenueBdt = 0;
      let pendingCodRevenueBdt = 0;
      let deliveredRevenueBdt = 0;
      let nonCancelledTotalBdt = 0;
      let nonCancelledCount = 0;

      const orderedMap = new Map();
      const deliveredMap = new Map();

      for (const o of inWindow) {
        if (o.status === "pending") pendingOrders++;
        else if (o.status === "accepted") acceptedOrders++;
        else if (o.status === "rider_on_the_way") riderOnTheWayOrders++;
        else if (o.status === "delivered") deliveredOrders++;
        else if (o.status === "cancelled") cancelledOrders++;

        if (o.status !== "cancelled") {
          nonCancelledCount++;
          nonCancelledTotalBdt += o.totalBdt;
          if (o.paidAt) collectedRevenueBdt += o.totalBdt;
          else pendingCodRevenueBdt += o.totalBdt;

          for (const item of o.items) {
            const cur = orderedMap.get(item.dishNameSnapshot) ?? {
              dishName: item.dishNameSnapshot,
              menuItemId: item.menuItemId,
              quantity: 0,
              orderIds: new Set(),
              revenueBdt: 0,
            };
            cur.quantity += item.quantity;
            cur.orderIds.add(o.id);
            cur.revenueBdt += item.lineTotalBdt;
            orderedMap.set(item.dishNameSnapshot, cur);
          }
        }

        if (o.status === "delivered") {
          deliveredRevenueBdt += o.totalBdt;
          for (const item of o.items) {
            const cur = deliveredMap.get(item.dishNameSnapshot) ?? {
              dishName: item.dishNameSnapshot,
              menuItemId: item.menuItemId,
              quantity: 0,
              orderIds: new Set(),
              revenueBdt: 0,
            };
            cur.quantity += item.quantity;
            cur.orderIds.add(o.id);
            cur.revenueBdt += item.lineTotalBdt;
            deliveredMap.set(item.dishNameSnapshot, cur);
          }
        }
      }

      const toTopList = (m) =>
        [...m.values()]
          .sort((a, b) => b.quantity - a.quantity || b.revenueBdt - a.revenueBdt)
          .slice(0, 10)
          .map((d) => ({
            dishName: d.dishName,
            menuItemId: d.menuItemId,
            quantity: d.quantity,
            orderCount: d.orderIds.size,
            revenueBdt: d.revenueBdt,
          }));

      return {
        range,
        generatedAt: now.toISOString(),
        summary: {
          totalOrders: inWindow.length,
          pendingOrders,
          acceptedOrders,
          riderOnTheWayOrders,
          deliveredOrders,
          cancelledOrders,
          collectedRevenueBdt,
          pendingCodRevenueBdt,
          deliveredRevenueBdt,
          averageOrderValueBdt:
            nonCancelledCount > 0 ? Math.round(nonCancelledTotalBdt / nonCancelledCount) : 0,
        },
        topOrderedDishes: toTopList(orderedMap),
        topDeliveredDishes: toTopList(deliveredMap),
      };
    },
  };
}

function makeOrder(overrides = {}) {
  const createdAt = overrides.createdAt ?? new Date(NOW.getTime() - 5 * 60_000);
  return {
    id: overrides.id ?? "11111111-1111-4111-8111-111111111111",
    orderCode: overrides.orderCode ?? "SE-7K4M9P",
    customerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    customerName: overrides.customerName ?? "Rahim Ahmed",
    customerPhoneDisplay: "01712345678",
    customerPhoneE164: "+8801712345678",
    isSylhetCityCorp: true,
    sccWardNumber: 12,
    deliveryAddress: "House 14, Zindabazar, Sylhet",
    deliveryNotes: null,
    status: overrides.status ?? "pending",
    cancelReason: overrides.cancelReason ?? null,
    subtotalBdt: overrides.subtotalBdt ?? 760,
    deliveryFeeBdt: overrides.deliveryFeeBdt ?? 60,
    totalBdt: overrides.totalBdt ?? 820,
    deliveryFeePendingCall: false,
    paidAt: overrides.paidAt ?? null,
    pendingExpiresAt: overrides.pendingExpiresAt ?? new Date(createdAt.getTime() + 45 * 60_000),
    purchaseSentAt: overrides.purchaseSentAt ?? null,
    alertedAt: overrides.alertedAt === undefined ? createdAt : overrides.alertedAt,
    alertError: overrides.alertError ?? null,
    fbp: "fb.1.1700000000.12345",
    fbc: "fb.1.1700000000.abcde",
    clientIp: "103.10.20.30",
    userAgent: "Mozilla/5.0 Mobile",
    createdAt,
    updatedAt: createdAt,
    items: overrides.items ?? [
      {
        id: "item-1",
        menuItemId: "starter-1",
        dishNameSnapshot: "Beef Nachos",
        variantLabelSnapshot: null,
        unitPriceBdt: 380,
        quantity: 2,
        lineTotalBdt: 760,
      },
    ],
    events: overrides.events ?? [
      {
        id: 1,
        actorType: "customer",
        fromStatus: null,
        toStatus: "pending",
        note: null,
        createdAt: createdAt.toISOString(),
      },
    ],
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

async function loginAsAdmin(baseUrl, email, password) {
  const res = await fetch(`${baseUrl}/api/admin/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, "Admin test login must succeed");
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/se_admin_sid=([^;]+)/);
  assert.ok(match, "Expected se_admin_sid cookie");
  return `se_admin_sid=${match[1]}`;
}

test("shared Phase 4 helpers validate statuses, analytics ranges, UUIDs, and 7-day Meta Purchase eligibility", () => {
  assert.equal(isValidOrderStatus("pending"), true);
  assert.equal(isValidOrderStatus("rider_on_the_way"), true);
  assert.equal(isValidOrderStatus("shipped"), false);

  assert.equal(isValidAnalyticsRange("7d"), true);
  assert.equal(isValidAnalyticsRange("30d"), true);
  assert.equal(isValidAnalyticsRange("all"), true);
  assert.equal(isValidAnalyticsRange("90d"), false);

  assert.equal(isValidUuid("11111111-1111-4111-8111-111111111111"), true);
  assert.equal(isValidUuid("not-a-uuid"), false);

  assert.equal(canTransitionOrderStatus("pending", "accepted"), true);
  assert.equal(canTransitionOrderStatus("pending", "delivered"), false);
  assert.equal(canTransitionOrderStatus("delivered", "cancelled"), false);

  const recent = new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000);
  const justUnder7d = new Date(NOW.getTime() - (7 * 24 * 60 * 60 * 1000 - 1));
  const exact7d = new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1000);
  const old = new Date(NOW.getTime() - 8 * 24 * 60 * 60 * 1000);
  assert.equal(isPurchaseEligible(recent, null, NOW), true);
  assert.equal(isPurchaseEligible(justUnder7d, null, NOW), true);
  assert.equal(isPurchaseEligible(exact7d, null, NOW), false, "Exactly 7d old must be ineligible");
  assert.equal(isPurchaseEligible(recent, NOW, NOW), false, "Already sent must be ineligible");
  assert.equal(isPurchaseEligible(old, null, NOW), false, "Orders >= 7d old must be ineligible");
});

test("Admin order & analytics routes enforce auth, CSRF, transitions, single Meta Purchase, payment toggle, and analytics", async () => {
  const { hashPassword } = await import("../backend/src/auth/password.ts");
  const adminPasswordHash = await hashPassword("AdminSecret#2026");
  const adminAuthStore = makeMemoryAdminAuthStore({
    id: "admin-1",
    email: "owner@saltandember.com",
    name: "Owner",
    passwordHash: adminPasswordHash,
    isActive: true,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
  });

  const orderPending = makeOrder({
    id: "11111111-1111-4111-8111-111111111111",
    orderCode: "SE-7K4M9P",
    status: "pending",
    alertedAt: null,
    alertError: "HTTP 502",
  });
  const orderOldPending = makeOrder({
    id: "22222222-2222-4222-8222-222222222222",
    orderCode: "SE-2B3C4D",
    status: "pending",
    createdAt: new Date(NOW.getTime() - 8 * 24 * 60 * 60 * 1000),
    pendingExpiresAt: new Date(NOW.getTime() + 10 * 60_000), // not expired, but > 7 days old
    subtotalBdt: 500,
    deliveryFeeBdt: 60,
    totalBdt: 560,
    items: [
      {
        id: "item-2",
        menuItemId: "pizza-1",
        dishNameSnapshot: "BBQ Chicken Pizza",
        variantLabelSnapshot: '10"',
        unitPriceBdt: 500,
        quantity: 1,
        lineTotalBdt: 500,
      },
    ],
  });
  const orderDeliveredPaid = makeOrder({
    id: "33333333-3333-4333-8333-333333333333",
    orderCode: "SE-9X8Y7Z",
    status: "delivered",
    paidAt: new Date(NOW.getTime() - 60_000),
    createdAt: new Date(NOW.getTime() - 2 * 24 * 60 * 60 * 1000),
    subtotalBdt: 1000,
    deliveryFeeBdt: 60,
    totalBdt: 1060,
    items: [
      {
        id: "item-3",
        menuItemId: "pizza-1",
        dishNameSnapshot: "BBQ Chicken Pizza",
        variantLabelSnapshot: '12"',
        unitPriceBdt: 1000,
        quantity: 1,
        lineTotalBdt: 1000,
      },
    ],
  });
  const orderExpired = makeOrder({
    id: "44444444-4444-4444-8444-444444444444",
    orderCode: "SE-4E5F6G",
    status: "pending",
    createdAt: new Date(NOW.getTime() - 60 * 60_000),
    pendingExpiresAt: new Date(NOW.getTime() - 15 * 60_000),
    subtotalBdt: 380,
    deliveryFeeBdt: 60,
    totalBdt: 440,
  });

  const adminOrderStore = makeMemoryAdminOrderStore([
    orderPending,
    orderOldPending,
    orderDeliveredPaid,
    orderExpired,
  ]);

  const purchaseCalls = [];
  const sideEffects = [];

  const srv = await startServer({
    adminAuthStore,
    adminOrderStore,
    allowedOrigins: [ORIGIN],
    now: () => NOW,
    sendMetaPurchase: async (order, ctx) => {
      purchaseCalls.push({ orderCode: order.orderCode, totalBdt: order.totalBdt, ctx });
    },
    onSideEffectsPromise: (p) => sideEffects.push(p),
  });

  try {
    // 1. Unauthenticated requests rejected with 401
    for (const [method, path] of [
      ["GET", "/api/admin/orders"],
      ["GET", `/api/admin/orders/${orderPending.id}`],
      ["PATCH", `/api/admin/orders/${orderPending.id}/status`],
      ["PATCH", `/api/admin/orders/${orderPending.id}/payment`],
      ["GET", "/api/admin/analytics?range=7d"],
    ]) {
      const res = await fetch(`${srv.baseUrl}${path}`, {
        method,
        headers: method === "PATCH" ? { "Content-Type": "application/json", Origin: ORIGIN } : {},
        body: method === "PATCH" ? JSON.stringify({}) : undefined,
      });
      assert.equal(res.status, 401, `${method} ${path} must require admin auth`);
    }

    const cookie = await loginAsAdmin(srv.baseUrl, "owner@saltandember.com", "AdminSecret#2026");

    // 2. Wrong Origin on PATCH rejected with 403 CSRF_FORBIDDEN
    const badOrigin = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ status: "accepted" }),
    });
    assert.equal(badOrigin.status, 403);
    assert.equal((await badOrigin.json()).error, "CSRF_FORBIDDEN");

    // 3. List orders lazy-expires overdue pending order and reports unalerted & counts
    const listRes = await fetch(`${srv.baseUrl}/api/admin/orders?status=all`, {
      headers: { Cookie: cookie },
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.orders.length, 4);
    assert.equal(listBody.counts.pending, 2); // orderPending + orderOldPending (orderExpired auto-cancelled)
    assert.equal(listBody.counts.unalerted, 1);

    const expiredInList = listBody.orders.find((o) => o.id === orderExpired.id);
    assert.equal(expiredInList.status, "cancelled");
    assert.equal(expiredInList.cancelReason, "Expired (unconfirmed)");

    // Filter unalerted=true
    const unalertedRes = await fetch(`${srv.baseUrl}/api/admin/orders?unalerted=true`, {
      headers: { Cookie: cookie },
    });
    assert.equal(unalertedRes.status, 200);
    const unalertedBody = await unalertedRes.json();
    assert.equal(unalertedBody.orders.length, 1);
    assert.equal(unalertedBody.orders[0].orderCode, "SE-7K4M9P");

    // Unfiltered recentPending is still returned even when filtered to delivered or extreme page
    const filteredDeliveredRes = await fetch(
      `${srv.baseUrl}/api/admin/orders?status=delivered&page=9999999999999999999999999`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(filteredDeliveredRes.status, 200);
    const filteredDeliveredBody = await filteredDeliveredRes.json();
    assert.ok(
      filteredDeliveredBody.pagination.page <= 10_000,
      "Extreme page query must be safely clamped",
    );
    assert.equal(
      filteredDeliveredBody.recentPending.length,
      2,
      "recentPending must remain unfiltered so alerts never miss new pending orders",
    );

    // Search q & GET /api/admin/orders/:id 200 OK
    const searchRes = await fetch(`${srv.baseUrl}/api/admin/orders?q=7K4M9P`, {
      headers: { Cookie: cookie },
    });
    assert.equal(searchRes.status, 200);
    assert.equal((await searchRes.json()).orders.length, 1);

    const detailRes = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}`, {
      headers: { Cookie: cookie },
    });
    assert.equal(detailRes.status, 200);
    assert.equal((await detailRes.json()).order.orderCode, "SE-7K4M9P");

    // 4. Invalid UUID returns 400, unknown UUID returns 404
    const badIdRes = await fetch(`${srv.baseUrl}/api/admin/orders/not-a-uuid`, {
      headers: { Cookie: cookie },
    });
    assert.equal(badIdRes.status, 400);

    const missingIdRes = await fetch(
      `${srv.baseUrl}/api/admin/orders/99999999-9999-4999-8999-999999999999`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(missingIdRes.status, 404);

    // 5. Illegal status jump (pending -> delivered) rejected with 400
    const illegalJump = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ status: "delivered" }),
    });
    assert.equal(illegalJump.status, 400);
    assert.equal((await illegalJump.json()).error, "INVALID_TRANSITION");
    assert.equal(purchaseCalls.length, 0);

    // 6. Accept recent order -> fires Meta CAPI Purchase ONCE
    const acceptRes = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ status: "accepted" }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptedBody = await acceptRes.json();
    assert.equal(acceptedBody.order.status, "accepted");
    assert.ok(acceptedBody.order.purchaseSentAt);
    assert.equal(acceptedBody.order.events.at(-1).actorType, "admin");
    assert.equal(acceptedBody.order.events.at(-1).toStatus, "accepted");

    await Promise.allSettled(sideEffects);
    assert.equal(purchaseCalls.length, 1);
    assert.equal(purchaseCalls[0].orderCode, "SE-7K4M9P");
    assert.equal(purchaseCalls[0].totalBdt, 820);
    assert.equal(purchaseCalls[0].ctx.fbp, "fb.1.1700000000.12345");

    // Re-accepting already accepted order -> 400 INVALID_TRANSITION, no duplicate Purchase
    const reAcceptRes = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ status: "accepted" }),
    });
    assert.equal(reAcceptRes.status, 400);
    assert.equal(purchaseCalls.length, 1);

    // Accepting an order >= 7 days old succeeds WITHOUT firing Meta Purchase
    const acceptOldRes = await fetch(
      `${srv.baseUrl}/api/admin/orders/${orderOldPending.id}/status`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
        body: JSON.stringify({ status: "accepted" }),
      },
    );
    assert.equal(acceptOldRes.status, 200);
    const acceptOldBody = await acceptOldRes.json();
    assert.equal(acceptOldBody.order.purchaseSentAt, null);
    await Promise.allSettled(sideEffects);
    assert.equal(purchaseCalls.length, 1, "Orders >= 7d old must NOT fire Meta Purchase");

    // Walk accepted -> rider_on_the_way -> delivered
    const riderRes = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ status: "rider_on_the_way" }),
    });
    assert.equal(riderRes.status, 200);

    const deliveredRes = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ status: "delivered" }),
    });
    assert.equal(deliveredRes.status, 200);
    assert.equal(purchaseCalls.length, 1, "Subsequent transitions must never fire Purchase again");

    // Terminal delivered order cannot be cancelled
    const cancelDelivered = await fetch(
      `${srv.baseUrl}/api/admin/orders/${orderPending.id}/status`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
        body: JSON.stringify({ status: "cancelled", reason: "Too late" }),
      },
    );
    assert.equal(cancelDelivered.status, 400);

    // 7. Independent Payment Received toggle + audit event + idempotent re-toggle + undo
    const payRes = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ paid: true }),
    });
    assert.equal(payRes.status, 200);
    const payBody = await payRes.json();
    assert.ok(payBody.order.paidAt);
    assert.match(payBody.order.events.at(-1).note, /Payment received/i);
    const eventsAfterPaid = payBody.order.events.length;

    // Idempotent re-toggle paid:true must not append duplicate audit row
    const rePayRes = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ paid: true }),
    });
    assert.equal(rePayRes.status, 200);
    assert.equal((await rePayRes.json()).order.events.length, eventsAfterPaid);

    // Undo payment (paid: false) then restore paid: true for analytics checks
    const unpayRes = await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ paid: false }),
    });
    assert.equal(unpayRes.status, 200);
    const unpayBody = await unpayRes.json();
    assert.equal(unpayBody.order.paidAt, null);
    assert.match(unpayBody.order.events.at(-1).note, /unpaid/i);

    await fetch(`${srv.baseUrl}/api/admin/orders/${orderPending.id}/payment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ paid: true }),
    });

    // Cancel accepted order with custom reason
    const cancelOldRes = await fetch(
      `${srv.baseUrl}/api/admin/orders/${orderOldPending.id}/status`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
        body: JSON.stringify({ status: "cancelled", reason: "Customer unreachable" }),
      },
    );
    assert.equal(cancelOldRes.status, 200);
    const cancelOldBody = await cancelOldRes.json();
    assert.equal(cancelOldBody.order.status, "cancelled");
    assert.equal(cancelOldBody.order.cancelReason, "Customer unreachable");
    assert.equal(cancelOldBody.order.events.at(-1).note, "Customer unreachable");

    // Cannot mark cancelled order as paid
    const payCancelled = await fetch(
      `${srv.baseUrl}/api/admin/orders/${orderExpired.id}/payment`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
        body: JSON.stringify({ paid: true }),
      },
    );
    assert.equal(payCancelled.status, 400);

    // 8. Analytics ranges (7d vs all) and invalid range
    const badRange = await fetch(`${srv.baseUrl}/api/admin/analytics?range=99d`, {
      headers: { Cookie: cookie },
    });
    assert.equal(badRange.status, 400);

    const analytics7dRes = await fetch(`${srv.baseUrl}/api/admin/analytics?range=7d`, {
      headers: { Cookie: cookie },
    });
    assert.equal(analytics7dRes.status, 200);
    const a7 = await analytics7dRes.json();
    assert.equal(a7.range, "7d");
    assert.equal(a7.summary.totalOrders, 3); // excludes 8-day-old orderOldPending
    assert.equal(a7.summary.deliveredOrders, 2);
    assert.equal(a7.summary.cancelledOrders, 1);
    assert.equal(a7.summary.collectedRevenueBdt, 820 + 1060);
    assert.equal(a7.summary.pendingCodRevenueBdt, 0);
    assert.equal(a7.topOrderedDishes[0].dishName, "Beef Nachos");
    assert.equal(a7.topOrderedDishes[0].quantity, 2);

    const analyticsAllRes = await fetch(`${srv.baseUrl}/api/admin/analytics?range=all`, {
      headers: { Cookie: cookie },
    });
    assert.equal(analyticsAllRes.status, 200);
    const aAll = await analyticsAllRes.json();
    assert.equal(aAll.summary.totalOrders, 4);
    assert.equal(aAll.summary.cancelledOrders, 2); // orderExpired + orderOldPending cancelled
    assert.equal(aAll.summary.pendingCodRevenueBdt, 0);
    assert.equal(aAll.topOrderedDishes.find((d) => d.dishName === "BBQ Chicken Pizza").quantity, 1);
    assert.equal(
      aAll.topDeliveredDishes.find((d) => d.dishName === "BBQ Chicken Pizza").quantity,
      1,
    );
  } finally {
    await srv.close();
  }
});

test("Phase 4 admin UI pages and sound alert asset wire polling, sound unlock, toasts, title flash, and analytics", () => {
  assert.ok(
    fs.existsSync("public/sounds/new-order.mp3"),
    "Bundled public/sounds/new-order.mp3 must exist",
  );
  assert.ok(
    fs.statSync("public/sounds/new-order.mp3").size > 200,
    "Bundled chime MP3 must be non-empty",
  );

  const ordersPage = fs.readFileSync("app/admin/orders/page.tsx", "utf8");
  assert.match(ordersPage, /\/api\/admin\/orders/);
  assert.match(ordersPage, /visibilitychange/);
  assert.match(ordersPage, /Sound Alerts|Enable Sound/i);
  assert.match(ordersPage, /Payment Received/i);
  assert.match(ordersPage, /document\.title/);
  assert.match(ordersPage, /recentPending/, "New order alerts must diff against unfiltered recentPending");
  assert.match(ordersPage, /Escape/, "Cancel modal must support Escape key dismissal");
  assert.match(ordersPage, /requestSeqRef/, "Orders page must guard against out-of-order responses");

  const analyticsPage = fs.readFileSync("app/admin/analytics/page.tsx", "utf8");
  assert.match(analyticsPage, /\/api\/admin\/analytics/);
  assert.match(analyticsPage, /7d/);
  assert.match(analyticsPage, /30d/);
  assert.match(analyticsPage, /all/);
  assert.match(analyticsPage, /Top Ordered|Top Delivered/i);
  assert.match(analyticsPage, /AbortController/, "Analytics page must abort superseded range fetches");
});

test("sendMetaPurchaseEvent dispatches Meta CAPI Purchase payload and never breaks order acceptance on failure", async () => {
  const { sendMetaPurchaseEvent } = await import("../backend/src/services/notifications.ts");

  const prevPixel = process.env.META_PIXEL_ID;
  const prevToken = process.env.META_CAPI_TOKEN;
  const prevFetch = globalThis.fetch;

  const captured = [];
  process.env.META_PIXEL_ID = "1234567890";
  process.env.META_CAPI_TOKEN = "test-capi-token";
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
  };

  try {
    const sample = makeOrder({ orderCode: "SE-5P6Q7R", totalBdt: 920 });
    await sendMetaPurchaseEvent(
      {
        ...sample,
        paidAt: null,
        pendingExpiresAt: sample.pendingExpiresAt.toISOString(),
        createdAt: sample.createdAt.toISOString(),
        updatedAt: sample.updatedAt.toISOString(),
      },
      {
        phoneE164: "+8801712345678",
        fbp: "fb.1.1700000000.12345",
        fbc: "fb.1.1700000000.abcde",
        clientIp: "103.10.20.30",
        userAgent: "Mozilla/5.0 Mobile",
        eventSourceUrl: "https://saltandember.com/",
      },
    );

    assert.equal(captured.length, 1);
    assert.match(captured[0].url, /\/1234567890\/events$/);
    const ev = captured[0].body.data[0];
    assert.equal(ev.event_name, "Purchase");
    assert.equal(ev.event_id, "purchase_SE-5P6Q7R");
    assert.equal(ev.custom_data.currency, "BDT");
    assert.equal(ev.custom_data.value, 920);
    assert.equal(ev.custom_data.order_id, "SE-5P6Q7R");
    assert.equal(ev.custom_data.num_items, 2);
    assert.equal(ev.user_data.fbp, "fb.1.1700000000.12345");
    assert.ok(Array.isArray(ev.user_data.ph) && ev.user_data.ph[0].length === 64);

    // Network failure or 500 must be caught cleanly (never throw unhandled rejection)
    globalThis.fetch = async () => {
      throw new Error("Simulated Meta outage");
    };
    await assert.doesNotReject(() =>
      sendMetaPurchaseEvent(
        {
          ...sample,
          paidAt: null,
          pendingExpiresAt: sample.pendingExpiresAt.toISOString(),
          createdAt: sample.createdAt.toISOString(),
          updatedAt: sample.updatedAt.toISOString(),
        },
        {
          phoneE164: "+8801712345678",
          fbp: null,
          fbc: null,
          clientIp: undefined,
          userAgent: "Mozilla/5.0 Mobile",
          eventSourceUrl: "https://saltandember.com/",
        },
      ),
    );
  } finally {
    globalThis.fetch = prevFetch;
    if (prevPixel === undefined) delete process.env.META_PIXEL_ID;
    else process.env.META_PIXEL_ID = prevPixel;
    if (prevToken === undefined) delete process.env.META_CAPI_TOKEN;
    else process.env.META_CAPI_TOKEN = prevToken;
  }
});
