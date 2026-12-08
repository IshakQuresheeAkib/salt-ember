import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const ORIGIN = "http://localhost:3000";

function makeMemoryAdminStore(initialAdmins = []) {
  const admins = new Map();
  const sessions = new Map();

  for (const a of initialAdmins) {
    admins.set(a.email.toLowerCase(), { ...a, email: a.email.toLowerCase() });
  }

  return {
    admins,
    sessions,
    async findAdminByEmail(email) {
      return admins.get(email.toLowerCase()) ?? null;
    },
    async findSessionWithAdmin(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s) return null;
      const admin = [...admins.values()].find((a) => a.id === s.adminId) ?? null;
      if (!admin) return null;
      return { session: { ...s }, admin: { ...admin } };
    },
    async recordFailedLogin(adminId, at, maxAttempts, lockDurationMs) {
      for (const a of admins.values()) {
        if (a.id === adminId) {
          const priorLockExpired =
            a.lockedUntil !== null && a.lockedUntil.getTime() <= at.getTime();
          const nextAttempts = priorLockExpired ? 1 : a.failedAttempts + 1;
          a.failedAttempts = nextAttempts;
          a.lockedUntil =
            nextAttempts >= maxAttempts
              ? new Date(at.getTime() + lockDurationMs)
              : null;
          return { failedAttempts: a.failedAttempts, lockedUntil: a.lockedUntil };
        }
      }
      return { failedAttempts: 0, lockedUntil: null };
    },
    async recordSuccessfulLogin(adminId, at) {
      for (const a of admins.values()) {
        if (a.id === adminId) {
          a.failedAttempts = 0;
          a.lockedUntil = null;
          a.lastLoginAt = at;
        }
      }
    },
    async createSession(session) {
      sessions.set(session.tokenHash, { ...session, revokedAt: null });
    },
    async revokeSession(tokenHash, at) {
      const s = sessions.get(tokenHash);
      if (s && !s.revokedAt) s.revokedAt = at;
    },
    async updatePasswordAndRevokeOtherSessions(adminId, passwordHash, keepTokenHash, at) {
      for (const a of admins.values()) {
        if (a.id === adminId) {
          a.passwordHash = passwordHash;
        }
      }
      for (const s of sessions.values()) {
        if (s.adminId === adminId && s.tokenHash !== keepTokenHash && !s.revokedAt) {
          s.revokedAt = at;
        }
      }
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

function extractCookiePair(setCookieHeader, name) {
  if (!setCookieHeader) return "";
  const match = setCookieHeader.match(new RegExp(`(?:^|,\\s*)${name}=([^;]+)`));
  return match ? `${name}=${match[1]}` : "";
}

test("scrypt password hashing, verification, policy, and SHA-256 session tokens work", async () => {
  const {
    hashPassword,
    verifyPassword,
    validatePasswordPolicy,
    generateSessionToken,
    hashSessionToken,
  } = await import("../backend/src/auth/password.ts");

  assert.equal(validatePasswordPolicy("short9").ok, false);
  assert.equal(validatePasswordPolicy("StrongPass123!").ok, true);

  const hash1 = await hashPassword("SaltAndEmber#2026");
  const hash2 = await hashPassword("SaltAndEmber#2026");
  assert.match(hash1, /^scrypt\$\d+\$\d+\$\d+\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.notEqual(hash1, hash2, "Salts must be random per hash");
  assert.equal(await verifyPassword("SaltAndEmber#2026", hash1), true);
  assert.equal(await verifyPassword("WrongPassword123", hash1), false);
  assert.equal(await verifyPassword("SaltAndEmber#2026", "malformed"), false);

  const { rawToken, tokenHash } = generateSessionToken();
  assert.ok(rawToken.length >= 32);
  assert.equal(tokenHash, hashSessionToken(rawToken));
  assert.notEqual(rawToken, tokenHash);
});

test("Admin login enforces Origin CSRF, HttpOnly session cookie, /me, password change, and logout", async () => {
  const { hashPassword, hashSessionToken } = await import("../backend/src/auth/password.ts");
  const passwordHash = await hashPassword("InitialPass#2026");
  let clock = new Date("2026-12-09T12:00:00Z");

  const store = makeMemoryAdminStore([
    {
      id: "11111111-1111-4111-8111-111111111111",
      email: "owner@saltandember.com",
      name: "Owner",
      passwordHash,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
    },
  ]);

  const srv = await startServer({
    adminAuthStore: store,
    allowedOrigins: [ORIGIN],
    now: () => clock,
  });

  try {
    // 1. Cross-site Origin rejected on login
    const csrfBlocked = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ email: "owner@saltandember.com", password: "InitialPass#2026" }),
    });
    assert.equal(csrfBlocked.status, 403);
    assert.deepEqual(await csrfBlocked.json(), { error: "CSRF_FORBIDDEN" });

    // 2. Unauthenticated /me rejected
    const unauthMe = await fetch(`${srv.baseUrl}/api/admin/me`);
    assert.equal(unauthMe.status, 401);

    // 3. Valid login issues HttpOnly cookie and stores hashed token only
    const loginRes = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
      },
      body: JSON.stringify({ email: "  OWNER@saltandember.com ", password: "InitialPass#2026" }),
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.headers.get("cache-control"), "no-store");
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /se_admin_sid=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.match(setCookie, /Max-Age=43200/i);

    const loginBody = await loginRes.json();
    assert.equal(loginBody.admin.email, "owner@saltandember.com");
    assert.equal("passwordHash" in loginBody.admin, false);

    const cookie1 = extractCookiePair(setCookie, "se_admin_sid");
    const rawToken1 = cookie1.split("=")[1];
    assert.equal(store.sessions.has(rawToken1), false, "Raw token must never be stored");
    assert.equal(store.sessions.has(hashSessionToken(rawToken1)), true);

    // 4. /me succeeds with valid session
    const meRes = await fetch(`${srv.baseUrl}/api/admin/me`, {
      headers: { cookie: cookie1 },
    });
    assert.equal(meRes.status, 200);
    assert.equal((await meRes.json()).admin.name, "Owner");

    // 5. Second session created, then password change revokes the other session
    const loginRes2 = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email: "owner@saltandember.com", password: "InitialPass#2026" }),
    });
    assert.equal(loginRes2.status, 200);
    const cookie2 = extractCookiePair(loginRes2.headers.get("set-cookie"), "se_admin_sid");

    const pwRes = await fetch(`${srv.baseUrl}/api/admin/auth/password`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: cookie1,
      },
      body: JSON.stringify({
        currentPassword: "InitialPass#2026",
        newPassword: "UpdatedPass#2026",
      }),
    });
    assert.equal(pwRes.status, 200);

    // cookie2 must now be revoked, cookie1 still valid
    const me2AfterPw = await fetch(`${srv.baseUrl}/api/admin/me`, {
      headers: { cookie: cookie2 },
    });
    assert.equal(me2AfterPw.status, 401);

    const me1AfterPw = await fetch(`${srv.baseUrl}/api/admin/me`, {
      headers: { cookie: cookie1 },
    });
    assert.equal(me1AfterPw.status, 200);

    // 6. Logout revokes session and clears cookie
    const logoutBadCsrf = await fetch(`${srv.baseUrl}/api/admin/auth/logout`, {
      method: "POST",
      headers: { cookie: cookie1 },
    });
    assert.equal(logoutBadCsrf.status, 403);

    const logoutRes = await fetch(`${srv.baseUrl}/api/admin/auth/logout`, {
      method: "POST",
      headers: { origin: ORIGIN, cookie: cookie1 },
    });
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get("set-cookie") ?? "", /Max-Age=0/i);

    const meAfterLogout = await fetch(`${srv.baseUrl}/api/admin/me`, {
      headers: { cookie: cookie1 },
    });
    assert.equal(meAfterLogout.status, 401);

    // 7. Session TTL expiry (12h) invalidates session
    const login3 = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email: "owner@saltandember.com", password: "UpdatedPass#2026" }),
    });
    assert.equal(login3.status, 200);
    const cookie3 = extractCookiePair(login3.headers.get("set-cookie"), "se_admin_sid");

    clock = new Date(clock.getTime() + 12 * 60 * 60 * 1000 + 1000);
    const expiredMe = await fetch(`${srv.baseUrl}/api/admin/me`, {
      headers: { cookie: cookie3 },
    });
    assert.equal(expiredMe.status, 401);
  } finally {
    await srv.close();
  }
});

