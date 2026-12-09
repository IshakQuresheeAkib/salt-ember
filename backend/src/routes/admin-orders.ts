import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { Router, type NextFunction, type Request, type Response } from "express";
import {
  canTransitionOrderStatus,
  isPurchaseEligible,
  isValidAnalyticsRange,
  isValidOrderStatus,
  isValidUuid,
  type AdminAnalyticsDto,
  type AdminOrderDateFilter,
  type AdminOrderDto,
  type AdminOrdersListResponse,
  type AdminOrderStatusFilter,
  type AnalyticsRange,
  type DishAnalyticsRow,
  type OrderStatus,
} from "../../../shared/orders";
import { getDb } from "../db/client";
import { orderItems, orders, orderStatusEvents } from "../db/schema";
import type { AdminRequest } from "../middleware/auth-admin";
import {
  sendMetaPurchaseEvent,
  type MetaEventContext,
} from "../services/notifications";

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UNALERTED_GRACE_MS = 15_000;
const ACTIVE_STATUSES: OrderStatus[] = ["pending", "accepted", "rider_on_the_way"];

export interface AdminOrderListFilters {
  status: AdminOrderStatusFilter;
  since: Date | null;
  unalertedOnly: boolean;
  q: string | null;
  page: number;
  limit: number;
}

export type TransitionOrderResult =
  | {
      kind: "updated";
      order: AdminOrderDto;
      shouldFirePurchase: boolean;
      metaContext: Omit<MetaEventContext, "eventSourceUrl">;
    }
  | { kind: "not_found" }
  | { kind: "invalid_transition"; from: OrderStatus; to: OrderStatus };

export type UpdatePaymentResult =
  | { kind: "updated"; order: AdminOrderDto }
  | { kind: "not_found" }
  | { kind: "cancelled_order" };

export interface AdminOrderStore {
  listOrders(filters: AdminOrderListFilters, now: Date): Promise<AdminOrdersListResponse>;
  getOrderById(orderId: string, now: Date): Promise<AdminOrderDto | null>;
  transitionOrderStatus(
    orderId: string,
    nextStatus: OrderStatus,
    opts: { adminId: string; reason: string | null; note: string | null },
    now: Date,
  ): Promise<TransitionOrderResult>;
  updateOrderPayment(
    orderId: string,
    paid: boolean,
    adminId: string,
    now: Date,
  ): Promise<UpdatePaymentResult>;
  getAnalytics(
    range: AnalyticsRange,
    since: Date | null,
    now: Date,
  ): Promise<AdminAnalyticsDto>;
}

function toPhoneDisplay(phoneE164: string): string {
  return phoneE164.startsWith("+88") ? phoneE164.slice(3) : phoneE164;
}

