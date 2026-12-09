import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import menuSeed from "../../../shared/menu-seed.json";
import { DEFAULT_STORE_SETTINGS } from "../../../shared/menu";
import { closeDb, getDb } from "./client";
import * as schema from "./schema";

export async function seedCatalog(db: NodePgDatabase<typeof schema>) {
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.restaurantSettings)
      .values({
        id: 1,
        storeStatusMode: DEFAULT_STORE_SETTINGS.storeStatusMode,
        closedMessage: DEFAULT_STORE_SETTINGS.closedMessage,
        storeHours: DEFAULT_STORE_SETTINGS.storeHours,
        sccDeliveryFeeBdt: DEFAULT_STORE_SETTINGS.sccDeliveryFeeBdt,
        freeDeliveryMinBdt: DEFAULT_STORE_SETTINGS.freeDeliveryMinBdt,
        minOrderBdt: DEFAULT_STORE_SETTINGS.minOrderBdt,
      })
      .onConflictDoNothing();

    if (menuSeed.categories.length > 0) {
      await tx
        .insert(schema.menuCategories)
        .values(
          menuSeed.categories.map((cat) => ({
            id: cat.id,
            slug: cat.slug,
            name: cat.name,
            shortName: cat.shortName,
            description: cat.description,
            pageReference: cat.pageReference,
            sortOrder: cat.sortOrder,
            isActive: cat.isActive,
          })),
        )
        .onConflictDoNothing();
    }

    if (menuSeed.items.length > 0) {
      await tx
        .insert(schema.menuItems)
        .values(
          menuSeed.items.map((item) => ({
            id: item.id,
            categoryId: item.categoryId,
            slug: item.slug,
            name: item.name,
            description: item.description,
            portion: item.portion,
            basePriceBdt: item.basePriceBdt,
            imageUrl: item.imageUrl,
            isPopular: item.isPopular,
            isSpicy: item.isSpicy,
            isAvailable: item.isAvailable,
            sortOrder: item.sortOrder,
          })),
        )
        .onConflictDoNothing();

      const variantRows = menuSeed.items.flatMap((item) =>
        item.variants.map((variant) => ({
          itemId: item.id,
          label: variant.label,
          priceBdt: variant.priceBdt,
          isDefault: variant.isDefault,
          isAvailable: true,
          sortOrder: variant.sortOrder,
        })),
      );

      if (variantRows.length > 0) {
        await tx
          .insert(schema.menuItemVariants)
          .values(variantRows)
          .onConflictDoNothing();
      }
    }
  });

  return {
    categories: menuSeed.categories.length,
    items: menuSeed.items.length,
    variants: menuSeed.items.reduce((sum, i) => sum + i.variants.length, 0),
  };
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  seedCatalog(getDb())
    .then((counts) => {
      console.log(
        `[seed] ensured ${counts.categories} categories, ${counts.items} items, ${counts.variants} variants, and store settings`,
      );
    })
    .catch((err) => {
      console.error("[seed] failed:", err);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
}