test("Admin login locks account after 5 bad passwords and rate-limits by IP", async () => {
  const { hashPassword } = await import("../backend/src/auth/password.ts");
  const passwordHash = await hashPassword("ValidAdmin#2026");
  let clock = new Date("2026-12-09T12:00:00Z");

  const store = makeMemoryAdminStore([
    {
      id: "22222222-2222-4222-8222-222222222222",
      email: "cashier@saltandember.com",
      name: "Cashier",
      passwordHash,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
    },
  ]);

  const srv = await startServer({
    adminAuthStore: store,
    allowedOrigins: [ORIGIN],
    now: () => clock,
  });

  try {
    // 5 failed attempts from distinct IPs trigger DB account lockout (not IP rate limit)
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-forwarded-for": `198.51.100.${i}`,
        },
        body: JSON.stringify({ email: "cashier@saltandember.com", password: "WrongPassword123" }),
      });
      assert.equal(res.status, i === 5 ? 429 : 401);
    }

    // Even correct password is rejected while locked
    const lockedRes = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": "198.51.100.99",
      },
      body: JSON.stringify({ email: "cashier@saltandember.com", password: "ValidAdmin#2026" }),
    });
    assert.equal(lockedRes.status, 429);
    assert.equal((await lockedRes.json()).error, "ACCOUNT_LOCKED");

    // Advance 16 minutes -> lockout expired, valid login works
    clock = new Date(clock.getTime() + 16 * 60 * 1000);
    const unlockedRes = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": "198.51.100.100",
      },
      body: JSON.stringify({ email: "cashier@saltandember.com", password: "ValidAdmin#2026" }),
    });
    assert.equal(unlockedRes.status, 200);

    // IP rate limit: 6th request from same IP within 15m returns 429 RATE_LIMITED
    for (let i = 0; i < 5; i++) {
      await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-forwarded-for": "203.0.113.10",
        },
        body: JSON.stringify({ email: "nobody@saltandember.com", password: "WrongPassword123" }),
      });
    }
    const rateLimited = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": "203.0.113.10",
      },
      body: JSON.stringify({ email: "nobody@saltandember.com", password: "WrongPassword123" }),
    });
    assert.equal(rateLimited.status, 429);
    assert.equal((await rateLimited.json()).error, "RATE_LIMITED");
    assert.ok(Number(rateLimited.headers.get("retry-after")) > 0);
  } finally {
    await srv.close();
  }
});

