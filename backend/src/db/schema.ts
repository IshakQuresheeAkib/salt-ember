import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  DEFAULT_STORE_HOURS,
  type StoreHoursSchedule,
  type StoreStatusMode,
} from "../../../shared/menu";
import type { OrderActorType, OrderStatus } from "../../../shared/orders";

export const menuCategories = pgTable("menu_categories", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  shortName: text("short_name"),
  description: text("description").notNull().default(""),
  pageReference: text("page_reference").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const menuItems = pgTable(
  "menu_items",
  {
    id: text("id").primaryKey(),
    categoryId: text("category_id")
      .notNull()
      .references(() => menuCategories.id, { onDelete: "restrict" }),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description"),
    portion: text("portion"),
    basePriceBdt: integer("base_price_bdt").notNull(),
    imageUrl: text("image_url"),
    isPopular: boolean("is_popular").notNull().default(false),
    isSpicy: boolean("is_spicy").notNull().default(false),
    isAvailable: boolean("is_available").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("menu_items_category_sort_idx").on(table.categoryId, table.sortOrder),
    check("menu_items_base_price_non_negative", sql`${table.basePriceBdt} >= 0`),
  ],
);

export const menuItemVariants = pgTable(
  "menu_item_variants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    priceBdt: integer("price_bdt").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    isAvailable: boolean("is_available").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (table) => [
    uniqueIndex("menu_item_variants_item_label_uq").on(table.itemId, table.label),
    uniqueIndex("menu_item_variants_one_default_uq")
      .on(table.itemId)
      .where(sql`${table.isDefault} = true`),
    check("menu_item_variants_price_non_negative", sql`${table.priceBdt} >= 0`),
  ],
);

export const restaurantSettings = pgTable(
  "restaurant_settings",
  {
    id: integer("id").primaryKey().default(1),
    storeStatusMode: text("store_status_mode")
      .$type<StoreStatusMode>()
      .notNull()
      .default("auto"),
    closedMessage: text("closed_message"),
    storeHours: jsonb("store_hours")
      .$type<StoreHoursSchedule>()
      .notNull()
      .default(DEFAULT_STORE_HOURS),
    sccDeliveryFeeBdt: integer("scc_delivery_fee_bdt").notNull().default(60),
    freeDeliveryMinBdt: integer("free_delivery_min_bdt"),
    minOrderBdt: integer("min_order_bdt").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("restaurant_settings_singleton_id", sql`${table.id} = 1`),
    check(
      "restaurant_settings_status_mode_check",
      sql`${table.storeStatusMode} IN ('auto', 'force_open', 'force_closed')`,
    ),
    check(
      "restaurant_settings_fees_non_negative",
      sql`${table.sccDeliveryFeeBdt} >= 0 AND (${table.freeDeliveryMinBdt} IS NULL OR ${table.freeDeliveryMinBdt} >= 0) AND ${table.minOrderBdt} >= 0`,
    ),
  ],
);

export const admins = pgTable(
  "admins",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    failedAttempts: smallint("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("admins_failed_attempts_non_negative", sql`${table.failedAttempts} >= 0`),
  ],
);

export const adminSessions = pgTable(
  "admin_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => admins.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("admin_sessions_admin_id_idx").on(table.adminId)],
);

export const customers = pgTable("customers", {
  id: uuid("id").defaultRandom().primaryKey(),
  phoneE164: text("phone_e164").notNull().unique(),
  name: text("name").notNull(),
  lastAddress: text("last_address"),
  lastIsScc: boolean("last_is_scc"),
  lastSccWard: smallint("last_scc_ward"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderCode: text("order_code").notNull().unique(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    idempotencyKey: uuid("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    customerName: text("customer_name").notNull(),
    customerPhoneE164: text("customer_phone_e164").notNull(),
    isSylhetCityCorp: boolean("is_sylhet_city_corp").notNull(),
    sccWardNumber: smallint("scc_ward_number"),
    deliveryAddress: text("delivery_address").notNull(),
    deliveryNotes: text("delivery_notes"),
    status: text("status").$type<OrderStatus>().notNull().default("pending"),
    cancelReason: text("cancel_reason"),
    subtotalBdt: integer("subtotal_bdt").notNull(),
    deliveryFeeBdt: integer("delivery_fee_bdt").notNull(),
    totalBdt: integer("total_bdt").notNull(),
    deliveryFeePendingCall: boolean("delivery_fee_pending_call").notNull().default(false),
    paymentMethod: text("payment_method").notNull().default("cod"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    pendingExpiresAt: timestamp("pending_expires_at", { withTimezone: true }).notNull(),
    fbp: text("fbp"),
    fbc: text("fbc"),
    clientIp: text("client_ip"),
    userAgent: text("user_agent"),
    purchaseSentAt: timestamp("purchase_sent_at", { withTimezone: true }),
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
    alertError: text("alert_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("orders_customer_idempotency_uq").on(table.customerId, table.idempotencyKey),
    index("orders_customer_status_idx").on(table.customerId, table.status, table.pendingExpiresAt),
    index("orders_status_created_idx").on(table.status, table.createdAt),
    check(
      "orders_scc_ward_check",
      sql`(${table.isSylhetCityCorp} = false AND ${table.sccWardNumber} IS NULL) OR (${table.isSylhetCityCorp} = true AND ${table.sccWardNumber} BETWEEN 1 AND 42)`,
    ),
    check(
      "orders_totals_check",
      sql`${table.subtotalBdt} >= 0 AND ${table.deliveryFeeBdt} >= 0 AND ${table.totalBdt} = ${table.subtotalBdt} + ${table.deliveryFeeBdt}`,
    ),
    check(
      "orders_status_check",
      sql`${table.status} IN ('pending', 'accepted', 'rider_on_the_way', 'delivered', 'cancelled')`,
    ),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    menuItemId: text("menu_item_id").references(() => menuItems.id, {
      onDelete: "set null",
    }),
    dishNameSnapshot: text("dish_name_snapshot").notNull(),
    variantLabelSnapshot: text("variant_label_snapshot"),
    unitPriceBdt: integer("unit_price_bdt").notNull(),
    quantity: smallint("quantity").notNull(),
    lineTotalBdt: integer("line_total_bdt").notNull(),
  },
  (table) => [
    index("order_items_order_id_idx").on(table.orderId),
    check(
      "order_items_amounts_check",
      sql`${table.quantity} > 0 AND ${table.unitPriceBdt} >= 0 AND ${table.lineTotalBdt} = ${table.unitPriceBdt} * ${table.quantity}`,
    ),
  ],
);

export const orderStatusEvents = pgTable(
  "order_status_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    actorType: text("actor_type").$type<OrderActorType>().notNull(),
    actorId: uuid("actor_id"),
    fromStatus: text("from_status").$type<OrderStatus>(),
    toStatus: text("to_status").$type<OrderStatus>().notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("order_status_events_order_id_idx").on(table.orderId, table.id)],
);
