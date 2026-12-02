# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

**Verdix POS** — a Philippine retail point-of-sale system built as a Next.js 16 web app wrapped in Electron 33 for Windows desktop deployment. Its **License Management Server** lives in a separate repository at `../verdix-license-server` and runs independently on port 4100.

---

## Commands

```bash
# Development
npm run dev                  # Next.js + Turbopack on port 3000
npm run build && npm start   # Production build

# Code quality
npm run lint
npm run typecheck

# Database
npm run migrate              # Run all pending migrations
npm run migrate:down         # Roll back last migration
npm run seed                 # Seed reference/lookup data
npm run set-admin            # Promote a user to admin role

# Electron desktop
npm run electron-dev         # Dev: Next.js + Electron together
npm run electron-admin-dev   # Dev: Admin UI variant
npm run dist                 # Build portable .exe
npm run build:installer      # Build Inno Setup installer

# E2E tests (isolated DB on port 3100)
npm run test:e2e             # Run all Playwright tests headless
npm run test:e2e:ui          # Open Playwright UI mode
npm run test:e2e:report      # Show last test report
npm run test:e2e:db          # Re-seed the test database only

# License server — now a SEPARATE REPO at ../verdix-license-server
# (run these from that repo, not here)
#   npm run migrate      # Create verdix_license DB tables
#   npm run seed-admin -- --username admin --password "..."
#   npm run server       # Start dashboard at http://localhost:4100
#   npm run new -- --product-key VRDX-XXXX-XXXX-XXXX --machine "..."
```

---

## Environment

`.env` at the repo root. Key variables:

| Variable | Purpose |
|---|---|
| `DB_HOST/PORT/USER/PASSWORD/DB_NAME` | Local MySQL (default: `verdix`) |
| `CLOUD_DB_HOST/PORT/USER/PASSWORD/DB_NAME` | Railway MySQL (optional — enables cloud sync) |
| `NEXT_PUBLIC_API_BASE_URL` | Used by the browser to call API routes |
| `LICENSE_DB_*` | Separate DB for the license server (`verdix_license`) |
| `LICENSE_ADMIN_SECRET` | HMAC secret for license dashboard sessions |
| `LICENSE_UI_PORT` | License server port (default `4100`) |
| `GEMINI_API_KEY` | Optional — AI features |

---

## Architecture

### Next.js App (port 3000)

**Two route groups under `app/`:**
- `(app)/` — All authenticated pages (dashboard, inventory, sales, purchases, suppliers, customers, reports, POS, settings, approvals, user management)
- `api/` — 150+ REST route handlers. All database logic lives here, not in Server Components.

**Auth pattern** — `POST /api/auth/login` returns `{ uid, displayName, userType, permissions[] }` stored in `localStorage` as `mock-user-session`. Every API route reads it from the request body or headers. POS-type users are hard-redirected to `/pos`.

**No ORM** — raw `mysql2/promise` queries everywhere via `lib/mysql.ts`. Two pools: local (`query()`) and cloud (`cloudQuery()`). The cloud pool is lazily initialized and never blocks the app if Railway is unreachable.

### Database (MySQL 8)

Migrations in `scripts/migrations/` — numbered TypeScript files (001–088+), each with `up()` and `down()`. Run by `npm run migrate`; executed migrations tracked in a `migrations` table.

### Key Domain Patterns

**Stock / Inventory:**
- `lib/batch-deduction.ts` — FIFO cost depletion on every sale. Each product has `inventory_batches` rows; sales pull from oldest batch first.
- `lib/stock-movements.ts` — Every stock change writes a movement record for audit/history.

**Product markup** — `lib/purchase-utils.ts` resolves a suggested price's markup in strict precedence: `products.markup_percentage` (a per-product override) first, then subcategory → category → brand → supplier ordered by `settings.markupPriority`, then `defaultMarkupPercentage`. The per-product override deliberately bypasses the `enableAutomaticMarkup` toggle — that toggle suppresses only *inherited* markup, since a value typed against one product is not a guess the system made. `NULL` means inherit and `0` means sell at cost; never coerce between them. Markup only ever *suggests* a price — nothing in this chain writes `products.price`.

