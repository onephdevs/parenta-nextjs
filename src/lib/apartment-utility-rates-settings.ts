import pool from '@/lib/db';
import {
  parseUtilityRateBook,
  type UtilityKindRates,
  type UtilityRateBook,
} from '@/lib/apartment-utility-rates';

export const APARTMENT_UTILITY_RATES_KEY = 'apartment_utility_rates';

export async function loadUtilityRateBook(): Promise<UtilityRateBook> {
  const result = await pool.query(`SELECT value FROM app_settings WHERE key = $1 LIMIT 1`, [
    APARTMENT_UTILITY_RATES_KEY,
  ]);
  return parseUtilityRateBook(result.rows[0]?.value);
}

/** Save this billing period without dropping other periods or the shared fallback. */
export async function savePeriodUtilityRates(
  monthKey: string,
  updates: Record<string, UtilityKindRates>
): Promise<UtilityRateBook> {
  const current = await loadUtilityRateBook();
  const next: UtilityRateBook = {
    shared: current.shared,
    periods: {
      ...current.periods,
      [monthKey]: { ...(current.periods[monthKey] ?? {}), ...updates },
    },
  };
  await pool.query(
    `INSERT INTO app_settings (key, value, description)
     VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE
     SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
    [
      APARTMENT_UTILITY_RATES_KEY,
      JSON.stringify(next),
      'Default rent, water, electric, and move-in deposit amounts (pesos) for each apartment and billing period',
    ]
  );
  return next;
}

/** Building ids in `ids` that are not on the books. The route uses this instead of querying. */
export async function missingBuildingIds(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const found = await pool.query<{ id: string }>(
    `SELECT id::text FROM buildings WHERE id = ANY($1::uuid[])`,
    [ids]
  );
  const known = new Set(found.rows.map((row) => row.id));
  return ids.filter((id) => !known.has(id));
}
