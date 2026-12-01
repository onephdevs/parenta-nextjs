/**
 * The billing period the office works in. Two choices, one setting for all properties:
 *   - `cycle_16_15`: the 16th to the 15th. Nov 16 to Dec 15 is the December period (today's setup).
 *   - `calendar`:    the whole calendar month. Dec 1 to Dec 31 is the December period.
 *
 * Either way a period is named by the month it ENDS in ("2026-12" is December). Everything that
 * turns a month key into dates, or a date into a month key, goes through here so one setting
 * moves every screen together.
 *
 * This file is pure. The setting lives in `app_settings` (see billing-cycle-settings.ts), which
 * fills the in-memory value below before a request needs it.
 */

export type BillingCycleMode = 'cycle_16_15' | 'calendar';

export const BILLING_CYCLE_KEY = 'apartment_billing_cycle';
export const DEFAULT_BILLING_CYCLE: BillingCycleMode = 'cycle_16_15';

export const BILLING_CYCLE_OPTIONS: Array<{ value: BillingCycleMode; label: string; example: string }> = [
  { value: 'cycle_16_15', label: 'Half-month (16th to 15th)', example: 'December = Nov 16 to Dec 15' },
  { value: 'calendar', label: 'Per month (calendar month)', example: 'December = Dec 1 to Dec 31' },
];

let activeMode: BillingCycleMode = DEFAULT_BILLING_CYCLE;

export function parseBillingCycleMode(raw: unknown): BillingCycleMode {
  return String(raw ?? '').trim().toLowerCase() === 'calendar' ? 'calendar' : 'cycle_16_15';
}

export function getBillingCycleMode(): BillingCycleMode {
  return activeMode;
}

export function setActiveBillingCycleMode(mode: BillingCycleMode): void {
  activeMode = mode;
}

export interface CycleBounds {
  start: Date;
  end: Date;
  priorStart: Date;
  priorEnd: Date;
}

/** First and last day of the period named by (year, month 1-12), plus the period before it. */
export function cycleBounds(
  year: number,
  month1: number,
  mode: BillingCycleMode = activeMode
): CycleBounds {
  if (mode === 'calendar') {
    return {
      start: new Date(Date.UTC(year, month1 - 1, 1)),
      end: new Date(Date.UTC(year, month1, 0)),
      priorStart: new Date(Date.UTC(year, month1 - 2, 1)),
      priorEnd: new Date(Date.UTC(year, month1 - 1, 0)),
    };
  }
  return {
    start: new Date(Date.UTC(year, month1 - 2, 16)),
    end: new Date(Date.UTC(year, month1 - 1, 15)),
    priorStart: new Date(Date.UTC(year, month1 - 3, 16)),
    priorEnd: new Date(Date.UTC(year, month1 - 2, 15)),
  };
}

/** "2026-12" for the period an ISO date (YYYY-MM-DD) falls in. */
export function monthKeyForDate(iso: string, mode: BillingCycleMode = activeMode): string | null {
  const day = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const dom = Number(day.slice(8, 10));
  const shift = mode === 'cycle_16_15' && dom >= 16 ? 1 : 0;
  const date = new Date(Date.UTC(year, month - 1 + shift, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}
