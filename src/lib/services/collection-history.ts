/**
 * Collection recorded in the system before a given date, by billing cycle.
 *
 * "Previous total collection" on the office sheet is a running figure typed in by hand. The system
 * has no figure from before its own first payment, so this counts what it does hold: every paid
 * payment, cycle by cycle (16th to 15th), with the same rules as the Apartment records page.
 * Each cycle in the result is a number the admin can open and check, which is what makes the
 * running total explainable. Anything earlier than `since` was never entered here, unless the admin
 * imported an opening balance for the building: that figure stands in for everything up to its
 * as-of date, and payments dated on or before that date are left out so nothing counts twice.
 */

import pool from '@/lib/db';
import { rangeFromMonthKey } from '@/lib/services/portfolio-ledger-service';

export interface CollectionCycle {
  monthKey: string;
  periodLabel: string;
  startDate: string;
  endDate: string;
  /** Cash and transfers. This is what the page calls Total collection. */
  cash: number;
  /** Cheques, listed apart from cash on the sheet (the hardware rental). */
  cheque: number;
}

/** An imported stand-in for everything a building collected before the system held payments. */
export interface CollectionOpening {
  buildingId: string;
  buildingName: string;
  amount: number;
  asOfDate: string;
  source: 'sheet' | 'manual';
  sourceLabel: string | null;
}

export interface CollectionBefore {
  /** Cycles with money in them, oldest first. */
  cycles: CollectionCycle[];
  /** Cash collected before the date, per building id. */
  cashByBuilding: Record<string, number>;
  previousCash: number;
  previousCheque: number;
  /** Opening balances counted in the figures above. */
  openings: CollectionOpening[];
  /** First cycle that holds a payment, or null when there is nothing earlier. */
  since: { monthKey: string; periodLabel: string } | null;
}

export interface CollectionRow {
  cyc: string;
  building_id: string | null;
  cash: unknown;
  cheque: unknown;
}

function money(value: unknown): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** Pure: fold the grouped rows into cycles and per-building totals. */
export function foldCollectionRows(
  rows: CollectionRow[],
  openings: CollectionOpening[] = []
): CollectionBefore {
  const byCycle = new Map<string, { cash: number; cheque: number }>();
  const cashByBuilding: Record<string, number> = {};
  let previousCash = 0;
  let previousCheque = 0;

  for (const opening of openings) {
    const amount = money(opening.amount);
    previousCash = money(previousCash + amount);
    cashByBuilding[opening.buildingId] = money((cashByBuilding[opening.buildingId] || 0) + amount);
  }

  for (const row of rows) {
    const cash = money(row.cash);
    const cheque = money(row.cheque);
    if (cash === 0 && cheque === 0) continue;
    const entry = byCycle.get(row.cyc) || { cash: 0, cheque: 0 };
    entry.cash = money(entry.cash + cash);
    entry.cheque = money(entry.cheque + cheque);
    byCycle.set(row.cyc, entry);
    previousCash = money(previousCash + cash);
    previousCheque = money(previousCheque + cheque);
    if (row.building_id) {
      cashByBuilding[row.building_id] = money((cashByBuilding[row.building_id] || 0) + cash);
    }
  }

  const cycles = [...byCycle.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([monthKey, totals]) => {
      const range = rangeFromMonthKey(monthKey);
      return {
        monthKey: range.monthKey,
        periodLabel: range.periodLabel,
        startDate: range.startDate,
        endDate: range.endDate,
        ...totals,
      };
    });

  return {
    cycles,
    cashByBuilding,
    previousCash,
    previousCheque,
    openings,
    since: cycles[0] ? { monthKey: cycles[0].monthKey, periodLabel: cycles[0].periodLabel } : null,
  };
}

/**
 * Paid collection dated before `beforeDate`, grouped by cycle and building. Same attribution as the
 * page: the payment's room, else the tenant's latest assignment; owner and admin spaces are left out.
 */