**Selling units** — a product has ONE stock figure in `products.stock`, always in base units, and one row per way it can be sold in `product_selling_units` (name, barcode, factor, cost, price; exactly one `is_base = 1` with factor 1). Selling deducts `quantity × factor` from that single figure — there is nothing to synchronise, which is why the old `lib/family-sync.ts` and `products.parent_id` were removed. Barcodes are UNIQUE across selling units so a scan resolves to exactly one. Line items record `selling_unit_id` plus a denormalised `selling_unit_name` and `selling_unit_factor` captured at sale time, so a later edit to a unit cannot change what a filed receipt meant; rows with `NULL` predate this and mean the base unit. Sales reports show the unit sold (1 case); inventory moves in base units (60 pieces). The Add/Edit Product form's **Selling Units** tab manages these rows; markup is unrelated and still lives on the Edit Product form separately. Two things remain unfinished from this migration: `products.parent_id` and `conversion_factors` still exist and are still read by several files (including `TransferStockService.ts`, which still cascades stock across a family on warehouse transfers) because dropping them is deferred to a later task. (`sale_items.cost_at_sale` USED to be recorded per base unit while `price` was per selling unit, which would have misstated margin on the first non-base sale. That is now fixed: `lib/pos/process-sale-leg.ts` writes `weightedAvgCost * factor`, so cost and price are both per selling unit, and every reader agrees — `reports/fiscal-year` scales its `p.cost` fallback by `selling_unit_factor` for rows that predate batch costing.)

Price levels are per SELLING UNIT, not per product: `product_selling_unit_price_levels`
(keyed by `selling_unit_id`) replaced the old product-keyed `product_price_levels`, so a
Case can carry a different Wholesale price than the Piece it's packed from. A unit with no
override for the active level falls back to its own `price` column — never another unit's
price, never a computed multiple of one. `lib/pricing.ts:calculateEffectivePriceForUnit`
is the resolver; the POS cart still only ever prices a line against a product's BASE unit —
letting a cashier choose a non-base unit in the cart is not built yet.

A price-level row may also carry a **quantity tier** in `min_quantity` (restored by
migration 134 after 128 dropped it): the override becomes a price candidate only once
quantity reaches that threshold (`>=`, so a "12+" tier applies at exactly 12), and below it
the row is skipped so the unit's own `price` stands — there is no separate
below-threshold branch anywhere, that fallback is a consequence of the row simply not
competing. `0` is the ONLY encoding of "no tier"; the column is `NOT NULL DEFAULT 0` and
writers collapse blank/negative/NULL to 0 so the resolver never has a second value to
interpret. The threshold counts in the OWNING unit's terms — a tier of 3 on a Case means
three cases, not 180 pieces.

**Setting a tier also widens a row's reach, and that is the point.** An UNTIERED override
competes only when its level is the active or default one, as it always has. A TIERED row
competes on any cart that reaches its threshold, whatever level that cart is on — so a
walk-in customer on Retail who buys 12 automatically gets the Wholesale "12+" price without
the cashier switching price level. That is what makes a quantity break a quantity break;
scoping tiers to the active level (as this feature first shipped) meant they never fired
for ordinary customers. Untiered rows stay level-scoped, so this does not leak every
level's price to everyone — only a deliberate tier opts a row into being visible outside
its level — and because the resolver takes the MINIMUM of the qualifying candidates, a
qualifying tier can only ever lower the price, never raise it. One exception runs the
other way: a row on the ACTIVE level, when that level is not the default (a customer
declared as Wholesale), competes from quantity 1 even if tiered — the tier is how other
carts reach that price by volume, not a gate on the customers the level was declared for.
The default level is excluded because it is active for every walk-in. `qualifies` in
`lib/pricing.ts` is the single place that encodes these rules.

**A non-default active level REPLACES the shelf price rather than competing with it.**
When the active level is not the default and the unit has a row for it, that row's price
is the starting point — the unit's own price and the default-level row are dropped — so a
level priced ABOVE retail (Credit, Delivery) actually applies to the customers assigned to
it. Under plain min-of-everything, retail always undercut a dearer level. Reached TIERED
rows on other levels still compete on top, so a volume break can still lower it. With no
row for the active level, the min-of-candidates rule above is unchanged.
`resolveEffectivePrice` in `lib/pricing.ts` holds this.

