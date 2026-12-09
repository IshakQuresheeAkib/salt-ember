# Salt & Ember

> **Current implementation reference.** This file documents the repository as it exists in the working tree. It is the single reference for product scope, design tokens, architecture, and engineering rules. It does not certify that restaurant copy, menu items, photographs, reviews, contact details, or external profiles have client approval for publication.

## 1. Product

Salt & Ember is a Cash-on-Delivery (COD) restaurant ordering app and menu site for a dining venue in Sylhet, Bangladesh. It pairs a Next.js 16 storefront and admin console with an Express 5, PostgreSQL 16, and Drizzle ORM backend.

### Delivered capabilities

- Header navigation and mobile bottom bar linking to `#top`, `#menu`, `#testimonials`, and `#contact`, with a live **My Orders** cart and status badge.
- Hero section with a six-item food orbit that rotates automatically and responds to manual selection.
- Database-backed food menu (`#dishes`) with 14 category tabs, 136 dishes, 9 dual-priced variant sets, popular/spicy/sold-out badges, inline variant pills, and a 90%-width **Add to Dish** button with a quantity stepper.
- Lazy-loaded **My Orders** modal with cart management, COD checkout guarded by Cloudflare Turnstile, Sylhet City Corporation Wards 1 to 42 and Outside-SCC delivery zones, Bangladesh phone parsing (including Bengali digits), saved order tracking in `localStorage`, and a shareable `/order/[code]` status page.
- Admin console (`/admin/login`, `/admin/orders`, `/admin/analytics`, `/admin/menu`, `/admin/settings`) protected by `HttpOnly` session cookies, `crypto.scrypt` password hashes, and Origin CSRF checks. Includes 15-20s order polling with sound alerts, Telegram order alerts, COD payment tracking, revenue and dish analytics, a Menu CMS with Cloudinary signed uploads, and instant Next.js cache revalidation via `/internal/revalidate`.
- Client-side carousel displaying 28 scanned menu pages hosted on Cloudinary, with a native dialog viewer.
- Testimonials section with animated vertical columns that switch to a static grid when `prefers-reduced-motion` is active.
- Dual-layer conversion tracking using browser Meta Pixel and server Meta Conversions API (CAPI). Checkout fires `OrderPlaced`, and admin order acceptance fires `Purchase` once per order.
- Schema.org JSON-LD for `Restaurant`, `WebSite`, and a live database-backed `Menu`.
- Contact footer with phone, WhatsApp, Google Maps, Facebook, and Instagram links.

### System boundaries

The MVP runs on Guest Checkout, Cloudflare Turnstile, and `localStorage` order history. Bangladesh SMS OTP login is deferred until Post-MVP after sender-ID approval. Payments are Cash on Delivery (`cod`) only. Production runs on a single Singapore VPS using Docker Compose and Caddy (see `deploy/LAUNCH_RUNBOOK.md`).

### Content approval boundary

The repository contains restaurant copy, dish descriptions, prices, reviews, photographs, and contact links. Stakeholders have not approved these values for public release. Treat all copy and media as implementation fixtures until the owner reviews them. The 125 `pngimg.com` dish images in the seed catalog are temporary placeholders and must be replaced with commercial photography hosted on Cloudinary before launch.

## 2. Brand and visual system

### Visual direction

The interface uses a dark, fire-led palette where orange accents signal heat and embers. Signatures include an asymmetric hero with curved orbit motion, dark glassmorphic dish cards with subtle backdrop blur, circular food imagery, and crisp borders.

### Runtime tokens

`app/globals.css` defines the shared design tokens. Components read them through Tailwind utilities or CSS custom properties.

| Token | Value | Role |
| --- | --- | --- |
| `--silver` | `#E4E4E4` | Primary body text and keyboard focus ring |
| `--orange` | `#E36414` | Primary brand accent, active tabs, and rules |
| `--midnight-shadow` | `#0B2228` | Page background canvas and dark button text |
| `--surface` | derived via `color-mix()` | Raised dark container surfaces |
| `--muted-foreground` | derived via `color-mix()` | Secondary descriptions and helper text |

Tailwind v4 maps these variables to `background`, `foreground`, `card`, `border`, `primary`, `muted-foreground`, `silver`, `orange`, `surface`, and `midnight-shadow` utility classes.

