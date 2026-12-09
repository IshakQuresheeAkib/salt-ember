import { randomBytes } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import { Router, type NextFunction, type Request, type Response } from "express";
import {
  DEFAULT_STORE_SETTINGS,
  isStoreOpenNow,
  validateCategoryCreateInput,
  validateCategoryPatchInput,
  validateDishCreateInput,
  validateDishPatchInput,
  validateStoreSettingsInput,
  validateVariantsInput,
  type AdminMenuResponseDto,
  type CategoryWriteInput,
  type CloudinaryUploadSignatureDto,
  type DishWriteInput,
  type MenuCategoryDto,
  type MenuItemDto,
  type MenuVariantDto,
  type StoreSettingsDto,
  type VariantWriteInput,
} from "../../../shared/menu";
import { getDb } from "../db/client";
import {
  menuCategories,
  menuItems,
  menuItemVariants,
  restaurantSettings,
} from "../db/schema";
import type { AdminRequest } from "../middleware/auth-admin";
import {
  createCloudinaryUploadSignature,
  isTelegramConfigured,
  sendTelegramTestMessage,
  triggerMenuRevalidation,
  type AlertOutcome,
} from "../services/notifications";

export type CategoryWriteResult =
  | { kind: "ok"; category: MenuCategoryDto }
  | { kind: "not_found" }
  | { kind: "conflict"; message: string };

export type DeleteCategoryResult =
  | { kind: "deleted" }
  | { kind: "not_found" }
  | { kind: "in_use" };

export type DishWriteResult =
  | { kind: "ok"; dish: MenuItemDto }
  | { kind: "not_found" }
  | { kind: "category_not_found" }
  | { kind: "conflict"; message: string };

export type DeleteDishResult = { kind: "deleted" } | { kind: "not_found" };

export interface AdminMenuStore {
  getFullMenu(): Promise<AdminMenuResponseDto>;
  createCategory(input: CategoryWriteInput, now: Date): Promise<CategoryWriteResult>;
  updateCategory(
    id: string,
    patch: Partial<Omit<CategoryWriteInput, "id">>,
    now: Date,
  ): Promise<CategoryWriteResult>;
  deleteCategory(id: string): Promise<DeleteCategoryResult>;
  createDish(input: DishWriteInput, now: Date): Promise<DishWriteResult>;
  updateDish(
    id: string,
    patch: Partial<Omit<DishWriteInput, "id">>,
    now: Date,
  ): Promise<DishWriteResult>;
  setDishAvailability(id: string, isAvailable: boolean, now: Date): Promise<DishWriteResult>;
  deleteDish(id: string): Promise<DeleteDishResult>;
  replaceDishVariants(
    dishId: string,
    variants: VariantWriteInput[],
    now: Date,
  ): Promise<DishWriteResult>;
  getSettings(): Promise<StoreSettingsDto>;
  updateSettings(input: StoreSettingsDto, now: Date): Promise<StoreSettingsDto>;
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: { code?: unknown } }).cause;
  return typeof cause?.code === "string" ? cause.code : undefined;
}

function mapCategory(row: typeof menuCategories.$inferSelect): MenuCategoryDto {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    shortName: row.shortName,
    description: row.description,
    pageReference: row.pageReference,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
  };
}

function mapVariant(row: typeof menuItemVariants.$inferSelect): MenuVariantDto {
  return {
    id: row.id,
    label: row.label,
    priceBdt: row.priceBdt,
    isDefault: row.isDefault,
    isAvailable: row.isAvailable,
    sortOrder: row.sortOrder,
  };
}

function mapDish(
  row: typeof menuItems.$inferSelect,
  variants: MenuVariantDto[],
): MenuItemDto {
  return {
    id: row.id,
    categoryId: row.categoryId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    portion: row.portion,
    basePriceBdt: row.basePriceBdt,
    imageUrl: row.imageUrl,
    isPopular: row.isPopular,
    isSpicy: row.isSpicy,
    isAvailable: row.isAvailable,
    sortOrder: row.sortOrder,
    variants,
  };
}