Two rules protect the shelf price: the base unit's default-level row is the
product's price and must stay untiered (the UI disables its Min Qty input, and
`updateProductPrice` writes `min_quantity = 0`), and **both** product read paths promote
only an UNTIERED default-level override into `products.price`, since a "12+" row is a bulk
price and must not be advertised as the price of one. Tiers are entered per unit on the
Selling Units tab, beside each level's price.

**Two separate product read paths exist, and only one was migrated to selling units.**
`app/(app)/products/actions.ts`'s `getProducts` (used by the Products back-office pages) and
`src/infrastructure/repositories/MySqlProductRepository.ts` (used by `GET /api/products`, which
POS itself calls) are independent implementations that happened to diverge before this feature
existed. This plan updated both, but be aware they are NOT the same code path — a future schema
change to product reads must be applied to both, or POS silently falls back to stale/incomplete
data the way it did here until Task 5.5 fixed it. `MySqlProductRepository.update`/`delete` are
unreachable from the app's own UI (product writes go through `actions.ts`'s server actions
instead). `create` is NOT dead — `POST /api/products` reaches it via `CreateProductUseCase` and is
exercised by `tests/e2e/purchase-order.spec.ts` — it is simply not the app's PRIMARY creation path.
Both `create` and `TransferStockService.ts` (a live warehouse-transfer service, also fixed by this
plan) now create a base selling unit for a newly-created product before attaching any price levels
to it, matching the convention `actions.ts` established. `purchase-actions.ts` (PO receiving) and
`price-list-import.ts` (bulk price-list apply) were also found writing to the dropped
`product_price_levels` table during this plan and fixed the same way.

**Packages (bundles, `products.type = 'package'`)** — a package is a recipe
(`product_package_components`: component product + selling unit + quantity) plus its own
WRAPPED stock. Design: `docs/superpowers/specs/2026-12-02-package-assembly-design.md`.
- **Two kinds of stock.** *Wrapped* = packages already assembled, stored in the package's own
  `products.stock` and backed by its `inventory_batches` (assembly writes both; keep them equal).
  *Derived* = whole packages the components could still supply. Sellable
  `stock = wrapped + derived` (wrapped floored at 0). A sale takes wrapped first, then
  counter-assembles the rest from components (`lib/pos/process-sale-leg.ts`).
- **Snapshot contract.** Every package sale line writes `sale_item_package_components` rows:
  `${itemId}-C0` is the OWN (wrapped) part — `component_product_id` = **the package's own id**,
  `quantity_base` = packages taken from wrapped stock, `cost_at_sale` = its LINE total (NULL when
  unknown, never 0) — and `-C1…` are the counter-assembled components. Rows are signed line
  totals; a return files negative rows under its own line. "Is a package line" is decided ONLY by
  the presence of snapshot rows, never by the product's current type.
- **Voids and returns restore from the snapshot only** (`restorePackageComponents`), never the
  current recipe. A return puts the wrapped part back FIRST (a returned basket is a finished
  basket), then components for the rest; voids walk sold lines before return lines.
- **`applyPackageData` is NOT idempotent** — it overwrites `stock` with wrapped + derived, so a
  second call adds derived stock twice. It must run exactly once per freshly built row, on BOTH
  product read paths (`products/actions.ts` `getProducts` and `MySqlProductRepository`).
- **A package's `products.cost` is NULL by design** — never write one (imports skip it). Its real
  cost comes from its batches (inventory valuation, `lib/inventory-value.ts`) and sale snapshots
  (`lib/cost-of-sale.ts`, which heals an unknown wrapped cost from the current recipe). Stock
  increases with no typed cost are batched at the component cost sum (`packageIncreaseUnitCost`).
