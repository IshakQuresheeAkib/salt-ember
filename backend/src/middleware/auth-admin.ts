import type { NextFunction, Request, Response } from "express";
import { hashSessionToken } from "../auth/password";

export const ADMIN_SESSION_COOKIE = "se_admin_sid";
export const ADMIN_SESSION_TTL_SEC = 12 * 60 * 60;

export interface AdminRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  isActive: boolean;
  failedAttempts: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
}

export interface AdminSessionRecord {
  tokenHash: string;
  adminId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  ip: string | null;
  userAgent: string | null;
}

export interface AdminAuthStore {
  findAdminByEmail(email: string): Promise<AdminRecord | null>;
  findSessionWithAdmin(
    tokenHash: string,
  ): Promise<{ session: AdminSessionRecord; admin: AdminRecord } | null>;
  recordFailedLogin(
    adminId: string,
    at: Date,
    maxAttempts: number,
    lockDurationMs: number,
  ): Promise<{ failedAttempts: number; lockedUntil: Date | null }>;
  recordSuccessfulLogin(adminId: string, at: Date): Promise<void>;
  createSession(session: Omit<AdminSessionRecord, "revokedAt">): Promise<void>;
  revokeSession(tokenHash: string, at: Date): Promise<void>;
  updatePasswordAndRevokeOtherSessions(
    adminId: string,
    passwordHash: string,
    keepTokenHash: string,
    at: Date,
  ): Promise<void>;
}

export interface AdminRequest extends Request {
  admin?: AdminRecord;
  adminSessionTokenHash?: string;
}

export function readCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    if (part.slice(0, eqIdx).trim() === name) {
      return part.slice(eqIdx + 1).trim() || null;
    }
  }
  return null;
}

export function isSecureRequest(req: Request): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    req.secure ||
    req.get("x-forwarded-proto") === "https"
  );
}

export function buildSessionCookie(
  rawToken: string,
  options: { secure: boolean; maxAgeSec: number },
): string {
  const parts = [
    `${ADMIN_SESSION_COOKIE}=${rawToken}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${options.maxAgeSec}`,
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

export function createRequireAdmin(store: AdminAuthStore, now: () => Date = () => new Date()) {
  return async (req: AdminRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawToken = readCookie(req.headers.cookie, ADMIN_SESSION_COOKIE);
      if (!rawToken) {
        res.status(401).json({ error: "UNAUTHORIZED" });
        return;
      }

      const tokenHash = hashSessionToken(rawToken);
      const found = await store.findSessionWithAdmin(tokenHash);
      if (
        !found ||
        !found.admin.isActive ||
        found.session.revokedAt !== null ||
        found.session.expiresAt.getTime() <= now().getTime()
      ) {
        res.status(401).json({ error: "UNAUTHORIZED" });
        return;
      }

      req.admin = found.admin;
      req.adminSessionTokenHash = tokenHash;
      next();
    } catch (error) {
      console.error("[api] admin session lookup failed:", error);
      res.status(503).json({ error: "AUTH_UNAVAILABLE" });
    }
  };
}
