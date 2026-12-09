import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, getDb } from "./client";

export async function runMigrations(
  migrationsFolder: string = fileURLToPath(new URL("../../drizzle", import.meta.url)),
) {
  await migrate(getDb(), { migrationsFolder });
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  runMigrations()
    .then(() => {
      console.log("[migrate] database migrations applied");
    })
    .catch((err) => {
      console.error("[migrate] failed:", err);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
}