### Typography

- `Cormorant Garamond` loads as `--font-display`.
- `Inter` loads as `--font-body` for standard copy.
- `Yeon Sung` loads as `--font-title` for section headings and hero titles.

### Responsive layout

Pages use a fluid gutter of `clamp(16px, 4.5vw, 112px)` and cap container width at `2200px`.

Configured breakpoints:
- `mobile`: below 480px.
- `tablet`: below 801px.
- `desktop`: 801px and wider.

Below 801px, the hero stacks into one column and the fixed mobile bottom navigation bar appears. The scanned menu carousel shows three visible cards on narrow screens and five on wider viewports.

## 3. Technical architecture

### Technology stack

Frontend (`package.json`):
- Next.js 16.3.4 (App Router, `output: "standalone"`)
- React 19.2.8 and TypeScript 5.9.3 (strict mode)
- Tailwind CSS 4.3.3 with `tw-animate-css` 1.4.0
- GSAP 3.15.0 and `@gsap/react` 2.1.2 (hero orbit, text reveals, SVG underline)
- Framer Motion 13.2.0 (category tabs, testimonial columns)
- Lucide React 1.45.0 for icons and `next/image` for responsive images

Backend (`backend/package.json`):
- Node.js `>=22.18.0`
- Express 5.1.0 with Helmet 8.1.0
- PostgreSQL 16 (`pg` 8.16.0) and Drizzle ORM 0.44.0 (`drizzle-kit` 0.31.1)
- `tsup` 8.5.0 for ESM production builds

Infrastructure and integrations:
- Docker Compose (`caddy`, `web`, `api`, `postgres`, `pg-backup`) with Caddy 2 reverse proxy
- Cloudflare Turnstile, Cloudinary signed uploads, Telegram Bot alerts, Meta Graph API `v22.0`
- Nightly PostgreSQL dumps uploaded to Cloudflare R2/S3 via `rclone`
- Legacy serverless configs (`netlify.toml`, `vercel.json`, `@netlify/plugin-nextjs`) remain in the repository until VPS cutover is verified

### Repository structure

```text
app/
  actions/meta-conversion.ts     # Server Actions for background Meta CAPI dispatch
  admin/                         # admin console (login, orders, analytics, menu, settings)
  healthz/route.ts               # Next.js container health probe
  internal/revalidate/route.ts   # secret-gated menu cache invalidation endpoint
  order/[code]/page.tsx          # shareable customer order status page
  layout.tsx                     # metadata, fonts, Restaurant/WebSite JSON-LD, Meta Pixel
  page.tsx                       # storefront entry (ISR + live Menu JSON-LD)
  globals.css                    # design tokens and CSS primitives
  robots.ts, sitemap.ts          # crawler rules and XML sitemap
backend/
  drizzle/                       # SQL migrations and Drizzle snapshots
  src/
    auth/password.ts             # crypto.scrypt hashing and session token helpers
    db/                          # Postgres client, schema.ts, migrate, seed, admin CLI
    middleware/                  # auth-admin cookie guard, Origin CSRF, rate limiter
    routes/                      # menu, orders, admin-auth, admin-orders, admin-menu
    services/notifications.ts    # Turnstile, Telegram, Cloudinary signing, Meta CAPI
    server.ts                    # Express app factory and graceful shutdown entrypoint
components/
  admin/                         # AdminShell layout and Web Audio sound alert helper
  ordering/                      # CartProvider, MyOrdersModal, CheckoutForm, OrderSuccess
  ui/                            # buttons, tabs, card carousel, dialog viewer, animations
  header.tsx, footer.tsx, hero-section.tsx, hero-food-selector.tsx
  food-menu-section.tsx, food-menu-card.tsx, menu.tsx, testimonials.tsx
  meta-pixel.tsx, mobile-bottom-nav.tsx
shared/
  bd-phone.ts                    # Bangladesh phone normalization and Bengali digit parser
  menu.ts                        # menu DTOs, store hours check, CMS validators
  menu-seed.json                 # exported seed catalog for DB seeding and API fallback
  meta-capi-core.ts              # shared Meta Graph API v22.0 client (web + API)
  orders.ts                      # order DTOs, status transition rules, input validators
  wards.ts                       # Sylhet City Corporation Wards 1-42 definitions
lib/
  constants/                     # static fixtures (menu data, reviews, social, site config)
  menu-data.ts                   # server-only cached menu loader and seed fallback
  meta-capi.ts, pixel-tracker.ts # Next.js Meta CAPI wrapper and browser pixel helpers
  seo-schema.ts                  # Schema.org JSON-LD builders
  card-carousel-layout.mts, hero-food-autoplay-state.mts, menu-page-viewer-gesture.mjs
  gsap.ts, tailwind.ts, types.ts, utils.ts
deploy/
  Caddyfile                      # reverse proxy rules and /internal/* external block
  LAUNCH_RUNBOOK.md              # Singapore VPS provisioning and launch checklist
  backup.sh, restore-drill.sh    # nightly pg_dump + R2 upload and scratch restore drill
scripts/
  check-launch-readiness.mjs     # pre-launch image, env, and live HTTPS gate
  export-menu-seed.mjs           # exports TypeScript menu fixtures to shared/menu-seed.json
  export-menu-template.mjs       # exports menu fixtures to CSV
  import-food-menu.mjs           # imports CSV/XLSX into lib/constants/food-menu-data.ts
  generate-menu-spreadsheet.py, read-xlsx.py
  verify-meta-capi.mjs           # CLI for Meta CAPI dry-run and test events
tests/                           # Node test runner suites (127 tests across 40 files)
public/
  hero-food/, images/food/       # local dish assets
  sounds/new-order.mp3           # admin new-order chime
  llms.txt, site.webmanifest     # AI crawler summary and web manifest
```

