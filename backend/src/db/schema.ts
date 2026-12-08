import { sql } from "drizzle-orm";
import {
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
