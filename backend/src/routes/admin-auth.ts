import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { Router, type Response } from "express";
import {
  burnDummyPasswordCheck,
  generateSessionToken,
  hashPassword,
  validatePasswordPolicy,
  verifyPassword,
} from "../auth/password";
import { getDb } from "../db/client";
import { admins, adminSessions } from "../db/schema";
import {
  ADMIN_SESSION_TTL_SEC,
  buildSessionCookie,
  createRequireAdmin,
  isSecureRequest,
  type AdminAuthStore,
  type AdminRecord,
  type AdminRequest,
} from "../middleware/auth-admin";
import { createCsrfGuard } from "../middleware/csrf";
import { createRateLimiter } from "../middleware/rate-limit";

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_RATE_MAX_PER_IP = 5;
const PASSWORD_CHANGE_RATE_MAX = 5;
const MAX_PASSWORD_INPUT_LENGTH = 128;

function toPublicAdmin(admin: AdminRecord, lastLoginOverride?: Date) {
  const lastLogin = lastLoginOverride ?? admin.lastLoginAt;
  return {
    id: admin.id,
    email: admin.email,
    name: admin.name,
    lastLoginAt: lastLogin ? lastLogin.toISOString() : null,
  };
}

export function createDbAdminAuthStore(): AdminAuthStore {
  return {
    async findAdminByEmail(email) {
      const rows = await getDb()
        .select()
        .from(admins)
        .where(eq(admins.email, email.toLowerCase()))
        .limit(1);
      return rows[0] ?? null;
    },

    async findSessionWithAdmin(tokenHash) {
      const rows = await getDb()
        .select({
          session: adminSessions,
          admin: admins,
        })
        .from(adminSessions)
        .innerJoin(admins, eq(adminSessions.adminId, admins.id))
        .where(eq(adminSessions.tokenHash, tokenHash))
        .limit(1);
      return rows[0] ?? null;
    },

    async recordFailedLogin(adminId, at, maxAttempts, lockDurationMs) {
      const lockUntil = new Date(at.getTime() + lockDurationMs);
      const nextAttemptsExpr = sql<number>`CASE WHEN ${admins.lockedUntil} IS NOT NULL AND ${admins.lockedUntil} <= ${at} THEN 1 ELSE ${admins.failedAttempts} + 1 END`;
      const [updated] = await getDb()
        .update(admins)
        .set({
          failedAttempts: nextAttemptsExpr,
          lockedUntil: sql<Date | null>`CASE WHEN (${nextAttemptsExpr}) >= ${maxAttempts} THEN ${lockUntil} ELSE NULL END`,
        })
        .where(eq(admins.id, adminId))
        .returning({
          failedAttempts: admins.failedAttempts,
          lockedUntil: admins.lockedUntil,
        });
      return updated ?? { failedAttempts: 0, lockedUntil: null };
    },

    async recordSuccessfulLogin(adminId, at) {
      await getDb()
        .update(admins)
        .set({ failedAttempts: 0, lockedUntil: null, lastLoginAt: at })
        .where(eq(admins.id, adminId));
    },

    async createSession(session) {
      await getDb().insert(adminSessions).values({
        tokenHash: session.tokenHash,
        adminId: session.adminId,
        expiresAt: session.expiresAt,
        ip: session.ip,
        userAgent: session.userAgent,
      });
    },

    async revokeSession(tokenHash, at) {
      await getDb()
        .update(adminSessions)
        .set({ revokedAt: at })
        .where(and(eq(adminSessions.tokenHash, tokenHash), isNull(adminSessions.revokedAt)));
    },

    async updatePasswordAndRevokeOtherSessions(adminId, passwordHash, keepTokenHash, at) {
      await getDb().transaction(async (tx) => {
        await tx.update(admins).set({ passwordHash }).where(eq(admins.id, adminId));
        await tx
          .update(adminSessions)
          .set({ revokedAt: at })
          .where(
            and(
              eq(adminSessions.adminId, adminId),
              ne(adminSessions.tokenHash, keepTokenHash),
              isNull(adminSessions.revokedAt),
            ),
          );
      });
    },
  };
}

export interface AdminAuthRouterOptions {
  store?: AdminAuthStore;
  allowedOrigins?: string[];
  now?: () => Date;
}

