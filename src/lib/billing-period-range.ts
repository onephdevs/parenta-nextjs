/**
 * Pure billing-period date ranges (Manila anchor, shared cycle mode).
 * Safe for client components — no DB or server-only imports.
 */

import { cycleBounds, monthKeyForDate } from '@/lib/billing-cycle';

export interface BillingPeriodRange {
  startDate: string;
  endDate: string;
  periodLabel: string;
  monthKey: string;
  priorStart: string;
  priorEnd: string;
}

function monthKey(year: number, month1: number): string {
  return `${year}-${String(month1).padStart(2, '0')}`;
}

function rangeFromYearMonth(year: number, month1: number): BillingPeriodRange {
  const { start, end, priorStart, priorEnd } = cycleBounds(year, month1);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const startLabel = start.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const endLabel = end.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const cycleMonth = end.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return {
    startDate: iso(start),
    endDate: iso(end),
    periodLabel: `${cycleMonth} (${startLabel} – ${endLabel})`,
    monthKey: monthKey(year, month1),
    priorStart: iso(priorStart),
    priorEnd: iso(priorEnd),
  };
}

/** Period that contains `anchor` when interpreted in Asia/Manila. */
export function manilaMonthRange(anchor = new Date()): BillingPeriodRange {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(anchor);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const day = Number(parts.find((p) => p.type === 'day')?.value);
  const key = monthKeyForDate(
    `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  );
  if (key) return rangeFromYearMonth(Number(key.slice(0, 4)), Number(key.slice(5, 7)));
  return rangeFromYearMonth(year, month);
}

export function rangeFromMonthKey(key: string): BillingPeriodRange {
  const match = /^(\d{4})-(\d{2})$/.exec(key.trim());
  if (!match) return manilaMonthRange();
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return manilaMonthRange();
  return rangeFromYearMonth(year, month);
}