### Database schema

`backend/src/db/schema.ts` defines 10 PostgreSQL tables managed with Drizzle migrations:
- `menu_categories`, `menu_items`, `menu_item_variants`: live catalog, pricing in BDT, sort order, and availability flags.
- `restaurant_settings`: singleton row (`id = 1`) storing `store_status_mode` (`auto`, `force_open`, `force_closed`), closed message, weekly `store_hours` JSON, SCC delivery fee, free-delivery threshold, and minimum order amount.
- `admins`, `admin_sessions`: admin accounts, lockout counters, and hashed session tokens.
- `customers`: customer phone records (`phone_e164`) and last delivery details.
- `orders`, `order_items`, `order_status_events`: COD orders, idempotency keys, snapshotted line items, Meta attribution fields (`fbp`, `fbc`, `client_ip`, `user_agent`), `purchase_sent_at` guard, Telegram alert status, and audit trail events.

### API surface

Express mounts all routes under `/api`:
- Public: `GET /api/health`, `GET /api/menu`, `POST /api/orders`, `GET /api/orders/:code`, `POST /api/orders/:code/cancel`.
- Admin auth: `POST /api/admin/auth/login`, `POST /api/admin/auth/logout`, `GET /api/admin/me`, `PATCH /api/admin/auth/password`.
- Admin orders and analytics: `GET /api/admin/orders`, `GET /api/admin/orders/:id`, `PATCH /api/admin/orders/:id/status`, `PATCH /api/admin/orders/:id/payment`, `GET /api/admin/analytics`.
- Admin CMS and settings: `GET /api/admin/menu`, `POST/PATCH/DELETE /api/admin/categories`, `POST/PATCH/DELETE /api/admin/dishes`, `PATCH /api/admin/dishes/:id/availability`, `PUT /api/admin/dishes/:id/variants`, `POST /api/admin/uploads/sign`, `GET/PUT /api/admin/settings`, `POST /api/admin/settings/telegram-test`.

In local development, `next.config.ts` proxies `/api/*` to `INTERNAL_API_ORIGIN` (default `http://127.0.0.1:4000`). In production, Caddy routes `/api/*` to `api:4000`, routes all other traffic to `web:3000`, and returns `404` for external `/internal/*` requests.

### Rendering boundaries

