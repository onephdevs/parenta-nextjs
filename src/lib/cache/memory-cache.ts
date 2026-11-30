/**
 * Tiny in-process TTL cache for single-instance Hostinger/PM2 deploys.
 * Not shared across processes — use Redis only if multi-instance is introduced.
 *
 * On Vercel every request can land on a different instance, and invalidating the cache on the
 * instance that handled a write does nothing for the others. That served stale pages right
 * after a save (an expense or payment would vanish for up to a minute). There the cache is
 * switched off so every read comes from the database.
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const store = new Map<string, CacheEntry<unknown>>();

/** True when more than one instance can serve requests, so a local cache could be stale. */
const CACHE_DISABLED = Boolean(process.env.VERCEL) || process.env.DISABLE_MEMORY_CACHE === '1';

export function cacheGet<T>(key: string): T | undefined {
  if (CACHE_DISABLED) return undefined;
  const entry = store.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    store.delete(key);
    return undefined;
  }
  return entry.value as T;
}

export function cacheSet<T>(key: string, value: T, ttlMs: number): void {
  if (CACHE_DISABLED) return;
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function cacheDelete(key: string): void {
  store.delete(key);
}

export function cacheDeletePrefix(prefix: string): void {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

export const DASHBOARD_METRICS_KEY = 'dashboard:metrics';
export const DASHBOARD_STATS_KEY = 'dashboard:stats';
export const DASHBOARD_TTL_MS = 60_000;

export const PUBLIC_PORTFOLIO_KEY = 'public:portfolio';
/** Homepage portfolio aggregates — safe to cache a few minutes. */
export const PUBLIC_PORTFOLIO_TTL_MS = 5 * 60_000;

export const APARTMENT_RECORDS_META_KEY = 'apartment-records:meta';
/** Active building list + earliest ledger date rarely change. */
export const APARTMENT_RECORDS_META_TTL_MS = 60_000;

export function invalidateDashboardCache(): void {
  cacheDelete(DASHBOARD_METRICS_KEY);
  cacheDelete(DASHBOARD_STATS_KEY);
  cacheDeletePrefix('dashboard:');
}

export function invalidateApartmentRecordsMetaCache(): void {
  cacheDelete(APARTMENT_RECORDS_META_KEY);
}

export function invalidatePublicPortfolioCache(): void {
  cacheDelete(PUBLIC_PORTFOLIO_KEY);
}
