/**
 * Points are earned ONLY by a customer who has a loyalty card with a Point
 * Setting assigned, at that setting's rate. Checkout used to apply whichever
 * row `loyalty_points_settings LIMIT 1` returned to every named customer and
 * create the card itself.
 *
 * Runs inside a transaction that is always rolled back.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { withTransaction } from '../../lib/mysql';
import { findPointsToAward } from '../../lib/pos/loyalty-earning';

const P = 'TEST-LOY-EARN-';
const ROLLBACK = new Error('rollback');

(async () => {
  await withTransaction(async (connection) => {
    const run = (sql: string, params: any[]) => connection.query(sql, params);
    await run(
      `INSERT INTO loyalty_points_settings (id, description, base, amount, equivalent)
       VALUES (?, ?, 'amount', 500, 1), (?, ?, 'amount', 100, 2)`,
      [`${P}S1`, `${P}Gold`, `${P}S2`, `${P}Silver`],
    );
    const customer = async (key: string, card?: { setting: string | null }) => {
      await run(`INSERT INTO customers (id, name) VALUES (?, ?)`, [`${P}${key}`, `${P}${key}`]);
      if (card) {
        await run(`INSERT INTO customer_loyalty (id, customer_id, point_setting) VALUES (?, ?, ?)`, [
          `${P}L-${key}`, `${P}${key}`, card.setting,
        ]);
      }
      return `${P}${key}`;
    };

    const noCard = await customer('NOCARD');
    const noSetting = await customer('NOSET', { setting: null });
    const blank = await customer('BLANK', { setting: '' });
    const unknown = await customer('UNKNOWN', { setting: `${P}Deleted` });
    const gold = await customer('GOLD', { setting: `${P}Gold` });
    const silver = await customer('SILVER', { setting: `${P}Silver` });

    assert.equal(await findPointsToAward(connection, noCard, 5000), null, 'no card earns nothing');
    assert.equal(await findPointsToAward(connection, noSetting, 5000), null, 'a card with no setting earns nothing');
    assert.equal(await findPointsToAward(connection, blank, 5000), null);
    assert.equal(await findPointsToAward(connection, unknown, 5000), null, 'a setting that no longer exists earns nothing');

    assert.deepEqual(await findPointsToAward(connection, gold, 1200), { loyaltyId: `${P}L-GOLD`, points: 2 });
    assert.deepEqual(
      await findPointsToAward(connection, silver, 1200),
      { loyaltyId: `${P}L-SILVER`, points: 24 },
      "each card earns at its OWN setting's rate",
    );
    assert.equal(await findPointsToAward(connection, gold, 499), null, 'below the threshold');
    assert.equal(await findPointsToAward(connection, gold, 0), null);

    throw ROLLBACK;
  }).catch((e) => {
    if (e !== ROLLBACK) throw e;
  });

  const route = fs.readFileSync(path.join(__dirname, '../..', 'app/api/pos/checkout/route.ts'), 'utf8');
  assert.ok(route.includes('findPointsToAward('), 'checkout awards through findPointsToAward');
  assert.ok(!/loyalty_points_settings LIMIT 1/.test(route), 'checkout no longer applies a general setting');

  console.log('✓ loyalty-earning: only a card with a Point Setting earns, at that rate');
})().catch((e) => {
  console.error('Test failed:', e);
  process.exit(1);
});
