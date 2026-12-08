import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import menuSeed from "../shared/menu-seed.json" with { type: "json" };
import {
  DEFAULT_STORE_HOURS,
  DEFAULT_STORE_SETTINGS,
  formatMenuItemPrice,
  isStoreOpenNow,
} from "../shared/menu.ts";
import {
  buildSeedMenuResponse,
  getCachedMenu,
  handleRevalidateMenu,
  MENU_CACHE_TAG,
  toFoodCategoriesAndDishes,
} from "../lib/menu-data.ts";
import { generateMenuStructuredData } from "../lib/seo-schema.ts";
import { FOOD_CATEGORIES, FOOD_DISHES } from "../lib/constants/food-menu-data.ts";
import { siteConfig } from "../lib/constants/site.ts";

test("shared/menu-seed.json preserves all 14 categories, 136 dishes, and 9 dual-priced variant sets", () => {
  assert.equal(menuSeed.categories.length, 14);
  assert.equal(menuSeed.items.length, 136);

  const variantItems = menuSeed.items.filter((i) => i.variants.length > 0);
  assert.equal(variantItems.length, 9);

  const slugs = new Set(menuSeed.items.map((i) => i.slug));
  assert.equal(slugs.size, menuSeed.items.length, "Every menu item slug must be unique");
  assert.ok(slugs.has("sauteed-vegetables"), "Accented slugs should normalize cleanly");
  assert.ok(slugs.has("cafe-latte"), "Accented cafe-latte slug should normalize cleanly");
  assert.ok(slugs.has("meat-lovers"), "Apostrophe slug should normalize cleanly");

  for (const item of variantItems) {
    assert.equal(item.variants.length, 2, `${item.id} should have 2 variants`);
    assert.equal(
      item.variants.filter((v) => v.isDefault).length,
      1,
      `${item.id} must have exactly one default variant`,
    );
    assert.equal(
      item.basePriceBdt,
      Math.min(...item.variants.map((v) => v.priceBdt)),
      `${item.id} basePriceBdt should equal lowest variant price`,
    );
  }
});

test("isStoreOpenNow enforces Asia/Dhaka hours (Fri 14:00, Sat-Thu 11:00, UTC midnight rollover) and 3-state mode", () => {
  // Friday 2026-12-11 13:59 +06:00 (07:59 UTC) -> closed
  const friBeforeOpen = new Date("2026-12-11T07:59:00Z");
  assert.equal(isStoreOpenNow(DEFAULT_STORE_SETTINGS, friBeforeOpen).isOpen, false);

  // Friday 2026-12-11 14:00 +06:00 (08:00 UTC) -> open
  const friAtOpen = new Date("2026-12-11T08:00:00Z");
  assert.equal(isStoreOpenNow(DEFAULT_STORE_SETTINGS, friAtOpen).isOpen, true);

  // Saturday 2026-12-12 00:30 +06:00 (Friday 18:30 UTC) -> closed after midnight Dhaka rollover
  const satAfterMidnight = new Date("2026-12-11T18:30:00Z");
  assert.equal(isStoreOpenNow(DEFAULT_STORE_SETTINGS, satAfterMidnight).isOpen, false);

  // Saturday 2026-12-12 11:00 +06:00 (05:00 UTC) -> open
  const satAtOpen = new Date("2026-12-12T05:00:00Z");
  assert.equal(isStoreOpenNow(DEFAULT_STORE_SETTINGS, satAtOpen).isOpen, true);

  // 3-state overrides ignore clock
  assert.equal(
    isStoreOpenNow(
      { storeStatusMode: "force_open", closedMessage: null, storeHours: DEFAULT_STORE_HOURS },
      friBeforeOpen,
    ).isOpen,
    true,
  );
  const forcedClosed = isStoreOpenNow(
    {
      storeStatusMode: "force_closed",
      closedMessage: "Eid break",
      storeHours: DEFAULT_STORE_HOURS,
    },
    satAtOpen,
  );
  assert.equal(forcedClosed.isOpen, false);
  assert.equal(forcedClosed.message, "Eid break");

  // Auto mode must not leak stale force_closed message
  const autoClosedWithStaleMsg = isStoreOpenNow(
    {
      storeStatusMode: "auto",
      closedMessage: "Eid break",
      storeHours: DEFAULT_STORE_HOURS,
    },
    friBeforeOpen,
  );
  assert.equal(autoClosedWithStaleMsg.isOpen, false);
  assert.doesNotMatch(autoClosedWithStaleMsg.message ?? "", /Eid break/);

  // Overnight / midnight closing hours (Fri 14:00 -> 01:00)
  const lateHours = {
    ...DEFAULT_STORE_HOURS,
    fri: { open: "14:00", close: "01:00" },
  };
  assert.equal(
    isStoreOpenNow(
      { storeStatusMode: "auto", closedMessage: null, storeHours: lateHours },
      satAfterMidnight, // Sat 00:30 +06:00 -> still inside Fri overnight window
    ).isOpen,
    true,
  );
  assert.equal(
    isStoreOpenNow(
      { storeStatusMode: "auto", closedMessage: null, storeHours: lateHours },
      new Date("2026-12-11T19:00:00Z"), // Sat 01:00 +06:00 -> closed
    ).isOpen,
    false,
  );
});