function mapDbOrderToAdmin(
  orderRow: typeof orders.$inferSelect,
  itemRows: Array<typeof orderItems.$inferSelect>,
  eventRows: Array<typeof orderStatusEvents.$inferSelect>,
): AdminOrderDto {
  return {
    id: orderRow.id,
    orderCode: orderRow.orderCode,
    customerId: orderRow.customerId,
    customerName: orderRow.customerName,
    customerPhoneDisplay: toPhoneDisplay(orderRow.customerPhoneE164),
    customerPhoneE164: orderRow.customerPhoneE164,
    isSylhetCityCorp: orderRow.isSylhetCityCorp,
    sccWardNumber: orderRow.sccWardNumber,
    deliveryAddress: orderRow.deliveryAddress,
    deliveryNotes: orderRow.deliveryNotes,
    status: orderRow.status,
    cancelReason: orderRow.cancelReason,
    subtotalBdt: orderRow.subtotalBdt,
    deliveryFeeBdt: orderRow.deliveryFeeBdt,
    totalBdt: orderRow.totalBdt,
    deliveryFeePendingCall: orderRow.deliveryFeePendingCall,
    paymentMethod: "cod",
    paidAt: orderRow.paidAt ? orderRow.paidAt.toISOString() : null,
    pendingExpiresAt: orderRow.pendingExpiresAt.toISOString(),
    purchaseSentAt: orderRow.purchaseSentAt ? orderRow.purchaseSentAt.toISOString() : null,
    alertedAt: orderRow.alertedAt ? orderRow.alertedAt.toISOString() : null,
    alertError: orderRow.alertError,
    createdAt: orderRow.createdAt.toISOString(),
    updatedAt: orderRow.updatedAt.toISOString(),
    items: itemRows.map((i) => ({
      id: i.id,
      menuItemId: i.menuItemId,
      dishNameSnapshot: i.dishNameSnapshot,
      variantLabelSnapshot: i.variantLabelSnapshot,
      unitPriceBdt: i.unitPriceBdt,
      quantity: i.quantity,
      lineTotalBdt: i.lineTotalBdt,
    })),
    events: eventRows.map((e) => ({
      id: e.id,
      actorType: e.actorType,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

function startOfDhakaDay(now: Date): Date {
  const dhaka = new Date(now.getTime() + DHAKA_OFFSET_MS);
  dhaka.setUTCHours(0, 0, 0, 0);
  return new Date(dhaka.getTime() - DHAKA_OFFSET_MS);
}

function resolveDateFilterSince(filter: AdminOrderDateFilter, now: Date): Date | null {
  if (filter === "today") return startOfDhakaDay(now);
  if (filter === "7d") return new Date(now.getTime() - 7 * DAY_MS);
  if (filter === "30d") return new Date(now.getTime() - 30 * DAY_MS);
  return null;
}

function resolveAnalyticsSince(range: AnalyticsRange, now: Date): Date | null {
  if (range === "7d") return new Date(now.getTime() - 7 * DAY_MS);
  if (range === "30d") return new Date(now.getTime() - 30 * DAY_MS);
  return null;
}

function unalertedPredicate(now: Date): SQL {
  const cutoff = new Date(now.getTime() - UNALERTED_GRACE_MS);
  return or(
    isNotNull(orders.alertError),
    and(isNull(orders.alertedAt), lte(orders.createdAt, cutoff)),
  )!;
}

export function createDbAdminOrderStore(): AdminOrderStore {
  async function expireAllOverduePending(
    dbOrTx: ReturnType<typeof getDb>,
    now: Date,
  ): Promise<void> {
    const expired = await dbOrTx
      .update(orders)
      .set({
        status: "cancelled",
        cancelReason: "Expired (unconfirmed)",
        updatedAt: now,
      })
      .where(and(eq(orders.status, "pending"), lte(orders.pendingExpiresAt, now)))
      .returning({ id: orders.id });

    if (expired.length > 0) {
      await dbOrTx.insert(orderStatusEvents).values(
        expired.map((row) => ({
          orderId: row.id,
          actorType: "system" as const,
          fromStatus: "pending" as const,
          toStatus: "cancelled" as const,
          note: "Expired (unconfirmed)",
          createdAt: now,
        })),
      );
    }
  }

  async function expireSingleIfOverdue(
    tx: ReturnType<typeof getDb>,
    row: typeof orders.$inferSelect,
    now: Date,
  ): Promise<typeof orders.$inferSelect> {
    if (row.status !== "pending" || row.pendingExpiresAt.getTime() > now.getTime()) {
      return row;
    }
    const [expired] = await tx
      .update(orders)
      .set({
        status: "cancelled",
        cancelReason: "Expired (unconfirmed)",
        updatedAt: now,
      })
      .where(and(eq(orders.id, row.id), eq(orders.status, "pending")))
      .returning();

    if (!expired) return row;

    await tx.insert(orderStatusEvents).values({
      orderId: row.id,
      actorType: "system",
      fromStatus: "pending",
      toStatus: "cancelled",
      note: "Expired (unconfirmed)",
      createdAt: now,
    });
    return expired;
  }

  async function hydrateOrders(
    dbOrTx: ReturnType<typeof getDb>,
    orderRows: Array<typeof orders.$inferSelect>,
  ): Promise<AdminOrderDto[]> {
    if (orderRows.length === 0) return [];
    const ids = orderRows.map((o) => o.id);
    const [allItems, allEvents] = await Promise.all([
      dbOrTx.select().from(orderItems).where(inArray(orderItems.orderId, ids)),
      dbOrTx
        .select()
        .from(orderStatusEvents)
        .where(inArray(orderStatusEvents.orderId, ids))
        .orderBy(asc(orderStatusEvents.id)),
    ]);

    const itemsByOrder = new Map<string, Array<typeof orderItems.$inferSelect>>();
    for (const item of allItems) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }

    const eventsByOrder = new Map<string, Array<typeof orderStatusEvents.$inferSelect>>();
    for (const ev of allEvents) {
      const list = eventsByOrder.get(ev.orderId) ?? [];
      list.push(ev);
      eventsByOrder.set(ev.orderId, list);
    }

    return orderRows.map((row) =>
      mapDbOrderToAdmin(row, itemsByOrder.get(row.id) ?? [], eventsByOrder.get(row.id) ?? []),
    );
  }

  return {
    async listOrders(filters, now) {
      const db = getDb();
      await db.transaction(async (tx) => {
        await expireAllOverduePending(tx as unknown as ReturnType<typeof getDb>, now);
      });

      const conditions: SQL[] = [];
      if (filters.status === "active") {
        conditions.push(inArray(orders.status, ACTIVE_STATUSES));
      } else if (filters.status !== "all") {
        conditions.push(eq(orders.status, filters.status));
      }
      if (filters.since) {
        conditions.push(gte(orders.createdAt, filters.since));
      }
      if (filters.unalertedOnly) {
        conditions.push(unalertedPredicate(now));
      }
      if (filters.q) {
        const pattern = `%${filters.q.replace(/[%_\\]/g, "\\$&")}%`;
        conditions.push(
          or(
            ilike(orders.orderCode, pattern),
            ilike(orders.customerName, pattern),
            ilike(orders.customerPhoneE164, pattern),
          )!,
        );
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
      const offset = (filters.page - 1) * filters.limit;

      const [pageRows, totalRow, countsRow, recentPendingRows] = await Promise.all([
        db
          .select()
          .from(orders)
          .where(whereClause)
          .orderBy(desc(orders.createdAt), desc(orders.id))
          .limit(filters.limit)
          .offset(offset),
        db
          .select({ total: sql<number>`count(*)::int` })
          .from(orders)
          .where(whereClause),
        db
          .select({
            pending: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'pending')::int`,
            active: sql<number>`count(*) FILTER (WHERE ${orders.status} IN ('pending', 'accepted', 'rider_on_the_way'))::int`,
            unalerted: sql<number>`count(*) FILTER (WHERE ${unalertedPredicate(now)})::int`,
          })
          .from(orders),
        db
          .select({
            id: orders.id,
            orderCode: orders.orderCode,
            customerName: orders.customerName,
            totalBdt: orders.totalBdt,
          })
          .from(orders)
          .where(eq(orders.status, "pending"))
          .orderBy(desc(orders.createdAt), desc(orders.id))
          .limit(20),
      ]);

      const hydrated = await hydrateOrders(db, pageRows);
      const total = totalRow[0]?.total ?? 0;
      const totalPages = Math.max(1, Math.ceil(total / filters.limit));

      return {
        orders: hydrated,
        pagination: {
          page: filters.page,
          limit: filters.limit,
          total,
          totalPages,
        },
        counts: {
          pending: countsRow[0]?.pending ?? 0,
          active: countsRow[0]?.active ?? 0,
          unalerted: countsRow[0]?.unalerted ?? 0,
        },
        recentPending: recentPendingRows,
        serverTime: now.toISOString(),
      };
    },

    async getOrderById(orderId, now) {
      return getDb().transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .for("update")
          .limit(1);
        if (!row) return null;

        const current = await expireSingleIfOverdue(
          tx as unknown as ReturnType<typeof getDb>,
          row,
          now,
        );
        const [dto] = await hydrateOrders(tx as unknown as ReturnType<typeof getDb>, [current]);
        return dto ?? null;
      });
    },

    async transitionOrderStatus(orderId, nextStatus, opts, now) {
      return getDb().transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .for("update")
          .limit(1);
        if (!row) return { kind: "not_found" };

        const current = await expireSingleIfOverdue(
          tx as unknown as ReturnType<typeof getDb>,
          row,
          now,
        );

        if (!canTransitionOrderStatus(current.status, nextStatus)) {
          return { kind: "invalid_transition", from: current.status, to: nextStatus };
        }

        const cancelReason =
          nextStatus === "cancelled" ? opts.reason || "Cancelled by admin" : current.cancelReason;
        const shouldFirePurchase =
          nextStatus === "accepted" &&
          isPurchaseEligible(current.createdAt, current.purchaseSentAt, now);

        const [updated] = await tx
          .update(orders)
          .set({
            status: nextStatus,
            cancelReason,
            purchaseSentAt: shouldFirePurchase ? now : current.purchaseSentAt,
            updatedAt: now,
          })
          .where(and(eq(orders.id, current.id), eq(orders.status, current.status)))
          .returning();

        if (!updated) {
          return { kind: "invalid_transition", from: current.status, to: nextStatus };
        }

        await tx.insert(orderStatusEvents).values({
          orderId: updated.id,
          actorType: "admin",
          actorId: opts.adminId,
          fromStatus: current.status,
          toStatus: nextStatus,
          note: nextStatus === "cancelled" ? cancelReason : opts.note,
          createdAt: now,
        });

        const [dto] = await hydrateOrders(tx as unknown as ReturnType<typeof getDb>, [updated]);
        return {
          kind: "updated",
          order: dto,
          shouldFirePurchase,
          metaContext: {
            phoneE164: updated.customerPhoneE164,
            fbp: updated.fbp,
            fbc: updated.fbc,
            clientIp: updated.clientIp ?? undefined,
            userAgent: updated.userAgent || "SaltAndEmber/1.0",
          },
        };
      });
    },

    async updateOrderPayment(orderId, paid, adminId, now) {
      return getDb().transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, orderId))
          .for("update")
          .limit(1);
        if (!row) return { kind: "not_found" };

        const current = await expireSingleIfOverdue(
          tx as unknown as ReturnType<typeof getDb>,
          row,
          now,
        );

        if (paid && current.status === "cancelled") {
          return { kind: "cancelled_order" };
        }

        const wasPaid = current.paidAt !== null;
        let finalRow = current;

        if (wasPaid !== paid) {
          const [updated] = await tx
            .update(orders)
            .set({
              paidAt: paid ? now : null,
              updatedAt: now,
            })
            .where(eq(orders.id, current.id))
            .returning();
          if (updated) finalRow = updated;

          await tx.insert(orderStatusEvents).values({
            orderId: current.id,
            actorType: "admin",
            actorId: adminId,
            fromStatus: current.status,
            toStatus: current.status,
            note: paid ? "Payment received (COD)" : "Payment marked unpaid",
            createdAt: now,
          });
        }

        const [dto] = await hydrateOrders(tx as unknown as ReturnType<typeof getDb>, [finalRow]);
        return { kind: "updated", order: dto };
      });
    },

    async getAnalytics(range, since, now) {
      const db = getDb();
      await db.transaction(async (tx) => {
        await expireAllOverduePending(tx as unknown as ReturnType<typeof getDb>, now);
      });

      const windowCond = since ? gte(orders.createdAt, since) : undefined;

      const [summaryRows, topOrderedRows, topDeliveredRows] = await Promise.all([
        db
          .select({
            totalOrders: sql<number>`count(*)::int`,
            pendingOrders: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'pending')::int`,
            acceptedOrders: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'accepted')::int`,
            riderOnTheWayOrders: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'rider_on_the_way')::int`,
            deliveredOrders: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'delivered')::int`,
            cancelledOrders: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'cancelled')::int`,
            collectedRevenueBdt: sql<number>`coalesce(sum(${orders.totalBdt}) FILTER (WHERE ${orders.paidAt} IS NOT NULL AND ${orders.status} <> 'cancelled'), 0)::int`,
            pendingCodRevenueBdt: sql<number>`coalesce(sum(${orders.totalBdt}) FILTER (WHERE ${orders.paidAt} IS NULL AND ${orders.status} <> 'cancelled'), 0)::int`,
            deliveredRevenueBdt: sql<number>`coalesce(sum(${orders.totalBdt}) FILTER (WHERE ${orders.status} = 'delivered'), 0)::int`,
            nonCancelledCount: sql<number>`count(*) FILTER (WHERE ${orders.status} <> 'cancelled')::int`,
            nonCancelledRevenueBdt: sql<number>`coalesce(sum(${orders.totalBdt}) FILTER (WHERE ${orders.status} <> 'cancelled'), 0)::int`,
          })
          .from(orders)
          .where(windowCond),
        db
          .select({
            dishName: orderItems.dishNameSnapshot,
            menuItemId: sql<string | null>`max(${orderItems.menuItemId})`,
            quantity: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int`,
            orderCount: sql<number>`count(DISTINCT ${orderItems.orderId})::int`,
            revenueBdt: sql<number>`coalesce(sum(${orderItems.lineTotalBdt}), 0)::int`,
          })
          .from(orderItems)
          .innerJoin(orders, eq(orderItems.orderId, orders.id))
          .where(windowCond ? and(windowCond, ne(orders.status, "cancelled")) : ne(orders.status, "cancelled"))
          .groupBy(orderItems.dishNameSnapshot)
          .orderBy(
            desc(sql`sum(${orderItems.quantity})`),
            desc(sql`sum(${orderItems.lineTotalBdt})`),
          )
          .limit(10),
        db
          .select({
            dishName: orderItems.dishNameSnapshot,
            menuItemId: sql<string | null>`max(${orderItems.menuItemId})`,
            quantity: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int`,
            orderCount: sql<number>`count(DISTINCT ${orderItems.orderId})::int`,
            revenueBdt: sql<number>`coalesce(sum(${orderItems.lineTotalBdt}), 0)::int`,
          })
          .from(orderItems)
          .innerJoin(orders, eq(orderItems.orderId, orders.id))
          .where(windowCond ? and(windowCond, eq(orders.status, "delivered")) : eq(orders.status, "delivered"))
          .groupBy(orderItems.dishNameSnapshot)
          .orderBy(
            desc(sql`sum(${orderItems.quantity})`),
            desc(sql`sum(${orderItems.lineTotalBdt})`),
          )
          .limit(10),
      ]);

      const s = summaryRows[0];
      const nonCancelledCount = s?.nonCancelledCount ?? 0;
      const nonCancelledRevenueBdt = s?.nonCancelledRevenueBdt ?? 0;

      const mapDish = (row: {
        dishName: string;
        menuItemId: string | null;
        quantity: number;
        orderCount: number;
        revenueBdt: number;
      }): DishAnalyticsRow => ({
        dishName: row.dishName,
        menuItemId: row.menuItemId,
        quantity: row.quantity,
        orderCount: row.orderCount,
        revenueBdt: row.revenueBdt,
      });

      return {
        range,
        generatedAt: now.toISOString(),
        summary: {
          totalOrders: s?.totalOrders ?? 0,
          pendingOrders: s?.pendingOrders ?? 0,
          acceptedOrders: s?.acceptedOrders ?? 0,
          riderOnTheWayOrders: s?.riderOnTheWayOrders ?? 0,
          deliveredOrders: s?.deliveredOrders ?? 0,
          cancelledOrders: s?.cancelledOrders ?? 0,
          collectedRevenueBdt: s?.collectedRevenueBdt ?? 0,
          pendingCodRevenueBdt: s?.pendingCodRevenueBdt ?? 0,
          deliveredRevenueBdt: s?.deliveredRevenueBdt ?? 0,
          averageOrderValueBdt:
            nonCancelledCount > 0 ? Math.round(nonCancelledRevenueBdt / nonCancelledCount) : 0,
        },
        topOrderedDishes: topOrderedRows.map(mapDish),
        topDeliveredDishes: topDeliveredRows.map(mapDish),
      };
    },
  };
}

export interface AdminOrdersRouterOptions {
  requireAdmin: (req: AdminRequest, res: Response, next: NextFunction) => Promise<void>;
  csrfGuard: (req: Request, res: Response, next: NextFunction) => void;
  store?: AdminOrderStore;
  sendMetaPurchase?: (order: AdminOrderDto, ctx: MetaEventContext) => Promise<void>;
  onSideEffectsPromise?: (promise: Promise<void>) => void;
  now?: () => Date;
}

export function createAdminOrdersRouter(options: AdminOrdersRouterOptions) {
  const store = options.store ?? createDbAdminOrderStore();
  const now = options.now ?? (() => new Date());
  const sendMetaPurchase = options.sendMetaPurchase ?? sendMetaPurchaseEvent;
  const { requireAdmin, csrfGuard } = options;

  const router = Router();

  router.use((_req, res: Response, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get("/orders", requireAdmin, async (req: AdminRequest, res) => {
    try {
      const rawStatus = typeof req.query.status === "string" ? req.query.status.trim() : "all";
      let status: AdminOrderStatusFilter = "all";
      if (rawStatus === "all" || rawStatus === "active" || isValidOrderStatus(rawStatus)) {
        status = rawStatus;
      } else {
        res.status(400).json({ error: "INVALID_STATUS_FILTER" });
        return;
      }

      const rawDate = typeof req.query.date === "string" ? req.query.date.trim() : "all";
      let dateFilter: AdminOrderDateFilter = "all";
      if (rawDate === "today" || rawDate === "7d" || rawDate === "30d" || rawDate === "all") {
        dateFilter = rawDate;
      } else {
        res.status(400).json({ error: "INVALID_DATE_FILTER" });
        return;
      }

      const unalertedOnly = req.query.unalerted === "true";
      const rawQ = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
      const pageRaw = Number(req.query.page ?? 1);
      const limitRaw = Number(req.query.limit ?? 20);
      const page =
        Number.isSafeInteger(pageRaw) && pageRaw >= 1 ? Math.min(pageRaw, 10_000) : 1;
      const limit =
        Number.isSafeInteger(limitRaw) && limitRaw >= 1 ? Math.min(limitRaw, 50) : 20;

      const current = now();
      const result = await store.listOrders(
        {
          status,
          since: resolveDateFilterSince(dateFilter, current),
          unalertedOnly,
          q: rawQ || null,
          page,
          limit,
        },
        current,
      );
      res.status(200).json(result);
    } catch (error) {
      console.error("[api] GET /api/admin/orders failed:", error);
      res.status(503).json({ error: "ADMIN_ORDERS_UNAVAILABLE" });
    }
  });

  router.get("/orders/:id", requireAdmin, async (req: AdminRequest, res) => {
    try {
      const orderId = String(req.params.id ?? "");
      if (!isValidUuid(orderId)) {
        res.status(400).json({ error: "INVALID_ORDER_ID" });
        return;
      }

      const order = await store.getOrderById(orderId, now());
      if (!order) {
        res.status(404).json({ error: "ORDER_NOT_FOUND" });
        return;
      }

      res.status(200).json({ order });
    } catch (error) {
      console.error("[api] GET /api/admin/orders/:id failed:", error);
      res.status(503).json({ error: "ADMIN_ORDERS_UNAVAILABLE" });
    }
  });

  router.patch("/orders/:id/status", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const orderId = String(req.params.id ?? "");
      if (!isValidUuid(orderId)) {
        res.status(400).json({ error: "INVALID_ORDER_ID" });
        return;
      }

      const nextStatus = req.body?.status;
      if (!isValidOrderStatus(nextStatus)) {
        res.status(400).json({ error: "INVALID_STATUS", message: "Invalid target order status" });
        return;
      }

      const reason =
        typeof req.body?.reason === "string" && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 200)
          : null;
      const note =
        typeof req.body?.note === "string" && req.body.note.trim()
          ? req.body.note.trim().slice(0, 200)
          : null;

      const result = await store.transitionOrderStatus(
        orderId,
        nextStatus,
        { adminId: req.admin!.id, reason, note },
        now(),
      );

      if (result.kind === "not_found") {
        res.status(404).json({ error: "ORDER_NOT_FOUND" });
        return;
      }
      if (result.kind === "invalid_transition") {
        res.status(400).json({
          error: "INVALID_TRANSITION",
          from: result.from,
          to: result.to,
          message: `Cannot transition order from ${result.from} to ${result.to}.`,
        });
        return;
      }

      res.status(200).json({ order: result.order });

      if (result.shouldFirePurchase) {
        const origin =
          process.env.SITE_URL ||
          process.env.NEXT_PUBLIC_SITE_URL ||
          req.get("origin") ||
          "https://saltandember.com";
        const purchasePromise = sendMetaPurchase(result.order, {
          ...result.metaContext,
          eventSourceUrl: `${origin.replace(/\/+$/, "")}/`,
        }).catch((err) => {
          console.error("[admin-orders] Meta CAPI Purchase dispatch failed:", err);
        });
        options.onSideEffectsPromise?.(purchasePromise);
      }
    } catch (error) {
      console.error("[api] PATCH /api/admin/orders/:id/status failed:", error);
      res.status(503).json({ error: "ADMIN_ORDERS_UNAVAILABLE" });
    }
  });

  router.patch("/orders/:id/payment", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const orderId = String(req.params.id ?? "");
      if (!isValidUuid(orderId)) {
        res.status(400).json({ error: "INVALID_ORDER_ID" });
        return;
      }

      if (typeof req.body?.paid !== "boolean") {
        res.status(400).json({ error: "INVALID_INPUT", message: "paid must be a boolean" });
        return;
      }

      const result = await store.updateOrderPayment(orderId, req.body.paid, req.admin!.id, now());
      if (result.kind === "not_found") {
        res.status(404).json({ error: "ORDER_NOT_FOUND" });
        return;
      }
      if (result.kind === "cancelled_order") {
        res.status(400).json({
          error: "CANNOT_MARK_CANCELLED_PAID",
          message: "Cancelled orders cannot be marked as paid.",
        });
        return;
      }

      res.status(200).json({ order: result.order });
    } catch (error) {
      console.error("[api] PATCH /api/admin/orders/:id/payment failed:", error);
      res.status(503).json({ error: "ADMIN_ORDERS_UNAVAILABLE" });
    }
  });

  router.get("/analytics", requireAdmin, async (req: AdminRequest, res) => {
    try {
      const rawRange = typeof req.query.range === "string" ? req.query.range.trim() : "7d";
      if (!isValidAnalyticsRange(rawRange)) {
        res.status(400).json({ error: "INVALID_RANGE", message: "range must be 7d, 30d, or all" });
        return;
      }

      const current = now();
      const analytics = await store.getAnalytics(
        rawRange,
        resolveAnalyticsSince(rawRange, current),
        current,
      );
      res.status(200).json(analytics);
    } catch (error) {
      console.error("[api] GET /api/admin/analytics failed:", error);
      res.status(503).json({ error: "ANALYTICS_UNAVAILABLE" });
    }
  });

  return router;
}