`app/page.tsx` renders on the server with `revalidate = 300`. It loads live menu data through `getCachedMenu()` (falling back to `shared/menu-seed.json` if the API is unavailable) and passes serialized props to client islands:
- `cart-provider.tsx`, `my-orders-modal.tsx`, `checkout-form.tsx`: cart state, `localStorage` order history, Turnstile verification, and COD submission.
- `hero-food-selector.tsx`: visibility tracking, viewport sizing, and GSAP timelines.
- `food-menu-section.tsx` and `food-menu-card.tsx`: category tabs, variant selection, sold-out state, and cart stepper controls.
- `card-carousel.tsx` and `menu-page-viewer.tsx`: carousel index, keyboard arrows, swipe gestures, and native dialog viewer.
- `testimonials.tsx`: Framer Motion column loop with reduced-motion fallback.
- `meta-pixel.tsx`: browser Meta Pixel loader and route observer.
- `components/admin/admin-shell.tsx` and `/admin/*` pages: authenticated operational views and 15-20s order polling.

### Image hosting rules

`next.config.ts` permits remote images from:
- `res.cloudinary.com` (scanned menu pages and CMS-uploaded dish photos)
- `lh3.googleusercontent.com` (Google Photos CDN assets)
- `pngimg.com` (temporary development dish placeholders)

Local images live in `public/images/food/` and `public/hero-food/`.

## 4. Menu data, CMS, and spreadsheet pipeline

### Live catalog and caching

PostgreSQL is the runtime source of truth for categories, dishes, variants, and store settings. `lib/menu-data.ts` fetches `GET /api/menu` with the Next.js `menu` cache tag (300-second TTL). When an admin updates a category, dish, variant, or store setting, Express calls `POST /internal/revalidate` with `x-revalidate-secret` so the storefront reflects changes right away.

> [!WARNING]
> **Pre-launch blocker for commercial image licensing:** The 125 `pngimg.com` food illustrations in `lib/constants/food-menu-data.ts` and `shared/menu-seed.json` carry a CC BY-NC 4.0 license. Because Salt & Ember is a commercial business, replace every placeholder with licensed or proprietary photography on Cloudinary before public launch. Verify zero placeholders remain with `npm run check:launch -- --strict`.

### Seed and spreadsheet workflow

`lib/constants/food-menu-data.ts` holds the baseline fixtures (14 categories, 136 dishes). `shared/menu-seed.json` stores the normalized seed payload used by `npm run db:seed` and the offline fallback in `lib/menu-data.ts`.

To edit the seed catalog in a spreadsheet:

```bash
# 1. Export current fixtures to scratch/menu-template.csv
node scripts/export-menu-template.mjs

# 2. Import edited CSV or XLSX back into lib/constants/food-menu-data.ts
node scripts/import-food-menu.mjs scratch/menu-template.csv
# or (requires Python 3 for scripts/read-xlsx.py)
node scripts/import-food-menu.mjs scratch/menu-template.xlsx

# 3. Regenerate shared/menu-seed.json and re-seed PostgreSQL
npm run menu:export-seed
npm run db:seed
```

The importer validates category IDs against the 14 approved categories, formats numeric and dual prices with ` TK`, generates unique kebab-case slugs, and parses boolean flags (`TRUE`/`FALSE`, `1`/`0`, `yes`/`no`).

## 5. Ordering, admin security, and alerts

### COD checkout and order lifecycle

`POST /api/orders` validates customer input, normalizes Bangladesh mobile numbers (including Bengali digits via `shared/bd-phone.ts`), enforces store open hours and minimum order rules, verifies Cloudflare Turnstile, and recomputes all item prices and totals directly from PostgreSQL. Client-submitted prices are never trusted.

Each submission requires a UUID `idempotencyKey` scoped to the customer to stop duplicate orders on retries. Delivery inside Sylhet City Corporation requires a ward number from 1 to 42 and applies the configured delivery fee (or free delivery above the threshold). Orders outside SCC set `deliveryFeePendingCall = true` so staff confirm the fee by phone.

Valid status transitions live in `shared/orders.ts`:
`pending` -> `accepted` -> `rider_on_the_way` -> `delivered` (or `cancelled` before delivery).

Customers track orders inside **My Orders** or at `/order/[code]`, and can cancel a `pending` order before `pendingExpiresAt`.

### Admin authentication and API hardening

- Passwords hash with `crypto.scrypt` (`backend/src/auth/password.ts`) and enforce minimum strength rules.
- Sessions use random tokens stored as SHA-256 hashes in `admin_sessions` and issued via `HttpOnly; SameSite=Lax` cookies (`Secure` on HTTPS).
- Five failed login attempts lock the admin account for 15 minutes.
- Mutating endpoints require Origin CSRF validation (`backend/src/middleware/csrf.ts`) and per-IP rate limits (`backend/src/middleware/rate-limit.ts`).
- Express disables `x-powered-by`, runs Helmet, caps JSON bodies at `256kb`, and returns JSON for `400`, `404`, `413`, and `500` errors.

