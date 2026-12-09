import { asc, eq, inArray } from "drizzle-orm";
import {
  DEFAULT_STORE_SETTINGS,
  isStoreOpenNow,
  type MenuCategoryDto,
  type MenuItemDto,
  type MenuResponseDto,
  type MenuVariantDto,
  type StoreSettingsDto,
} from "../../../shared/menu";
import { getDb } from "../db/client";
import {
  menuCategories,
  menuItems,
  menuItemVariants,
  restaurantSettings,
} from "../db/schema";

export async function loadMenuFromDb(now: Date = new Date()): Promise<MenuResponseDto> {
  const db = getDb();

  const [categoryRows, settingsRows] = await Promise.all([
    db
      .select()
      .from(menuCategories)
      .where(eq(menuCategories.isActive, true))
      .orderBy(asc(menuCategories.sortOrder), asc(menuCategories.id)),
    db.select().from(restaurantSettings).where(eq(restaurantSettings.id, 1)).limit(1),
  ]);

  const settingsRow = settingsRows[0];
  const settings: StoreSettingsDto = settingsRow
    ? {
        storeStatusMode: settingsRow.storeStatusMode,
        closedMessage: settingsRow.closedMessage,
        storeHours: settingsRow.storeHours,
        sccDeliveryFeeBdt: settingsRow.sccDeliveryFeeBdt,
        freeDeliveryMinBdt: settingsRow.freeDeliveryMinBdt,
        minOrderBdt: settingsRow.minOrderBdt,
      }
    : DEFAULT_STORE_SETTINGS;

  const activeCategoryIds = categoryRows.map((c) => c.id);
  const itemRows =
    activeCategoryIds.length > 0
      ? await db
          .select()
          .from(menuItems)
          .where(inArray(menuItems.categoryId, activeCategoryIds))
          .orderBy(asc(menuItems.sortOrder), asc(menuItems.id))
      : [];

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
    list.push({
      id: v.id,
      label: v.label,
      priceBdt: v.priceBdt,
      isDefault: v.isDefault,
      isAvailable: v.isAvailable,
      sortOrder: v.sortOrder,
    });
    variantsByItem.set(v.itemId, list);
  }

  const categories: MenuCategoryDto[] = categoryRows.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    shortName: c.shortName,
    description: c.description,
    pageReference: c.pageReference,
    sortOrder: c.sortOrder,
    isActive: c.isActive,
  }));

  const items: MenuItemDto[] = itemRows.map((i) => ({
    id: i.id,
    categoryId: i.categoryId,
    slug: i.slug,
    name: i.name,
    description: i.description,
    portion: i.portion,
    basePriceBdt: i.basePriceBdt,
    imageUrl: i.imageUrl,
    isPopular: i.isPopular,
    isSpicy: i.isSpicy,
    isAvailable: i.isAvailable,
    sortOrder: i.sortOrder,
    variants: variantsByItem.get(i.id) ?? [],
  }));

  return {
    categories,
    items,
    settings,
    store: isStoreOpenNow(settings, now),
  };
}
