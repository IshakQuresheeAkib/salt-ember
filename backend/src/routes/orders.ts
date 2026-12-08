import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { Router, type Response } from "express";
import { normalizeBdPhone } from "../../../shared/bd-phone";
import {
  DEFAULT_STORE_SETTINGS,
  isStoreOpenNow,
  type StoreSettingsDto,
} from "../../../shared/menu";
import {
  canonicalOrderRequestString,
  computeDeliveryFee,
  CROCKFORD_ALPHABET,
  isValidOrderCode,
  normalizeOrderCode,
  validateCreateOrderInput,
  type NormalizedCreateOrderInput,
  type OrderStatus,
  type PriceChangedItemDetail,
  type PublicOrderDto,
} from "../../../shared/orders";
import { getDb } from "../db/client";
import {
  customers,
  menuCategories,
  menuItems,
  menuItemVariants,
  orderItems,
  orders,
  orderStatusEvents,
  restaurantSettings,
} from "../db/schema";
import { createCsrfGuard } from "../middleware/csrf";
import { createRateLimiter } from "../middleware/rate-limit";
import {
  sendMetaOrderPlacedEvent,
  sendTelegramOrderAlert,
  verifyTurnstileToken,
  type AlertOutcome,
} from "../services/notifications";

const PENDING_EXPIRY_MS = 45 * 60 * 1000;
const MAX_PENDING_PER_CUSTOMER = 3;
const ORDER_RATE_WINDOW_MS = 10 * 60 * 1000;
const ORDER_RATE_MAX_IP = 5;
const ORDER_RATE_MAX_PHONE = 3;
const LOOKUP_RATE_MAX_IP = 60;
const CANCEL_RATE_MAX_IP = 10;

export function generateOrderCode(): string {
  const bytes = randomBytes(6);
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += CROCKFORD_ALPHABET[bytes[i] & 31];
  }
  return `SE-${suffix}`;
}

export interface CreateOrderMeta {
  requestHash: string;
  clientIp: string | null;
  userAgent: string | null;
}

export type CreateOrderTxResult =
  | { kind: "created"; order: PublicOrderDto; orderId: string }
  | { kind: "deduplicated"; order: PublicOrderDto; orderId: string }
  | { kind: "idempotency_conflict" }
  | { kind: "store_closed"; message: string | null }
  | { kind: "too_many_pending" }
  | { kind: "item_unavailable"; itemId: string }
  | {
      kind: "price_changed";
      expectedSubtotalBdt: number | null;
      actualSubtotalBdt: number;
      actualDeliveryFeeBdt: number;
      actualTotalBdt: number;
      items: PriceChangedItemDetail[];
    }
  | { kind: "min_order_not_met"; minOrderBdt: number };

export type CancelOrderResult =
  | { kind: "cancelled"; order: PublicOrderDto }
  | { kind: "not_found" }
  | { kind: "cannot_cancel"; status: OrderStatus };

export interface OrderStore {
  getSettings(): Promise<StoreSettingsDto>;
  createOrderTransaction(
    input: NormalizedCreateOrderInput,
    meta: CreateOrderMeta,
    now: Date,
    generateCode: () => string,
  ): Promise<CreateOrderTxResult>;
  recordAlertOutcome(orderId: string, outcome: AlertOutcome, at: Date): Promise<void>;
  findPublicOrder(
    orderCode: string,
    phoneE164: string,
    now: Date,
  ): Promise<PublicOrderDto | null>;
  cancelOrderByCustomer(
    orderCode: string,
    phoneE164: string,
    reason: string | null,
    now: Date,
  ): Promise<CancelOrderResult>;
}

function toPhoneDisplay(phoneE164: string): string {
  return phoneE164.startsWith("+88") ? phoneE164.slice(3) : phoneE164;
}

