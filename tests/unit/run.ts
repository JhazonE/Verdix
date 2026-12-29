// Runs every unit test file. Each test self-executes its assertions on import
// and throws (non-zero exit) on failure.
import './sidebar-search.test';
import './app-name.test';
import './app-logo.test';
import './sku.test';
import './transaction-reference-save.test';
import './reference-format.test';
import './import-schemas.test';
import './import-coerce.test';
import './import-automap.test';
import './import-parse.test';
import './import-classify.test';
import './import-csvout.test';
import './import-vat-status.test';
import './aes-gcm.test';
import './profit-definition.test';
import './pdf-safe-text.test';
import './license-machine-match.test';
import './si-number.test';
import './drawer-kick.test';
import './receipt-si-number.test';
import './receipt-document-type.test';
import './product-transaction-si-only.test';
import './reprint-watermark.test';
import './z-reading-discount-summary.test';
import './z-reading-or-range.test';
import './z-reading-record-before-print.test';
import './cash-count-settings.test';
import './z-reading-period.test';
import './z-reading-return-vat.test';
import './z-reading-filed-vatable.test';
import './naac-stays-vatable.test';
import './sales-pages.test';
import './short-over-format.test';
import './return-credit-void-refund.test';
import './terminal-identity-resolve.test';
import './discount-line-targeting.test';
import './receipt-discount-amount.test';
import './discount-all-scope-amount.test';
import './discount-amount-all-applies.test';
import './discount-reopen-restores.test';
import './reprint-watermark-browser.test';
import './ejournal-writer.test';
import './ejournal-escpos-text.test';
import './ejournal-folder.test';
import './audit-changes.test';
import './audit-actor.test';
import './adjustment-slips.test';
import './data-dirs.test';
import './backup-dir.test';
import './product-type.test';
import './manual-screens.test';
import './manual-overlay.test';
import './manual-content.test';
import './manual-build.test';
import './manual-pdf.test';
import './stock-count-baseline.test';
import './sta-lucia-payload.test';
import './sta-lucia-hourly-payload.test';
import './sta-lucia-client-409.test';
import './fetch-report.test';
import './cost-of-sale.test';
import './price-update-math.test';
import './price-list-template.test';
import './price-list-import-match.test';
import './price-list-import-chunking.test';
import './price-list-import-apply.test';
import './low-stock-alerts.test';
import './seed-default-price-level.test';
import './price-level-calc.test';
import './price-level-calculation.test';
import './x-reading-or-range.test';
import './x-reading-void-source.test';
import './x-reading-cash-transfers.test';
import './z-reading-cash-transfers.test';
import './rate-limit.test';
import './user-rfid.test';
import './reading-cash-deposit-display.test';
import './x-reading-cash-transfer-details.test';
import './x-reading-returns-shift.test';
import './sales-by-date-excludes-voids.test';
import './backoffice-sales-in-reports.test';
import './report-cards-agree.test';
import './line-allocation.test';
import './refund-amount.test';
import './statutory-discount.test';
import './si-buyer.test';
import './large-invoice-options.test';
import './large-invoice-paper-size.test';
import './large-invoice-escp.test';
import './supplier-footer.test';
import './pos-sale-predicate.test';
import './gross-profit-report.test';
import './due-date.test';
import './invoice-settlement.test';
import './z-reading-returns-source.test';
import './x-reading-date-attribution.test';
import './product-search.test';
import './board-product-loading.test';
import './board-search-no-remount.test';
import './terminal-lock-check.test';
import './checkout-terminal-lock.test';
import './business-date-lock-lifecycle.test';
import './license-state-store.test';
import './license-resolution-order.test';
import './license-heartbeat-transitions.test';
import './license-seat-overage.test';
import './license-features.test';
import './product-markup-resolution.test';
import './markup-validation.test';
import './selling-units.test';
import './selling-unit-rows.test';
import './selling-unit-autopricing-clear.test';
import './warehouse-sibling-barcode.test';
import './pos-cart-units.test';
import './pos-cart-persistence.test';
import './cart-quantity-format.test';
import './idle-session.test';
import './decimal-quantity-read.test';
import './bulk-adjustment-decimal-quantity.test';
import './stock-quantity-format.test';
import './pricing.test';
import './price-check-resolution.test';
import './price-check-idle-timer.test';
import './pos-login-blocks-price-inquiry.test';
import './process-return-leg.test';
import './process-sale-leg.test';
import './checkout-cart-prefetch.test';
import './process-sale-leg-package.test';
import './package-void-return.test';
import './package-report-consumption.test';
import './package-cost-fallback.test';
import './package-inventory-value.test';
import './package-legacy-import.test';
import './package-adjustment-cost.test';
import './package-void-after-return.test';
import './package-import-cost.test';
import './exchange-balance.test';
import './exchange-slip-generator.test';
import './exchange-tender.test';
import './return-vat.test';
import './return-approver.test';
import './pos-charge-balance.test';
import './po-receive-expiration.test';
import './out-of-stock-report.test';
import './unit-quantity.test';
import './batch-expiration-edit.test';
import './batch-expiration-write.test';
import './warehouse-stocking.test';
import './default-warehouse.test';
import './warehouse-scope-options.test';
import './additional-warehouses-selection.test';
import './form-context-free-field-array.test';
import './cart-quantity-counts-selling-unit.test';
import './pos-quantity-first-entry.test';
import './sync-permanent-error.test';
import './pos-scan-single-quantity.test';
import './customer-balance-predicate.test';
import './payment-allocation.test';
import './payment-reference.test';
import './outstanding-invoices-summary.test';
import './credit-limit.test';
import './product-availability.test';
import './package-components.test';
import './package-components-db.test';
import './package-assembly-schema.test';
import './package-assembly.test';
import './package-product-actions.test';
import './package-refusals.test';
import './package-stock-status-lists.test';
import './soa-voided-invoices.test';
import './loyalty-points-redemption-lock.test';
import './void-invoice-refund.test';
// These existed but were never listed here, so a failure in any of them went
// unnoticed (pool-limit-floor had been failing). Added together:
import './license-file-durability.test';
import './overall-reading-print-matches-preview.test';
import './pos-paper-size.test';
import './pos-reprice-on-level-rows.test';
import './price-edit-dialog-save.test';
import './price-level-seed-from-unit-price.test';
import './pricing-picked-level.test';
import './pricing-selling-unit-rows.test';
import './reading-paper-width.test';
import './selling-unit-autoprice-adopt-saved.test';
import './warehouse-filter-accepts-name.test';
import './picked-level-survives-repricing.test';
import './pool-limit-floor.test';
import './customer-search.test';
// DB-backed: each inserts its own uniquely-keyed rows and removes them (or
// rolls back) in a finally block, so they leave the database as they found it.
import './concurrent-checkout-deadlock.test';
import './concurrent-product-edit.test';
import './concurrent-stock-race.test';
import './unit-of-measure-cascade.test';
import './customer-loyalty-list.test';
import './loyalty-earning.test';
// Creates and drops its own throwaway database rather than touching DB_NAME.
import './base-unit-backfill-price.test';
import './reorder-suggestion.test';
//
// Deliberately NOT imported: pool-acquire-timeout.test.ts and
// query-acquire-timeout.test.ts. Each holds EVERY connection in the shared pool
// to prove saturation errors out, which would starve the DB-backed tests above
// that run at the same time. Run them on their own, with a short
// DB_ACQUIRE_TIMEOUT_MS as their headers describe.

// Each test file above is a side-effecting async IIFE: it starts running during
// import but settles only after every import has completed. The DB-backed ones
// then leave lib/mysql's connection pool and its cron workers holding the event
// loop open, so the process never exits by itself.
//
// This single exit replaces the per-file process.exit(0) that bir-or-number,
// process-sale-leg and process-return-leg used to call. That exit fired as soon
// as the first of them settled, killing the runner before the files imported
// after it ever ran — so those tests were silently skipped by `npm run test:unit`
// while still passing when run individually.
//
// The DB-backed tests are the only ones that need waiting for, and each asserts
// inside a transaction it then rolls back, so a fixed grace period is enough:
// they are fast queries against a local DB, and a slow one only delays the exit,
// never corrupts a result. A failing test exits non-zero from its own catch
// block before this fires.
//
// If a DB-backed test is added that needs longer, raise this — or better, make
// the test files export their promises so this can await them properly.
const SETTLE_MS = 20_000;
const exitTimer = setTimeout(() => process.exit(0), SETTLE_MS);
// Don't let the timer itself be the reason the process stays alive.
exitTimer.unref?.();