test("Compiled admin CLI createAdmin and resetAdminPassword validate inputs, hash passwords, and revoke sessions", async () => {
  assert.ok(fs.existsSync("backend/dist/db/admin.js"), "backend/dist/db/admin.js must be built");
  const { createAdmin, resetAdminPassword } = await import("../backend/dist/db/admin.js");
  const { verifyPassword } = await import("../backend/src/auth/password.ts");

  await assert.rejects(
    () => createAdmin({}, { email: "bad", name: "Owner", password: "StrongPassword123!" }),
    /valid admin email/i,
  );
  await assert.rejects(
    () => createAdmin({}, { email: "owner@saltandember.com", name: "Owner", password: "short" }),
    /at least 10/i,
  );

  let insertedRow = null;
  const fakeCreateDb = {
    insert() {
      return {
        values(row) {
          insertedRow = row;
          return {
            async returning() {
              return [{ id: "admin-1", email: row.email, name: row.name }];
            },
          };
        },
      };
    },
  };

  const created = await createAdmin(fakeCreateDb, {
    email: "  Owner@SaltAndEmber.com ",
    name: "  Boss  ",
    password: "StrongPassword123!",
  });
  assert.equal(created.email, "owner@saltandember.com");
  assert.equal(created.name, "Boss");
  assert.equal(await verifyPassword("StrongPassword123!", insertedRow.passwordHash), true);

  let updatedAdminSet = null;
  let revokedSessionsSet = null;
  let updateCall = 0;
  const fakeResetDb = {
    async transaction(fn) {
      return fn({
        update() {
          updateCall += 1;
          const callNum = updateCall;
          return {
            set(values) {
              if (callNum === 1) updatedAdminSet = values;
              else revokedSessionsSet = values;
              return {
                where() {
                  return {
                    async returning() {
                      return [{ id: "admin-1", email: "owner@saltandember.com", name: "Boss" }];
                    },
                  };
                },
              };
            },
          };
        },
      });
    },
  };

  const reset = await resetAdminPassword(fakeResetDb, {
    email: "OWNER@saltandember.com",
    password: "NewStrongPassword#2026",
  });
  assert.equal(reset.email, "owner@saltandember.com");
  assert.equal(updatedAdminSet.failedAttempts, 0);
  assert.equal(updatedAdminSet.lockedUntil, null);
  assert.equal(
    await verifyPassword("NewStrongPassword#2026", updatedAdminSet.passwordHash),
    true,
  );
  assert.ok(revokedSessionsSet.revokedAt instanceof Date);

  const cliSource = fs.readFileSync("backend/src/db/admin.ts", "utf8");
  assert.match(cliSource, /setRawMode/, "Interactive password prompt must suppress cleartext echo on TTY");
});