- **Refusals that stay:** purchase orders, transfers, repackaging/break-pack, bad orders,
  exchanges and back-office sales refuse packages (`PACKAGE_STOCK_REFUSAL` /
  `PACKAGE_SALES_REFUSAL`). Adjustments and stock counts are allowed (whole numbers only).
  Low/out-of-stock lists exclude packages.

**Approvals workflow** — A multi-level queue pattern used for purchase orders, stock counts, stock transfers, bad orders, and bulk adjustments. Items are inserted with `status='pending'`, moved through approval levels, then finalized to update actual stock/accounts.

**POS (Point of Sale) — `/pos` route** — Fullscreen checkout UI. The Electron window is the primary deployment target. POS uses its own terminal/shift/cash-drawer management separate from the back-office UI. Checkout hits `POST /api/pos/checkout`.

**Cloud Sync** — Railway direct-MySQL sync. Not event-based: API routes call `cloudQuery()` in parallel after local write. Sync status tracked in `cloud_sync_log`. The `POST /api/cloud-sync/push` and `/pull` endpoints do full-table reconciliation.

**Printing** — ESC/POS via Windows Spooler. `lib/receipt-generator.ts` builds byte buffers using `@point-of-sale/receipt-printer-encoder`. Electron exposes `window.printerBridge` (from `main.js`/`preload.js`) to call the native Windows spooler DLL at `lib/sdk/`. Web builds fall back to `window.navigator.serial` (Web Serial API).

