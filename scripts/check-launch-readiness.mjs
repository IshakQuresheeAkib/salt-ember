#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const FORBIDDEN_IMAGE_HOSTS = [
  "pngimg.com",
  "via.placeholder.com",
  "placehold.co",
  "placeholder.com",
];

const PLACEHOLDER_ENV_SNIPPETS = [
  "your_",
  "replace_with",
  "salt_ember_dev",
  "example.com",
];

function extractHostname(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("/")) return null;
  try {
    return new URL(trimmed).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isForbiddenPlaceholderImage(rawUrl) {
  const host = extractHostname(rawUrl);
  if (!host) return false;
  return FORBIDDEN_IMAGE_HOSTS.some(
    (blocked) => host === blocked || host.endsWith(`.${blocked}`),
  );
}

export function auditCommercialImages(items) {
  const hostCounts = {};
  const offending = [];
  let missingImageCount = 0;

  for (const item of items) {
    const rawUrl = item.imageUrl ?? item.image ?? null;
    if (!rawUrl || !String(rawUrl).trim()) {
      missingImageCount += 1;
      continue;
    }

    const host = extractHostname(rawUrl) ?? "local";
    hostCounts[host] = (hostCounts[host] ?? 0) + 1;

    if (isForbiddenPlaceholderImage(rawUrl)) {
      offending.push({
        id: item.id ?? item.slug ?? "unknown",
        name: item.name ?? "Unknown dish",
        host,
        url: String(rawUrl),
      });
    }
  }

  return {
    passed: offending.length === 0,
    totalItems: items.length,
    offendingCount: offending.length,
    missingImageCount,
    hostCounts,
    sampleOffending: offending.slice(0, 10),
  };
}

export function parseEnvContent(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function looksLikePlaceholder(value) {
  const lower = String(value ?? "").trim().toLowerCase();
  if (!lower) return true;
  return PLACEHOLDER_ENV_SNIPPETS.some((snippet) => lower.includes(snippet));
}

export function auditProductionEnv(env) {
  const errors = [];
  const warnings = [];

  const siteUrl = (env.NEXT_PUBLIC_SITE_URL ?? "").trim();
  if (!siteUrl || !siteUrl.startsWith("https://")) {
    errors.push("NEXT_PUBLIC_SITE_URL must be an https:// custom domain URL.");
  } else if (
    siteUrl.includes("localhost") ||
    siteUrl.includes("127.0.0.1") ||
    siteUrl.includes("vercel.app") ||
    siteUrl.includes("netlify.app")
  ) {
    errors.push(`NEXT_PUBLIC_SITE_URL (${siteUrl}) is still a temporary/local host.`);
  }

  const siteDomain = (env.SITE_DOMAIN ?? "").trim();
  if (!siteDomain || siteDomain === "localhost" || siteDomain.includes("://")) {
    errors.push("SITE_DOMAIN must be a bare production domain (e.g. saltandember.com).");
  }

  const pgPassword = (env.POSTGRES_PASSWORD ?? "").trim();
  if (looksLikePlaceholder(pgPassword) || pgPassword.length < 16) {
    errors.push("POSTGRES_PASSWORD must be a strong secret (at least 16 chars, not default).");
  }

  const revalidateSecret = (env.REVALIDATE_SECRET ?? "").trim();
  if (looksLikePlaceholder(revalidateSecret) || revalidateSecret.length < 32) {
    errors.push("REVALIDATE_SECRET must be a random secret (at least 32 chars).");
  }

  if (!env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || !env.TURNSTILE_SECRET_KEY?.trim()) {
    errors.push("Cloudflare Turnstile keys (NEXT_PUBLIC_TURNSTILE_SITE_KEY & TURNSTILE_SECRET_KEY) are required.");
  }

  if (env.META_TEST_EVENT_CODE?.trim()) {
    errors.push("META_TEST_EVENT_CODE must be empty in production.");
  }

  if (!env.TELEGRAM_BOT_TOKEN?.trim() || !env.TELEGRAM_CHAT_ID?.trim()) {
    warnings.push("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set — order & backup failover alerts disabled.");
  }

  if (
    !env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME?.trim() ||
    looksLikePlaceholder(env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME) ||
    !env.CLOUDINARY_API_KEY?.trim() ||
    looksLikePlaceholder(env.CLOUDINARY_API_KEY) ||
    !env.CLOUDINARY_API_SECRET?.trim() ||
    looksLikePlaceholder(env.CLOUDINARY_API_SECRET)
  ) {
    warnings.push("Cloudinary credentials missing or placeholder — admin CMS image uploads will be disabled.");
  }

  if (
    !env.R2_BUCKET?.trim() ||
    !env.R2_ENDPOINT?.trim() ||
    !env.R2_ACCESS_KEY_ID?.trim() ||
    !env.R2_SECRET_ACCESS_KEY?.trim()
  ) {
    warnings.push("Cloudflare R2/S3 backup variables (R2_*) not set — backups will remain local to the VPS.");
  }

  return {
    passed: errors.length === 0,
    errors,
    warnings,
  };
}

export async function probeLiveDeployment(baseUrl, fetchImpl = fetch) {
  const normalized = baseUrl.replace(/\/+$/, "");
  const parsedUrl = new URL(normalized);
  const isLocal =
    parsedUrl.hostname === "localhost" || parsedUrl.hostname === "127.0.0.1";
  const checks = [];

  const record = (name, ok, detail, severity = "error") => {
    checks.push({ name, ok, detail, severity });
  };

  record(
    "https_origin",
    parsedUrl.protocol === "https:" || isLocal,
    parsedUrl.protocol === "https:"
      ? "HTTPS enabled"
      : isLocal
        ? "Local HTTP target"
        : `Expected https:// origin, got ${parsedUrl.protocol}`,
  );

  // 1. Homepage HTML + security headers + JSON-LD
  try {
    const res = await fetchImpl(`${normalized}/`, {
      signal: AbortSignal.timeout(8000),
    });
    const html = await res.text();
    record("home_status", res.status === 200, `HTTP ${res.status}`);

    const xcto = res.headers.get("x-content-type-options");
    const xfo = res.headers.get("x-frame-options");
    const refPol = res.headers.get("referrer-policy");
    const hsts = res.headers.get("strict-transport-security");
    record(
      "security_headers",
      xcto?.toLowerCase() === "nosniff" &&
        xfo?.toUpperCase() === "DENY" &&
        Boolean(refPol) &&
        Boolean(hsts),
      `nosniff=${xcto ?? "missing"}, xfo=${xfo ?? "missing"}, ref=${refPol ?? "missing"}, hsts=${hsts ? "present" : "missing"}`,
    );

    const hasRestaurantSchema = html.includes('"@type":"Restaurant"');
    const hasMenuSchema = html.includes('"@type":"Menu"');
    record(
      "seo_json_ld",
      hasRestaurantSchema && hasMenuSchema,
      `Restaurant=${hasRestaurantSchema}, Menu=${hasMenuSchema}`,
    );
  } catch (err) {
    record("home_status", false, err instanceof Error ? err.message : String(err));
  }

  // 2. /healthz
  try {
    const res = await fetchImpl(`${normalized}/healthz`, {
      signal: AbortSignal.timeout(5000),
    });
    const body = await res.json().catch(() => null);
    record("web_healthz", res.status === 200 && body?.ok === true, `HTTP ${res.status}`);
  } catch (err) {
    record("web_healthz", false, err instanceof Error ? err.message : String(err));
  }

  // 3. /api/health
  try {
    const res = await fetchImpl(`${normalized}/api/health`, {
      signal: AbortSignal.timeout(5000),
    });
    const body = await res.json().catch(() => null);
    const cacheControl = res.headers.get("cache-control") ?? "";
    record(
      "api_health",
      res.status === 200 && body?.ok === true && body?.db === "up",
      `HTTP ${res.status}, db=${body?.db ?? "unknown"}, cache=${cacheControl}`,
    );
  } catch (err) {
    record("api_health", false, err instanceof Error ? err.message : String(err));
  }

  // 4. /api/menu + live commercial image audit
  try {
    const res = await fetchImpl(`${normalized}/api/menu`, {
      signal: AbortSignal.timeout(5000),
    });
    const body = await res.json().catch(() => null);
    const hasCatalog =
      res.status === 200 &&
      Array.isArray(body?.categories) &&
      body.categories.length > 0 &&
      Array.isArray(body?.items) &&
      body.items.length > 0;
    record(
      "api_menu",
      hasCatalog,
      hasCatalog
        ? `${body.categories.length} categories, ${body.items.length} dishes`
        : `HTTP ${res.status}`,
    );
    if (hasCatalog) {
      const liveImages = auditCommercialImages(body.items);
      record(
        "live_menu_commercial_images",
        liveImages.passed,
        liveImages.passed
          ? `All ${liveImages.totalItems} live dishes use non-placeholder images`
          : `${liveImages.offendingCount}/${liveImages.totalItems} live dishes still reference forbidden placeholder hosts`,
      );
    }
  } catch (err) {
    record("api_menu", false, err instanceof Error ? err.message : String(err));
  }

  // 5. /robots.txt & /sitemap.xml
  try {
    const robotsRes = await fetchImpl(`${normalized}/robots.txt`, {
      signal: AbortSignal.timeout(5000),
    });
    const robotsTxt = await robotsRes.text();
    const blocksPrivate =
      robotsTxt.includes("/admin") &&
      robotsTxt.includes("/api") &&
      robotsTxt.includes("/internal") &&
      robotsTxt.includes("/order");
    record("robots_txt", robotsRes.status === 200 && blocksPrivate, `HTTP ${robotsRes.status}`);
  } catch (err) {
    record("robots_txt", false, err instanceof Error ? err.message : String(err));
  }

  try {
    const sitemapRes = await fetchImpl(`${normalized}/sitemap.xml`, {
      signal: AbortSignal.timeout(5000),
    });
    const sitemapXml = await sitemapRes.text();
    record(
      "sitemap_xml",
      sitemapRes.status === 200 && sitemapXml.includes("<urlset"),
      `HTTP ${sitemapRes.status}`,
    );
  } catch (err) {
    record("sitemap_xml", false, err instanceof Error ? err.message : String(err));
  }

  // 6. /internal/revalidate external protection
  try {
    const revRes = await fetchImpl(`${normalized}/internal/revalidate`, {
      method: "POST",
      signal: AbortSignal.timeout(5000),
    });
    const ok = isLocal
      ? revRes.status === 401 || revRes.status === 404 || revRes.status === 503
      : revRes.status === 404;
    record(
      "internal_revalidate_blocked",
      ok,
      `HTTP ${revRes.status}${isLocal ? " (local direct web check)" : " (must be 404 via Caddy)"}`,
    );
  } catch (err) {
    record(
      "internal_revalidate_blocked",
      false,
      err instanceof Error ? err.message : String(err),
    );
  }

  // 7. /admin/login noindex header
  try {
    const adminRes = await fetchImpl(`${normalized}/admin/login`, {
      signal: AbortSignal.timeout(5000),
    });
    const robotsHeader = (adminRes.headers.get("x-robots-tag") ?? "").toLowerCase();
    record(
      "admin_noindex",
      adminRes.status === 200 && robotsHeader.includes("noindex"),
      `HTTP ${adminRes.status}, X-Robots-Tag=${robotsHeader || "missing"}`,
    );
  } catch (err) {
    record("admin_noindex", false, err instanceof Error ? err.message : String(err));
  }

  return {
    passed: checks.every((c) => c.ok || c.severity !== "error"),
    checks,
  };
}

function parseCliArgs(argv) {
  const args = { strict: false, json: false, envPath: null, url: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--strict") args.strict = true;
    else if (arg === "--json") args.json = true;
    else if (arg === "--env" && argv[i + 1]) args.envPath = argv[++i];
    else if (arg === "--url" && argv[i + 1]) args.url = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const seedPath = path.resolve("shared/menu-seed.json");
  const seed = JSON.parse(fs.readFileSync(seedPath, "utf8"));
  const seedImages = auditCommercialImages(seed.items ?? []);

  let envAudit = null;
  if (args.envPath) {
    const content = fs.readFileSync(path.resolve(args.envPath), "utf8");
    envAudit = auditProductionEnv(parseEnvContent(content));
  }

  let liveProbe = null;
  if (args.url) {
    liveProbe = await probeLiveDeployment(args.url);
  }

  const report = {
    seedImages,
    envAudit,
    liveProbe,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("=== Salt & Ember Pre-Launch Readiness Report ===");
    console.log(
      `[Commercial Image Gate] ${seedImages.passed ? "PASS" : "BLOCKED"}: ` +
        `${seedImages.offendingCount}/${seedImages.totalItems} seed dishes use forbidden placeholder hosts`,
    );
    console.log("  Host breakdown:", JSON.stringify(seedImages.hostCounts));

    if (envAudit) {
      console.log(
        `[Production Env Audit] ${envAudit.passed ? "PASS" : "FAIL"} (${envAudit.errors.length} errors, ${envAudit.warnings.length} warnings)`,
      );
      for (const e of envAudit.errors) console.log(`  ERROR: ${e}`);
      for (const w of envAudit.warnings) console.log(`  WARN:  ${w}`);
    }

    if (liveProbe) {
      console.log(
        `[Live Deployment Probe] ${liveProbe.passed ? "PASS" : "FAIL"} (${args.url})`,
      );
      for (const c of liveProbe.checks) {
        console.log(`  ${c.ok ? "PASS" : "FAIL"} ${c.name}: ${c.detail}`);
      }
    }
  }

  const failedLive = liveProbe && !liveProbe.passed;
  const failedEnv = envAudit && !envAudit.passed;
  const failedImages = !seedImages.passed;

  if (failedLive || failedEnv || (args.strict && failedImages)) {
    process.exitCode = 1;
  }
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error("[check-launch-readiness] Fatal error:", err);
    process.exit(1);
  });
}
