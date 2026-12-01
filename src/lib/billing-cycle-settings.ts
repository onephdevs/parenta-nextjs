import pool from '@/lib/db';
import {
  BILLING_CYCLE_KEY,
  type BillingCycleMode,
  getBillingCycleMode,
  parseBillingCycleMode,
  setActiveBillingCycleMode,
} from '@/lib/billing-cycle';

const TTL_MS = 10_000;
let loadedAt = 0;
let inflight: Promise<BillingCycleMode> | null = null;

/**
 * Reads the billing period setting into memory (at most every 10 seconds per server instance).
 * Call it at the start of anything that turns a month key into dates. A failed read keeps the
 * last known value rather than breaking the page.
 */
export async function loadBillingCycleMode(force = false): Promise<BillingCycleMode> {
  if (!force && Date.now() - loadedAt < TTL_MS) return getBillingCycleMode();
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await pool.query(`SELECT value FROM app_settings WHERE key = $1 LIMIT 1`, [
        BILLING_CYCLE_KEY,
      ]);
      setActiveBillingCycleMode(parseBillingCycleMode(res.rows[0]?.value));
      loadedAt = Date.now();
    } catch (error) {
      console.error('[billing-cycle] could not read the setting', error);
    } finally {
      inflight = null;
    }
    return getBillingCycleMode();
  })();
  return inflight;
}

export async function saveBillingCycleMode(mode: BillingCycleMode): Promise<BillingCycleMode> {
  await pool.query(
    `INSERT INTO app_settings (key, value, description)
     VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
    [BILLING_CYCLE_KEY, mode, 'Apartment billing period: cycle_16_15 (16th to 15th) or calendar (1st to last day)']
  );
  setActiveBillingCycleMode(mode);
  loadedAt = Date.now();
  return mode;
}
