/**
 * Per-unit money figures shared by the CSV/PDF export and the Status report.
 * Pure functions only: no database, no browser APIs.
 *
 * The rules mirror what the Apartment records page shows for a unit, so an exported file and the
 * on-screen row never disagree.
 */

import type { ApartmentUnitBlock } from '@/lib/apartment-records-types';

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Ledger dates reach the page as `05-Nov-26`. Returns ISO `YYYY-MM-DD`, or null when the text is
 * not a date. ISO input passes through.
 */
export function ledgerDayToIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const match = text.match(/^(\d{1,2})-([A-Za-z]{3,4})-(\d{2})$/);
  if (!match) return null;
  const token = match[2].toLowerCase();
  const month = token === 'sept' ? 8 : MONTHS.indexOf(token.slice(0, 3));
  if (month < 0) return null;
  const year = 2000 + Number(match[3]);
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(Number(match[1])).padStart(2, '0')}`;
}

/** Whole days from `fromIso` to `toIso` (positive when `toIso` is later). */
export function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.round((to - from) / 86_400_000);
}

export function todayInManilaIso(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Rent charged to an occupied unit this cycle. Vacant rates are not a charge. */
export function unitRentCharge(unit: ApartmentUnitBlock): number {
  if (!unit.tenantId || unit.payStatus === 'vacant') return 0;
  if (unit.monthlyRate > 0) return unit.monthlyRate;
  return unit.lines.find((line) => line.kind === 'rent' && line.amountPaid)?.amountPaid ?? 0;
}

/** Rent received for the unit this cycle (cash, or deposit applied). */
export function unitRentPaid(unit: ApartmentUnitBlock): number {
  return unit.lines.find((line) => line.kind === 'rent')?.amountPaid ?? 0;
}

/** Date the rent was paid, when any line carries one. */
export function unitPaidDate(unit: ApartmentUnitBlock): string | null {
  const rent = unit.lines.find((line) => line.kind === 'rent' && line.datePaid);
  return rent?.datePaid ?? unit.lines.find((line) => line.datePaid)?.datePaid ?? null;
}

export type UtilityKind = 'electric' | 'water';

/** Electric or water billed for the unit this cycle. */
export function unitUtilityBilled(unit: ApartmentUnitBlock, kind: UtilityKind): number | null {
  const own = unit.lines.find((line) => line.kind === kind);
  const ownValue = own ? (kind === 'electric' ? own.electric : own.water) : null;
  if (ownValue != null) return ownValue;
  for (const line of unit.lines) {
    const value = kind === 'electric' ? line.electric : line.water;
    if (value != null) return value;
  }
  return null;
}

export function unitUtilityUnpaid(unit: ApartmentUnitBlock, kind: UtilityKind): boolean {
  return Boolean(unit.lines.find((line) => line.kind === kind)?.unpaid);
}

/**
 * What an occupied unit still owes: unpaid or part-paid rent, plus unpaid electric and water.
 * A part-paid bill owes only its balance. Vacant meter amounts are not tenant debt.
 */
export function unitAmountOwed(unit: ApartmentUnitBlock): number {
  if (!unit.tenantId || unit.payStatus === 'vacant') return 0;
  let owed = 0;
  if (unit.payStatus === 'unpaid' || unit.payStatus === 'partial') {
    owed += Math.max(0, unitRentCharge(unit) - unitRentPaid(unit));
  }
  for (const kind of ['electric', 'water'] as const) {
    if (!unitUtilityUnpaid(unit, kind)) continue;
    const line = unit.lines.find((row) => row.kind === kind);
    owed += line?.balance ?? unitUtilityBilled(unit, kind) ?? 0;
  }
  return round2(owed);
}