export async function getCollectionBefore(params: {
  beforeDate: string;
  buildingId?: string | null;
  /** Leave openings out, to see only what payments alone hold. Defaults to counting them. */
  includeOpenings?: boolean;
}): Promise<CollectionBefore> {
  const openings =
    params.includeOpenings === false
      ? []
      : await listOpeningsBefore({ beforeDate: params.beforeDate, buildingId: params.buildingId });

  const result = await pool.query<CollectionRow>(
    `
    SELECT
      x.cyc,
      x.building_id,
      COALESCE(SUM(x.amount) FILTER (WHERE NOT x.is_cheque), 0) AS cash,
      COALESCE(SUM(x.amount) FILTER (WHERE x.is_cheque), 0) AS cheque
    FROM (
      SELECT
        to_char(date_trunc('month', p.payment_date - interval '15 days') + interval '1 month', 'YYYY-MM') AS cyc,
        COALESCE(rm.building_id, tra.building_id) AS building_id,
        p.amount,
        LOWER(COALESCE(p.payment_method, 'cash')) IN ('cheque', 'check') AS is_cheque
      FROM payments p
      LEFT JOIN rooms rm ON rm.id = p.room_id
      LEFT JOIN LATERAL (
        SELECT ptra.room_id, pr.building_id
        FROM tenant_room_assignments ptra
        JOIN rooms pr ON pr.id = ptra.room_id
        WHERE ptra.tenant_id = p.tenant_id
        ORDER BY CASE WHEN ptra.assignment_status = 'active' THEN 0 ELSE 1 END, ptra.start_date DESC
        LIMIT 1
      ) tra ON p.room_id IS NULL
      LEFT JOIN LATERAL (
        SELECT pr.is_revenue_unit
        FROM tenant_room_assignments ptra
        JOIN rooms pr ON pr.id = ptra.room_id
        WHERE ptra.tenant_id = p.tenant_id
          AND ptra.assignment_status = 'active'
        ORDER BY ptra.start_date DESC
        LIMIT 1
      ) active_rm ON p.room_id IS NULL
      LEFT JOIN unnest($3::uuid[], $4::date[]) AS ob(building_id, as_of_date)
        ON ob.building_id = COALESCE(rm.building_id, tra.building_id)
      WHERE p.payment_date < $1::date
        AND p.payment_status IN ('completed', 'paid', 'confirmed')
        AND COALESCE(rm.is_revenue_unit, active_rm.is_revenue_unit, true) IS NOT FALSE
        AND ($2::uuid IS NULL OR COALESCE(rm.building_id, tra.building_id) = $2)
        AND (ob.building_id IS NULL OR p.payment_date > ob.as_of_date)
    ) x
    GROUP BY x.cyc, x.building_id
    `,
    [
      params.beforeDate,
      params.buildingId || null,
      openings.map((opening) => opening.buildingId),
      openings.map((opening) => opening.asOfDate),
    ]
  );
  return foldCollectionRows(result.rows, openings);
}

/**
 * Opening balances that stand before `beforeDate`. An opening dated on or after it belongs to a
 * later cycle, so a page looking at an earlier cycle ignores it. Before the table exists the
 * answer is none, so an environment without the migration keeps working.
 */
export async function listOpeningsBefore(params: {
  beforeDate: string;
  buildingId?: string | null;
}): Promise<CollectionOpening[]> {
  try {
    const result = await pool.query(
      `
      SELECT ob.building_id, b.name AS building_name, ob.amount, ob.as_of_date, ob.source, ob.source_label
      FROM collection_opening_balances ob
      JOIN buildings b ON b.id = ob.building_id
      WHERE ob.as_of_date < $1::date
        AND ($2::uuid IS NULL OR ob.building_id = $2)
      ORDER BY b.name
      `,
      [params.beforeDate, params.buildingId || null]
    );
    return result.rows.map((row) => ({
      buildingId: String(row.building_id),
      buildingName: String(row.building_name),
      amount: money(row.amount),
      asOfDate: isoDay(row.as_of_date),
      source: row.source === 'sheet' ? 'sheet' : 'manual',
      sourceLabel: row.source_label ? String(row.source_label) : null,
    }));
  } catch (error) {
    if ((error as { code?: string })?.code === '42P01') return [];
    throw error;
  }
}

/** A DATE column parsed by pg is local midnight, so read local parts to keep the same day. */
function isoDay(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const date = value instanceof Date ? value : new Date(String(value));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
