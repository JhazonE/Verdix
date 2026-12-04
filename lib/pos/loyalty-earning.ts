/**
 * Who earns loyalty points on a sale, and how many.
 *
 * Only a customer whose loyalty card has a Point Setting assigned earns, at
 * that setting's rate. There is no store-wide fallback and no card is created
 * here. customer_loyalty.point_setting stores the setting's description.
 *
 * Returns null when nothing is to be awarded.
 */
export async function findPointsToAward(
  connection: { query: (sql: string, params?: any[]) => Promise<any> },
  customerId: string,
  eligibleAmount: number,
): Promise<{ loyaltyId: string; points: number } | null> {
  if (!(eligibleAmount > 0)) return null;

  const [rows]: any = await connection.query(
    `SELECT cl.id, s.amount, s.equivalent
       FROM customer_loyalty cl
       JOIN loyalty_points_settings s ON s.description = cl.point_setting
      WHERE cl.customer_id = ? AND cl.point_setting <> ''
      ORDER BY s.created_at DESC
      LIMIT 1`,
    [customerId],
  );
  if (!rows?.length) return null;

  const threshold = parseFloat(rows[0].amount) || 0;
  const equivalent = parseFloat(rows[0].equivalent) || 0;
  if (threshold <= 0 || equivalent <= 0) return null;

  const points = Math.floor(eligibleAmount / threshold) * equivalent;
  return points > 0 ? { loyaltyId: rows[0].id, points } : null;
}
