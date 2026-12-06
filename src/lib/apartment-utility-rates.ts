/**
 * Default rent, utilities, and move-in deposits for each apartment.
 * Pure so the dialog, the API, and the tests share one set of numbers.
 */

export interface UtilityKindRates {
  water: number;
  electric: number;
  rent: number;
  securityDeposit: number;
  advanceDeposit: number;
  utilityDeposit: number;
}

/** Starting amounts, in pesos, until the office saves a change. */
export const UTILITY_RATE_DEFAULTS = {
  villasol: {
    water: 153,
    electric: 42,
    rent: 4800,
    securityDeposit: 9600,
    advanceDeposit: 4800,
    utilityDeposit: 1000,
  },
  balibago: {
    water: 194,
    electric: 42,
    rent: 4800,
    securityDeposit: 9600,
    advanceDeposit: 4800,
    utilityDeposit: 1000,
  },
} as const;

export type UtilityRateApartment = keyof typeof UTILITY_RATE_DEFAULTS;

export function apartmentRateKey(name: string): UtilityRateApartment | null {
  const upper = name.toUpperCase();
  if (upper.includes('VILLASOL')) return 'villasol';
  if (upper.includes('BALIBAGO')) return 'balibago';
  return null;
}

export function defaultUtilityRates(name: string): UtilityKindRates {
  const key = apartmentRateKey(name);
  if (!key) {
    return {
      water: 0,
      electric: 0,
      rent: 0,
      securityDeposit: 0,
      advanceDeposit: 0,
      utilityDeposit: 0,
    };
  }
  return { ...UTILITY_RATE_DEFAULTS[key] };
}

/** A peso amount the office can save. Blank and negative values are rejected. */
export function parseUtilityRate(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round(value * 100) / 100;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(/,/g, '');
    if (trimmed === '') return null;
    const amount = Number(trimmed);
    if (!Number.isFinite(amount) || amount < 0) return null;
    return Math.round(amount * 100) / 100;
  }
  return null;
}

function readRateRow(value: unknown): UtilityKindRates | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const water = parseUtilityRate(row.water);
  const electric = parseUtilityRate(row.electric);
  if (water == null || electric == null) return null;
  // Older saves may omit rent / deposits; 0 means “use the named default” when resolving.
  return {
    water,
    electric,
    rent: parseUtilityRate(row.rent) ?? 0,
    securityDeposit: parseUtilityRate(row.securityDeposit) ?? 0,
    advanceDeposit: parseUtilityRate(row.advanceDeposit) ?? 0,
    utilityDeposit: parseUtilityRate(row.utilityDeposit) ?? 0,
  };
}

export function parseStoredUtilityRates(raw: unknown): Record<string, UtilityKindRates> {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

  const stored: Record<string, UtilityKindRates> = {};
  for (const [buildingId, value] of Object.entries(parsed as Record<string, unknown>)) {
    const row = readRateRow(value);
    if (!row) continue;
    stored[buildingId] = row;
  }
  return stored;
}

export interface UtilityRateBuilding {
  id: string;
  shortName: string;
  name?: string;
}

function apartmentOrder(name: string): number {
  const upper = name.toUpperCase();
  if (upper.includes('BALIBAGO')) return 0;
  if (upper.includes('VILLASOL')) return 1;
  return 2;
}

export interface UtilityRateBook {
  /** Amounts saved for one billing period, keyed by month (`YYYY-MM`) then building id. */
  periods: Record<string, Record<string, UtilityKindRates>>;
  /** An older save that applied to every period, used when that period has no amount of its own. */
  shared: Record<string, UtilityKindRates>;
}

export function emptyUtilityRateBook(): UtilityRateBook {
  return { periods: {}, shared: {} };
}

const MONTH_KEY_RE = /^\d{4}-\d{2}$/;

