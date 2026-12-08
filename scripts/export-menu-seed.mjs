import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FOOD_CATEGORIES, FOOD_DISHES } from "../lib/constants/food-menu-data.ts";

function slugify(value) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function parseIntegerPrice(part, dishId) {
  const match = part.match(/\d+/);
  if (!match) {
    throw new Error(`Could not parse BDT price from "${part}" for dish "${dishId}"`);
  }
  return Number.parseInt(match[0], 10);
}

function parseDishPricing(dish) {
  if (!dish.price.includes("/")) {
    return {
      basePriceBdt: parseIntegerPrice(dish.price, dish.id),
      variants: [],
    };
  }

  const priceParts = dish.price.split("/").map((p) => parseIntegerPrice(p.trim(), dish.id));
  const labelParts = (dish.portion ?? "")
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);

  if (priceParts.length !== labelParts.length) {
    throw new Error(
      `Dual-priced dish "${dish.id}" has ${priceParts.length} prices but ${labelParts.length} portion labels ("${dish.portion ?? ""}")`,
    );
  }

  return {
    basePriceBdt: Math.min(...priceParts),
    variants: priceParts.map((priceBdt, index) => ({
      label: labelParts[index],
      priceBdt,
      isDefault: index === 0,
      sortOrder: index,
    })),
  };
}

export function buildMenuSeed() {
  const usedItemSlugs = new Set();

  const categories = FOOD_CATEGORIES.map((cat, index) => ({
    id: cat.id,
    slug: cat.id,
    name: cat.name,
    shortName: cat.shortName ?? cat.name,
    description: cat.description,
    pageReference: cat.pageReference,
    sortOrder: index,
    isActive: true,
  }));

  const categoryCounts = new Map();
  const items = FOOD_DISHES.map((dish) => {
    const sortOrder = categoryCounts.get(dish.category) ?? 0;
    categoryCounts.set(dish.category, sortOrder + 1);

    let slug = slugify(dish.name);
    if (usedItemSlugs.has(slug)) {
      slug = `${slug}-${dish.id}`;
    }
    usedItemSlugs.add(slug);

    const { basePriceBdt, variants } = parseDishPricing(dish);

    return {
      id: dish.id,
      categoryId: dish.category,
      slug,
      name: dish.name,
      description: dish.description ?? null,
      portion: dish.portion ?? null,
      basePriceBdt,
      imageUrl: dish.image ?? null,
      isPopular: Boolean(dish.isPopular),
      isSpicy: Boolean(dish.isSpicy),
      isAvailable: true,
      sortOrder,
      variants,
    };
  });

  return { categories, items };
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  const seed = buildMenuSeed();
  const outUrl = new URL("../shared/menu-seed.json", import.meta.url);
  writeFileSync(outUrl, `${JSON.stringify(seed, null, 2)}\n`, "utf8");
  const variantDishes = seed.items.filter((i) => i.variants.length > 0).length;
  console.log(
    `Exported ${seed.categories.length} categories, ${seed.items.length} dishes (${variantDishes} with variants) -> shared/menu-seed.json`,
  );
}
