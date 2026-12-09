import express from "express";
import helmet from "helmet";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CloudinaryUploadSignatureDto, MenuResponseDto } from "../../shared/menu";
import type { AdminOrderDto, PublicOrderDto } from "../../shared/orders";
import { checkDbHealth, closeDb } from "./db/client";
import type { AdminAuthStore } from "./middleware/auth-admin";
import { createAdminAuthRouter } from "./routes/admin-auth";
import { createAdminMenuRouter, type AdminMenuStore } from "./routes/admin-menu";
import { createAdminOrdersRouter, type AdminOrderStore } from "./routes/admin-orders";
import { loadMenuFromDb } from "./routes/menu";
import { createOrdersRouter, type OrderStore } from "./routes/orders";
import type { AlertOutcome, MetaEventContext } from "./services/notifications";

export interface AppOptions {
  checkHealth?: () => Promise<boolean>;
  loadMenu?: () => Promise<MenuResponseDto>;
  adminAuthStore?: AdminAuthStore;
  adminOrderStore?: AdminOrderStore;
  adminMenuStore?: AdminMenuStore;
  orderStore?: OrderStore;
  verifyTurnstile?: (token: string | null, ip: string | undefined) => Promise<boolean>;
  sendTelegramAlert?: (order: PublicOrderDto) => Promise<AlertOutcome>;
  sendTelegramTest?: (opts?: { adminName?: string; now?: Date }) => Promise<AlertOutcome>;
  isTelegramConfigured?: () => boolean;
  revalidateMenu?: () => Promise<AlertOutcome>;
  signUpload?: (opts?: { folder?: string; now?: Date }) =>
    | { ok: true; value: CloudinaryUploadSignatureDto }
    | { ok: false; error: string };
  sendMetaOrderPlaced?: (
    order: PublicOrderDto,
    ctx: MetaEventContext,
  ) => Promise<void>;
  sendMetaPurchase?: (
    order: AdminOrderDto,
    ctx: MetaEventContext,
  ) => Promise<void>;
  onSideEffectsPromise?: (promise: Promise<void>) => void;
  allowedOrigins?: string[];
  now?: () => Date;
}

export function createApp(options: AppOptions = {}) {
  const healthCheck = options.checkHealth ?? checkDbHealth;
  const loadMenu = options.loadMenu ?? loadMenuFromDb;
  const app = express();

  app.disable("x-powered-by");
  const rawTrustProxy = Number(process.env.TRUST_PROXY_HOPS ?? 1);
  app.set("trust proxy", Number.isInteger(rawTrustProxy) && rawTrustProxy >= 0 ? rawTrustProxy : 1);
  app.use(helmet());
  app.use(express.json({ limit: "256kb" }));

  app.get("/api/health", async (_req, res) => {
    const dbUp = await healthCheck();
    res.set("Cache-Control", "no-store").status(dbUp ? 200 : 503).json({
      ok: dbUp,
      db: dbUp ? "up" : "down",
    });
  });

  app.get("/api/menu", async (_req, res) => {
    try {
      const menu = await loadMenu();
      res.set("Cache-Control", "no-store").status(200).json(menu);
    } catch (error) {
      console.error("[api] GET /api/menu failed:", error);
      res.status(503).json({ error: "MENU_UNAVAILABLE" });
    }
  });

  app.use(
    "/api/orders",
    createOrdersRouter({
      store: options.orderStore,
      allowedOrigins: options.allowedOrigins,
      now: options.now,
      verifyTurnstile: options.verifyTurnstile,
      sendTelegramAlert: options.sendTelegramAlert,
      sendMetaOrderPlaced: options.sendMetaOrderPlaced,
      onSideEffectsPromise: options.onSideEffectsPromise,
    }),
  );

  const adminAuth = createAdminAuthRouter({
    store: options.adminAuthStore,
    allowedOrigins: options.allowedOrigins,
    now: options.now,
  });
  app.use("/api/admin", adminAuth.router);
  app.use(
    "/api/admin",
    createAdminOrdersRouter({
      requireAdmin: adminAuth.requireAdmin,
      csrfGuard: adminAuth.csrfGuard,
      store: options.adminOrderStore,
      sendMetaPurchase: options.sendMetaPurchase,
      onSideEffectsPromise: options.onSideEffectsPromise,
      now: options.now,
    }),
  );
  app.use(
    "/api/admin",
    createAdminMenuRouter({
      requireAdmin: adminAuth.requireAdmin,
      csrfGuard: adminAuth.csrfGuard,
      store: options.adminMenuStore,
      revalidateMenu: options.revalidateMenu,
      signUpload: options.signUpload,
      sendTelegramTest: options.sendTelegramTest,
      isTelegramConfigured: options.isTelegramConfigured,
      now: options.now,
    }),
  );

  app.use("/api", (_req, res) => {
    res.set("Cache-Control", "no-store").status(404).json({ error: "NOT_FOUND" });
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }

      const typedErr = err as { type?: string; status?: number };
      if (typedErr?.type === "entity.too.large" || typedErr?.status === 413) {
        res.status(413).json({ error: "PAYLOAD_TOO_LARGE" });
        return;
      }
      if (
        err instanceof SyntaxError ||
        typedErr?.type === "entity.parse.failed" ||
        typedErr?.status === 400
      ) {
        res.status(400).json({ error: "INVALID_JSON" });
        return;
      }

      console.error("[api] Unhandled server error:", err);
      res.status(500).json({ error: "INTERNAL_ERROR" });
    },
  );

  return app;
}

function startServer() {
  const port = Number(process.env.PORT || 4000);
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`[api] listening on :${port}`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[api] ${signal} received, shutting down`);
    const forceExit = setTimeout(() => {
      console.error("[api] Graceful shutdown timed out after 10s; forcing exit");
      process.exit(1);
    }, 10_000);
    forceExit.unref();

    server.close(async () => {
      await closeDb().catch(() => {});
      clearTimeout(forceExit);
      process.exit(0);
    });
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  startServer();
}
