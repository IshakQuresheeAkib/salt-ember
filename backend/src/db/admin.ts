import { and, eq, isNull } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { hashPassword, validatePasswordPolicy } from "../auth/password";
import { closeDb, getDb } from "./client";
import * as schema from "./schema";

function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!email || !email.includes("@")) {
    throw new Error("A valid admin email is required");
  }
  return email;
}

export async function createAdmin(
  db: NodePgDatabase<typeof schema>,
  input: { email: string; name: string; password: string },
) {
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  if (!name) throw new Error("Admin name is required");

  const policy = validatePasswordPolicy(input.password);
  if (!policy.ok) throw new Error(policy.message);

  const passwordHash = await hashPassword(input.password);
  const [created] = await db
    .insert(schema.admins)
    .values({ email, name, passwordHash })
    .returning({
      id: schema.admins.id,
      email: schema.admins.email,
      name: schema.admins.name,
    });

  return created;
}

export async function resetAdminPassword(
  db: NodePgDatabase<typeof schema>,
  input: { email: string; password: string },
) {
  const email = normalizeEmail(input.email);
  const policy = validatePasswordPolicy(input.password);
  if (!policy.ok) throw new Error(policy.message);

  const passwordHash = await hashPassword(input.password);
  const now = new Date();

  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.admins)
      .set({ passwordHash, failedAttempts: 0, lockedUntil: null })
      .where(eq(schema.admins.email, email))
      .returning({
        id: schema.admins.id,
        email: schema.admins.email,
        name: schema.admins.name,
      });

    if (!updated) {
      throw new Error(`No admin account found for ${email}`);
    }

    await tx
      .update(schema.adminSessions)
      .set({ revokedAt: now })
      .where(and(eq(schema.adminSessions.adminId, updated.id), isNull(schema.adminSessions.revokedAt)));

    return updated;
  });
}

function readFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

async function promptIfMissing(
  label: string,
  current?: string,
  secret = false,
): Promise<string> {
  if (current && current.trim()) return current;

  if (secret && process.stdin.isTTY) {
    process.stdout.write(`${label}: `);
    return new Promise<string>((resolveInput, rejectInput) => {
      const stdin = process.stdin;
      const wasRaw = stdin.isRaw;
      let value = "";
      stdin.setRawMode(true);
      stdin.resume();

      const cleanup = () => {
        stdin.off("data", onData);
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        process.stdout.write("\n");
      };

      const onData = (chunk: Buffer) => {
        for (const ch of chunk.toString("utf8")) {
          if (ch === "\u0003") {
            cleanup();
            rejectInput(new Error("Aborted"));
            return;
          }
          if (ch === "\r" || ch === "\n") {
            cleanup();
            resolveInput(value);
            return;
          }
          if (ch === "\u007f" || ch === "\b") {
            value = value.slice(0, -1);
          } else {
            value += ch;
          }
        }
      };

      stdin.on("data", onData);
    });
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(`${label}: `);
  } finally {
    rl.close();
  }
}

async function runCli() {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== "create" && command !== "reset") {
    throw new Error("Usage: admin <create|reset> [--email ...] [--name ...] [--password ...]");
  }

  const email = await promptIfMissing(
    "Admin email",
    readFlag(rest, "--email") ?? process.env.ADMIN_EMAIL,
  );

  if (command === "create") {
    const name = await promptIfMissing(
      "Admin name",
      readFlag(rest, "--name") ?? process.env.ADMIN_NAME,
    );
    const password = await promptIfMissing(
      "Password (min 10 chars)",
      readFlag(rest, "--password") ?? process.env.ADMIN_PASSWORD,
      true,
    );
    const admin = await createAdmin(getDb(), { email, name, password });
    console.log(`[admin:create] created ${admin.email} (${admin.id})`);
    return;
  }

  const password = await promptIfMissing(
    "New password (min 10 chars)",
    readFlag(rest, "--password") ?? process.env.ADMIN_PASSWORD,
    true,
  );
  const admin = await resetAdminPassword(getDb(), { email, password });
  console.log(`[admin:reset] password updated and sessions revoked for ${admin.email}`);
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  runCli()
    .catch((err) => {
      console.error("[admin] failed:", err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
}
