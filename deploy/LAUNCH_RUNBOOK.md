# Salt & Ember — Production VPS Launch & Operations Runbook

> **Architecture:** Single Singapore VPS (2–4 GB RAM, Ubuntu 24.04 LTS) running Docker Compose (`caddy` + `web` + `api` + `postgres` + `pg-backup`).

---

## 1. Pre-Launch Gates (Mandatory Before Public Traffic)

1. **Commercial Image Licensing Gate ([PROJECT.md](../PROJECT.md)):**
   - Replace all 125 temporary `pngimg.com` CC BY-NC placeholder dish images with commercial Cloudinary photography via `/admin/menu` (or update `shared/menu-seed.json` via `scripts/import-food-menu.mjs` + `npm run menu:export-seed`).
   - Verify zero placeholders remain:
     ```bash
     npm run check:launch -- --strict
     ```
2. **Custom Domain & Cloudflare DNS:**
   - Point apex domain (e.g., `saltandember.com`) `A` record to the Singapore VPS IPv4 address (Cloudflare DNS-only during first Caddy cert issuance, or Full (Strict) TLS once Caddy holds a valid certificate).
   - If proxied through Cloudflare **and** Caddy, set `TRUST_PROXY_HOPS=2` in `.env` (or `TRUST_PROXY_HOPS=1` if DNS-only directly to Caddy).
   - Create a Cloudflare Turnstile widget for the production domain and copy `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`.
   - Create a Telegram Bot via `@BotFather`, add it to the kitchen/owner alert group, and copy `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`.
   - Create a Cloudflare R2 bucket (e.g., `salt-ember-backups`) and S3 API token for nightly off-site PostgreSQL dumps.

---

## 2. Singapore VPS Provisioning

```bash
# On Ubuntu 24.04 LTS VPS
sudo apt-get update && sudo apt-get upgrade -y
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable

# Install Docker Engine + Compose plugin (official Docker repo)
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
```

Clone the repository onto the VPS (e.g., `/opt/salt-ember`) and create `.env` from `.env.example`:

```bash
cp .env.example .env
# Generate strong secrets:
openssl rand -hex 24   # -> POSTGRES_PASSWORD
openssl rand -hex 32   # -> REVALIDATE_SECRET
```

Validate `.env` before building:
```bash
npm run check:launch -- --env .env
```

---

## 3. First Deployment, Migration, Seed & Admin Creation

```bash
# Build and start all 5 containers (caddy, web, api, postgres, pg-backup)
docker compose up -d --build

# Run Drizzle SQL migrations against Postgres 16
docker compose exec api node dist/db/migrate.js

# Idempotent menu & default settings seed (safe to re-run)
docker compose exec api node dist/db/seed.js

# Create the first admin account (interactive password prompt or flags)
docker compose exec -it api node dist/db/admin.js create \
  --email owner@saltandember.com \
  --name "Salt & Ember Owner"
```

Verify container health:
```bash
docker compose ps
```
Ensure `postgres` has **no** published host ports (`5432` is internal to the Docker network only).

---

## 4. Nightly Backup & Scratch Restore Drill

The `pg-backup` container automatically runs `deploy/backup.sh` every 24 hours:
- Runs `pg_dump -Fc --no-owner --no-acl` to a temp file, validates the archive with `pg_restore --list`, and atomically moves it into `/backups/salt-ember-<UTC>.dump`.
- Retains 14 days locally and (when `R2_*` env vars are set) uploads to Cloudflare R2/S3 via `rclone` with 30-day remote retention.
- Sends a Telegram alert if `pg_dump`, verification, or off-site upload fails.

### Run an Immediate Backup & Restore Drill Before Launch

```bash
# 1. Trigger one backup immediately and confirm R2 upload
docker compose exec pg-backup /usr/local/bin/backup.sh --once

# 2. Restore the latest local dump into a throwaway scratch DB & compare row counts
docker compose exec pg-backup /usr/local/bin/restore-drill.sh

# 3. Verify off-site R2 download + restore into a throwaway scratch DB
docker compose exec pg-backup /usr/local/bin/restore-drill.sh --from-r2
```

Every drill creates a temporary `salt_ember_drill_<timestamp>` database, restores with `--exit-on-error`, prints row counts across all 9 core tables, compares against the live database, and drops the scratch database automatically on exit.

---

## 5. External Monitoring (UptimeRobot)

Configure two free HTTP(s) monitors in UptimeRobot (5-minute interval, email/Telegram alerts):

1. **API & PostgreSQL Health:**
   - URL: `https://<your-domain>/api/health`
   - Monitor type: Keyword
   - Expected keyword: `"db":"up"` (HTTP `200`, `Cache-Control: no-store`)
2. **Public Storefront:**
   - URL: `https://<your-domain>/`
   - Monitor type: HTTP(s)
   - Expected status: `200`

---

## 6. Post-Cutover Verification Checklist

1. **Automated Live HTTPS & Security Gate:**
   ```bash
   npm run check:launch -- --strict --env .env --url https://<your-domain>
   ```
   Confirms HTTPS, security headers (`HSTS`, `nosniff`, `DENY`, `Referrer-Policy`), Schema.org `Restaurant` + `Menu` JSON-LD, `/healthz`, `/api/health`, `/api/menu`, `/robots.txt`, `/sitemap.xml`, external `/internal/revalidate` blocked (`404` via Caddy), `/admin/login` `noindex`, and zero `pngimg.com` images in live DB.
2. **Mobile 375px End-to-End Walkthrough:**
   - Open `https://<your-domain>/` on mobile (375px, slow 3G).
   - Add a single-price dish and a dual-variant pizza (`10"` / `12"`), open **My Orders**, complete COD checkout (both SCC Ward 1–42 and Outside-SCC), confirm Telegram alert arrives within 5 seconds, reload page and confirm order persists in **Order Status** and `/order/SE-XXXXXX`.
3. **Admin Operations Walkthrough:**
   - Sign in at `https://<your-domain>/admin/login`, confirm `HttpOnly; Secure; SameSite=Lax` cookie works on Chrome and iOS Safari.
   - Click **Enable Sound** on `/admin/orders`, place a test order, confirm toast + chime within 20 seconds.
   - Transition `pending` → `accepted` → `rider_on_the_way` → `delivered`, toggle **Payment Received**, confirm `/admin/analytics` updates and Meta Events Manager shows `OrderPlaced` + single `Purchase`.
   - Edit a dish price and Sold-Out toggle in `/admin/menu`, reload `/`, and confirm live price + Schema.org JSON-LD update within 2 seconds.
   - Click **Send Test Ping** in `/admin/settings`.

---

## 7. Post-Verification Legacy Cleanup (Only After VPS Is Live & Verified)

Once production traffic is running cleanly on the Singapore VPS with HTTPS verified, remove legacy serverless hosting files:

```bash
rm -f netlify.toml vercel.json
npm uninstall @netlify/plugin-nextjs
```

*(Kept in-repo until VPS production verification is complete so existing previews/rollbacks remain unaffected.)*