export function parseUtilityRateBook(raw: unknown): UtilityRateBook {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return emptyUtilityRateBook();
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return emptyUtilityRateBook();
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyUtilityRateBook();

  const source = parsed as Record<string, unknown>;
  const periods: Record<string, Record<string, UtilityKindRates>> = {};
  const periodSource = source.periods;
  if (periodSource && typeof periodSource === 'object' && !Array.isArray(periodSource)) {
    for (const [monthKey, value] of Object.entries(periodSource as Record<string, unknown>)) {
      if (!MONTH_KEY_RE.test(monthKey)) continue;
      periods[monthKey] = parseStoredUtilityRates(value);
    }
  }

  const sharedSource: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === 'periods' || key === 'shared') continue;
    sharedSource[key] = value;
  }
  const shared = {
    ...parseStoredUtilityRates(sharedSource),
    ...parseStoredUtilityRates(source.shared),
  };
  return { periods, shared };
}

function resolveAmount(saved: number, named: number): number {
  return saved > 0 ? saved : named;
}

/**
 * Rates for the billing period on screen.
 * A saved period amount wins, then a shared amount, then the named default.
 * Balibago and Villasol never resolve configured amounts to 0.
 */
export function resolvePeriodRateMap(
  buildings: UtilityRateBuilding[],
  book: UtilityRateBook,
  monthKey: string
): Record<string, UtilityKindRates> {
  const period = book.periods[monthKey] ?? {};
  const merged: Record<string, UtilityKindRates> = { ...book.shared, ...period };
  const resolved: Record<string, UtilityKindRates> = {};
  for (const row of ratesForBuildings(buildings, merged)) {
    const named = defaultUtilityRates(`${row.shortName} ${row.name ?? ''}`);
    resolved[row.id] = {
      water: resolveAmount(row.water, named.water),
      electric: resolveAmount(row.electric, named.electric),
      rent: resolveAmount(row.rent, named.rent),
      securityDeposit: resolveAmount(row.securityDeposit, named.securityDeposit),
      advanceDeposit: resolveAmount(row.advanceDeposit, named.advanceDeposit),
      utilityDeposit: resolveAmount(row.utilityDeposit, named.utilityDeposit),
    };
  }
  return resolved;
}

/**
 * What the ledger shows for one amount.
 * A recorded amount wins. Vacant units stay blank. Everyone else uses the period default, not 0.
 */
export function displayUtilityAmount(
  recorded: number | null,
  periodDefault: number | null,
  vacant: boolean
): number | null {
  if (recorded != null && recorded !== 0) return recorded;
  if (vacant) return null;
  if (periodDefault != null && periodDefault !== 0) return periodDefault;
  return null;
}

function pickAmount(saved: number | undefined, fallback: number): number {
  return saved != null && saved > 0 ? saved : fallback;
}

/** One row per apartment: a saved amount wins, otherwise the named default. */
export function ratesForBuildings(
  buildings: UtilityRateBuilding[],
  stored: Record<string, UtilityKindRates>
): Array<UtilityRateBuilding & UtilityKindRates> {
  return buildings
    .slice()
    .sort(
      (left, right) =>
        apartmentOrder(left.shortName) - apartmentOrder(right.shortName) ||
        left.shortName.localeCompare(right.shortName)
    )
    .map((building) => {
      const saved = stored[building.id];
      const fallback = defaultUtilityRates(`${building.shortName} ${building.name ?? ''}`);
      return {
        ...building,
        water: pickAmount(saved?.water, fallback.water),
        electric: pickAmount(saved?.electric, fallback.electric),
        rent: pickAmount(saved?.rent, fallback.rent),
        securityDeposit: pickAmount(saved?.securityDeposit, fallback.securityDeposit),
        advanceDeposit: pickAmount(saved?.advanceDeposit, fallback.advanceDeposit),
        utilityDeposit: pickAmount(saved?.utilityDeposit, fallback.utilityDeposit),
      };
    });
}
