import type { NextFunction, Request, Response } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function normalizeOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function resolveAllowedOrigins(explicit?: string[]): Set<string> {
  if (explicit && explicit.length > 0) {
    return new Set(
      explicit
        .map((value) => normalizeOrigin(value))
        .filter((value): value is string => value !== null),
    );
  }

  const allowed = new Set<string>();
  for (const envUrl of [process.env.SITE_URL, process.env.NEXT_PUBLIC_SITE_URL]) {
    const origin = normalizeOrigin(envUrl);
    if (origin) allowed.add(origin);
  }

  if (process.env.NODE_ENV !== "production") {
    allowed.add("http://localhost:3000");
    allowed.add("http://127.0.0.1:3000");
  }

  return allowed;
}

export function createCsrfGuard(explicitAllowedOrigins?: string[]) {
  const allowedOrigins = resolveAllowedOrigins(explicitAllowedOrigins);

  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const origin = normalizeOrigin(req.get("origin"));
    if (!origin || !allowedOrigins.has(origin)) {
      res.status(403).json({ error: "CSRF_FORBIDDEN" });
      return;
    }

    next();
  };
}
