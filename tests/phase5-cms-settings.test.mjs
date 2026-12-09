import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import {
  DEFAULT_STORE_HOURS,
  DEFAULT_STORE_SETTINGS,
  normalizeImageUrl,
  slugifyMenuText,
  validateCategoryCreateInput,
  validateDishCreateInput,
  validateStoreSettingsInput,
  validateVariantsInput,
} from "../shared/menu.ts";
import {
  createCloudinaryUploadSignature,
  sendTelegramTestMessage,
  signCloudinaryParams,
  triggerMenuRevalidation,
} from "../backend/src/services/notifications.ts";

const ORIGIN = "http://localhost:3000";
const NOW = new Date("2026-12-12T08:00:00Z"); // Sat 14:00 Asia/Dhaka

function makeMemoryAdminAuthStore(admin) {
  const admins = new Map([[admin.email.toLowerCase(), { ...admin }]]);
  const sessions = new Map();
  return {
    async findAdminByEmail(email) {
      return admins.get(email.toLowerCase()) ?? null;
    },
    async findSessionWithAdmin(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s) return null;
      const found = [...admins.values()].find((a) => a.id === s.adminId) ?? null;
      return found ? { session: { ...s }, admin: { ...found } } : null;
    },
    async recordFailedLogin() {
      return { failedAttempts: 0, lockedUntil: null };
    },
    async recordSuccessfulLogin() {},
    async createSession(session) {
      sessions.set(session.tokenHash, { ...session, revokedAt: null });
    },
    async revokeSession(tokenHash, at) {
      const s = sessions.get(tokenHash);
      if (s) s.revokedAt = at;
    },
    async updatePasswordAndRevokeOtherSessions() {},
  };
}

function makeMemoryAdminMenuStore() {
  const categories = new Map([
    [
      "pizza",
      {
        id: "pizza",
        slug: "pizza",
        name: "Wood-Fired Pizza",
        shortName: "Pizza",
        description: "Hand-stretched pizzas",
        pageReference: "Page 4",
        sortOrder: 0,
        isActive: true,
      },
    ],
  ]);

  const dishes = new Map([
    [
      "pizza-1",
      {
        id: "pizza-1",
        categoryId: "pizza",
        slug: "bbq-chicken-pizza",
        name: "BBQ Chicken Pizza",
        description: "Smoky BBQ chicken",
        portion: null,
        basePriceBdt: 850,
        imageUrl: "https://res.cloudinary.com/demo/image/upload/pizza.jpg",
        isPopular: true,
        isSpicy: false,
        isAvailable: true,
        sortOrder: 0,
        variants: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            label: '10"',
            priceBdt: 850,
            isDefault: true,
            isAvailable: true,
            sortOrder: 0,
          },
          {
            id: "22222222-2222-4222-8222-222222222222",
            label: '12"',
            priceBdt: 1000,
            isDefault: false,
            isAvailable: true,
            sortOrder: 1,
          },
        ],
      },
    ],
  ]);

  let settings = structuredClone(DEFAULT_STORE_SETTINGS);

  return {
    async getFullMenu() {
      return {
        categories: [...categories.values()].sort((a, b) => a.sortOrder - b.sortOrder),
        items: [...dishes.values()].sort((a, b) => a.sortOrder - b.sortOrder),
      };
    },
    async createCategory(input) {
      if ([...categories.values()].some((c) => c.slug === input.slug || c.id === input.slug)) {
        return { kind: "conflict", message: "A category with this slug already exists." };
      }
      const cat = {
        id: input.slug,
        slug: input.slug,
        name: input.name,
        shortName: input.shortName,
        description: input.description,
        pageReference: input.pageReference,
        sortOrder: input.sortOrder,
        isActive: input.isActive,
      };
      categories.set(cat.id, cat);
      return { kind: "ok", category: { ...cat } };
    },
    async updateCategory(id, patch) {
      const existing = categories.get(id);
      if (!existing) return { kind: "not_found" };
      if (
        patch.slug &&
        [...categories.values()].some((c) => c.id !== id && c.slug === patch.slug)
      ) {
        return { kind: "conflict", message: "A category with this slug already exists." };
      }
      const updated = { ...existing, ...patch };
      categories.set(id, updated);
      return { kind: "ok", category: { ...updated } };
    },
    async deleteCategory(id) {
      if (!categories.has(id)) return { kind: "not_found" };
      if ([...dishes.values()].some((d) => d.categoryId === id)) {
        return { kind: "in_use" };
      }
      categories.delete(id);
      return { kind: "deleted" };
    },
    async createDish(input) {
      if (!categories.has(input.categoryId)) return { kind: "category_not_found" };
      if ([...dishes.values()].some((d) => d.slug === input.slug)) {
        return { kind: "conflict", message: "A dish with this slug already exists." };
      }
      const dish = {
        id: `dish-${randomUUID().slice(0, 8)}`,
        ...input,
        variants: [],
      };
      dishes.set(dish.id, dish);
      return { kind: "ok", dish: structuredClone(dish) };
    },
    async updateDish(id, patch) {
      const existing = dishes.get(id);
      if (!existing) return { kind: "not_found" };
      if (patch.categoryId && !categories.has(patch.categoryId)) {
        return { kind: "category_not_found" };
      }
      if (patch.slug && [...dishes.values()].some((d) => d.id !== id && d.slug === patch.slug)) {
        return { kind: "conflict", message: "A dish with this slug already exists." };
      }
      const updated = { ...existing, ...patch };
      dishes.set(id, updated);
      return { kind: "ok", dish: structuredClone(updated) };
    },
    async setDishAvailability(id, isAvailable) {
      const existing = dishes.get(id);
      if (!existing) return { kind: "not_found" };
      existing.isAvailable = isAvailable;
      return { kind: "ok", dish: structuredClone(existing) };
    },
    async deleteDish(id) {
      if (!dishes.has(id)) return { kind: "not_found" };
      dishes.delete(id);
      return { kind: "deleted" };
    },
    async replaceDishVariants(dishId, variants) {
      const existing = dishes.get(dishId);
      if (!existing) return { kind: "not_found" };
      const existingIds = new Set(existing.variants.map((v) => v.id));
      existing.variants = variants.map((v, idx) => ({
        id: v.id && existingIds.has(v.id) ? v.id : randomUUID(),
        label: v.label,
        priceBdt: v.priceBdt,
        isDefault: v.isDefault,
        isAvailable: v.isAvailable,
        sortOrder: v.sortOrder ?? idx,
      }));
      if (variants.length > 0) {
        existing.basePriceBdt = Math.min(...variants.map((v) => v.priceBdt));
      }
      return { kind: "ok", dish: structuredClone(existing) };
    },
    async getSettings() {
      return structuredClone(settings);
    },
    async updateSettings(input) {
      settings = structuredClone(input);
      return structuredClone(settings);
    },
  };
}

