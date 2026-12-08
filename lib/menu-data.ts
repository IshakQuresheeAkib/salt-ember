import "server-only";
import { timingSafeEqual } from "node:crypto";
import menuSeed from "../shared/menu-seed.json" with { type: "json" };
import {
  DEFAULT_STORE_SETTINGS,
  formatMenuItemPrice,
  isStoreOpenNow,
  type MenuResponseDto,
  type MenuVariantDto,
} from "../shared/menu.ts";
import type { FoodCategory, FoodItem } from "./constants/food-menu-data";

export interface OrderableDish extends FoodItem {
  basePriceBdt: number;
  isAvailable: boolean;
  variants: MenuVariantDto[];
}

export const MENU_CACHE_TAG = "menu";

export type RevalidateTagFn = (tag: string, profile: { expire: number }) => void;
export type RevalidatePathFn = (path: string) => void;

export function isValidRevalidateSecret(
  provided: string | null,
  expected: string | undefined,
): boolean {
  const cleanExpected = expected?.trim();
  if (!cleanExpected || !provided) {
    return false;
  }

  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(cleanExpected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}

export function handleRevalidateMenu(
  request: Request,
  revalidate: RevalidateTagFn,
  expectedSecret: string | undefined = process.env.REVALIDATE_SECRET,
  revalidateRootPath?: RevalidatePathFn,
): Response {
  if (!expectedSecret?.trim()) {
    return Response.json(
      { error: "REVALIDATE_SECRET_NOT_CONFIGURED" },
      { status: 503 },
    );
  }

  const provided = request.headers.get("x-revalidate-secret");
  if (!isValidRevalidateSecret(provided, expectedSecret)) {
    return Response.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  revalidate(MENU_CACHE_TAG, { expire: 0 });
  revalidateRootPath?.("/");
  return Response.json({ revalidated: true, tag: MENU_CACHE_TAG }, { status: 200 });
}

export function buildSeedMenuResponse(now: Date = new Date()): MenuResponseDto {
  return {
    categories: menuSeed.categories.map((cat) => ({
      id: cat.id,
      slug: cat.slug,
      name: cat.name,
      shortName: cat.shortName ?? null,
      description: cat.description,
      pageReference: cat.pageReference,
      sortOrder: cat.sortOrder,
      isActive: cat.isActive,
    })),
    items: menuSeed.items.map((item) => ({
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
        id: `${item.id}:${v.sortOrder}`,
        label: v.label,
        priceBdt: v.priceBdt,
        isDefault: v.isDefault,
        isAvailable: true,
        sortOrder: v.sortOrder,
      })),
    })),
    settings: DEFAULT_STORE_SETTINGS,
    store: isStoreOpenNow(DEFAULT_STORE_SETTINGS, now),
  };
}

export function toFoodCategoriesAndDishes(menu: MenuResponseDto): {
  categories: FoodCategory[];
  dishes: FoodItem[];
} {
  const categories: FoodCategory[] = menu.categories.map((cat) => ({
    id: cat.id,
    name: cat.name,
    ...(cat.shortName ? { shortName: cat.shortName } : {}),
    description: cat.description,
    pageReference: cat.pageReference,
  }));

  // ponytail: filter unavailable dishes until Phase 3 adds the Sold-Out card UI
  const dishes: FoodItem[] = menu.items
    .filter((item) => item.isAvailable)
    .map((item) => ({
      id: item.id,
      name: item.name,
      category: item.categoryId,
      price: formatMenuItemPrice(item),
      ...(item.description ? { description: item.description } : {}),
      ...(item.portion ? { portion: item.portion } : {}),
      ...(item.isPopular ? { isPopular: true } : {}),
      ...(item.isSpicy ? { isSpicy: true } : {}),
      ...(item.imageUrl ? { image: item.imageUrl } : {}),
    }));

  return { categories, dishes };
}

export function toOrderableDishes(menu: MenuResponseDto): OrderableDish[] {
  return menu.items.map((item) => ({
    id: item.id,
    name: item.name,
    category: item.categoryId,
    price: formatMenuItemPrice(item),
    basePriceBdt: item.basePriceBdt,
    isAvailable: item.isAvailable,
    variants: item.variants,
    ...(item.description ? { description: item.description } : {}),
    ...(item.portion ? { portion: item.portion } : {}),
    ...(item.isPopular ? { isPopular: true } : {}),
    ...(item.isSpicy ? { isSpicy: true } : {}),
    ...(item.imageUrl ? { image: item.imageUrl } : {}),
  }));
}

export interface GetCachedMenuOptions {
  apiOrigin?: string;
  fetchImpl?: typeof fetch;
}

export async function getCachedMenu(
  options: GetCachedMenuOptions = {},
): Promise<MenuResponseDto> {
  const apiOrigin = (options.apiOrigin ?? process.env.INTERNAL_API_ORIGIN ?? "").trim();
  if (!apiOrigin) {
    return buildSeedMenuResponse();
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(`${apiOrigin.replace(/\/+$/, "")}/api/menu`, {
      next: { tags: [MENU_CACHE_TAG], revalidate: 300 },
      signal: AbortSignal.timeout(2500),
    });

    if (!response.ok) {
      console.warn(`[menu-data] GET /api/menu returned ${response.status}; falling back to seed JSON`);
      return buildSeedMenuResponse();
    }

    const data = (await response.json()) as Partial<MenuResponseDto>;
    // ponytail: fall back to seed JSON if API payload is malformed or DB has not been seeded yet
    if (
      !Array.isArray(data.categories) ||
      !Array.isArray(data.items) ||
      data.categories.length === 0
    ) {
      console.warn("[menu-data] GET /api/menu returned empty/invalid catalog; falling back to seed JSON");
      return buildSeedMenuResponse();
    }

    const settings = data.settings ?? DEFAULT_STORE_SETTINGS;
    return {
      categories: data.categories,
      items: data.items,
      settings,
      store: isStoreOpenNow(settings),
    };
  } catch (error) {
    console.warn("[menu-data] GET /api/menu failed; falling back to seed JSON:", error);
    return buildSeedMenuResponse();
  }
}
