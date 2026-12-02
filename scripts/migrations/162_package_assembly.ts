import { registerMigration, Migration } from './runner';
import { query } from '../../lib/mysql';

/**
 * Package assembly: the audit log for assembling packages from their
 * components and disassembling them back.
 *
 *   package_assembly_logs            one row per assemble / disassemble action
 *   package_assembly_log_components  what that action moved, per component
 *
 * Column types and collation match the live columns they reference
 * (products.id is VARCHAR(50), utf8mb4_0900_ai_ci), as migration 160 did: a
 * mismatched length is legal for a join but blocks a foreign key.
 *
 * quantity_base and cost on the component rows are LINE TOTALS for the whole
 * log (not per package), stored positive — the log's direction says which way
 * the stock moved. A cost that was unknown at the time is NULL, never 0.
 *
 * The only foreign key is component rows -> their log (ON DELETE CASCADE).
 * package_product_id and component_product_id deliberately carry none: a log
 * row must never block deleting a product, and component_name is denormalised
 * precisely so the history survives that.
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

const migration: Migration = {
  name: '162_package_assembly',
  timestamp: '2026-12-02_10-00-00',

  async up(): Promise<void> {
    if (!(await tableExists('package_assembly_logs'))) {
      await query(`
        CREATE TABLE package_assembly_logs (
          id                 VARCHAR(64)   NOT NULL,
          package_product_id VARCHAR(50)   NOT NULL,
          direction          ENUM('assemble','disassemble') NOT NULL,
          quantity           DECIMAL(12,4) NOT NULL,
          unit_cost          DECIMAL(14,4) NULL,
          batch_id           VARCHAR(64)   NULL,
          notes              TEXT          NULL,
          created_by         VARCHAR(64)   NULL,
          created_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_pkg_assembly_package (package_product_id, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);
      console.log('✅ Created package_assembly_logs');
    } else {
      console.log('⏭️  package_assembly_logs already exists');
    }

    if (!(await tableExists('package_assembly_log_components'))) {
      await query(`
        CREATE TABLE package_assembly_log_components (
          id                   VARCHAR(64)   NOT NULL,
          log_id               VARCHAR(64)   NOT NULL,
          component_product_id VARCHAR(50)   NOT NULL,
          component_name       VARCHAR(255)  NOT NULL,
          quantity_base        DECIMAL(12,4) NOT NULL,
          cost                 DECIMAL(14,4) NULL,
          PRIMARY KEY (id),
          KEY idx_pkg_assembly_log (log_id),
          CONSTRAINT fk_pkg_assembly_log_component FOREIGN KEY (log_id)
            REFERENCES package_assembly_logs (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
      `);
      console.log('✅ Created package_assembly_log_components');
    } else {
      console.log('⏭️  package_assembly_log_components already exists');
    }
  },

  async down(): Promise<void> {
    // Child first: it holds the foreign key.
    await query(`DROP TABLE IF EXISTS package_assembly_log_components`);
    await query(`DROP TABLE IF EXISTS package_assembly_logs`);
    console.log('✅ Dropped package assembly tables');
  },
};

registerMigration(migration);
