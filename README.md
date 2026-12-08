# Salt & Ember

Salt & Ember is a full-stack Cash-on-Delivery (COD) restaurant ordering platform and showcase for a dining venue in Sylhet, Bangladesh. It pairs a Next.js 16 frontend ("Ember Seam" dark visual system using Silver Mist, Flameburst Orange, and Midnight Shadow) with an Express.js + PostgreSQL 16 + Drizzle ORM backend deployed via Docker Compose and Caddy.

## Current experience

- **Public Storefront (`/`):** anchor-linked header and fixed mobile bottom nav with live **My Orders** cart badge, accessible rotating hero food selector, database-backed 14-category / 136-dish food menu (`#dishes`) with inline variant pills (`10"`/`12"`, `1:1`/`1:3`, `Single`/`Double`), quantity stepper, Sold-Out states, lazy-loaded **My Orders** cart & checkout drawer (Turnstile, Sylhet City Corp Wards 1–42 & Outside-SCC support, Bengali-digit BD phone parsing), 28-page scanned menu viewer (`#menu`), testimonials, and contact footer with WhatsApp/Maps links.
- **Order Tracking (`/order/[code]`):** shareable order status timeline verified by customer phone number with self-cancel support while `pending`.
- **Admin Console (`/admin/*`):** `HttpOnly` session auth (`crypto.scrypt`), 15–20s polling order queue with sound-unlock alerts & toasts, status workflow (`pending` → `accepted` → `rider_on_the_way` → `delivered` / `cancelled`) + independent COD `Payment Received` tracking, revenue & top-dish analytics (`/admin/analytics`), full Category/Dish/Variant CMS with Cloudinary signed uploads & instant cache revalidation (`/admin/menu`), and store status/hours/delivery settings with Telegram test ping (`/admin/settings`).

## Stack

- **Frontend:** Next.js 16 (App Router, `output: "standalone"`), React 19, TypeScript 5.9, Tailwind CSS v4, GSAP, Framer Motion
- **Backend:** Express 5, TypeScript (`tsup`), Drizzle ORM, PostgreSQL 16
- **Integrations:** Cloudflare Turnstile, Telegram Bot failover alerts, Meta Pixel & Conversions API (`OrderPlaced` + single `Purchase` on `accepted`), Cloudinary signed uploads
- **Deployment:** Single Singapore VPS with Docker Compose, Caddy (automatic HTTPS + zstd/gzip), and automated `pg_dump` backups with Cloudflare R2/S3 off-site sync (`deploy/LAUNCH_RUNBOOK.md`)

## Run locally

```bash
npm install
npm --prefix backend install
docker compose -f docker-compose.dev.yml up -d
npm run db:migrate
npm run db:seed
npm run dev:api   # Express API on :4000
npm run dev       # Next.js on :3000
```

Create an admin account for `/admin/login`:

```bash
npm run admin:create -- --email owner@saltandember.com --name "Owner"
```

## Verification & Launch Gate

```bash
npm run lint
npm run type-check
npm run type-check:api
npm test
npm run build
npm run build:api
npm run check:launch
```

## Documentation

- `PROJECT.md` is the canonical implementation reference.
- `deploy/LAUNCH_RUNBOOK.md` contains the Singapore VPS provisioning, backup restore drill, UptimeRobot, and HTTPS cutover checklist.

Before public production launch, ensure all temporary `pngimg.com` placeholder dish images are replaced with licensed commercial Cloudinary assets (`npm run check:launch -- --strict`).