export function createAdminAuthRouter(options: AdminAuthRouterOptions = {}) {
  const store = options.store ?? createDbAdminAuthStore();
  const now = options.now ?? (() => new Date());
  const csrfGuard = createCsrfGuard(options.allowedOrigins);
  const requireAdmin = createRequireAdmin(store, now);
  const loginRateLimit = createRateLimiter({
    windowMs: LOGIN_RATE_WINDOW_MS,
    max: LOGIN_RATE_MAX_PER_IP,
    now,
  });
  const passwordChangeRateLimit = createRateLimiter({
    windowMs: LOGIN_RATE_WINDOW_MS,
    max: PASSWORD_CHANGE_RATE_MAX,
    keyFn: (req) => (req as AdminRequest).admin?.id ?? req.ip ?? "unknown",
    now,
  });

  const router = Router();

  router.use((_req, res: Response, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.post("/auth/login", csrfGuard, loginRateLimit, async (req, res) => {
    try {
      const emailInput = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";

      if (!emailInput || !password || password.length > MAX_PASSWORD_INPUT_LENGTH) {
        res.status(400).json({ error: "INVALID_INPUT", message: "Email and password are required" });
        return;
      }

      const current = now();
      const admin = await store.findAdminByEmail(emailInput);

      if (!admin || !admin.isActive) {
        await burnDummyPasswordCheck(password);
        res.status(401).json({ error: "INVALID_CREDENTIALS" });
        return;
      }

      if (admin.lockedUntil && admin.lockedUntil.getTime() > current.getTime()) {
        const retryAfterSec = Math.max(
          1,
          Math.ceil((admin.lockedUntil.getTime() - current.getTime()) / 1000),
        );
        res.setHeader("Retry-After", String(retryAfterSec));
        res.status(429).json({ error: "ACCOUNT_LOCKED" });
        return;
      }

      const passwordOk = await verifyPassword(password, admin.passwordHash);
      if (!passwordOk) {
        const updated = await store.recordFailedLogin(
          admin.id,
          current,
          MAX_FAILED_LOGIN_ATTEMPTS,
          LOCKOUT_DURATION_MS,
        );
        if (updated.lockedUntil && updated.lockedUntil.getTime() > current.getTime()) {
          const retryAfterSec = Math.max(
            1,
            Math.ceil((updated.lockedUntil.getTime() - current.getTime()) / 1000),
          );
          res.setHeader("Retry-After", String(retryAfterSec));
          res.status(429).json({ error: "ACCOUNT_LOCKED" });
          return;
        }
        res.status(401).json({ error: "INVALID_CREDENTIALS" });
        return;
      }

      await store.recordSuccessfulLogin(admin.id, current);
      const { rawToken, tokenHash } = generateSessionToken();
      await store.createSession({
        tokenHash,
        adminId: admin.id,
        expiresAt: new Date(current.getTime() + ADMIN_SESSION_TTL_SEC * 1000),
        ip: req.ip ?? null,
        userAgent: req.get("user-agent")?.slice(0, 512) ?? null,
      });

      res.setHeader(
        "Set-Cookie",
        buildSessionCookie(rawToken, {
          secure: isSecureRequest(req),
          maxAgeSec: ADMIN_SESSION_TTL_SEC,
        }),
      );
      res.status(200).json({ admin: toPublicAdmin(admin, current) });
    } catch (error) {
      console.error("[api] POST /api/admin/auth/login failed:", error);
      res.status(503).json({ error: "AUTH_UNAVAILABLE" });
    }
  });

  router.post("/auth/logout", csrfGuard, requireAdmin, async (req: AdminRequest, res) => {
    try {
      await store.revokeSession(req.adminSessionTokenHash!, now());
      res.setHeader(
        "Set-Cookie",
        buildSessionCookie("", { secure: isSecureRequest(req), maxAgeSec: 0 }),
      );
      res.status(200).json({ ok: true });
    } catch (error) {
      console.error("[api] POST /api/admin/auth/logout failed:", error);
      res.status(503).json({ error: "AUTH_UNAVAILABLE" });
    }
  });

  router.get("/me", requireAdmin, (req: AdminRequest, res) => {
    res.status(200).json({ admin: toPublicAdmin(req.admin!) });
  });

  router.patch(
    "/auth/password",
    csrfGuard,
    requireAdmin,
    passwordChangeRateLimit,
    async (req: AdminRequest, res) => {
      try {
        const currentPassword =
          typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
        const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";

        if (!currentPassword || !newPassword || currentPassword.length > MAX_PASSWORD_INPUT_LENGTH) {
          res.status(400).json({
            error: "INVALID_INPUT",
            message: "Current and new password are required",
          });
          return;
        }

      const policy = validatePasswordPolicy(newPassword);
      if (!policy.ok) {
        res.status(400).json({ error: "WEAK_PASSWORD", message: policy.message });
        return;
      }

      if (currentPassword === newPassword) {
        res.status(400).json({
          error: "PASSWORD_UNCHANGED",
          message: "New password must differ from current password",
        });
        return;
      }

      const valid = await verifyPassword(currentPassword, req.admin!.passwordHash);
      if (!valid) {
        res.status(401).json({ error: "INVALID_CREDENTIALS" });
        return;
      }

      const newHash = await hashPassword(newPassword);
      await store.updatePasswordAndRevokeOtherSessions(
        req.admin!.id,
        newHash,
        req.adminSessionTokenHash!,
        now(),
      );
      res.status(200).json({ ok: true });
    } catch (error) {
      console.error("[api] PATCH /api/admin/auth/password failed:", error);
      res.status(503).json({ error: "AUTH_UNAVAILABLE" });
    }
  });

  return { router, requireAdmin, csrfGuard };
}