async function startServer(options) {
  const { createApp } = await import("../backend/dist/server.js");
  const app = createApp(options);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function loginAsAdmin(baseUrl, email, password) {
  const res = await fetch(`${baseUrl}/api/admin/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  const match = (res.headers.get("set-cookie") ?? "").match(/se_admin_sid=([^;]+)/);
  assert.ok(match);
  return `se_admin_sid=${match[1]}`;
}

test("Phase 5 shared validators enforce CMS, variant, image URL, and store settings integrity", () => {
  assert.equal(slugifyMenuText("Café Latté — Chef's Special!"), "cafe-latte-chefs-special");

  assert.equal(normalizeImageUrl("javascript:alert(1)").ok, false);
  assert.equal(normalizeImageUrl("//evil.example/a.jpg").ok, false);
  assert.equal(normalizeImageUrl("/images/dish.webp").ok, true);
  assert.equal(normalizeImageUrl("https://res.cloudinary.com/demo/image/upload/x.webp").ok, true);

  const catOk = validateCategoryCreateInput({ name: "Chef's Specials", shortName: "Specials" });
  assert.equal(catOk.ok, true);
  assert.equal(catOk.value.slug, "chefs-specials");

  const dishBad = validateDishCreateInput({
    categoryId: "pizza",
    name: "Test",
    basePriceBdt: -5,
  });
  assert.equal(dishBad.ok, false);

  // Variants: empty OK, duplicate labels rejected, missing/multiple defaults rejected
  assert.equal(validateVariantsInput([]).ok, true);
  assert.equal(
    validateVariantsInput([
      { label: '10"', priceBdt: 850, isDefault: true },
      { label: '10"', priceBdt: 900, isDefault: false },
    ]).ok,
    false,
  );
  assert.equal(
    validateVariantsInput([
      { label: '10"', priceBdt: 850, isDefault: false },
      { label: '12"', priceBdt: 1000, isDefault: false },
    ]).ok,
    false,
  );
  assert.equal(
    validateVariantsInput([
      { label: '10"', priceBdt: 850, isDefault: true },
      { label: '12"', priceBdt: 1000, isDefault: false },
    ]).ok,
    true,
  );

  // Store settings: reject invalid mode, invalid HH:MM, identical open/close when not closed
  assert.equal(
    validateStoreSettingsInput({ ...DEFAULT_STORE_SETTINGS, storeStatusMode: "open" }).ok,
    false,
  );
  assert.equal(
    validateStoreSettingsInput({
      ...DEFAULT_STORE_SETTINGS,
      storeHours: { ...DEFAULT_STORE_HOURS, fri: { open: "25:00", close: "23:00" } },
    }).ok,
    false,
  );
  assert.equal(
    validateStoreSettingsInput({
      ...DEFAULT_STORE_SETTINGS,
      storeHours: { ...DEFAULT_STORE_HOURS, fri: { open: "14:00", close: "14:00" } },
    }).ok,
    false,
  );
  assert.equal(
    validateStoreSettingsInput({
      ...DEFAULT_STORE_SETTINGS,
      storeStatusMode: "force_closed",
      closedMessage: "Eid holiday",
      freeDeliveryMinBdt: 1500,
    }).ok,
    true,
  );
});

test("Cloudinary SHA-1 signature matches official Cloudinary spec vector & helpers handle config", async () => {
  // Official Cloudinary doc vector: timestamp=1315060510 + secret "abcd" -> a21ad0f63beb4de2e5575204b79ab90bffb02c10
  assert.equal(
    signCloudinaryParams({ timestamp: 1315060510 }, "abcd"),
    "a21ad0f63beb4de2e5575204b79ab90bffb02c10",
  );

  const missing = createCloudinaryUploadSignature({ cloudName: "", apiKey: "", apiSecret: "" });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, "CLOUDINARY_NOT_CONFIGURED");

  const signed = createCloudinaryUploadSignature({
    cloudName: "salt-ember-cloud",
    apiKey: "123456",
    apiSecret: "secret_key",
    folder: "/salt-ember/dishes/",
    now: new Date(1_700_000_000_000),
  });
  assert.equal(signed.ok, true);
  assert.equal(signed.value.folder, "salt-ember/dishes");
  assert.equal(signed.value.timestamp, 1_700_000_000);
  assert.equal(
    signed.value.uploadUrl,
    "https://api.cloudinary.com/v1_1/salt-ember-cloud/image/upload",
  );
  assert.equal(
    signed.value.signature,
    signCloudinaryParams({ folder: "salt-ember/dishes", timestamp: 1_700_000_000 }, "secret_key"),
  );

  // Revalidation helper sends secret header & never throws on network error
  let capturedHeader = "";
  const revalOk = await triggerMenuRevalidation({
    webOrigin: "http://web:3000",
    secret: "top-secret",
    fetchImpl: async (_url, init) => {
      capturedHeader = init.headers["x-revalidate-secret"];
      return new Response(JSON.stringify({ revalidated: true }), { status: 200 });
    },
  });
  assert.equal(revalOk.ok, true);
  assert.equal(capturedHeader, "top-secret");

  const revalFail = await triggerMenuRevalidation({
    webOrigin: "http://web:3000",
    secret: "top-secret",
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(revalFail.ok, false);

  // Telegram test message helper
  let sentBody = null;
  const tgOk = await sendTelegramTestMessage({
    botToken: "bot-token",
    chatId: "9999",
    adminName: "Owner",
    now: NOW,
    fetchImpl: async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  assert.equal(tgOk.ok, true);
  assert.match(sentBody.text, /Salt & Ember Telegram Test/);
  assert.match(sentBody.text, /Owner/);
});

test("Admin Menu CMS & Store Settings routes enforce auth, CSRF, CRUD, variants, uploads, settings & revalidation", async () => {
  const { hashPassword } = await import("../backend/src/auth/password.ts");
  const adminPasswordHash = await hashPassword("AdminSecret#2026");
  const adminAuthStore = makeMemoryAdminAuthStore({
    id: "admin-1",
    email: "owner@saltandember.com",
    name: "Owner",
    passwordHash: adminPasswordHash,
    isActive: true,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
  });

  const adminMenuStore = makeMemoryAdminMenuStore();
  let revalidationCalls = 0;
  let telegramTestCalls = 0;

  const srv = await startServer({
    adminAuthStore,
    adminMenuStore,
    allowedOrigins: [ORIGIN],
    now: () => NOW,
    revalidateMenu: async () => {
      revalidationCalls++;
      return { ok: true };
    },
    signUpload: () =>
      createCloudinaryUploadSignature({
        cloudName: "demo",
        apiKey: "key123",
        apiSecret: "sec123",
        folder: "salt-ember",
        now: NOW,
      }),
    isTelegramConfigured: () => true,
    sendTelegramTest: async () => {
      telegramTestCalls++;
      return { ok: true };
    },
  });

  try {
    // 1. Unauthenticated requests rejected with 401
    for (const [method, path] of [
      ["GET", "/api/admin/menu"],
      ["POST", "/api/admin/categories"],
      ["POST", "/api/admin/dishes"],
      ["PATCH", "/api/admin/dishes/pizza-1/availability"],
      ["PUT", "/api/admin/dishes/pizza-1/variants"],
      ["POST", "/api/admin/uploads/sign"],
      ["GET", "/api/admin/settings"],
      ["PUT", "/api/admin/settings"],
      ["POST", "/api/admin/settings/telegram-test"],
    ]) {
      const res = await fetch(`${srv.baseUrl}${path}`, {
        method,
        headers: method !== "GET" ? { "Content-Type": "application/json", Origin: ORIGIN } : {},
        body: method !== "GET" ? JSON.stringify({}) : undefined,
      });
      assert.equal(res.status, 401, `${method} ${path} must require admin auth`);
    }

    const cookie = await loginAsAdmin(srv.baseUrl, "owner@saltandember.com", "AdminSecret#2026");

    // 2. Wrong Origin rejected with 403 CSRF_FORBIDDEN
    const csrfRes = await fetch(`${srv.baseUrl}/api/admin/dishes/pizza-1/availability`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ isAvailable: false }),
    });
    assert.equal(csrfRes.status, 403);
    assert.equal((await csrfRes.json()).error, "CSRF_FORBIDDEN");

    // 3. GET /api/admin/menu returns categories + dishes + variants
    const menuRes = await fetch(`${srv.baseUrl}/api/admin/menu`, { headers: { Cookie: cookie } });
    assert.equal(menuRes.status, 200);
    const menuBody = await menuRes.json();
    assert.equal(menuBody.categories.length, 1);
    assert.equal(menuBody.items.length, 1);
    assert.equal(menuBody.items[0].variants.length, 2);

    // 4. Category CRUD + 409 CATEGORY_IN_USE + 409 SLUG_EXISTS
    const deleteInUse = await fetch(`${srv.baseUrl}/api/admin/categories/pizza`, {
      method: "DELETE",
      headers: { Cookie: cookie, Origin: ORIGIN },
    });
    assert.equal(deleteInUse.status, 409);
    assert.equal((await deleteInUse.json()).error, "CATEGORY_IN_USE");

    const createCat = await fetch(`${srv.baseUrl}/api/admin/categories`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({
        name: "Desserts",
        shortName: "Sweets",
        description: "Sweet treats",
        sortOrder: 2,
      }),
    });
    assert.equal(createCat.status, 201);
    const createdCatBody = await createCat.json();
    assert.equal(createdCatBody.category.slug, "desserts");
    assert.equal(createdCatBody.revalidated, true);
    assert.equal(revalidationCalls, 1);

    // Duplicate slug -> 409
    const dupCat = await fetch(`${srv.baseUrl}/api/admin/categories`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ name: "Desserts" }),
    });
    assert.equal(dupCat.status, 409);

    // Update & delete empty category
    const patchCat = await fetch(`${srv.baseUrl}/api/admin/categories/desserts`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(patchCat.status, 200);
    assert.equal((await patchCat.json()).category.isActive, false);

    const delCat = await fetch(`${srv.baseUrl}/api/admin/categories/desserts`, {
      method: "DELETE",
      headers: { Cookie: cookie, Origin: ORIGIN },
    });
    assert.equal(delCat.status, 200);
    assert.equal(revalidationCalls, 3);

    // 5. Dish CRUD + Quick Sold-Out toggle + Atomic Variants PUT
    const createDish = await fetch(`${srv.baseUrl}/api/admin/dishes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({
        categoryId: "pizza",
        name: "Smoky Pepperoni",
        basePriceBdt: 920,
        isPopular: true,
        isSpicy: true,
      }),
    });
    assert.equal(createDish.status, 201);
    const createdDish = (await createDish.json()).dish;
    assert.equal(createdDish.slug, "smoky-pepperoni");

    // Toggle Sold Out
    const toggleRes = await fetch(`${srv.baseUrl}/api/admin/dishes/${createdDish.id}/availability`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({ isAvailable: false }),
    });
    assert.equal(toggleRes.status, 200);
    assert.equal((await toggleRes.json()).dish.isAvailable, false);

    // Replace variants (and sync basePriceBdt to min variant price)
    const putVars = await fetch(`${srv.baseUrl}/api/admin/dishes/${createdDish.id}/variants`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({
        variants: [
          { label: '10"', priceBdt: 790, isDefault: true, isAvailable: true },
          { label: '12"', priceBdt: 1090, isDefault: false, isAvailable: true },
        ],
      }),
    });
    assert.equal(putVars.status, 200);
    const putVarsBody = await putVars.json();
    assert.equal(putVarsBody.dish.variants.length, 2);
    assert.equal(putVarsBody.dish.basePriceBdt, 790);

    // Preserve existing variant UUID on update
    const preservedId = putVarsBody.dish.variants[0].id;
    const putVars2 = await fetch(`${srv.baseUrl}/api/admin/dishes/${createdDish.id}/variants`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({
        variants: [
          { id: preservedId, label: '10"', priceBdt: 820, isDefault: false, isAvailable: true },
          { label: '12"', priceBdt: 1120, isDefault: true, isAvailable: true },
        ],
      }),
    });
    assert.equal(putVars2.status, 200);
    const putVars2Body = await putVars2.json();
    assert.equal(putVars2Body.dish.variants[0].id, preservedId);
    assert.equal(putVars2Body.dish.basePriceBdt, 820);

    // Delete dish
    const delDish = await fetch(`${srv.baseUrl}/api/admin/dishes/${createdDish.id}`, {
      method: "DELETE",
      headers: { Cookie: cookie, Origin: ORIGIN },
    });
    assert.equal(delDish.status, 200);

    // 6. Cloudinary upload signing endpoint
    const signRes = await fetch(`${srv.baseUrl}/api/admin/uploads/sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({}),
    });
    assert.equal(signRes.status, 200);
    const signBody = await signRes.json();
    assert.equal(signBody.cloudName, "demo");
    assert.equal(signBody.apiKey, "key123");
    assert.ok(signBody.signature);

    // 7. Store Settings GET + PUT + Telegram test
    const getSettings = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      headers: { Cookie: cookie },
    });
    assert.equal(getSettings.status, 200);
    const settingsInit = await getSettings.json();
    assert.equal(settingsInit.settings.storeStatusMode, "auto");
    assert.equal(settingsInit.store.isOpen, true);
    assert.equal(settingsInit.telegramConfigured, true);

    const putSettings = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: ORIGIN },
      body: JSON.stringify({
        ...DEFAULT_STORE_SETTINGS,
        storeStatusMode: "force_closed",
        closedMessage: "Kitchen maintenance",
        sccDeliveryFeeBdt: 80,
        freeDeliveryMinBdt: 1200,
        minOrderBdt: 250,
      }),
    });
    assert.equal(putSettings.status, 200);
    const updatedSettings = await putSettings.json();
    assert.equal(updatedSettings.store.isOpen, false);
    assert.equal(updatedSettings.store.message, "Kitchen maintenance");
    assert.equal(updatedSettings.settings.sccDeliveryFeeBdt, 80);
    assert.equal(updatedSettings.revalidated, true);

    const tgRes = await fetch(`${srv.baseUrl}/api/admin/settings/telegram-test`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN },
    });
    assert.equal(tgRes.status, 200);
    assert.equal((await tgRes.json()).ok, true);
    assert.equal(telegramTestCalls, 1);

    assert.ok(revalidationCalls >= 8, "Every CMS and Settings write must trigger revalidation");
  } finally {
    await srv.close();
  }
});

test("Phase 5 admin UI pages, AdminShell nav, and Docker Compose Cloudinary wiring exist", () => {
  const shell = fs.readFileSync("components/admin/admin-shell.tsx", "utf8");
  assert.match(shell, /href:\s*"\/admin\/menu"/);
  assert.match(shell, /href:\s*"\/admin\/settings"/);

  const menuPage = fs.readFileSync("app/admin/menu/page.tsx", "utf8");
  assert.match(menuPage, /\/api\/admin\/menu/);
  assert.match(menuPage, /\/api\/admin\/uploads\/sign/);
  assert.match(menuPage, /\/availability/);
  assert.match(menuPage, /\/variants/);

  const settingsPage = fs.readFileSync("app/admin/settings/page.tsx", "utf8");
  assert.match(settingsPage, /\/api\/admin\/settings/);
  assert.match(settingsPage, /\/api\/admin\/settings\/telegram-test/);
  assert.match(settingsPage, /force_closed/);

  const compose = fs.readFileSync("docker-compose.yml", "utf8");
  assert.match(compose, /CLOUDINARY_API_SECRET/);
});