### Notifications

New orders trigger a Telegram Bot alert with retries (`backend/src/services/notifications.ts`). If Telegram fails, the order records `alert_error` and appears in the unalerted filter on `/admin/orders`. The admin orders page polls every 15 to 20 seconds and plays `public/sounds/new-order.mp3` once staff enable browser audio.

## 6. Analytics and tracking (Meta Pixel and CAPI)

### Shared CAPI core

`shared/meta-capi-core.ts` sends server events to Meta Graph API `v22.0` without Next.js-specific imports, so both Next.js (`lib/meta-capi.ts`) and Express (`backend/src/services/notifications.ts`) share the same client. It normalizes Bangladesh phone numbers to digits with country code `88` and applies lowercase SHA-256 hashing to phone and name fields before dispatch.

### Tracked events and deduplication

- `PageView`: fires in `components/meta-pixel.tsx` on initial mount and route transitions.
- `OrderPlaced`: fires from Express on `POST /api/orders` with `eventId: order_<orderCode>` and stored `fbp`/`fbc`, client IP, and User-Agent.
- `Purchase`: fires from Express when an admin accepts an order, using `eventId: purchase_<orderCode>`. The `purchase_sent_at` column guarantees each order fires `Purchase` at most once.
- `Contact` and `FindLocation`: fire on telephone, WhatsApp, and Google Maps clicks via `lib/pixel-tracker.ts` (browser pixel) and `app/actions/meta-conversion.ts` (Next.js Server Action using `after()`), deduplicated with `evt_<timestamp>_<random>`.

### Environment variables and testing

Set `NEXT_PUBLIC_META_PIXEL_ID`, `META_PIXEL_ID`, and `META_CAPI_TOKEN` in `.env` (or `.env.local`). When missing, tracking exits without throwing errors.

For local testing, set `META_TEST_EVENT_CODE` (ignored when `NODE_ENV === "production"` unless `META_ALLOW_TEST_EVENTS=true`) and run:

```bash
npm run verify:meta -- --dry-run
npm run verify:meta -- --code=TEST12345
```

## 7. SEO, security headers, and deployment

### Structured data and crawling

- `app/layout.tsx` injects `WebSite` and `Restaurant` JSON-LD built by `lib/seo-schema.ts`.
- `app/page.tsx` injects live database-backed `Menu` JSON-LD with `hasMenuSection` and `hasMenuItem` offers in `BDT`.
- `app/robots.ts` allows `/` and disallows `/admin`, `/api`, `/internal`, and `/order`.
- `app/sitemap.ts` publishes the canonical root URL with weekly change frequency.
- `public/llms.txt` exposes a plain-text business and menu summary.

### Security headers

