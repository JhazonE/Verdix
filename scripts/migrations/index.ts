// Load all migrations
import './001_initial_schema';
import './002_drop_conversion_factor_from_units_of_measure';
import './003_create_conversion_factors_table';
import './004_alter_conversion_factors_id_length';
import './005_remove_is_serialized_from_products';
import './006_create_suppliers_table';
import './007_alter_suppliers_table_add_fields';
import './008_create_stock_adjustments_table';
import './009_add_account_foreign_keys_to_products';
import './010_create_stock_movements_table';
import './011_create_sales_transactions_tables';
import './012_create_pos_tables';
import './013_create_sales_orders_table';
import './014_alter_customers_table_add_fields';
import './015_alter_sales_orders_add_new_fields';
import './016_alter_customers_table_add_sales_fields';
import './017_create_loyalty_points_settings_table';
import './018_create_customer_loyalty_table';
import './019_create_point_history_table';
import './020_create_customer_payments_table';
import './021_create_sales_invoices_table';
import './022_create_warehouses_table';
import './023_add_warehouse_foreign_key_to_products';
import './024_alter_sales_invoices_add_sales_person';
import './025_add_sales_person_foreign_keys';
import './026_update_warehouse_foreign_key_constraint';
import './027_create_purchase_orders_table';
import './028_drop_account_foreign_keys_from_products';
import './029_create_user_permissions_table';
import './030_create_users_table';
import './031_alter_users_table_remove_email';
import './032_add_password_to_users_table';
import './033_alter_loyalty_base_column';
import './034_create_payment_details_tables';
import './035_create_pos_settings_table';
import './036_create_supplier_product_mapping';
import './037_alter_pos_settings_add_contact_fields';
import './038_create_supplier_payments_table';
import './039_alter_suppliers_add_details';
import './040_add_unique_constraint_conversion_factors';
import './040_alter_products_add_vat_and_availability';
import './042_alter_purchase_order_items_new_fields';
import './043_alter_purchase_orders_add_tracking_fields';
import './044_alter_purchase_orders_add_reference_number';
import './045_add_tax_rates';
import './046_add_markup_percentage_to_categories_brands';
import './047_alter_sales_transactions_add_voided_status';
import './048_alter_pos_settings_add_return_auth';
import './049_alter_pos_settings_add_recent_sales_auth';
import './050_create_bad_orders_table';
import './051_create_cash_transfers_table';
import './052_add_expiration_date_fields';
import './053_alter_payment_methods_add_require_reference';
import './054_add_payment_reference_to_sales_tables';
import './055_add_partially_paid_status';
import './056_update_product_sku_index';
import './057_create_stock_counts_tables';
import './058_create_shelf_locations_table';
import './059_add_locations_to_stock_counts';
import './060_alter_loyalty_points_precision';
import './061_add_bir_compliance_columns';
import './062_add_counters_to_z_readings';
import './063_add_is_training_to_pos_transactions';
import './064_add_is_training_to_all_sales_tables';
import './065_create_departments_table';
import './066_create_product_shelves_table';
import './067_add_quantity_to_product_shelves';
import './068_update_stock_movements_reference_type';
import './070_create_user_types_tables';
import './071_create_repackaging_logs_table';
import './072_add_repackaging_approval_setting';
import './073_alter_stock_adjustments_add_metadata_fields';
import './074_create_inventory_transfers_table';
import './075_add_warehouse_id_to_stock_movements';
import './076_add_warehouse_to_purchase_orders';
import './077_add_subtotal_to_purchase_order_items';
import './078_alter_stock_precision';
import './079_create_payment_allocations_table';
import './080_backfill_payment_allocations';
import './081_normalize_payment_invoice_notes';
import './082_alter_pos_settings_add_vat_registration';
import './083_add_si_number_to_tables';
import './084_add_si_number_to_transaction_references';
import './085_backfill_si_numbers';
import './086_redesign_sales_order_flow';
import './087_add_due_date_to_purchase_orders';
import './088_create_supplier_credit_memos_table';
import './089_seed_default_units_of_measure';
import './090_create_sync_tombstones_table';
import './091_add_si_prefix_to_transaction_references';
import './092_create_stock_movement_applied_table';
import './093_backfill_stock_movement_applied';
import './094_create_sync_conflicts_table';
import './095_dedupe_external_api_logs';
import './096_create_membership_payments';
import './097_add_product_approval_setting';
import './098_fix_si_number_initial_value';
import './099_add_mc_number';
import './100_add_expiration_tracking';
import './101_add_product_type';
import './102_unique_sales_order_reference';
import './103_stock_count_movement_aware_variance';
import './104_stock_count_subsecond_precision';
import './105_sta_lucia_integration';
import './106_sta_lucia_submission_claims';
import './107_add_price_update_approval_setting';
import './108_add_price_level_adjustment_type';
import './109_add_bir_or_number';
import './110_add_business_date_lock';
import './111_sta_lucia_hourly_submission_claims';
import './112_add_z_reading_confirmation_setting';
import './113_add_z_reading_lockout_toggle';
import './114_add_z_reading_cashier_breakdown';
import './115_create_license_state';
import './116_normalize_product_unit_labels';
import './117_add_product_markup_percentage';
import './118_create_product_selling_units';
import './119_backfill_base_selling_units';
import './120_add_selling_unit_to_line_items';
import './121_create_selling_unit_price_levels';
import './122_link_subcategories_to_categories';
import './123_add_cost_at_sale_to_invoice_items';
import './124_add_vat_to_sales_invoices';
import './125_add_vat_to_sales_orders';
import './126_backfill_base_unit_barcode_from_sku';
import './127_add_exchange_group_id_to_pos_transactions';
import './128_drop_price_level_min_quantity';
import './129_add_voided_status_to_sales_invoices';
import './130_merge_user_permissions_into_type';
import './131_add_selling_unit_to_purchase_order_items';
import './132_backfill_purchase_order_items_selling_unit';
import './133_add_selling_units_to_repackaging_logs';
import './134_restore_price_level_min_quantity';
import './135_alter_sale_item_quantity_precision';
import './136_add_enable_browser_pos';
import './137_default_browser_pos_disabled';
import './138_add_x_z_reading_auth';
import './139_add_discount_auth';
import './140_add_price_inquiry_user_type';
import './141_add_batch_id_to_stock_adjustments';
import './142_add_pos_price_level_picker';
import './143_add_price_level_to_sale_items';
import './144_add_unit_cost_to_stock_adjustments';
import './145_create_live_events';
import './146_default_hidden_pages';
import './147_null_unknown_cost_at_sale';
import './148_add_tax_type_to_pos_transaction_items';
import './149_null_cost_at_sale_from_uncosted_batches';
import './150_typed_selling_unit_cost_at_sale';
import './151_remove_orphan_price_level_rows';
import './152_add_void_audit_to_sales_invoices';
import './153_add_void_source_to_sales_transactions';
import './154_add_return_approver_to_pos_transactions';
import './155_backfill_return_and_exchange_vat';
import './156_index_sales_invoices_source_reference';
import './157_add_shipping_to_sales_invoices';
import './158_backfill_order_invoice_vat';
import './159_add_line_total_to_sale_items';
import './160_package_products';
import './161_package_component_index';
import './162_package_assembly';
import './163_add_vat_exemption_to_pos_items';
import './164_add_invoice_buyer_details';
import './165_add_supplier_accreditation_footer';
import './166_add_ejournal_and_audit_columns';
import './167_add_enable_idle_logout';
import './168_invoice_shipping_as_line_item';
import './169_add_large_invoice_paper_size';
import './170_add_large_invoice_margins';
import './171_index_recent_sales';
import './172_add_supplier_payment_number';
import './173_add_cost_at_sale_to_order_items';
import './174_add_cash_count_reading_toggles';
import './175_add_rfid_code_to_users';

// Import runner functions
import { migrateUp, migrateDown } from './runner';

// Export the runner functions for CLI usage
export { migrateUp, migrateDown } from './runner';

// CLI runner
async function main() {
  const command = process.argv[2];

  if (command === 'up' || command === undefined) {
    await migrateUp();
  } else if (command === 'down') {
    await migrateDown();
  } else {
    console.log('Usage: tsx scripts/migrations/index.ts [up|down]');
    process.exit(1);
  }
}

if (require.main === module) {
  // lib/mysql starts the backup and sync schedulers, which keep the process
  // alive. Railway waits for this command to exit before it deploys.
  main().then(() => process.exit(0)).catch(error => {
    console.error(error);
    process.exit(1);
  });
}