test("toFoodCategoriesAndDishes filters unavailable items and formatMenuItemPrice prefers available variants", () => {
  const seedMenu = buildSeedMenuResponse(new Date("2026-12-12T06:00:00Z"));
  const pizza = seedMenu.items.find((i) => i.id === "pizza-1");
  assert.equal(formatMenuItemPrice(pizza), "850 / 1000 TK");

  const oneVariantSoldOut = {
    ...pizza,
    variants: pizza.variants.map((v, idx) => ({ ...v, isAvailable: idx === 0 })),
  };
  assert.equal(formatMenuItemPrice(oneVariantSoldOut), "850 TK");

  const mutated = {
    ...seedMenu,
    items: seedMenu.items.map((i, idx) => (idx === 0 ? { ...i, isAvailable: false } : i)),
  };
  const { dishes } = toFoodCategoriesAndDishes(mutated);
  assert.equal(dishes.length, 135);
});

test("seed menu round-trips cleanly into FoodMenuSection and Schema.org Menu JSON-LD", () => {
  const seedMenu = buildSeedMenuResponse(new Date("2026-12-12T06:00:00Z"));
  const { categories, dishes } = toFoodCategoriesAndDishes(seedMenu);

  assert.equal(categories.length, FOOD_CATEGORIES.length);
  assert.equal(dishes.length, FOOD_DISHES.length);
  assert.equal(formatMenuItemPrice(seedMenu.items.find((i) => i.id === "pizza-1")), "850 / 1000 TK");

  const structured = generateMenuStructuredData(categories, dishes, siteConfig);
  const itemCount = structured.hasMenuSection.reduce((sum, s) => sum + s.hasMenuItem.length, 0);
  assert.equal(itemCount, 136);
});