export function createDbAdminMenuStore(): AdminMenuStore {
  async function loadDishVariants(
    dbOrTx: ReturnType<typeof getDb>,
    dishId: string,
  ): Promise<MenuVariantDto[]> {
    const rows = await dbOrTx
      .select()
      .from(menuItemVariants)
      .where(eq(menuItemVariants.itemId, dishId))
      .orderBy(asc(menuItemVariants.sortOrder), asc(menuItemVariants.label));
    return rows.map(mapVariant);
  }

  return {
    async getFullMenu() {
      const db = getDb();
      const [categoryRows, itemRows] = await Promise.all([
        db
          .select()
          .from(menuCategories)
          .orderBy(asc(menuCategories.sortOrder), asc(menuCategories.id)),
        db
          .select()
          .from(menuItems)
          .orderBy(asc(menuItems.sortOrder), asc(menuItems.id)),
      ]);

      const itemIds = itemRows.map((i) => i.id);
      const variantRows =
        itemIds.length > 0
          ? await db
              .select()
              .from(menuItemVariants)
              .where(inArray(menuItemVariants.itemId, itemIds))
              .orderBy(asc(menuItemVariants.sortOrder), asc(menuItemVariants.label))
          : [];

      const variantsByItem = new Map<string, MenuVariantDto[]>();
      for (const v of variantRows) {
        const list = variantsByItem.get(v.itemId) ?? [];
        list.push(mapVariant(v));
        variantsByItem.set(v.itemId, list);
      }

      return {
        categories: categoryRows.map(mapCategory),
        items: itemRows.map((row) => mapDish(row, variantsByItem.get(row.id) ?? [])),
      };
    },

    async createCategory(input, now) {
      const db = getDb();
      const id = input.id ?? input.slug;
      try {
        const [created] = await db
          .insert(menuCategories)
          .values({
            id,
            slug: input.slug,
            name: input.name,
            shortName: input.shortName,
            description: input.description,
            pageReference: input.pageReference,
            sortOrder: input.sortOrder,
            isActive: input.isActive,
            updatedAt: now,
          })
          .returning();
        return { kind: "ok", category: mapCategory(created) };
      } catch (error) {
        if (getPgErrorCode(error) === "23505") {
          return { kind: "conflict", message: "A category with this slug already exists." };
        }
        throw error;
      }
    },

    async updateCategory(id, patch, now) {
      const db = getDb();
      try {
        const [updated] = await db
          .update(menuCategories)
          .set({ ...patch, updatedAt: now })
          .where(eq(menuCategories.id, id))
          .returning();
        if (!updated) return { kind: "not_found" };
        return { kind: "ok", category: mapCategory(updated) };
      } catch (error) {
        if (getPgErrorCode(error) === "23505") {
          return { kind: "conflict", message: "A category with this slug already exists." };
        }
        throw error;
      }
    },

    async deleteCategory(id) {
      const db = getDb();
      try {
        const deleted = await db
          .delete(menuCategories)
          .where(eq(menuCategories.id, id))
          .returning({ id: menuCategories.id });
        if (deleted.length === 0) return { kind: "not_found" };
        return { kind: "deleted" };
      } catch (error) {
        if (getPgErrorCode(error) === "23503") {
          return { kind: "in_use" };
        }
        throw error;
      }
    },

    async createDish(input, now) {
      const db = getDb();
      const id = `dish-${randomBytes(5).toString("hex")}`;
      try {
        const [created] = await db
          .insert(menuItems)
          .values({
            id,
            categoryId: input.categoryId,
            slug: input.slug,
            name: input.name,
            description: input.description,
            portion: input.portion,
            basePriceBdt: input.basePriceBdt,
            imageUrl: input.imageUrl,
            isPopular: input.isPopular,
            isSpicy: input.isSpicy,
            isAvailable: input.isAvailable,
            sortOrder: input.sortOrder,
            updatedAt: now,
          })
          .returning();
        return { kind: "ok", dish: mapDish(created, []) };
      } catch (error) {
        const code = getPgErrorCode(error);
        if (code === "23503") return { kind: "category_not_found" };
        if (code === "23505") {
          return { kind: "conflict", message: "A dish with this slug already exists." };
        }
        throw error;
      }
    },

    async updateDish(id, patch, now) {
      const db = getDb();
      try {
        const [updated] = await db
          .update(menuItems)
          .set({ ...patch, updatedAt: now })
          .where(eq(menuItems.id, id))
          .returning();
        if (!updated) return { kind: "not_found" };
        const variants = await loadDishVariants(db, updated.id);
        return { kind: "ok", dish: mapDish(updated, variants) };
      } catch (error) {
        const code = getPgErrorCode(error);
        if (code === "23503") return { kind: "category_not_found" };
        if (code === "23505") {
          return { kind: "conflict", message: "A dish with this slug already exists." };
        }
        throw error;
      }
    },

    async setDishAvailability(id, isAvailable, now) {
      const db = getDb();
      const [updated] = await db
        .update(menuItems)
        .set({ isAvailable, updatedAt: now })
        .where(eq(menuItems.id, id))
        .returning();
      if (!updated) return { kind: "not_found" };
      const variants = await loadDishVariants(db, updated.id);
      return { kind: "ok", dish: mapDish(updated, variants) };
    },

    async deleteDish(id) {
      const db = getDb();
      const deleted = await db
        .delete(menuItems)
        .where(eq(menuItems.id, id))
        .returning({ id: menuItems.id });
      if (deleted.length === 0) return { kind: "not_found" };
      return { kind: "deleted" };
    },

    async replaceDishVariants(dishId, variants, now) {
      const db = getDb();
      return db.transaction(async (tx) => {
        const [dishRow] = await tx
          .select()
          .from(menuItems)
          .where(eq(menuItems.id, dishId))
          .for("update")
          .limit(1);
        if (!dishRow) return { kind: "not_found" as const };

        const existingRows = await tx
          .select({ id: menuItemVariants.id })
          .from(menuItemVariants)
          .where(eq(menuItemVariants.itemId, dishId));
        const existingIds = new Set(existingRows.map((r) => r.id));

        await tx.delete(menuItemVariants).where(eq(menuItemVariants.itemId, dishId));

        let insertedVariants: MenuVariantDto[] = [];
        if (variants.length > 0) {
          const inserted = await tx
            .insert(menuItemVariants)
            .values(
              variants.map((v, idx) => ({
                ...(v.id && existingIds.has(v.id) ? { id: v.id } : {}),
                itemId: dishId,
                label: v.label,
                priceBdt: v.priceBdt,
                isDefault: v.isDefault,
                isAvailable: v.isAvailable,
                sortOrder: v.sortOrder ?? idx,
              })),
            )
            .returning();
          insertedVariants = inserted
            .map(mapVariant)
            .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
        }

        const nextBasePrice =
          variants.length > 0
            ? Math.min(...variants.map((v) => v.priceBdt))
            : dishRow.basePriceBdt;

        const [updatedDish] = await tx
          .update(menuItems)
          .set({ basePriceBdt: nextBasePrice, updatedAt: now })
          .where(eq(menuItems.id, dishId))
          .returning();

        return {
          kind: "ok" as const,
          dish: mapDish(updatedDish ?? dishRow, insertedVariants),
        };
      });
    },

    async getSettings() {
      const db = getDb();
      const [row] = await db
        .select()
        .from(restaurantSettings)
        .where(eq(restaurantSettings.id, 1))
        .limit(1);
      if (!row) return DEFAULT_STORE_SETTINGS;
      return {
        storeStatusMode: row.storeStatusMode,
        closedMessage: row.closedMessage,
        storeHours: row.storeHours,
        sccDeliveryFeeBdt: row.sccDeliveryFeeBdt,
        freeDeliveryMinBdt: row.freeDeliveryMinBdt,
        minOrderBdt: row.minOrderBdt,
      };
    },

    async updateSettings(input, now) {
      const db = getDb();
      const [row] = await db
        .insert(restaurantSettings)
        .values({
          id: 1,
          storeStatusMode: input.storeStatusMode,
          closedMessage: input.closedMessage,
          storeHours: input.storeHours,
          sccDeliveryFeeBdt: input.sccDeliveryFeeBdt,
          freeDeliveryMinBdt: input.freeDeliveryMinBdt,
          minOrderBdt: input.minOrderBdt,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: restaurantSettings.id,
          set: {
            storeStatusMode: input.storeStatusMode,
            closedMessage: input.closedMessage,
            storeHours: input.storeHours,
            sccDeliveryFeeBdt: input.sccDeliveryFeeBdt,
            freeDeliveryMinBdt: input.freeDeliveryMinBdt,
            minOrderBdt: input.minOrderBdt,
            updatedAt: now,
          },
        })
        .returning();
      return {
        storeStatusMode: row.storeStatusMode,
        closedMessage: row.closedMessage,
        storeHours: row.storeHours,
        sccDeliveryFeeBdt: row.sccDeliveryFeeBdt,
        freeDeliveryMinBdt: row.freeDeliveryMinBdt,
        minOrderBdt: row.minOrderBdt,
      };
    },
  };
}

