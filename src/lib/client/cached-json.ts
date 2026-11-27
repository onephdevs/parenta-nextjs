interface CacheEntry {
  at: number;
  data: unknown;
}

const memory = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

const DEFAULT_TTL_MS = 45_000;

/**
 * Share one in-flight GET across components and reuse the JSON for a short time
 * when the office moves between pages.
 */
/** Drop cached responses after a write so the next page does not show stale numbers. */
export function clearCachedJson(prefix = ''): void {
  for (const key of [...memory.keys()]) {
    if (key.startsWith(prefix)) memory.delete(key);
  }
}

export async function cachedJson<T>(url: string, ttlMs = DEFAULT_TTL_MS): Promise<T> {
  const hit = memory.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data as T;

  const pending = inflight.get(url);
  if (pending) return pending as Promise<T>;

  const task = fetch(url, { credentials: 'include' })
    .then(async (res) => {
      const json = (await res.json()) as T & { error?: string; success?: boolean };
      if (!res.ok || json.success === false) {
        throw new Error(json.error || 'Request failed');
      }
      memory.set(url, { at: Date.now(), data: json });
      return json;
    })
    .finally(() => {
      inflight.delete(url);
    });

  inflight.set(url, task);
  return task as Promise<T>;
}