**Sta. Lucia Tenant System** — Z-reading sales are pushed to the mall's Sale Consolidator API from `lib/integrations/sta-lucia/`. Configured as a `provider = 'sta_lucia'` row in `external_apis`; reuses the external-API sync logs and retry queue, but `processSyncQueue` in `lib/scheduler.ts` gives `STA_LUCIA_SALES` its own query and `LIMIT` in the sweep (the legacy query excludes it), so a backlog of other sync rows can't starve its retries — only rows with `onErrorAction === 'retry'` are swept automatically (`'queue'` waits for a human via the Sync Logs tab, `'log_only'` never retries). The send fires detached after the Z-reading commits and can never fail it. Idempotency is enforced by an atomic claim row in `sta_lucia_submissions` (insert to claim, delete on failure, a claim left unfinished for 15 minutes is taken over) rather than just a log check — Philippine mall rent is commonly a percentage of reported sales, so a double submission double-reports revenue. **Delivery is nevertheless at-least-once, not exactly-once:** a crash after the send but before `succeeded = 1` is written, or a timeout on a request the mall actually processed, both leave a claim that the 15-minute stale takeover will re-send — closing those needs a MediaOne-side idempotency key we do not have, so the behaviour is documented (see the spec's Error handling section) rather than engineered around. `lib/integrations/sta-lucia/payload.ts` is a pure mapper and is where the credit/debit and discount-percentage decisions live. Local mocks at `/api/dev/mock-sta-lucia` make it testable without credentials. An hourly variant (`sale_type: true`, store-wide across all terminals, `lib/integrations/sta-lucia/send-hourly-sales.ts`) runs on a `:05`-past-the-hour cron and mirrors this same claim/retry/at-least-once pattern via its own `sta_lucia_hourly_submissions` table — **but is single-terminal-only**: `initScheduler()` runs once per process and this project runs one local server per physical terminal against a shared DB, so a multi-terminal store would run N racing hourly schedulers. Do not enable hourly submission on a multi-terminal store without adding a single-writer guard first (see `docs/superpowers/specs/2026-08-12-sta-lucia-hourly-sales-design.md`).

**BIR Compliance (Philippine Tax)** — Sales invoices use BIR-format SI numbers (sequential, never gapped). Z-readings and X-readings are locked reports required for tax filing. `lib/fiscal-utils.ts` handles VAT calculations. These are legally significant — do not change numbering logic without understanding the impact.

### License System (separate repo: `../verdix-license-server`)

A completely standalone HTTP server (no Next.js), in its own git repository. Manages Ed25519-signed, machine-bound license keys for the POS.

- **Private key** lives only on that server (`keys/` in that repo, gitignored)
- **Public key** embedded in the POS at `lib/licensing/public-key.ts`
- **Rotating the signing key takes THREE edits, not two.** `keys/` in the licence repo is gitignored, so a rotation there reaches no deployment on its own. The live server signs with the `LICENSE_PRIVATE_KEY` **environment variable** on its Railway service, which overrides the key file (see `src/keys.ts`). A rotation must update: (1) `keys/private-key.pem` locally, (2) `LICENSE_PRIVATE_KEY` on the `verdix-license-server` Railway service, and (3) `lib/licensing/public-key.ts` here. Commit `8467c30` did 1 and 3 but not 2, and production kept signing with the compromised old key for five weeks — every token it issued failed verification. The cloud POS surfaced it as a permanent activation screen; desktop installs masked it entirely, because their heartbeat only persists a token that verifies, so they quietly kept running on their existing `license.dat`.
- **To check which key a token carries**, verify it with this repo's own `verifyLicenseSignature` against `PUBLIC_KEY_PEM`. Do NOT use `/api/license/status` — its `machineId` field reports the machine's own fingerprint, never the token's, so a hosted token always looks "wrong" there. `POST /api/license/heartbeat` is the honest check.
- **Shared crypto is duplicated, not shared.** `lib/licensing/core.ts` here and `src/licensing/core.ts` in the license repo are intentional copies of the same Ed25519 contract. If you change the key format or algorithm in one, you MUST make the identical change in the other or previously issued licenses stop verifying.
- This repo keeps `lib/licensing/` + `lib/crypto/aes-gcm.ts` because the POS **verifies** licenses (`app/api/license/*`); only the signing server moved out.
- POS calls `POST /api/license/activate-online` → license server validates product key, checks seat count, signs and returns a machine-bound JWT-like token
- Offline flow: admin generates key from dashboard, gives to customer manually
- `lib/licensing/machine.ts` — Windows hardware fingerprint (registry MachineGuid + WMI serials) used as machine ID in license payloads
- **Hosted (cloud) installs resolve their licence differently from desktop.** Order is **DB row → `LICENSE_KEY` env → `license.dat`** (`lib/licensing/verify.ts`). The env var is only a bootstrap: the first heartbeat writes the server's token to the `license_state` table, and from then on the DB row wins. So fixing a hosted licence by editing `LICENSE_KEY` alone does not hold — the next heartbeat overwrites it. Clear the `license_state` row too.
- **Hosted deployments are on their own MySQL, not the tenant model.** The Railway POS (`Verdix` service, `Vendix_Pos` project) runs on `DB_NAME=verdix` at `mysql-fal.railway.internal`, while the licence server provisions per-customer `verdix_c_*` databases on a different instance. OBUTA has a provisioned tenant database it has never used. See `docs/cloud-tenancy.md` in the licence repo before moving anything between them.

### Electron Wrapper

`main.js` is the Electron main process. It spawns the Next.js server as a child process, opens the browser window pointed at `http://localhost:3000`, and exposes the printer bridge via `preload.js`. `printer-sdk.js` and `epson-sdk.js` are Windows-only native bridges using `koffi` FFI.

### E2E Tests

Playwright tests run on port 3100 against a separate `verdix_test` database. `tests/e2e/setup/global-setup.ts` creates and seeds this DB before any test runs. Tests are sequential (workers: 1) to avoid concurrent DB mutations. Run `npm run test:e2e:db` to reset the test DB without re-running tests.

---

## Important Constraints

- **Windows-only desktop features** — Printer bridge, hardware fingerprinting, Electron packaging. Web browser builds skip these gracefully.
- **MySQL only** — No abstraction layer. All queries are raw SQL.
- **No parallel E2E tests** — The test DB is shared across the test suite; always `workers: 1`.
- **`CLOUD_DB_*` is optional** — If unset, cloud sync is silently skipped. Never throw or crash when cloud is unreachable.
- **BIR SI numbers are legally significant** — The sequential numbering in `sales_invoice_number` must never have gaps or duplicates.
- **License server is a separate repo and process** — It lives at `../verdix-license-server`, has its own DB (`verdix_license`), its own auth, and runs independently of the Next.js app. Start it from that repo with `npm run server`.