test("getCachedMenu passes menu cache tag and falls back to seed JSON on network failure", async () => {
  const liveMenu = buildSeedMenuResponse();
  liveMenu.categories = liveMenu.categories.slice(0, 1);
  liveMenu.items = liveMenu.items.filter((i) => i.categoryId === liveMenu.categories[0].id);
  liveMenu.settings = { ...DEFAULT_STORE_SETTINGS, storeStatusMode: "force_open" };
  liveMenu.store = { isOpen: false, reason: "closed_hours", message: "stale cached snapshot" };

  let capturedUrl = "";
  let capturedInit = null;
  const fetched = await getCachedMenu({
    apiOrigin: "http://api:4000/",
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(JSON.stringify(liveMenu), { status: 200 });
    },
  });

  assert.equal(capturedUrl, "http://api:4000/api/menu");
  assert.deepEqual(capturedInit.next, { tags: [MENU_CACHE_TAG], revalidate: 300 });
  assert.equal(fetched.categories.length, 1);
  assert.equal(fetched.store.isOpen, true, "getCachedMenu must recompute store state from settings");

  const fallback = await getCachedMenu({
    apiOrigin: "http://127.0.0.1:1",
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(fallback.categories.length, 14);
  assert.equal(fallback.items.length, 136);
});

test("handleRevalidateMenu enforces secret and calls revalidateTag('menu', { expire: 0 }) + revalidatePath('/')", async () => {
  const calls = [];
  const paths = [];
  const fakeRevalidate = (tag, profile) => calls.push({ tag, profile });
  const fakeRevalidatePath = (path) => paths.push(path);

  const unconfigured = handleRevalidateMenu(
    new Request("http://localhost/internal/revalidate", { method: "POST" }),
    fakeRevalidate,
    "",
    fakeRevalidatePath,
  );
  assert.equal(unconfigured.status, 503);

  const unauthorized = handleRevalidateMenu(
    new Request("http://localhost/internal/revalidate", {
      method: "POST",
      headers: { "x-revalidate-secret": "wrong" },
    }),
    fakeRevalidate,
    "super-secret",
    fakeRevalidatePath,
  );
  assert.equal(unauthorized.status, 401);
  assert.equal(calls.length, 0);
  assert.equal(paths.length, 0);

  const ok = handleRevalidateMenu(
    new Request("http://localhost/internal/revalidate", {
      method: "POST",
      headers: { "x-revalidate-secret": "super-secret" },
    }),
    fakeRevalidate,
    "super-secret",
    fakeRevalidatePath,
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { revalidated: true, tag: "menu" });
  assert.deepEqual(calls, [{ tag: "menu", profile: { expire: 0 } }]);
  assert.deepEqual(paths, ["/"]);
});

test("Express GET /api/menu returns 200 menu payload and 503 on loader failure", async (t) => {
  if (!fs.existsSync("backend/dist/server.js")) {
    t.skip("backend/dist/server.js not built yet — run npm run build:api");
    return;
  }

  const { createApp } = await import("../backend/dist/server.js");
  const sample = buildSeedMenuResponse();

  const run = async (loadMenu) => {
    const app = createApp({ loadMenu });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const { port } = server.address();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/menu`);
      return {
        status: res.status,
        cacheControl: res.headers.get("cache-control"),
        body: await res.json(),
      };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  };

  const ok = await run(async () => sample);
  assert.equal(ok.status, 200);
  assert.equal(ok.cacheControl, "no-store");
  assert.equal(ok.body.categories.length, 14);
  assert.equal(ok.body.items.length, 136);

  const down = await run(async () => {
    throw new Error("db down");
  });
  assert.equal(down.status, 503);
  assert.deepEqual(down.body, { error: "MENU_UNAVAILABLE" });
});

test("Compiled seedCatalog runs inside a transaction with onConflictDoNothing", async (t) => {
  if (!fs.existsSync("backend/dist/db/seed.js")) {
    t.skip("backend/dist/db/seed.js not built yet — run npm run build:api");
    return;
  }

  assert.ok(fs.existsSync("backend/dist/db/migrate.js"), "Production migrator dist/db/migrate.js must be built");

  const { seedCatalog } = await import("../backend/dist/db/seed.js");
  const inserts = [];
  let inTransaction = false;
  const tx = {
    insert() {
      return {
        values(rows) {
          return {
            async onConflictDoNothing() {
              inserts.push(Array.isArray(rows) ? rows.length : 1);
            },
          };
        },
      };
    },
  };
  const fakeDb = {
    async transaction(fn) {
      inTransaction = true;
      return fn(tx);
    },
  };

  const counts = await seedCatalog(fakeDb);
  assert.equal(inTransaction, true);
  assert.deepEqual(counts, { categories: 14, items: 136, variants: 18 });
  assert.deepEqual(inserts, [1, 14, 136, 18]);
});

test("Caddy blocks /internal/* publicly and FoodMenuSection omits static catalog values from client bundle", () => {
  const caddy = fs.readFileSync("deploy/Caddyfile", "utf8");
  assert.match(caddy, /handle\s+\/internal\/\*\s*\{\s*respond\s+404\s*\}/);

  const section = fs.readFileSync("components/food-menu-section.tsx", "utf8");
  assert.doesNotMatch(section, /\bFOOD_DISHES\b/);
  assert.doesNotMatch(section, /\bFOOD_CATEGORIES\b/);
});
