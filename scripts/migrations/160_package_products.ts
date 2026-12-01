import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * Package products (bundles).
 *
 * A package is a sellable product whose stock is its components' stock:
 * checkout deducts the components, never the package itself (its own
 * products.stock stays 0). Three schema changes:
 *
 *   1. products.type gains 'package'. It is a DB ENUM (migration 101), so the
 *      column must be altered; adding the value in lib/product-type.ts alone
 *      would make every INSERT of a package fail.
 *   2. product_package_components — the recipe: which products, in which of
 *      their selling units, and how many.
 *   3. sale_item_package_components — what a filed sale actually deducted,
 *      snapshotted (names, factor, cost) so later edits to a recipe or a
 *      product cannot change what a receipt meant, and so a void can put
 *      exactly that stock back.
 *
 * Column types and collation match the live columns they reference
 * (products.id / sale_items.id are VARCHAR(50), product_selling_units.id is
 * VARCHAR(100), all utf8mb4_0900_ai_ci). They are not the VARCHAR(255) the
 * design sketch used: a mismatched length is legal for a join but blocks a
 * foreign key.
 *
 * Foreign keys: only the two that carry a real lifecycle — the recipe dies
 * with its package, and a sale line's component snapshot dies with its sale
 * line. The component_* columns deliberately carry NO foreign key: a recipe or
 * snapshot row must never block deleting a product (the snapshot is
 * denormalised precisely so it survives that), and the app validates recipes
 * on save.
 *
 * Idempotent: every step checks INFORMATION_SCHEMA first.
 */

async function tableExists(name: string): Promise<boolean> {
  const rows: any = await query(
    `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [name],
  );
  return Boolean(rows[0]);
}

async function typeColumn(): Promise<string> {
  const rows: any = await query(
    `SELECT COLUMN_TYPE AS columnType FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'type'`,
  );
  return String(rows[0]?.columnType ?? '');
}

const migration: Migration = {
  name: '160_package_products',
  timestamp: '2026-12-01_10-00-00',

  async up(): Promise<void> {
    if (!(await typeColumn()).includes("'package'")) {
      await query(
        `ALTER TABLE products
         MODIFY COLUMN type ENUM('standard','service','package') NOT NULL DEFAULT 'standard'`,
      );
      console.log("✅ products.type: added 'package'");
    } else {
      console.log("⏭️  products.type already allows 'package'");
    }

    if (!(await tableExists('product_package_components'))) {
      await query(`
        CREATE TABLE product_package_components (
          id                        VARCHAR(64)  NOT NULL,
          package_product_id        VARCHAR(50)  NOT NULL,
          component_product_id      VARCHAR(50)  NOT NULL,
          component_selling_unit_id VARCHAR(100) NOT NULL,
          quantity                  DECIMAL(12,4) NOT NULL,
          sort_order                INT NOT NULL DEFAULT 0,
          PRIMARY KEY (id),
          UNIQUE KEY uq_pkg_component (package_product_id, component_selling_unit_id),
          KEY idx_component (component_product_id),
          CONSTRAINT fk_pkg_component_package FOREIGN KEY (package_product_id)
            REFERENCES products (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);
      console.log('✅ Created product_package_components');
    } else {
      console.log('⏭️  product_package_components already exists');
    }

    if (!(await tableExists('sale_item_package_components'))) {
      await query(`
        CREATE TABLE sale_item_package_components (
          id                     VARCHAR(64)  NOT NULL,
          sale_item_id           VARCHAR(50)  NOT NULL,
          component_product_id   VARCHAR(50)  NOT NULL,
          component_product_name VARCHAR(255) NOT NULL,
          selling_unit_id        VARCHAR(100) NULL,
          selling_unit_name      VARCHAR(255) NULL,
          selling_unit_factor    DECIMAL(12,4) NOT NULL,
          quantity_base          DECIMAL(12,4) NOT NULL,
          cost_at_sale           DECIMAL(12,4) NULL,
          batch_source           TEXT NULL,
          PRIMARY KEY (id),
          KEY idx_sale_item (sale_item_id),
          CONSTRAINT fk_sipc_sale_item FOREIGN KEY (sale_item_id)
            REFERENCES sale_items (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);
      console.log('✅ Created sale_item_package_components');
    } else {
      console.log('⏭️  sale_item_package_components already exists');
    }
  },

  async down(): Promise<void> {
    // Refuse BEFORE dropping anything: reverting the ENUM while a row holds
    // 'package' would make MySQL coerce it (or fail), and dropping the recipe
    // tables first would strand those products with no way to sell.
    if ((await typeColumn()).includes("'package'")) {
      const rows: any = await query(`SELECT COUNT(*) AS cnt FROM products WHERE type = 'package'`);
      const count = Number(rows[0]?.cnt ?? 0);
      if (count > 0) {
        throw new Error(
          `Cannot roll back 160_package_products: ${count} product(s) have type='package'. ` +
            `Delete or convert them first.`,
        );
      }
    }

    await query(`DROP TABLE IF EXISTS sale_item_package_components`);
    await query(`DROP TABLE IF EXISTS product_package_components`);
    console.log('✅ Dropped package component tables');

    if ((await typeColumn()).includes("'package'")) {
      await query(
        `ALTER TABLE products
         MODIFY COLUMN type ENUM('standard','service') NOT NULL DEFAULT 'standard'`,
      );
      console.log("✅ products.type: removed 'package'");
    }
  },
};

registerMigration(migration);
