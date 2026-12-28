import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Test-DB helpers para sa per-test isolation.
 *
 * Gi-target ang `verdix_test` (hardcoded) — DILI ang dev `verdix`. Gamiton sa
 * beforeEach aron limpyo ang transactional state (shifts/sales) kada test, kay ang
 * POS mo-resume ug existing active shift nga makaguba sa test isolation.
 */
const TEST_DB = 'verdix_test';

async function getConn() {
  return mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306'),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: TEST_DB,
  });
}

// FK-safe nga order: anak una sa ginikanan.
const TRANSACTIONAL_TABLES = [
  'pos_transaction_items',
  'pos_transactions',
  'sale_items',
  'sales_transactions',
  'shifts',
];

/** I-clear ang tanan shift/sale state para pristine ang sunod nga test. */
export async function resetPosState(): Promise<void> {
  const conn = await getConn();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS=0');
    for (const table of TRANSACTIONAL_TABLES) {
      try {
        await conn.query(`DELETE FROM \`${table}\``);
      } catch (err: any) {
        // I-ignore ra ang "table doesn't exist" — defensive lang.
        if (err?.code !== 'ER_NO_SUCH_TABLE') throw err;
      }
    }
    await conn.query('SET FOREIGN_KEY_CHECKS=1');
  } finally {
    await conn.end();
  }
}

/** Modagan ug usa ka statement batok sa `verdix_test`. Para sa seed/assert sa specs. */
export async function testQuery(sql: string, params: any[] = []): Promise<any> {
  const conn = await getConn();
  try {
    const [rows] = await conn.query(sql, params);
    return rows;
  } finally {
    await conn.end();
  }
}

/** A supplier with 2 POs, 3 payments and 1 credit memo: 3,000 - 1,500 - 200 = 1,300 owed. */
export async function seedSupplierWithHistory(id: string, name: string, company: string): Promise<void> {
  const conn = await getConn();
  try {
    await conn.query('INSERT INTO suppliers (id, name, company) VALUES (?, ?, ?)', [id, name, company]);
    for (const [i, total, status] of [[1, 1000, 'Received'], [2, 2000, 'Received'], [3, 9999, 'Cancelled']]) {
      await conn.query(
        'INSERT INTO purchase_orders (id, supplier_id, supplier_name, date, total, status) VALUES (?, ?, ?, NOW(), ?, ?)',
        [`${id}-po${i}`, id, name, total, status],
      );
    }
    for (const i of [1, 2, 3]) {
      await conn.query(
        "INSERT INTO supplier_payments (id, supplier_id, amount, date, payment_method) VALUES (?, ?, 500, NOW(), 'Cash')",
        [`${id}-sp${i}`, id],
      );
    }
    await conn.query('INSERT INTO supplier_credit_memos (id, supplier_id, amount, date) VALUES (?, ?, 200, CURDATE())', [
      `${id}-cm`,
      id,
    ]);
  } finally {
    await conn.end();
  }
}