`next.config.ts` sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains` on all routes. It also adds `X-Robots-Tag: noindex, nofollow` on `/admin/:path*` and `/order/:path*`. Caddy adds `X-Robots-Tag: noindex, nofollow` on `/api/*` and blocks external `/internal/*` requests with `404`.

### Production VPS and backups

`docker-compose.yml` runs five services: `caddy`, `web` (`Dockerfile.web`), `api` (`Dockerfile.api`), `postgres` (`postgres:16-alpine`, internal network only), and `pg-backup` (`Dockerfile.backup`). `deploy/backup.sh` runs nightly `pg_dump` archives, validates them with `pg_restore --list`, keeps 14 days locally, uploads to Cloudflare R2/S3 with 30-day retention, and alerts Telegram on failure. `deploy/restore-drill.sh` verifies restores against a temporary scratch database. See `deploy/LAUNCH_RUNBOOK.md` for full cutover steps.

## 8. Styling, interaction, and accessibility contracts

### Styling rules

Components use Tailwind CSS v4 utilities for layout, spacing, typography, and hover states. `app/globals.css` holds design tokens, `:focus-visible` outlines, keyframe animations, GSAP SplitText hooks, hero orbit geometry, glassmorphism backdrop rules, and reduced-motion overrides.

### Navigation and focus

- Primary anchors resolve to `#top`, `#menu`, `#testimonials`, and `#contact`. `#dishes` supports direct deep-linking to the interactive menu.
- Mobile bottom navigation syncs its active state with scroll position and URL hash.
- Keyboard focus uses a 2px `#E4E4E4` outline with a 4px offset.

### Hero orbit, menu tabs, and testimonials

- **Hero food orbit:** six items (Appetizer, Biriyani, Burger, Kebab, Pasta, Pizza) rotate every 500ms while visible. Rotation pauses when the tab is hidden or `prefers-reduced-motion` is enabled. Selection updates an `aria-live` region.
- **Food menu:** tabs use `role="tablist"`, `role="tab"` (`aria-selected`), and linked `role="tabpanel"` containers. Cards support inline variant pills, sold-out indicators, and accessible **Add to Dish** stepper buttons.
- **Testimonials:** three animated vertical columns duplicate items with `aria-hidden="true"` to avoid repeated screen-reader output. Under `prefers-reduced-motion`, animation stops and renders a static three-column grid.

## 9. Content ownership

- Live dishes, categories, prices, variants, and sold-out states: `/admin/menu` (PostgreSQL).
- Store open/closed mode, weekly hours, delivery fees, and minimum order: `/admin/settings` (PostgreSQL).
- Seed fixtures: `lib/constants/food-menu-data.ts` and `shared/menu-seed.json`.
- Scanned menu pages: `lib/constants/menu.ts`.
- Customer reviews: `lib/constants/testimonials.ts`.
- Contact numbers, WhatsApp links, and social profiles: `lib/constants/social-media.ts` and `lib/constants/site.ts`.
- Page title and meta descriptions: `app/layout.tsx`.

## 10. Engineering rules

- Keep components server-rendered by default. Add `"use client"` only for browser state, DOM listeners, or animations.
- Put shared DTOs, status transitions, and input validators in `shared/` so Next.js and Express stay aligned.
- Guard Next.js server secrets with `import "server-only"`. Use `after()` for non-blocking Next.js Server Actions.
- Recompute order prices and totals from PostgreSQL inside the API. Never trust totals sent by the browser.
- Keep GSAP and Framer Motion on separate DOM elements and properties.
- Use `next/image` with explicit sizing and clear `alt` text.
- Keep automated tests passing. Add tests under `tests/` when changing business logic, API routes, or UI contracts.

## 11. Local development and verification

### Commands

```bash
# Install dependencies (root and backend)
npm install
npm --prefix backend install

# Start Postgres (optional local Docker Compose) and run migrations + seed
docker compose -f docker-compose.dev.yml up -d
npm run db:migrate
npm run db:seed
npm run admin:create -- --email admin@saltandember.com --name "Admin"

# Run frontend and backend in development
npm run dev
npm run dev:api

# Quality checks and builds
npm run lint
npm run type-check
npm run type-check:api
npm test
npm run build
npm run build:api

# Launch readiness gate
npm run check:launch
```

`npm test` runs 127 automated tests across 40 files in `tests/*.test.mjs`, covering storefront components, accessibility, layout math, SEO schema, spreadsheet import/export, Meta CAPI, menu caching, admin auth, COD ordering, admin operations, Menu CMS, and launch hardening. Live-server integration tests skip safely when `npm run dev` is not running.

### Verification checklist

Check changes on mobile (375px) and desktop (1280px):
- Header and mobile bottom bar link to `#top`, `#menu`, `#testimonials`, `#contact`, and open **My Orders**.
- Hero orbit rotates smoothly and stops when `prefers-reduced-motion` is enabled.
- Food menu tabs switch categories, variant pills update prices, and **Add to Dish** updates the cart badge.
- COD checkout validates phone and Sylhet ward/Outside-SCC selection, creates an order, and persists it in **My Orders** and `/order/[code]`.
- Admin login sets the session cookie, `/admin/orders` polls and transitions statuses, `/admin/analytics` updates totals, and `/admin/menu` updates storefront prices after revalidation.
- Scanned menu carousel responds to keyboard arrows and touch swipes.
- Structured data passes Google Rich Results checks without errors.

## 12. Documentation status

`PROJECT.md` replaces the prior project, product, design, docs, and plan documents. It is the current implementation reference.