function mapDbOrderToPublic(
  orderRow: typeof orders.$inferSelect,
  itemRows: Array<typeof orderItems.$inferSelect>,
  eventRows: Array<typeof orderStatusEvents.$inferSelect>,
): PublicOrderDto {
  return {
    orderCode: orderRow.orderCode,
    customerName: orderRow.customerName,
    customerPhoneDisplay: toPhoneDisplay(orderRow.customerPhoneE164),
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

function settingsFromRow(row: typeof restaurantSettings.$inferSelect | undefined): StoreSettingsDto {
  if (!row) return DEFAULT_STORE_SETTINGS;
  return {
    storeStatusMode: row.storeStatusMode,
    closedMessage: row.closedMessage,
    storeHours: row.storeHours,
    sccDeliveryFeeBdt: row.sccDeliveryFeeBdt,
    freeDeliveryMinBdt: row.freeDeliveryMinBdt,
    minOrderBdt: row.minOrderBdt,
  };
}

export function createDbOrderStore(): OrderStore {
  async function loadPublicOrderById(
    dbOrTx: ReturnType<typeof getDb>,
    orderRow: typeof orders.$inferSelect,
  ): Promise<PublicOrderDto> {
    const [items, events] = await Promise.all([
      dbOrTx.select().from(orderItems).where(eq(orderItems.orderId, orderRow.id)),
      dbOrTx
        .select()
        .from(orderStatusEvents)
        .where(eq(orderStatusEvents.orderId, orderRow.id))
        .orderBy(asc(orderStatusEvents.id)),
    ]);
    return mapDbOrderToPublic(orderRow, items, events);
  }

  return {
    async getSettings() {
      const rows = await getDb()
        .select()
        .from(restaurantSettings)
        .where(eq(restaurantSettings.id, 1))
        .limit(1);
      return settingsFromRow(rows[0]);
    },

    async createOrderTransaction(input, meta, now, generateCode) {
      return getDb().transaction(async (tx) => {
        // Lock existing customer row if present WITHOUT mutating profile fields yet
        const [existingCustomer] = await tx
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.phoneE164, input.customerPhoneE164))
          .for("update")
          .limit(1);

        if (existingCustomer) {
          const [existingOrder] = await tx
            .select()
            .from(orders)
            .where(
              and(
                eq(orders.customerId, existingCustomer.id),
                eq(orders.idempotencyKey, input.idempotencyKey),
              ),
            )
            .limit(1);

          if (existingOrder) {
            if (existingOrder.requestHash === meta.requestHash) {
              const dto = await loadPublicOrderById(
                tx as unknown as ReturnType<typeof getDb>,
                existingOrder,
              );
              return { kind: "deduplicated", order: dto, orderId: existingOrder.id };
            }
            return { kind: "idempotency_conflict" };
          }
        }

        const settingsRows = await tx
          .select()
          .from(restaurantSettings)
          .where(eq(restaurantSettings.id, 1))
          .limit(1);
        const settings = settingsFromRow(settingsRows[0]);

        const openState = isStoreOpenNow(settings, now);
        if (!openState.isOpen) {
          return { kind: "store_closed", message: openState.message };
        }

        if (existingCustomer) {
          // Lazy-expire stale pending orders for this customer
          const expired = await tx
            .update(orders)
            .set({
              status: "cancelled",
              cancelReason: "Expired (unconfirmed)",
              updatedAt: now,
            })
            .where(
              and(
                eq(orders.customerId, existingCustomer.id),
                eq(orders.status, "pending"),
                lte(orders.pendingExpiresAt, now),
              ),
            )
            .returning({ id: orders.id });

          if (expired.length > 0) {
            await tx.insert(orderStatusEvents).values(
              expired.map((o) => ({
                orderId: o.id,
                actorType: "system" as const,
                fromStatus: "pending" as const,
                toStatus: "cancelled" as const,
                note: "Expired (unconfirmed)",
                createdAt: now,
              })),
            );
          }

          const [{ count: pendingCount }] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(orders)
            .where(
              and(
                eq(orders.customerId, existingCustomer.id),
                eq(orders.status, "pending"),
              ),
            );

          if (pendingCount >= MAX_PENDING_PER_CUSTOMER) {
            return { kind: "too_many_pending" };
          }
        }

        const itemIds = [...new Set(input.items.map((i) => i.menuItemId))];
        const [dbItems, dbVariants] = await Promise.all([
          tx
            .select({
              id: menuItems.id,
              name: menuItems.name,
              basePriceBdt: menuItems.basePriceBdt,
              isAvailable: menuItems.isAvailable,
              categoryActive: menuCategories.isActive,
            })
            .from(menuItems)
            .innerJoin(menuCategories, eq(menuItems.categoryId, menuCategories.id))
            .where(inArray(menuItems.id, itemIds)),
          tx
            .select()
            .from(menuItemVariants)
            .where(inArray(menuItemVariants.itemId, itemIds)),
        ]);

        const itemMap = new Map(dbItems.map((i) => [i.id, i]));
        const variantsByItem = new Map<string, Array<typeof menuItemVariants.$inferSelect>>();
        for (const v of dbVariants) {
          const list = variantsByItem.get(v.itemId) ?? [];
          list.push(v);
          variantsByItem.set(v.itemId, list);
        }

        const pricedLines: Array<{
          menuItemId: string;
          dishNameSnapshot: string;
          variantLabelSnapshot: string | null;
          unitPriceBdt: number;
          quantity: number;
          lineTotalBdt: number;
        }> = [];
        const drifted: PriceChangedItemDetail[] = [];

        for (const line of input.items) {
          const dbItem = itemMap.get(line.menuItemId);
          if (!dbItem || !dbItem.isAvailable || !dbItem.categoryActive) {
            return { kind: "item_unavailable", itemId: line.menuItemId };
          }

          const itemVariants = variantsByItem.get(dbItem.id) ?? [];
          let unitPriceBdt = dbItem.basePriceBdt;
          let variantLabel: string | null = null;

          if (itemVariants.length > 0) {
            const chosen = itemVariants.find((v) => v.id === line.variantId);
            if (!chosen || !chosen.isAvailable) {
              return { kind: "item_unavailable", itemId: line.menuItemId };
            }
            unitPriceBdt = chosen.priceBdt;
            variantLabel = chosen.label;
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

          pricedLines.push({
            menuItemId: dbItem.id,
            dishNameSnapshot: dbItem.name,
            variantLabelSnapshot: variantLabel,
            unitPriceBdt,
            quantity: line.quantity,
            lineTotalBdt: unitPriceBdt * line.quantity,
          });
        }

        const subtotalBdt = pricedLines.reduce((sum, l) => sum + l.lineTotalBdt, 0);
        const { deliveryFeeBdt, deliveryFeePendingCall } = computeDeliveryFee(
          subtotalBdt,
          input.isSylhetCityCorp,
          settings,
        );
        const totalBdt = subtotalBdt + deliveryFeeBdt;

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
            actualTotalBdt: totalBdt,
            items: drifted,
          };
        }

        if (subtotalBdt < settings.minOrderBdt) {
          return { kind: "min_order_not_met", minOrderBdt: settings.minOrderBdt };
        }

        // All validations passed: now safely upsert customer profile & re-check idempotency for concurrent first-time buyers
        const [customer] = await tx
          .insert(customers)
          .values({
            phoneE164: input.customerPhoneE164,
            name: input.customerName,
            lastAddress: input.deliveryAddress,
            lastIsScc: input.isSylhetCityCorp,
            lastSccWard: input.sccWardNumber,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: customers.phoneE164,
            set: {
              name: input.customerName,
              lastAddress: input.deliveryAddress,
              lastIsScc: input.isSylhetCityCorp,
              lastSccWard: input.sccWardNumber,
              updatedAt: now,
            },
          })
          .returning({ id: customers.id });

        if (!existingCustomer) {
          const [raceOrder] = await tx
            .select()
            .from(orders)
            .where(
              and(
                eq(orders.customerId, customer.id),
                eq(orders.idempotencyKey, input.idempotencyKey),
              ),
            )
            .limit(1);
          if (raceOrder) {
            if (raceOrder.requestHash === meta.requestHash) {
              const dto = await loadPublicOrderById(
                tx as unknown as ReturnType<typeof getDb>,
                raceOrder,
              );
              return { kind: "deduplicated", order: dto, orderId: raceOrder.id };
            }
            return { kind: "idempotency_conflict" };
          }
        }

        const pendingExpiresAt = new Date(now.getTime() + PENDING_EXPIRY_MS);

        let insertedOrder: typeof orders.$inferSelect | undefined;
        for (let attempt = 0; attempt < 5; attempt++) {
          const candidateCode = generateCode();
          const inserted = await tx
            .insert(orders)
            .values({
              orderCode: candidateCode,
              customerId: customer.id,
              idempotencyKey: input.idempotencyKey,
              requestHash: meta.requestHash,
              customerName: input.customerName,
              customerPhoneE164: input.customerPhoneE164,
              isSylhetCityCorp: input.isSylhetCityCorp,
              sccWardNumber: input.sccWardNumber,
              deliveryAddress: input.deliveryAddress,
              deliveryNotes: input.deliveryNotes,
              status: "pending",
              subtotalBdt,
              deliveryFeeBdt,
              totalBdt,
              deliveryFeePendingCall,
              paymentMethod: "cod",
              pendingExpiresAt,
              fbp: input.fbp,
              fbc: input.fbc,
              clientIp: meta.clientIp,
              userAgent: meta.userAgent,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing({ target: orders.orderCode })
            .returning();
          if (inserted[0]) {
            insertedOrder = inserted[0];
            break;
          }
        }

        if (!insertedOrder) {
          throw new Error("Failed to allocate unique order code");
        }

        const insertedItems = await tx
          .insert(orderItems)
          .values(
            pricedLines.map((l) => ({
              orderId: insertedOrder.id,
              menuItemId: l.menuItemId,
              dishNameSnapshot: l.dishNameSnapshot,
              variantLabelSnapshot: l.variantLabelSnapshot,
              unitPriceBdt: l.unitPriceBdt,
              quantity: l.quantity,
              lineTotalBdt: l.lineTotalBdt,
            })),
          )
          .returning();

        const [initialEvent] = await tx
          .insert(orderStatusEvents)
          .values({
            orderId: insertedOrder.id,
            actorType: "customer",
            fromStatus: null,
            toStatus: "pending",
            note: null,
            createdAt: now,
          })
          .returning();

        return {
          kind: "created",
          orderId: insertedOrder.id,
          order: mapDbOrderToPublic(insertedOrder, insertedItems, [initialEvent]),
        };
      });
    },

    async recordAlertOutcome(orderId, outcome, at) {
      await getDb()
        .update(orders)
        .set(
          outcome.ok
            ? { alertedAt: at, alertError: null }
            : { alertError: outcome.error },
        )
        .where(eq(orders.id, orderId));
    },

    async findPublicOrder(orderCode, phoneE164, now) {
      return getDb().transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.orderCode, orderCode),
              eq(orders.customerPhoneE164, phoneE164),
            ),
          )
          .for("update")
          .limit(1);

        if (!row) return null;

        let currentRow = row;
        if (row.status === "pending" && row.pendingExpiresAt.getTime() <= now.getTime()) {
          const [expired] = await tx
            .update(orders)
            .set({
              status: "cancelled",
              cancelReason: "Expired (unconfirmed)",
              updatedAt: now,
            })
            .where(and(eq(orders.id, row.id), eq(orders.status, "pending")))
            .returning();
          if (expired) {
            currentRow = expired;
            await tx.insert(orderStatusEvents).values({
              orderId: row.id,
              actorType: "system",
              fromStatus: "pending",
              toStatus: "cancelled",
              note: "Expired (unconfirmed)",
              createdAt: now,
            });
          }
        }

        return loadPublicOrderById(tx as unknown as ReturnType<typeof getDb>, currentRow);
      });
    },

    async cancelOrderByCustomer(orderCode, phoneE164, reason, now) {
      return getDb().transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.orderCode, orderCode),
              eq(orders.customerPhoneE164, phoneE164),
            ),
          )
          .for("update")
          .limit(1);

        if (!row) return { kind: "not_found" };
        if (row.status !== "pending") {
          return { kind: "cannot_cancel", status: row.status };
        }

        const cancelReason = reason || "Cancelled by customer";
        const [updated] = await tx
          .update(orders)
          .set({
            status: "cancelled",
            cancelReason,
            updatedAt: now,
          })
          .where(and(eq(orders.id, row.id), eq(orders.status, "pending")))
          .returning();

        if (!updated) {
          return { kind: "cannot_cancel", status: row.status };
        }

        await tx.insert(orderStatusEvents).values({
          orderId: row.id,
          actorType: "customer",
          fromStatus: "pending",
          toStatus: "cancelled",
          note: cancelReason,
          createdAt: now,
        });

        const dto = await loadPublicOrderById(
          tx as unknown as ReturnType<typeof getDb>,
          updated,
        );
        return { kind: "cancelled", order: dto };
      });
    },
  };
}