test("Phase 2 hardening: inactive admins, Secure cookie, post-lockout reset, password rate limit, and bounded rate limiter", async () => {
  const { hashPassword } = await import("../backend/src/auth/password.ts");
  const { createRateLimiter } = await import("../backend/src/middleware/rate-limit.ts");
  const passwordHash = await hashPassword("HardenedPass#2026");
  let clock = new Date("2026-12-09T12:00:00Z");

  const store = makeMemoryAdminStore([
    {
      id: "33333333-3333-4333-8333-333333333333",
      email: "active@saltandember.com",
      name: "Active Admin",
      passwordHash,
      isActive: true,
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      email: "disabled@saltandember.com",
      name: "Disabled Admin",
      passwordHash,
      isActive: false,
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
    },
  ]);

  const srv = await startServer({
    adminAuthStore: store,
    allowedOrigins: [ORIGIN],
    now: () => clock,
  });

  try {
    // Inactive admin rejected with 401 (never 429)
    const inactiveRes = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": "198.51.100.1" },
      body: JSON.stringify({ email: "disabled@saltandember.com", password: "HardenedPass#2026" }),
    });
    assert.equal(inactiveRes.status, 401);

    // Secure cookie attribute set when behind HTTPS proxy
    const httpsLogin = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-proto": "https",
        "x-forwarded-for": "198.51.100.2",
      },
      body: JSON.stringify({ email: "active@saltandember.com", password: "HardenedPass#2026" }),
    });
    assert.equal(httpsLogin.status, 200);
    assert.match(httpsLogin.headers.get("set-cookie") ?? "", /;\s*Secure\b/i);
    const cookie = extractCookiePair(httpsLogin.headers.get("set-cookie"), "se_admin_sid");

    // Password change validation, CSRF, wrong current password, and rate limit
    const badCsrfPw = await fetch(`${srv.baseUrl}/api/admin/auth/password`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: "https://evil.example", cookie },
      body: JSON.stringify({ currentPassword: "HardenedPass#2026", newPassword: "AnotherStrong#2026" }),
    });
    assert.equal(badCsrfPw.status, 403);

    const weakPw = await fetch(`${srv.baseUrl}/api/admin/auth/password`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie },
      body: JSON.stringify({ currentPassword: "HardenedPass#2026", newPassword: "short" }),
    });
    assert.equal(weakPw.status, 400);

    const samePw = await fetch(`${srv.baseUrl}/api/admin/auth/password`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie },
      body: JSON.stringify({ currentPassword: "HardenedPass#2026", newPassword: "HardenedPass#2026" }),
    });
    assert.equal(samePw.status, 400);

    // 3 more wrong-password attempts hit total 5 password attempts in window -> 6th returns 429
    for (let i = 0; i < 3; i++) {
      const wrong = await fetch(`${srv.baseUrl}/api/admin/auth/password`, {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie },
        body: JSON.stringify({ currentPassword: "WrongCurrent#2026", newPassword: "AnotherStrong#2026" }),
      });
      assert.equal(wrong.status, 401);
    }
    const throttledPw = await fetch(`${srv.baseUrl}/api/admin/auth/password`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie },
      body: JSON.stringify({ currentPassword: "WrongCurrent#2026", newPassword: "AnotherStrong#2026" }),
    });
    assert.equal(throttledPw.status, 429);
    assert.equal((await throttledPw.json()).error, "RATE_LIMITED");

    // Deactivating admin mid-session immediately invalidates /api/admin/me
    store.admins.get("active@saltandember.com").isActive = false;
    const deactivatedMe = await fetch(`${srv.baseUrl}/api/admin/me`, {
      headers: { cookie },
    });
    assert.equal(deactivatedMe.status, 401);

    // Re-enable and verify post-lockout failed login resets attempts to 1 instead of immediate re-lock
    const activeAdmin = store.admins.get("active@saltandember.com");
    activeAdmin.isActive = true;
    activeAdmin.failedAttempts = 5;
    activeAdmin.lockedUntil = new Date(clock.getTime() - 1000);
    const postLockFail = await fetch(`${srv.baseUrl}/api/admin/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": "198.51.100.3",
      },
      body: JSON.stringify({ email: "active@saltandember.com", password: "WrongPassword#123" }),
    });
    assert.equal(postLockFail.status, 401);
    assert.equal(activeAdmin.failedAttempts, 1);
    assert.equal(activeAdmin.lockedUntil, null);
  } finally {
    await srv.close();
  }

  // Rate limiter enforces hard key cap and recovers after window expiry
  let rlNow = 1_000_000;
  const limiter = createRateLimiter({
    windowMs: 60_000,
    max: 2,
    maxKeys: 5,
    now: () => new Date(rlNow),
  });
  const hit = (ip) => {
    let status = 200;
    let nextCalled = false;
    const req = { ip, socket: { remoteAddress: ip } };
    const res = {
      setHeader() {},
      status(code) {
        status = code;
        return { json() {} };
      },
    };
    limiter(req, res, () => {
      nextCalled = true;
    });
    return { status, nextCalled };
  };

  for (let i = 0; i < 10; i++) {
    assert.equal(hit(`10.0.0.${i}`).nextCalled, true);
  }
  assert.ok(limiter.size() <= 5, "Rate limiter map must enforce maxKeys hard cap");

  assert.equal(hit("10.0.0.99").nextCalled, true);
  assert.equal(hit("10.0.0.99").nextCalled, true);
  assert.equal(hit("10.0.0.99").status, 429);
  rlNow += 61_000;
  assert.equal(hit("10.0.0.99").nextCalled, true, "Rate limit must recover after window");
});

test("Next.js configures /admin noindex headers, blocks MetaPixel on /admin, and handles /admin error/logout safely", () => {
  const nextConfig = fs.readFileSync("next.config.ts", "utf8");
  assert.match(nextConfig, /X-Robots-Tag/);
  assert.match(nextConfig, /noindex,\s*nofollow/);

  const adminLayout = fs.readFileSync("app/admin/layout.tsx", "utf8");
  assert.match(adminLayout, /index:\s*false/);
  assert.match(adminLayout, /follow:\s*false/);

  const metaPixel = fs.readFileSync("components/meta-pixel.tsx", "utf8");
  assert.match(metaPixel, /startsWith\(["']\/admin["']\)/);

  const loginPage = fs.readFileSync("app/admin/login/page.tsx", "utf8");
  assert.match(loginPage, /\/api\/admin\/auth\/login/);

  const adminHome = fs.readFileSync("app/admin/page.tsx", "utf8");
  assert.match(adminHome, /\/api\/admin\/me/);
  assert.match(adminHome, /\/api\/admin\/auth\/logout/);
  assert.match(adminHome, /loadError/);
  assert.match(adminHome, /res\.ok\s*\|\|\s*res\.status\s*===\s*401/);
});
