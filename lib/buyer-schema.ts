/** The columns migration 164 adds; shared with the runtime fallback. */
export const BUYER_COLUMNS = [
  { table: 'customers', name: 'tin', type: 'VARCHAR(50)' },
  { table: 'customers', name: 'business_style', type: 'VARCHAR(150)' },
  { table: 'sales_transactions', name: 'buyer_name', type: 'VARCHAR(150)' },
  { table: 'sales_transactions', name: 'buyer_address', type: 'VARCHAR(255)' },
  { table: 'sales_transactions', name: 'buyer_tin', type: 'VARCHAR(50)' },
  { table: 'sales_transactions', name: 'buyer_business_style', type: 'VARCHAR(150)' },
] as const;