export interface OrdersRouterOptions {
  store?: OrderStore;
  allowedOrigins?: string[];
  now?: () => Date;
  verifyTurnstile?: (token: string | null, ip: string | undefined) => Promise<boolean>;
  sendTelegramAlert?: (order: PublicOrderDto) => Promise<AlertOutcome>;
  sendMetaOrderPlaced?: (
    order: PublicOrderDto,
    ctx: {
      phoneE164: string;
      fbp: string | null;
      fbc: string | null;
      clientIp: string | undefined;
      userAgent: string;
      eventSourceUrl: string;
    },
  ) => Promise<void>;
  onSideEffectsPromise?: (promise: Promise<void>) => void;
}

export function createOrdersRouter(options: OrdersRouterOptions = {}) {
  const store = options.store ?? createDbOrderStore();
  const now = options.now ?? (() => new Date());
  const csrfGuard = createCsrfGuard(options.allowedOrigins);
  const verifyTurnstile = options.verifyTurnstile ?? verifyTurnstileToken;
  const sendTelegram = options.sendTelegramAlert ?? sendTelegramOrderAlert;
  const sendMeta = options.sendMetaOrderPlaced ?? sendMetaOrderPlacedEvent;

  const orderIpLimiter = createRateLimiter({
    windowMs: ORDER_RATE_WINDOW_MS,
    max: ORDER_RATE_MAX_IP,
    now,
  });
  const orderPhoneLimiter = createRateLimiter({
    windowMs: ORDER_RATE_WINDOW_MS,
    max: ORDER_RATE_MAX_PHONE,
    keyFn: (req) => String(req.res?.locals?.normalizedPhoneE164 ?? req.ip ?? "unknown"),
    now,
  });
  const lookupIpLimiter = createRateLimiter({
    windowMs: ORDER_RATE_WINDOW_MS,
    max: LOOKUP_RATE_MAX_IP,
    now,
  });
  const cancelIpLimiter = createRateLimiter({
    windowMs: ORDER_RATE_WINDOW_MS,
    max: CANCEL_RATE_MAX_IP,
    now,
  });

  const router = Router();

  router.use((_req, res: Response, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post(
    "/",
    csrfGuard,
    orderIpLimiter,
    (req, res, next) => {
      const parsed = validateCreateOrderInput(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: "INVALID_ORDER", message: parsed.message });
        return;
      }
      res.locals.validatedOrder = parsed.data;
      res.locals.normalizedPhoneE164 = parsed.data.customerPhoneE164;
      next();
    },
    async (req, res, next) => {
      try {
        const input = res.locals.validatedOrder as NormalizedCreateOrderInput;
        const turnstileOk = await verifyTurnstile(input.turnstileToken, req.ip);
        if (!turnstileOk) {
          res.status(403).json({
            error: "TURNSTILE_FAILED",
            message: "Security check failed. Please try again.",
          });
          return;
        }
        next();
      } catch (error) {
        console.error("[api] Turnstile verification threw:", error);
        res.status(503).json({ error: "ORDER_UNAVAILABLE" });
      }
    },
    orderPhoneLimiter,
    async (req, res) => {
      try {
        const input = res.locals.validatedOrder as NormalizedCreateOrderInput;
        const current = now();

        const requestHash = createHash("sha256")
          .update(canonicalOrderRequestString(input))
          .digest("hex");

        const result = await store.createOrderTransaction(
          input,
          {
            requestHash,
            clientIp: req.ip ?? null,
            userAgent: req.get("user-agent")?.slice(0, 512) ?? null,
          },
          current,
          generateOrderCode,
        );

        if (result.kind === "deduplicated") {
          res.status(200).json({ order: result.order });
          return;
        }
        if (result.kind === "idempotency_conflict") {
          res.status(409).json({
            error: "IDEMPOTENCY_CONFLICT",
            message: "This checkout attempt conflicts with a previous order.",
          });
          return;
        }
        if (result.kind === "store_closed") {
          res.status(409).json({
            error: "STORE_CLOSED",
            message: result.message ?? "Store is currently closed for online orders.",
          });
          return;
        }
        if (result.kind === "too_many_pending") {
          res.status(429).json({
            error: "TOO_MANY_PENDING_ORDERS",
            message: "You already have 3 pending orders awaiting confirmation.",
          });
          return;
        }
        if (result.kind === "item_unavailable") {
          res.status(409).json({
            error: "ITEM_UNAVAILABLE",
            itemId: result.itemId,
            message: "One or more items in your dish are currently sold out.",
          });
          return;
        }
        if (result.kind === "price_changed") {
          res.status(409).json({
            error: "PRICE_CHANGED",
            expectedSubtotalBdt: result.expectedSubtotalBdt,
            actualSubtotalBdt: result.actualSubtotalBdt,
            actualDeliveryFeeBdt: result.actualDeliveryFeeBdt,
            actualTotalBdt: result.actualTotalBdt,
            items: result.items,
            message: "Menu prices or delivery fee updated. Please review your total and confirm again.",
          });
          return;
        }
        if (result.kind === "min_order_not_met") {
          res.status(400).json({
            error: "MIN_ORDER_NOT_MET",
            minOrderBdt: result.minOrderBdt,
            message: `Minimum order amount is ৳${result.minOrderBdt}.`,
          });
          return;
        }

        // Send 201 immediately after commit; dispatch Telegram + Meta CAPI in background
        res.status(201).json({ order: result.order });

        const origin = req.get("origin") || process.env.SITE_URL || "https://saltandember.com";
        const userAgent = req.get("user-agent") || "SaltAndEmber/1.0";

        const sideEffectsPromise = (async () => {
          const [telegramOutcome] = await Promise.allSettled([
            sendTelegram(result.order),
            sendMeta(result.order, {
              phoneE164: input.customerPhoneE164,
              fbp: input.fbp,
              fbc: input.fbc,
              clientIp: req.ip,
              userAgent,
              eventSourceUrl: `${origin.replace(/\/+$/, "")}/`,
            }),
          ]);

          const outcome: AlertOutcome =
            telegramOutcome.status === "fulfilled"
              ? telegramOutcome.value
              : { ok: false, error: String(telegramOutcome.reason).slice(0, 240) };

          await store.recordAlertOutcome(result.orderId, outcome, now()).catch((err) => {
            console.error("[orders] failed to persist alert outcome:", err);
          });
        })();

        options.onSideEffectsPromise?.(sideEffectsPromise);
      } catch (error) {
        console.error("[api] POST /api/orders failed:", error);
        res.status(503).json({ error: "ORDER_UNAVAILABLE" });
      }
    },
  );

  router.get("/:code", lookupIpLimiter, async (req, res) => {
    try {
      const code = normalizeOrderCode(String(req.params.code ?? ""));
      const rawPhone = typeof req.query.phone === "string" ? req.query.phone : "";
      const phone = normalizeBdPhone(rawPhone);

      if (!isValidOrderCode(code) || !phone) {
        res.status(404).json({ error: "ORDER_NOT_FOUND" });
        return;
      }

      const order = await store.findPublicOrder(code, phone.e164, now());
      if (!order) {
        res.status(404).json({ error: "ORDER_NOT_FOUND" });
        return;
      }

      res.status(200).json({ order });
    } catch (error) {
      console.error("[api] GET /api/orders/:code failed:", error);
      res.status(503).json({ error: "ORDER_UNAVAILABLE" });
    }
  });

  router.post("/:code/cancel", csrfGuard, cancelIpLimiter, async (req, res) => {
    try {
      const code = normalizeOrderCode(String(req.params.code ?? ""));
      const rawPhone =
        typeof req.body?.phone === "string"
          ? req.body.phone
          : typeof req.query.phone === "string"
            ? req.query.phone
            : "";
      const phone = normalizeBdPhone(rawPhone);

      if (!isValidOrderCode(code) || !phone) {
        res.status(404).json({ error: "ORDER_NOT_FOUND" });
        return;
      }

      const reason =
        typeof req.body?.reason === "string" && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 200)
          : null;

      const result = await store.cancelOrderByCustomer(code, phone.e164, reason, now());
      if (result.kind === "not_found") {
        res.status(404).json({ error: "ORDER_NOT_FOUND" });
        return;
      }
      if (result.kind === "cannot_cancel") {
        res.status(409).json({
          error: "CANNOT_CANCEL",
          status: result.status,
          message: "Only pending orders can be cancelled online. Please call the restaurant.",
        });
        return;
      }

      res.status(200).json({ order: result.order });
    } catch (error) {
      console.error("[api] POST /api/orders/:code/cancel failed:", error);
      res.status(503).json({ error: "ORDER_UNAVAILABLE" });
    }
  });

  return router;
}
