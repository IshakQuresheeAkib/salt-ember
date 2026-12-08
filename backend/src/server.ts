import express from "express";
import helmet from "helmet";
import { pathToFileURL } from "node:url";
import { checkDbHealth, closeDb } from "./db/client";

export interface AppOptions {
  checkHealth?: () => Promise<boolean>;
}

export function createApp(options: AppOptions = {}) {
  const healthCheck = options.checkHealth ?? checkDbHealth;
  const app = express();

  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(express.json({ limit: "256kb" }));

  app.get("/api/health", async (_req, res) => {
    const dbUp = await healthCheck();
    res.status(dbUp ? 200 : 503).json({
      ok: dbUp,
      db: dbUp ? "up" : "down",
    });
  });

  return app;
}

function startServer() {
  const port = Number(process.env.PORT || 4000);
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`[api] listening on :${port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`[api] ${signal} received, shutting down`);
    server.close(async () => {
      await closeDb().catch(() => {});
      process.exit(0);
    });
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  startServer();
}