export interface AdminMenuRouterOptions {
  requireAdmin: (req: AdminRequest, res: Response, next: NextFunction) => Promise<void>;
  csrfGuard: (req: Request, res: Response, next: NextFunction) => void;
  store?: AdminMenuStore;
  revalidateMenu?: () => Promise<AlertOutcome>;
  signUpload?: (opts?: { folder?: string; now?: Date }) =>
    | { ok: true; value: CloudinaryUploadSignatureDto }
    | { ok: false; error: string };
  sendTelegramTest?: (opts?: { adminName?: string; now?: Date }) => Promise<AlertOutcome>;
  isTelegramConfigured?: () => boolean;
  now?: () => Date;
}

export function createAdminMenuRouter(options: AdminMenuRouterOptions) {
  const store = options.store ?? createDbAdminMenuStore();
  const revalidateMenu = options.revalidateMenu ?? triggerMenuRevalidation;
  const signUpload = options.signUpload ?? createCloudinaryUploadSignature;
  const sendTelegramTest = options.sendTelegramTest ?? sendTelegramTestMessage;
  const checkTelegramConfigured = options.isTelegramConfigured ?? isTelegramConfigured;
  const now = options.now ?? (() => new Date());
  const { requireAdmin, csrfGuard } = options;

  const router = Router();

  router.use((_req, res: Response, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  async function safeRevalidate(): Promise<boolean> {
    try {
      const outcome = await revalidateMenu();
      if (!outcome.ok) {
        console.warn("[admin-menu] Storefront cache revalidation failed:", outcome.error);
      }
      return outcome.ok;
    } catch (error) {
      console.warn("[admin-menu] Storefront cache revalidation threw:", error);
      return false;
    }
  }

  // --- Menu Catalog ---
  router.get("/menu", requireAdmin, async (_req, res) => {
    try {
      const menu = await store.getFullMenu();
      res.status(200).json(menu);
    } catch (error) {
      console.error("[api] GET /api/admin/menu failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  // --- Categories CRUD ---
  router.post("/categories", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const check = validateCategoryCreateInput(req.body);
      if (!check.ok) {
        res.status(400).json({ error: check.error, message: check.message });
        return;
      }
      const result = await store.createCategory(check.value, now());
      if (result.kind === "conflict") {
        res.status(409).json({ error: "SLUG_EXISTS", message: result.message });
        return;
      }
      if (result.kind !== "ok") {
        res.status(404).json({ error: "CATEGORY_NOT_FOUND" });
        return;
      }
      const revalidated = await safeRevalidate();
      res.status(201).json({ category: result.category, revalidated });
    } catch (error) {
      console.error("[api] POST /api/admin/categories failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  router.patch("/categories/:id", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const id = String(req.params.id ?? "").trim();
      if (!id || id.length > 80) {
        res.status(400).json({ error: "INVALID_CATEGORY_ID" });
        return;
      }
      const check = validateCategoryPatchInput(req.body);
      if (!check.ok) {
        res.status(400).json({ error: check.error, message: check.message });
        return;
      }
      const result = await store.updateCategory(id, check.value, now());
      if (result.kind === "not_found") {
        res.status(404).json({ error: "CATEGORY_NOT_FOUND" });
        return;
      }
      if (result.kind === "conflict") {
        res.status(409).json({ error: "SLUG_EXISTS", message: result.message });
        return;
      }
      const revalidated = await safeRevalidate();
      res.status(200).json({ category: result.category, revalidated });
    } catch (error) {
      console.error("[api] PATCH /api/admin/categories/:id failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  router.delete("/categories/:id", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const id = String(req.params.id ?? "").trim();
      if (!id || id.length > 80) {
        res.status(400).json({ error: "INVALID_CATEGORY_ID" });
        return;
      }
      const result = await store.deleteCategory(id);
      if (result.kind === "not_found") {
        res.status(404).json({ error: "CATEGORY_NOT_FOUND" });
        return;
      }
      if (result.kind === "in_use") {
        res.status(409).json({
          error: "CATEGORY_IN_USE",
          message: "Move or delete all dishes in this category before deleting it.",
        });
        return;
      }
      const revalidated = await safeRevalidate();
      res.status(200).json({ deleted: true, id, revalidated });
    } catch (error) {
      console.error("[api] DELETE /api/admin/categories/:id failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  // --- Dishes CRUD & Quick Availability & Variants ---
  router.post("/dishes", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const check = validateDishCreateInput(req.body);
      if (!check.ok) {
        res.status(400).json({ error: check.error, message: check.message });
        return;
      }
      const result = await store.createDish(check.value, now());
      if (result.kind === "category_not_found") {
        res.status(400).json({ error: "CATEGORY_NOT_FOUND", message: "Selected category does not exist." });
        return;
      }
      if (result.kind === "conflict") {
        res.status(409).json({ error: "SLUG_EXISTS", message: result.message });
        return;
      }
      if (result.kind !== "ok") {
        res.status(404).json({ error: "DISH_NOT_FOUND" });
        return;
      }
      const revalidated = await safeRevalidate();
      res.status(201).json({ dish: result.dish, revalidated });
    } catch (error) {
      console.error("[api] POST /api/admin/dishes failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  router.patch("/dishes/:id", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const id = String(req.params.id ?? "").trim();
      if (!id || id.length > 80) {
        res.status(400).json({ error: "INVALID_DISH_ID" });
        return;
      }
      const check = validateDishPatchInput(req.body);
      if (!check.ok) {
        res.status(400).json({ error: check.error, message: check.message });
        return;
      }
      const result = await store.updateDish(id, check.value, now());
      if (result.kind === "not_found") {
        res.status(404).json({ error: "DISH_NOT_FOUND" });
        return;
      }
      if (result.kind === "category_not_found") {
        res.status(400).json({ error: "CATEGORY_NOT_FOUND", message: "Selected category does not exist." });
        return;
      }
      if (result.kind === "conflict") {
        res.status(409).json({ error: "SLUG_EXISTS", message: result.message });
        return;
      }
      const revalidated = await safeRevalidate();
      res.status(200).json({ dish: result.dish, revalidated });
    } catch (error) {
      console.error("[api] PATCH /api/admin/dishes/:id failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  router.delete("/dishes/:id", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const id = String(req.params.id ?? "").trim();
      if (!id || id.length > 80) {
        res.status(400).json({ error: "INVALID_DISH_ID" });
        return;
      }
      const result = await store.deleteDish(id);
      if (result.kind === "not_found") {
        res.status(404).json({ error: "DISH_NOT_FOUND" });
        return;
      }
      const revalidated = await safeRevalidate();
      res.status(200).json({ deleted: true, id, revalidated });
    } catch (error) {
      console.error("[api] DELETE /api/admin/dishes/:id failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  router.patch("/dishes/:id/availability", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const id = String(req.params.id ?? "").trim();
      if (!id || id.length > 80) {
        res.status(400).json({ error: "INVALID_DISH_ID" });
        return;
      }
      if (typeof req.body?.isAvailable !== "boolean") {
        res.status(400).json({ error: "INVALID_INPUT", message: "isAvailable must be a boolean." });
        return;
      }
      const result = await store.setDishAvailability(id, req.body.isAvailable, now());
      if (result.kind !== "ok") {
        res.status(404).json({ error: "DISH_NOT_FOUND" });
        return;
      }
      const revalidated = await safeRevalidate();
      res.status(200).json({ dish: result.dish, revalidated });
    } catch (error) {
      console.error("[api] PATCH /api/admin/dishes/:id/availability failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  router.put("/dishes/:id/variants", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const id = String(req.params.id ?? "").trim();
      if (!id || id.length > 80) {
        res.status(400).json({ error: "INVALID_DISH_ID" });
        return;
      }
      const check = validateVariantsInput(req.body);
      if (!check.ok) {
        res.status(400).json({ error: check.error, message: check.message });
        return;
      }
      const result = await store.replaceDishVariants(id, check.value, now());
      if (result.kind !== "ok") {
        res.status(404).json({ error: "DISH_NOT_FOUND" });
        return;
      }
      const revalidated = await safeRevalidate();
      res.status(200).json({ dish: result.dish, revalidated });
    } catch (error) {
      console.error("[api] PUT /api/admin/dishes/:id/variants failed:", error);
      res.status(503).json({ error: "ADMIN_MENU_UNAVAILABLE" });
    }
  });

  // --- Cloudinary Signed Uploads ---
  router.post("/uploads/sign", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    const folder = typeof req.body?.folder === "string" ? req.body.folder : undefined;
    const signed = signUpload({ folder, now: now() });
    if (!signed.ok) {
      res.status(503).json({
        error: signed.error,
        message: "Cloudinary credentials are not configured on the server.",
      });
      return;
    }
    res.status(200).json(signed.value);
  });

  // --- Store Settings & Telegram Test ---
  router.get("/settings", requireAdmin, async (_req, res) => {
    try {
      const settings = await store.getSettings();
      res.status(200).json({
        settings,
        store: isStoreOpenNow(settings, now()),
        telegramConfigured: checkTelegramConfigured(),
      });
    } catch (error) {
      console.error("[api] GET /api/admin/settings failed:", error);
      res.status(503).json({ error: "ADMIN_SETTINGS_UNAVAILABLE" });
    }
  });

  router.put("/settings", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const check = validateStoreSettingsInput(req.body);
      if (!check.ok) {
        res.status(400).json({ error: check.error, message: check.message });
        return;
      }
      const current = now();
      const settings = await store.updateSettings(check.value, current);
      const revalidated = await safeRevalidate();
      res.status(200).json({
        settings,
        store: isStoreOpenNow(settings, current),
        telegramConfigured: checkTelegramConfigured(),
        revalidated,
      });
    } catch (error) {
      console.error("[api] PUT /api/admin/settings failed:", error);
      res.status(503).json({ error: "ADMIN_SETTINGS_UNAVAILABLE" });
    }
  });

  router.post("/settings/telegram-test", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      const outcome = await sendTelegramTest({
        adminName: req.admin?.name,
        now: now(),
      });
      if (outcome.ok) {
        res.status(200).json({ ok: true, message: "Test Telegram alert delivered." });
        return;
      }
      const status = outcome.error === "TELEGRAM_NOT_CONFIGURED" ? 400 : 502;
      res.status(status).json({
        ok: false,
        error: outcome.error,
        message:
          outcome.error === "TELEGRAM_NOT_CONFIGURED"
            ? "TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must be set on the server."
            : `Telegram alert failed: ${outcome.error}`,
      });
    } catch (error) {
      console.error("[api] POST /api/admin/settings/telegram-test failed:", error);
      res.status(502).json({ ok: false, error: "TELEGRAM_TEST_FAILED" });
    }
  });

  return router;
}
