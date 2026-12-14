/**
 * Building-level apartment records — Excel-style unit ledger, expenses, and summary
 * for the 16th–15th billing cycle.
 */

import pool from '@/lib/db';
import { loadBillingCycleMode } from '@/lib/billing-cycle-settings';
import { resolveRentDueDay } from '@/lib/billing/billing-cycle';
import { dueDateForBillingMonth } from '@/lib/billing/invoice-due';
import {
  APARTMENT_RECORDS_META_KEY,
  APARTMENT_RECORDS_META_TTL_MS,
  cacheGet,
  cacheSet,
  invalidateDashboardCache,
} from '@/lib/cache/memory-cache';
import { formatReportCategoryLabel } from '@/lib/constants/bills-expenses';
import {
  buildingHasUtilityBill,
  expenseGroupFor,
  unitUtilityRollupDescription,
} from '@/lib/apartment-expense-rules';
import { runInBackground } from '@/lib/server/background';
import {
  expenseLiveSql,
  isCashAllowanceCategory,
  utilityBillLiveSql,
} from '@/lib/services/period-money-rules';
import {
  manilaMonthRange,
  rangeFromMonthKey,
} from '@/lib/services/portfolio-ledger-service';
import { initialInvoiceStatusForIssueDate } from '@/lib/services/invoice-issue-timing';
import { listApartmentPeriodNotes } from '@/lib/services/apartment-period-notes';
import { getCollectionBefore } from '@/lib/services/collection-history';
import type {
  ApartmentBuilding,
  ApartmentBuildingSheet,
  ApartmentExpenseItem,
  ApartmentLedgerLine,
  ApartmentNextPeriod,
  ApartmentPayStatus,
  ApartmentRecordsData,
  ApartmentUnitBlock,
} from '@/lib/apartment-records-types';
import { occupantGapsForUnit, summarizeOccupantGaps } from '@/lib/apartment-occupant-gaps';

const EXPENSE_LIVE = expenseLiveSql('e');
const UTILITY_BILL_LIVE = utilityBillLiveSql('ub');

interface ApartmentRecordsMeta {
  buildings: ApartmentBuilding[];
  earliest: string | null;
}

async function getApartmentRecordsMeta(): Promise<ApartmentRecordsMeta> {
  const cached = cacheGet<ApartmentRecordsMeta>(APARTMENT_RECORDS_META_KEY);
  if (cached) return cached;

  const res = await pool.query<{
    id: string | null;
    name: string | null;
    min_date: unknown;
  }>(
    `
    WITH active_buildings AS (
      SELECT DISTINCT b.id, b.name
      FROM buildings b
      JOIN rooms r ON r.building_id = b.id AND COALESCE(r.is_active, true)
      WHERE COALESCE(b.is_active, true)
    ),
    earliest_dates AS (
      SELECT LEAST(
        (SELECT MIN(payment_date) FROM payments),
        (SELECT MIN(expense_date) FROM expenses)
      )::date AS min_date
    )
    SELECT ab.id, ab.name, ed.min_date
    FROM earliest_dates ed
    LEFT JOIN active_buildings ab ON true
    ORDER BY ab.name
    `
  );

  const earliest = isoDate(res.rows[0]?.min_date);
  const buildings: ApartmentBuilding[] = res.rows
    .filter((row) => row.id && row.name)
    .map((row) => {
      const name = String(row.name).trim();
      return {
        id: String(row.id),
        name,
        shortName: shortBuildingName(name),
      };
    });

  const meta: ApartmentRecordsMeta = { buildings, earliest };
  cacheSet(APARTMENT_RECORDS_META_KEY, meta, APARTMENT_RECORDS_META_TTL_MS);
  return meta;
}

function num(v: unknown): number {
  return Math.round((Number(v) || 0) * 100) / 100;
}

function isoDate(value: unknown): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function excelDay(value: unknown): string | null {
  const iso = isoDate(value);
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  const day = d.toLocaleDateString('en-GB', { day: '2-digit', timeZone: 'UTC' });
  const month = d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  const year = d.toLocaleDateString('en-GB', { year: '2-digit', timeZone: 'UTC' });
  return `${day}-${month}-${year}`;
}

/**
 * Map a lease due day (1–31) into the 16th–15th apartment-records cycle.
 * Day 16–31 falls in the start month; day 1–15 falls in the end month.
 */
function dueDateInBillingCycle(dueDay: number, startDate: string, endDate: string): string | null {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const day = Math.min(31, Math.max(1, Math.round(dueDay)));
  const target = day >= 16 ? start : end;
  const year = target.getUTCFullYear();
  const month = target.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
  if (iso < startDate || iso > endDate) return null;
  return iso;
}

function periodShortLabel(startDate: string, endDate: string): string {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const startText = start.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const endText = end.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return `${startText} to ${endText}`;
}

function shortBuildingName(name: string): string {
  const upper = name.trim().toUpperCase();
  if (upper.includes('BALIBAGO')) return 'Balibago';
  if (upper.includes('VILLASOL')) return 'Villasol';
  return name.replace(/^APRT?MENT-?\d+\s*/i, '').trim() || name;
}

function unitLabel(roomNumber: string): string {
  const n = String(roomNumber || '').trim();
  if (!n) return 'Unit';
  if (/^unit\b/i.test(n)) return n;
  return n;
}

function isPaidStatus(status: unknown): boolean {
  const s = String(status || '').toLowerCase();
  return s === 'paid' || s === 'completed' || s === 'confirmed';
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function notesOf(value: unknown): string {
  return String(value || '').toLowerCase();
}

export function shiftMonthKey(key: string, delta: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(key.trim());
  if (!match) return key;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function laterMonthKey(...keys: string[]): string {
  return keys.reduce((latest, key) => (key > latest ? key : latest));
}

function manilaTodayIso(anchor = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(anchor);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

function defaultExpenseDateForPeriod(startDate: string, endDate: string): string {
  const today = manilaTodayIso();
  if (today >= startDate && today <= endDate) return today;
  if (today < startDate) return startDate;
  return endDate;
}

function toNextPeriod(monthKey: string): ApartmentNextPeriod {
  const range = rangeFromMonthKey(monthKey);
  return {
    monthKey: range.monthKey,
    periodLabel: range.periodLabel,
    periodShortLabel: periodShortLabel(range.startDate, range.endDate),
    startDate: range.startDate,
    endDate: range.endDate,
  };
}

export function maxOpenApartmentMonthKey(currentMonthKey = manilaMonthRange().monthKey): string {
  return shiftMonthKey(currentMonthKey, 1);
}

function monthOptions(fromIso: string | null, toKey: string) {
  const end = rangeFromMonthKey(toKey);
  const [endY, endM] = [Number(end.monthKey.slice(0, 4)), Number(end.monthKey.slice(5, 7))];
  let startY = endY;
  let startM = endM;
  if (fromIso) {
    const d = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) {
      startY = d.getUTCFullYear();
      startM = d.getUTCMonth() + 1;
    }
  }
  const options: { value: string; label: string }[] = [];
  let y = endY;
  let m = endM;
  let guard = 0;
  while (guard < 36 && (y > startY || (y === startY && m >= startM))) {
    const range = rangeFromMonthKey(`${y}-${String(m).padStart(2, '0')}`);
    options.push({ value: range.monthKey, label: range.periodLabel });
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
    guard += 1;
  }
  return options;
}

interface RoomRow {
  room_id: string;
  room_number: string;
  room_status: string;
  monthly_rate: unknown;
  building_id: string;
  building_name: string;
  start_date: unknown;
  end_date: unknown;
  assignment_status: string | null;
  billing_cycle_start_day: unknown;
  tenant_id: string | null;
  tenant_name: string | null;
  tenant_phone: string | null;
  tenant_email: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  emergency_contact_relationship?: string | null;
  due_date: unknown;
  /** Latest lease end on or before the period end. Drives "vacant since" on the status report. */
  last_lease_end?: unknown;
}

interface PaymentRow {
  room_id: string | null;
  building_id: string | null;
  is_revenue_unit: boolean;
  tenant_id: string | null;
  payment_type: string;
  amount: unknown;
  payment_date: unknown;
  due_date: unknown;
  payment_status: string;
  notes: string | null;
  payment_method: string | null;
}

interface UtilityRow {
  id: string;
  room_id: string | null;
  building_id: string | null;
  building_name: string | null;
  utility_type: string;
  amount: unknown;
  bill_status: string;
  billing_period_start: unknown;
  due_date: unknown;
}

function pushLine(lines: ApartmentLedgerLine[], line: ApartmentLedgerLine) {
  lines.push(line);
}

function classifyUtilityPayment(row: PaymentRow, electricAmount: number | null, waterAmount: number | null) {
  const notes = notesOf(row.notes);
  if (/electric/.test(notes)) return 'electric' as const;
  if (/water/.test(notes)) return 'water' as const;
  const amount = num(row.amount);
  if (electricAmount != null && Math.abs(amount - electricAmount) < 0.01) return 'electric' as const;
  if (waterAmount != null && Math.abs(amount - waterAmount) < 0.01) return 'water' as const;
  return 'utility' as const;
}

function buildUnit(params: {
  room: RoomRow;
  payments: PaymentRow[];
  electric: UtilityRow | null;
  water: UtilityRow | null;
  startDate: string;
  endDate: string;
  note: ApartmentUnitBlock['note'];
  /** Deposit applied to rent in the cycle, when the tenant paid no cash for it. */
  depositApplied?: { amount: number; appliedOn: unknown } | null;
  /** Advance from the previous cycle, applied to this cycle's rent invoice. */
  advanceApplied?: { amount: number; appliedOn: unknown } | null;
  /** Deposit handed back to a tenant who moved out in the cycle. */
  refund?: number | null;
}): ApartmentUnitBlock {
  const { room, payments, electric, water, startDate, endDate, note } = params;
  const assignment = String(room.assignment_status || '').toLowerCase();
  const roomStatus = String(room.room_status || '').toLowerCase();
  const startIso = isoDate(room.start_date);
  const vacant =
    roomStatus === 'vacant' ||
    !assignment ||
    assignment !== 'active' ||
    !room.tenant_id;
  const newByMoveIn = Boolean(startIso && startIso >= startDate && startIso <= endDate);

  const paidPayments = payments.filter((p) => isPaidStatus(p.payment_status));
  const rentPaid = paidPayments
    .filter((p) => String(p.payment_type).toLowerCase() === 'rent')
    .reduce((s, p) => s + num(p.amount), 0);
  const rentRow = paidPayments.find((p) => String(p.payment_type).toLowerCase() === 'rent');
  const advancePaid = paidPayments
    .filter((p) => {
      const type = String(p.payment_type).toLowerCase();
      return type === 'advance' || type === 'downpayment' || /advance/.test(notesOf(p.notes));
    })
    .reduce((s, p) => s + num(p.amount), 0);
  const advanceRow = paidPayments.find((p) => {
    const type = String(p.payment_type).toLowerCase();
    return type === 'advance' || type === 'downpayment' || /advance/.test(notesOf(p.notes));
  });
  const depositRows = paidPayments.filter((p) => String(p.payment_type).toLowerCase() === 'deposit');
  const utilityDepositRow = depositRows.find((p) => /utility deposit/.test(notesOf(p.notes)));
  const securityDepositRow = depositRows.find((p) => !/utility deposit/.test(notesOf(p.notes)));
  const depositPaid = securityDepositRow ? num(securityDepositRow.amount) : 0;
  const utilityDepositPaid = utilityDepositRow ? num(utilityDepositRow.amount) : 0;

  const isNewTenant = !vacant && (newByMoveIn || advancePaid > 0);
  const monthlyRate = num(room.monthly_rate);
  const dueDay = vacant
    ? null
    : resolveRentDueDay({
        billingCycleStartDay:
          room.billing_cycle_start_day != null && Number.isFinite(Number(room.billing_cycle_start_day))
            ? Number(room.billing_cycle_start_day)
            : null,
        startDate: isoDate(room.start_date) || String(room.start_date || ''),
        fallbackDay: 5,
      });
  const cycleDueIso =
    dueDay != null ? dueDateInBillingCycle(dueDay, startDate, endDate) : null;
  const invoiceDueIso = isoDate(room.due_date);
  const dueDate =
    excelDay(cycleDueIso) ||
    (invoiceDueIso && invoiceDueIso >= startDate && invoiceDueIso <= endDate
      ? excelDay(invoiceDueIso)
      : null);

  const electricAmount = electric ? num(electric.amount) : null;
  const waterAmount = water ? num(water.amount) : null;
  const utilityPays = payments.filter((p) => String(p.payment_type).toLowerCase() === 'utility');
  const electricPay = utilityPays.find((p) => classifyUtilityPayment(p, electricAmount, waterAmount) === 'electric');
  const waterPay = utilityPays.find((p) => classifyUtilityPayment(p, electricAmount, waterAmount) === 'water');
  // Money is the record: a bill whose payments cover it is paid even if its status is behind, and
  // payments short of the bill show as a part payment with the balance still owed.
  const utilityPaidSum = (kind: 'electric' | 'water') =>
    round2(
      utilityPays
        .filter((p) => isPaidStatus(p.payment_status))
        .filter((p) => {
          const notes = notesOf(p.notes);
          return kind === 'electric' ? /electric/.test(notes) : /water/.test(notes) && !/electric/.test(notes);
        })
        .reduce((sum, p) => sum + num(p.amount), 0)
    );
  const electricPaidSum = utilityPaidSum('electric');
  const waterPaidSum = utilityPaidSum('water');
  const electricPaid = Boolean(
    electric &&
      (isPaidStatus(electric.bill_status) ||
        (electricAmount != null && electricAmount > 0 && electricPaidSum + 0.01 >= electricAmount))
  );
  const waterPaid = Boolean(
    water &&
      (isPaidStatus(water.bill_status) ||
        (waterAmount != null && waterAmount > 0 && waterPaidSum + 0.01 >= waterAmount))
  );
  const electricPart = electricAmount != null && !electricPaid && electricPaidSum > 0.009;
  const waterPart = waterAmount != null && !waterPaid && waterPaidSum > 0.009;

  // Rent covered without cash in this cycle: a deposit applied now, or an advance taken last cycle.
  // Either way it stays out of this cycle's collection.
  const coveredRent =
    !vacant && !isNewTenant && rentPaid <= 0 && advancePaid <= 0
      ? params.depositApplied
        ? { ...params.depositApplied, source: 'deposit' as const }
        : params.advanceApplied
          ? { ...params.advanceApplied, source: 'advance' as const }
          : null
      : null;
  const depositRentAmount = coveredRent?.source === 'deposit' ? coveredRent.amount : 0;
  const advanceRentAmount = coveredRent?.source === 'advance' ? coveredRent.amount : 0;
  const coveredAmount = depositRentAmount + advanceRentAmount;

  let payStatus: ApartmentPayStatus;
  if (vacant) payStatus = 'vacant';
  else if (isNewTenant) payStatus = 'newTenant';
  else if (coveredAmount > 0) {
    payStatus = monthlyRate > 0 && coveredAmount + 0.01 < monthlyRate ? 'partial' : 'paid';
  } else if (monthlyRate <= 0 && rentPaid <= 0 && advancePaid <= 0) {
    // A unit with no rent (the office/admin space) owes nothing, so it is never "unpaid".
    payStatus = 'paid';
  } else if (rentPaid <= 0 && advancePaid <= 0) payStatus = 'unpaid';
  else if (monthlyRate > 0 && rentPaid > 0 && rentPaid + 0.01 < monthlyRate) payStatus = 'partial';
  else payStatus = 'paid';

  const lines: ApartmentLedgerLine[] = [];
  const tenantName = room.tenant_name?.trim() || null;

  if (vacant) {
    pushLine(lines, {
      kind: 'vacant',
      label: 'VACANT',
      amountPaid: null,
      datePaid: null,
      electric: null,
      water: null,
      unpaid: false,
    });
  } else if (isNewTenant) {
    pushLine(lines, {
      kind: 'newTenant',
      label: 'New Tenant',
      amountPaid: null,
      datePaid: null,
      electric: null,
      water: null,
      unpaid: false,
    });
    if (advancePaid > 0) {
      pushLine(lines, {
        kind: 'advance',
        label: '1month Advance',
        amountPaid: advancePaid,
        datePaid: excelDay(advanceRow?.payment_date),
        electric: null,
        water: null,
        unpaid: false,
      });
    }
    if (depositPaid > 0) {
      pushLine(lines, {
        kind: 'deposit',
        label: '1months Deposit',
        amountPaid: depositPaid,
        datePaid: excelDay(securityDepositRow?.payment_date),
        electric: null,
        water: null,
        unpaid: false,
      });
    }
    if (utilityDepositPaid > 0) {
      pushLine(lines, {
        kind: 'utilityDeposit',
        label: 'Utility Deposit',
        amountPaid: utilityDepositPaid,
        datePaid: excelDay(utilityDepositRow?.payment_date),
        electric: null,
        water: null,
        unpaid: false,
      });
    }
  } else {
    const dueLabel = excelDay(rentRow?.due_date || cycleDueIso || room.due_date) || dueDate;
    pushLine(lines, {
      kind: 'rent',
      label: dueLabel || (payStatus === 'unpaid' ? 'Unpaid' : 'Rent'),
      amountPaid: rentPaid > 0 ? rentPaid : coveredAmount > 0 ? coveredAmount : null,
      datePaid:
        coveredAmount > 0 && rentPaid <= 0
          ? excelDay(coveredRent?.appliedOn)
          : excelDay(rentRow?.payment_date),
      electric: null,
      water: null,
      unpaid: rentPaid <= 0 && coveredAmount <= 0 && monthlyRate > 0,
      ...(depositRentAmount > 0 && rentPaid <= 0 ? { fromDeposit: true } : {}),
      ...(advanceRentAmount > 0 && rentPaid <= 0 ? { fromAdvance: true } : {}),
    });
  }

  if (electricAmount != null) {
    pushLine(lines, {
      kind: 'electric',
      label: 'Electric Bill',
      amountPaid: electricPaid ? electricAmount : electricPart ? electricPaidSum : null,
      datePaid: electricPaid || electricPart ? excelDay(electricPay?.payment_date || rentRow?.payment_date || advanceRow?.payment_date) : null,
      electric: electricAmount,
      water: null,
      unpaid: !electricPaid,
      ...(electricPart && electricAmount != null ? { balance: round2(electricAmount - electricPaidSum) } : {}),
    });
  }

  if (waterAmount != null) {
    pushLine(lines, {
      kind: 'water',
      label: 'Water Bill',
      amountPaid: waterPaid ? waterAmount : waterPart ? waterPaidSum : null,
      datePaid: waterPaid || waterPart ? excelDay(waterPay?.payment_date || rentRow?.payment_date || advanceRow?.payment_date) : null,
      electric: null,
      water: waterAmount,
      unpaid: !waterPaid,
      ...(waterPart && waterAmount != null ? { balance: round2(waterAmount - waterPaidSum) } : {}),
    });
  }

  return {
    roomId: room.room_id,
    unit: unitLabel(room.room_number),
    tenantName,
    note,
    tenantId: room.tenant_id,
    href: room.tenant_id ? `/admin/tenants/${room.tenant_id}` : `/admin/rooms/${room.room_id}`,
    phone: vacant ? null : room.tenant_phone?.trim() || null,
    email: vacant ? null : room.tenant_email?.trim() || null,
    emergencyContactName: vacant ? null : room.emergency_contact_name?.trim() || null,
    emergencyContactPhone: vacant ? null : room.emergency_contact_phone?.trim() || null,
    emergencyContactRelationship: vacant ? null : room.emergency_contact_relationship?.trim() || null,
    leaseStart: vacant ? null : isoDate(room.start_date),
    leaseEnd: vacant ? null : isoDate(room.end_date),
    payStatus,
    monthlyRate,
    dueDate: vacant ? null : dueDate,
    ...(vacant && room.last_lease_end ? { vacantSince: isoDate(room.last_lease_end) } : {}),
    occupantGaps: occupantGapsForUnit({
      tenantName,
      phone: room.tenant_phone,
      email: room.tenant_email,
      vacant,
    }),
    ...(assignment === 'terminated'
      ? { movedOut: { date: excelDay(room.end_date), refund: params.refund ?? null } }
      : {}),
    lines: lines.length > 0 ? lines : [
      {
        kind: 'rent',
        label: '—',
        amountPaid: null,
        datePaid: null,
        electric: electricAmount,
        water: waterAmount,
        unpaid: false,
      },
    ],
  };
}

export async function getApartmentRecords(params: {
  month?: string;
  buildingId?: string | null;
}): Promise<ApartmentRecordsData> {
  await loadBillingCycleMode();
  const current = manilaMonthRange();
  const range = params.month ? rangeFromMonthKey(params.month) : current;
  const startDate = range.startDate;
  const endDate = range.endDate;
  const buildingId = params.buildingId || null;
  const recordsCacheKey = `dashboard:apartment-records:v9:${startDate}:${endDate}:${buildingId || 'all'}`;
  const cachedRecords = cacheGet<ApartmentRecordsData>(recordsCacheKey);
  if (cachedRecords) return cachedRecords;
  const base = [startDate, endDate, buildingId] as unknown[];

  const [
    meta,
    roomsRes,
    paymentsRes,
    utilitiesRes,
    expensesRes,
    periodNotes,
    depositsRes,
    collectionBefore,
    depositAppliedRes,
    advanceAppliedRes,
  ] = await Promise.all([
    getApartmentRecordsMeta(),
    pool.query(
      `
      SELECT
        r.id AS room_id,
        r.room_number,
        r.room_status,
        r.monthly_rate,
        b.id AS building_id,
        b.name AS building_name,
        tra.start_date,
        tra.end_date,
        tra.assignment_status,
        tra.billing_cycle_start_day,
        t.id AS tenant_id,
        NULLIF(TRIM(CONCAT(COALESCE(t.first_name, ''), ' ', COALESCE(t.last_name, ''))), '') AS tenant_name,
        NULLIF(TRIM(t.phone), '') AS tenant_phone,
        NULLIF(TRIM(t.email), '') AS tenant_email,
        NULLIF(TRIM(t.emergency_contact_name), '') AS emergency_contact_name,
        NULLIF(TRIM(t.emergency_contact_phone), '') AS emergency_contact_phone,
        NULLIF(TRIM(t.emergency_contact_relationship), '') AS emergency_contact_relationship,
        inv.due_date,
        (
          SELECT MAX(lx.end_date)
          FROM tenant_room_assignments lx
          WHERE lx.room_id = r.id AND lx.end_date IS NOT NULL AND lx.end_date <= $2::date
        ) AS last_lease_end
      FROM rooms r
      JOIN buildings b ON b.id = r.building_id
      LEFT JOIN LATERAL (
        SELECT tra.start_date, tra.end_date, tra.assignment_status, tra.tenant_id, tra.billing_cycle_start_day
        FROM tenant_room_assignments tra
        WHERE tra.room_id = r.id
          AND (
            (
              tra.assignment_status = 'active'
              AND (
                tra.start_date <= $2::date
                OR LOWER(TRIM(r.room_number)) = 'admin'
                OR EXISTS (
                  SELECT 1 FROM payments pp
                  WHERE pp.tenant_id = tra.tenant_id
                    AND pp.payment_date BETWEEN $1::date AND $2::date
                    AND pp.payment_status IN ('completed', 'paid', 'confirmed')
                )
              )
            )
            OR (
              tra.assignment_status = 'terminated'
              AND tra.end_date BETWEEN $1::date AND $2::date
            )
          )
        ORDER BY CASE WHEN tra.assignment_status = 'active' THEN 0 ELSE 1 END, tra.start_date DESC
        LIMIT 1
      ) tra ON true
      LEFT JOIN tenants t ON t.id = tra.tenant_id
      LEFT JOIN LATERAL (
        SELECT
          COALESCE(
            MIN(COALESCE(i.negotiated_due_date, i.due_date)) FILTER (
              WHERE COALESCE(i.negotiated_due_date, i.due_date) BETWEEN $1::date AND $2::date
            ),
            MIN(COALESCE(i.negotiated_due_date, i.due_date)) FILTER (
              WHERE i.invoice_status IN ('sent', 'partial', 'overdue') AND i.balance_due > 0
            ),
            MIN(COALESCE(i.negotiated_due_date, i.due_date)) FILTER (
              WHERE COALESCE(i.billing_period_start, i.due_date) <= $2::date
                AND COALESCE(i.billing_period_end, i.due_date) >= $1::date
            )
          ) AS due_date
        FROM invoices i
        WHERE i.tenant_id = t.id
          AND i.invoice_status IS DISTINCT FROM 'cancelled'
      ) inv ON t.id IS NOT NULL
      WHERE COALESCE(r.is_active, true)
        AND COALESCE(b.is_active, true)
        AND (
          COALESCE(r.is_revenue_unit, true) = true
          OR LOWER(TRIM(r.room_number)) = 'admin'
        )
        AND r.room_number !~* '^MO-'
        AND ($3::uuid IS NULL OR b.id = $3)
      ORDER BY b.name, NULLIF(regexp_replace(r.room_number, '\\D', '', 'g'), '')::int NULLS LAST, r.room_number
      `,
      base
    ),
    // Single scan of payments in [startDate, endDate] — drives unit lines, collection, cheque,
    // and per-building collection without re-scanning payments three more times.
    pool.query(
      `
      SELECT
        COALESCE(p.room_id, tra.room_id) AS room_id,
        COALESCE(rm.building_id, tra.building_id) AS building_id,
        COALESCE(rm.is_revenue_unit, active_rm.is_revenue_unit, true) AS is_revenue_unit,
        p.tenant_id,
        p.payment_type,
        p.amount,
        p.payment_date,
        p.due_date,
        p.payment_status,
        p.notes,
        p.payment_method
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
      WHERE p.payment_date BETWEEN $1::date AND $2::date
        AND ($3::uuid IS NULL OR COALESCE(rm.building_id, tra.building_id) = $3)
      `,
      base
    ),
    // Single scan of utility_bills in period — covers both per-unit (room_id IS NOT NULL)
    // and unmetered building-level (room_id IS NULL) bills.
    pool.query(
      `
      SELECT
        ub.id,
        ub.room_id,
        ub.building_id,
        b.name AS building_name,
        ub.utility_type,
        ub.amount,
        ub.bill_status,
        ub.billing_period_start,
        ub.due_date
      FROM utility_bills ub
      LEFT JOIN rooms r ON r.id = ub.room_id
      LEFT JOIN buildings b ON b.id = COALESCE(ub.building_id, r.building_id)
      WHERE ub.parent_bill_id IS NULL
        AND LOWER(COALESCE(ub.utility_type, '')) IN ('electric', 'electricity', 'water')
        AND ub.billing_period_start <= $2::date
        AND ub.billing_period_end >= $1::date
        AND ${UTILITY_BILL_LIVE}
        AND ($3::uuid IS NULL OR COALESCE(ub.building_id, r.building_id) = $3)
      ORDER BY ub.due_date ASC NULLS FIRST, ub.billing_period_start ASC, ub.id ASC
      `,
      base
    ),
    // Single scan of live expenses in period — splits operating vs cash_allowance in memory.
    pool.query(
      `
      SELECT
        e.id,
        e.expense_date,
        e.description,
        e.amount,
        COALESCE(e.category, 'other') AS category,
        COALESCE(e.is_recurring, false) AS is_recurring,
        e.building_id,
        e.room_id,
        b.name AS building_name,
        rm.room_number AS room_number
      FROM expenses e
      LEFT JOIN buildings b ON b.id = e.building_id
      LEFT JOIN rooms rm ON rm.id = e.room_id
      WHERE e.expense_date BETWEEN $1::date AND $2::date
        AND ${EXPENSE_LIVE}
        AND ($3::uuid IS NULL OR e.building_id = $3)
      ORDER BY e.expense_date, e.description
      `,
      base
    ),
    listApartmentPeriodNotes(startDate, endDate, buildingId),
    pool.query(
      `
      SELECT
        room.building_id,
        COALESCE(SUM(
          CASE
            WHEN dl.transaction_type = 'deposit'
              AND dl.transaction_date BETWEEN $1::date AND $2::date
            THEN dl.amount
            ELSE 0
          END
        ), 0) AS collected,
        COALESCE(SUM(
          CASE
            WHEN dl.transaction_date <= $2::date AND dl.transaction_type = 'deposit' THEN dl.amount
            WHEN dl.transaction_date <= $2::date AND dl.transaction_type IN ('refund', 'applied') THEN -dl.amount
            WHEN dl.transaction_date <= $2::date AND dl.transaction_type = 'adjustment' THEN dl.amount
            ELSE 0
          END
        ), 0) AS balance
      FROM deposit_ledger dl
      JOIN LATERAL (
        SELECT pr.building_id
        FROM tenant_room_assignments tra
        JOIN rooms pr ON pr.id = tra.room_id
        WHERE tra.tenant_id = dl.tenant_id
        ORDER BY CASE WHEN tra.assignment_status = 'active' THEN 0 ELSE 1 END, tra.start_date DESC
        LIMIT 1
      ) room ON true
      WHERE ($3::uuid IS NULL OR room.building_id = $3)
      GROUP BY room.building_id
      `,
      base
    ),
    getCollectionBefore({ beforeDate: startDate, buildingId }),
    // Rent paid by applying the deposit has no payment row, and a move-out refund is not an expense
    // on its own, so both are read from the ledger.
    pool.query(
      `
      SELECT
        dl.tenant_id,
        COALESCE(SUM(dl.amount) FILTER (WHERE dl.transaction_type = 'applied'), 0) AS applied,
        MAX(dl.transaction_date) FILTER (WHERE dl.transaction_type = 'applied') AS applied_on,
        COALESCE(SUM(dl.amount) FILTER (WHERE dl.transaction_type = 'refund'), 0) AS refunded
      FROM deposit_ledger dl
      LEFT JOIN invoices i ON i.id = dl.applied_to_invoice_id
      WHERE dl.transaction_type IN ('applied', 'refund')
        AND dl.transaction_date BETWEEN $1::date AND $2::date
        AND COALESCE(
          (
            SELECT LOWER(COALESCE(ili.item_type, ''))
            FROM invoice_line_items ili
            WHERE ili.invoice_id = i.id
            ORDER BY ili.created_at ASC, ili.id ASC
            LIMIT 1
          ),
          'rent'
        ) NOT LIKE '%util%'
      GROUP BY dl.tenant_id
      `,
      [startDate, endDate]
    ),
    // An advance taken last cycle and applied to this cycle's rent invoice. The cash was already
    // counted then, so this cycle shows the rent as paid and does not collect it again.
    pool.query(
      `
      SELECT tc.tenant_id::text,
             COALESCE(SUM(tc.amount), 0) AS applied,
             MAX(p.payment_date) AS applied_on
      FROM tenant_credits tc
      JOIN invoices i ON i.id = tc.applied_to_invoice_id
      LEFT JOIN payments p ON p.id = tc.payment_id
      WHERE tc.status = 'applied'
        AND TO_CHAR(COALESCE(i.billing_period_start, i.due_date, i.issue_date), 'YYYY-MM') = $1
      GROUP BY tc.tenant_id
      `,
      [range.monthKey]
    ),
  ]);

  const rooms = roomsRes.rows as RoomRow[];
  const paymentsByRoom = new Map<string, PaymentRow[]>();
  const collectionByBuilding = new Map<string, number>();
  const chequeByBuilding = new Map<string, number>();
  const depositCollectedByBuilding = new Map<string, number>();
  const depositBalanceByBuilding = new Map<string, number>();
  let collectionRaw = 0;
  let chequeRaw = 0;

  for (const row of paymentsRes.rows as PaymentRow[]) {
    // A cheque (the hardware rental) is its own line under the grand total, not a unit's rent.
    const rowMethod = String(row.payment_method || '').toLowerCase();
    const isCheque = rowMethod === 'cheque' || rowMethod === 'check';
    if (row.room_id && !isCheque) {
      const roomId = String(row.room_id);
      const list = paymentsByRoom.get(roomId) || [];
      list.push(row);
      paymentsByRoom.set(roomId, list);
    }

    if (isPaidStatus(row.payment_status) && row.is_revenue_unit !== false) {
      const amt = num(row.amount);
      const method = String(row.payment_method || 'cash').toLowerCase();
      const bId = row.building_id ? String(row.building_id) : null;
      if (method === 'cheque' || method === 'check') {
        chequeRaw += amt;
        if (bId) chequeByBuilding.set(bId, num((chequeByBuilding.get(bId) || 0) + amt));
      } else {
        collectionRaw += amt;
        if (bId) collectionByBuilding.set(bId, num((collectionByBuilding.get(bId) || 0) + amt));
      }
    }
  }

  for (const row of depositsRes.rows as Array<{
    building_id: string;
    collected: unknown;
    balance: unknown;
  }>) {
    const bId = String(row.building_id);
    depositCollectedByBuilding.set(bId, num(row.collected));
    depositBalanceByBuilding.set(bId, num(row.balance));
  }

  const advanceAppliedByTenant = new Map<string, { amount: number; appliedOn: unknown }>();
  for (const row of advanceAppliedRes.rows as Array<{ tenant_id: string; applied: unknown; applied_on: unknown }>) {
    if (num(row.applied) > 0) {
      advanceAppliedByTenant.set(String(row.tenant_id), { amount: num(row.applied), appliedOn: row.applied_on });
    }
  }

  const depositAppliedByTenant = new Map<string, { amount: number; appliedOn: unknown }>();
  const depositRefundByTenant = new Map<string, number>();
  for (const row of depositAppliedRes.rows as Array<{
    tenant_id: string;
    applied: unknown;
    applied_on: unknown;
    refunded: unknown;
  }>) {
    const tenantKey = String(row.tenant_id);
    if (num(row.applied) > 0) {
      depositAppliedByTenant.set(tenantKey, { amount: num(row.applied), appliedOn: row.applied_on });
    }
    if (num(row.refunded) > 0) depositRefundByTenant.set(tenantKey, num(row.refunded));
  }

  const electricByRoom = new Map<string, UtilityRow>();
  const waterByRoom = new Map<string, UtilityRow>();
  const unmeteredRawRows: UtilityRow[] = [];
  for (const row of utilitiesRes.rows as UtilityRow[]) {
    if (!row.room_id) {
      unmeteredRawRows.push(row);
      continue;
    }
    const roomId = String(row.room_id);
    const type = String(row.utility_type || '').toLowerCase();
    if (type === 'electric' || type === 'electricity') electricByRoom.set(roomId, row);
    else if (type === 'water') waterByRoom.set(roomId, row);
  }

  unmeteredRawRows.sort((a, b) => {
    const da = isoDate(a.billing_period_start) || '';
    const db = isoDate(b.billing_period_start) || '';
    if (da !== db) return da < db ? -1 : 1;
    return String(a.id).localeCompare(String(b.id));
  });

  const refundExpenseByRoom = new Map<string, number>();
  const operatingExpenseItems: ApartmentExpenseItem[] = [];
  const cashAllowanceByBuilding = new Map<string, number>();
  let operatingExpensesRaw = 0;
  let cashAllowanceRaw = 0;

  for (const row of expensesRes.rows as Array<{
    id: string;
    expense_date: unknown;
    description: string;
    amount: unknown;
    category: string;
    is_recurring: boolean;
    building_id: string | null;
    room_id: string | null;
    building_name: string | null;
    room_number: string | null;
  }>) {
    const cat = String(row.category || 'other');
    const amt = num(row.amount);
    const bId = row.building_id ? String(row.building_id) : null;
    // A deposit handed back at move-out, entered as an expense against the unit.
    if (cat === 'refund' && row.room_id) {
      refundExpenseByRoom.set(
        String(row.room_id),
        num((refundExpenseByRoom.get(String(row.room_id)) || 0) + amt)
      );
    }

    if (isCashAllowanceCategory(cat)) {
      cashAllowanceRaw += amt;
      if (bId) {
        cashAllowanceByBuilding.set(bId, num((cashAllowanceByBuilding.get(bId) || 0) + amt));
      }
      continue;
    }

    operatingExpensesRaw += amt;
    const description = String(row.description || '');
    operatingExpenseItems.push({
      id: String(row.id),
      date: excelDay(row.expense_date) || isoDate(row.expense_date) || '',
      description,
      amount: amt,
      category: cat,
      categoryLabel: formatReportCategoryLabel(cat),
      buildingId: bId,
      buildingName: row.building_name ? shortBuildingName(String(row.building_name)) : null,
      unit: row.room_number ? String(row.room_number).trim() || null : null,
      group: expenseGroupFor(
        { category: cat, description, source: 'expense' },
        Boolean(row.is_recurring)
      ),
      source: 'expense',
    });
  }

  const unmeteredItems: ApartmentExpenseItem[] = unmeteredRawRows.map((row) => {
    const type = String(row.utility_type || '').toLowerCase();
    const isElectric = type === 'electric' || type === 'electricity';
    const category = isElectric ? 'electricity' : 'water';
    return {
      id: `util-${String(row.id)}`,
      date:
        excelDay(row.due_date) ||
        isoDate(row.due_date) ||
        excelDay(row.billing_period_start) ||
        isoDate(row.billing_period_start) ||
        '',
      description: isElectric ? 'Building electric bill' : 'Building water bill',
      amount: num(row.amount),
      category,
      categoryLabel: isElectric ? 'Utilities — electricity' : 'Utilities — water',
      buildingId: row.building_id ? String(row.building_id) : null,
      buildingName: row.building_name ? shortBuildingName(String(row.building_name)) : null,
      unit: null,
      group: 'monthly',
      source: 'utility_bill',
    };
  });
  const unmeteredTotal = num(unmeteredItems.reduce((s, item) => s + item.amount, 0));

  // Operating expenses from `expenses` plus unmetered building utility bills, so the list
  // adds up to the "Less expenses" total on the summary.
  let expenseItems: ApartmentExpenseItem[] = [...operatingExpenseItems, ...unmeteredItems].sort(
    (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
  );

  const unitsByBuilding = new Map<string, ApartmentUnitBlock[]>();
  for (const room of rooms) {
    const roomId = String(room.room_id);
    const unit = buildUnit({
      room,
      payments: paymentsByRoom.get(roomId) || [],
      electric: electricByRoom.get(roomId) || null,
      water: waterByRoom.get(roomId) || null,
      startDate,
      endDate,
      note: periodNotes.get(roomId) ?? null,
      depositApplied: room.tenant_id ? depositAppliedByTenant.get(String(room.tenant_id)) ?? null : null,
      advanceApplied: room.tenant_id ? advanceAppliedByTenant.get(String(room.tenant_id)) ?? null : null,
      refund:
        refundExpenseByRoom.get(roomId) ||
        (room.tenant_id ? depositRefundByTenant.get(String(room.tenant_id)) : 0) ||
        null,
    });
    const buildingIdKey = String(room.building_id);
    const list = unitsByBuilding.get(buildingIdKey) || [];
    list.push(unit);
    unitsByBuilding.set(buildingIdKey, list);
  }

  const buildings = meta.buildings;
  const buildingNameById = new Map(buildings.map((b) => [b.id, b.name]));

  // Electric and water entered per unit, added up per building. Same amounts as each unit line.
  const unitUtilityItems: ApartmentExpenseItem[] = [];
  for (const [bldgId, units] of unitsByBuilding) {
    const electricSum = num(
      units.reduce((s, u) => s + u.lines.reduce((ls, line) => ls + (line.electric || 0), 0), 0)
    );
    const waterSum = num(
      units.reduce((s, u) => s + u.lines.reduce((ls, line) => ls + (line.water || 0), 0), 0)
    );
    const bldgName = buildingNameById.get(bldgId);
    const shortName = bldgName ? shortBuildingName(bldgName) : null;
    const rollups: Array<{ category: 'electricity' | 'water'; amount: number }> = [
      { category: 'electricity', amount: electricSum },
      { category: 'water', amount: waterSum },
    ];
    for (const { category, amount } of rollups) {
      if (amount <= 0) continue;
      // A real building bill replaces the unit readings; counting both would charge it twice.
      if (buildingHasUtilityBill(expenseItems, bldgId, category)) continue;
      unitUtilityItems.push({
        id: `unit-util-${bldgId}-${category}`,
        date: endDate,
        description: unitUtilityRollupDescription(category, shortName),
        amount,
        category,
        categoryLabel: category === 'electricity' ? 'Utilities — electricity' : 'Utilities — water',
        buildingId: bldgId,
        buildingName: shortName,
        unit: null,
        group: 'monthly',
        source: 'unit_utility',
      });
    }
  }
  const unitUtilityTotal = num(unitUtilityItems.reduce((s, item) => s + item.amount, 0));
  expenseItems = [...expenseItems, ...unitUtilityItems].sort(
    (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
  );

  const expensesByBuilding = new Map<string, ApartmentExpenseItem[]>();
  for (const item of expenseItems) {
    const key = item.buildingId || 'unassigned';
    const list = expensesByBuilding.get(key) || [];
    list.push(item);
    expensesByBuilding.set(key, list);
  }

  const periodShort = periodShortLabel(startDate, endDate);

  const sheets: ApartmentBuildingSheet[] = buildings
    .filter((building) => unitsByBuilding.has(building.id))
    .map((building) => {
      const units = unitsByBuilding.get(building.id) || [];
      const countable = units.filter((u) => u.unit.trim().toLowerCase() !== 'admin');
      const electricTotal = units.reduce((s, u) => {
        return s + u.lines.reduce((ls, line) => ls + (line.electric || 0), 0);
      }, 0);
      const waterTotal = units.reduce((s, u) => {
        return s + u.lines.reduce((ls, line) => ls + (line.water || 0), 0);
      }, 0);
      const sheetExpenses = buildingId
        ? expenseItems
        : [...(expensesByBuilding.get(building.id) || [])];
      return {
        buildingId: building.id,
        name: building.name,
        shortName: building.shortName,
        headerTitle: `${building.name} Rental Fee Dated : ${periodShort}`,
        billsTitle: `Monthly Bills ${building.shortName}`,
        collection: collectionByBuilding.get(building.id) || 0,
        electricTotal: num(electricTotal),
        waterTotal: num(waterTotal),
        // The admin/office space is listed for its bills but is not a rentable unit, so it stays
        // out of the paid/unpaid/occupied counts (the sheet counts only the rented units and store).
        paidUnits: countable.filter((u) => u.payStatus === 'paid' || u.payStatus === 'partial').length,
        unpaidUnits: countable.filter((u) => u.payStatus === 'unpaid').length,
        vacantUnits: countable.filter((u) => u.payStatus === 'vacant').length,
        newTenantUnits: countable.filter((u) => u.payStatus === 'newTenant').length,
        occupiedUnits: countable.filter((u) => u.payStatus !== 'vacant').length,
        totalUnits: countable.length,
        units,
        expenses: sheetExpenses,
        expenseTotal: num(sheetExpenses.reduce((s, e) => s + e.amount, 0)),
        cashAllowance: cashAllowanceByBuilding.get(building.id) || 0,
        cheque: chequeByBuilding.get(building.id) || 0,
        depositCollected: depositCollectedByBuilding.get(building.id) || 0,
        depositBalance: depositBalanceByBuilding.get(building.id) || 0,
      };
    });

  const collection = num(collectionRaw);
  const expensesTotal = num(num(operatingExpensesRaw) + unmeteredTotal + unitUtilityTotal);
  const cashAllowance = num(cashAllowanceRaw);
  const cheque = num(chequeRaw);
  const electricTotal = num(sheets.reduce((s, sh) => s + sh.electricTotal, 0));
  const waterTotal = num(sheets.reduce((s, sh) => s + sh.waterTotal, 0));
  const depositCollected = num(sheets.reduce((s, sh) => s + (sh.depositCollected || 0), 0));
  const depositBalance = num(sheets.reduce((s, sh) => s + (sh.depositBalance || 0), 0));

  const paidUnits = sheets.reduce((s, sh) => s + sh.paidUnits, 0);
  const unpaidUnits = sheets.reduce((s, sh) => s + sh.unpaidUnits, 0);
  const vacantUnits = sheets.reduce((s, sh) => s + sh.vacantUnits, 0);
  const newTenantUnits = sheets.reduce((s, sh) => s + sh.newTenantUnits, 0);
  const occupiedUnits = sheets.reduce((s, sh) => s + sh.occupiedUnits, 0);
  const totalUnits = sheets.reduce((s, sh) => s + sh.totalUnits, 0);

  const earliest = meta.earliest;
  const maxOpenKey = maxOpenApartmentMonthKey(current.monthKey);
  const candidateNextKey = shiftMonthKey(range.monthKey, 1);
  const nextPeriod =
    candidateNextKey <= maxOpenKey ? toNextPeriod(candidateNextKey) : null;

  const records = {
    startDate,
    endDate,
    monthKey: range.monthKey,
    periodLabel: range.periodLabel,
    periodShortLabel: periodShort,
    availableMonths: monthOptions(
      earliest,
      laterMonthKey(current.monthKey, maxOpenKey, range.monthKey)
    ),
    nextPeriod,
    defaultExpenseDate: defaultExpenseDateForPeriod(startDate, endDate),
    buildingId,
    buildings,
    expenses: expenseItems,
    runningTotals: {
      since: collectionBefore.since,
      previous: collectionBefore.previousCash,
      previousByBuilding: collectionBefore.cashByBuilding,
      openings: collectionBefore.openings.map((opening) => ({
        buildingId: opening.buildingId,
        buildingName: opening.buildingName,
        amount: opening.amount,
        asOfDate: opening.asOfDate,
        source: opening.source,
        sourceLabel: opening.sourceLabel,
      })),
      cycles: collectionBefore.cycles.map((cycle) => ({
        monthKey: cycle.monthKey,
        periodLabel: cycle.periodLabel,
        cash: cycle.cash,
      })),
    },
    summary: {
      collection,
      expenses: expensesTotal,
      cashAllowance,
      cheque,
      netIncome: num(collection - expensesTotal),
      grandTotal: num(collection - expensesTotal - cashAllowance + cheque),
      electricTotal,
      waterTotal,
      depositCollected,
      depositBalance,
      paidUnits,
      unpaidUnits,
      vacantUnits,
      newTenantUnits,
      occupiedUnits,
      totalUnits,
      occupantsNeedingDetails: summarizeOccupantGaps(sheets.flatMap((sheet) => sheet.units)),
    },
    sheets,
  };
  cacheSet(recordsCacheKey, records, 45_000);
  return records;
}

function normalizeUtilityKind(value: string): 'electricity' | 'water' | null {
  const type = value.toLowerCase();
  if (type === 'electric' || type === 'electricity') return 'electricity';
  if (type === 'water') return 'water';
  return null;
}

export interface ApartmentUtilityUpdate {
  roomId: string;
  electric?: number | null;
  water?: number | null;
  electricStatus?: 'pending' | 'paid';
  waterStatus?: 'pending' | 'paid';
}

export type ApartmentUtilityKind = 'electricity' | 'water';

export interface ApartmentUtilityWrite {
  roomId: string;
  kind: ApartmentUtilityKind;
  action: 'upsert' | 'clear';
  amount: number;
  status: 'pending' | 'paid';
}

/** 0 clears the bill; null / empty is skipped; negative is ignored. */
export function apartmentUtilityWrites(
  updates: ApartmentUtilityUpdate[],
  defaultStatus: 'pending' | 'paid'
): ApartmentUtilityWrite[] {
  const writes: ApartmentUtilityWrite[] = [];
  for (const row of updates.filter((item) => item.roomId).slice(0, 120)) {
    const pairs: Array<
      [ApartmentUtilityKind, number | null | undefined, 'pending' | 'paid' | undefined]
    > = [
      ['electricity', row.electric, row.electricStatus],
      ['water', row.water, row.waterStatus],
    ];
    for (const [kind, amount, status] of pairs) {
      if (amount == null || !Number.isFinite(amount) || amount < 0) continue;
      const nextStatus =
        status === 'paid' ? 'paid' : status === 'pending' ? 'pending' : defaultStatus;
      writes.push({
        roomId: row.roomId,
        kind,
        action: amount === 0 ? 'clear' : 'upsert',
        amount,
        status: nextStatus,
      });
    }
  }
  return writes;
}

export async function bulkUpsertApartmentUtilities(params: {
  startDate: string;
  endDate: string;
  billStatus?: 'pending' | 'paid';
  notes?: string;
  updates: ApartmentUtilityUpdate[];
}): Promise<{ created: number; updated: number; cleared: number }> {
  const defaultStatus = params.billStatus === 'paid' ? 'paid' : 'pending';
  const rawWrites = apartmentUtilityWrites(params.updates, defaultStatus);

  // Deduplicate by (roomId, kind) so batched UNNEST never touches the same row twice.
  const dedupedMap = new Map<string, ApartmentUtilityWrite>();
  for (const write of rawWrites) {
    dedupedMap.set(`${write.roomId}:${write.kind}`, write);
  }
  const writes = [...dedupedMap.values()];
  const roomIds = [...new Set(writes.map((row) => row.roomId))];
  if (roomIds.length === 0) {
    throw new Error(
      'Enter an electric or water amount for at least one selected unit, or 0 to remove a bill'
    );
  }

  interface SyncedBillPayload {
    utilityBillId: string;
    utilityType: string;
    amount: number;
    billStatus: string;
    dueDate: string;
    providerName: string;
    buildingId: string;
    roomId: string;
    buildingName: string;
    roomNumber: string;
    notes: string | null;
  }

  const billsToSync: SyncedBillPayload[] = [];
  let created = 0;
  let updated = 0;
  let cleared = 0;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const [roomsRes, existingRes] = await Promise.all([
      client.query<{
        id: string;
        building_id: string;
        room_number: string;
        room_status: string | null;
        building_name: string;
        has_active_tenant: boolean;
      }>(
        `
        SELECT
          r.id,
          r.building_id,
          r.room_number,
          r.room_status,
          b.name AS building_name,
          EXISTS (
            SELECT 1
            FROM tenant_room_assignments tra
            WHERE tra.room_id = r.id
              AND tra.assignment_status = 'active'
              AND (tra.end_date IS NULL OR tra.end_date >= CURRENT_DATE)
          ) AS has_active_tenant
        FROM rooms r
        JOIN buildings b ON b.id = r.building_id
        WHERE r.id = ANY($1::uuid[])
          AND COALESCE(r.is_active, true)
        `,
        [roomIds]
      ),
      client.query<{
        id: string;
        room_id: string;
        utility_type: string;
      }>(
        `
        SELECT DISTINCT ON (
          ub.room_id,
          CASE
            WHEN LOWER(COALESCE(ub.utility_type, '')) IN ('electric', 'electricity') THEN 'electricity'
            ELSE 'water'
          END
        )
          ub.id,
          ub.room_id,
          ub.utility_type
        FROM utility_bills ub
        WHERE ub.room_id = ANY($1::uuid[])
          AND ub.parent_bill_id IS NULL
          AND LOWER(COALESCE(ub.utility_type, '')) IN ('electric', 'electricity', 'water')
          AND ub.billing_period_start <= $3::date
          AND ub.billing_period_end >= $2::date
          AND ${UTILITY_BILL_LIVE}
        ORDER BY
          ub.room_id,
          CASE
            WHEN LOWER(COALESCE(ub.utility_type, '')) IN ('electric', 'electricity') THEN 'electricity'
            ELSE 'water'
          END,
          ub.due_date DESC NULLS LAST
        `,
        [roomIds, params.startDate, params.endDate]
      ),
    ]);

    if (roomsRes.rows.length !== roomIds.length) {
      throw new Error('One or more units were not found');
    }

    const roomMetaById = new Map(
      roomsRes.rows.map((row) => [
        String(row.id),
        {
          buildingId: String(row.building_id),
          roomNumber: String(row.room_number),
          buildingName: String(row.building_name),
          costBearer:
            !row.has_active_tenant ||
            String(row.room_status || '').toLowerCase() === 'vacant'
              ? ('OWNER' as const)
              : ('TENANT' as const),
        },
      ])
    );

    const existingByKey = new Map<string, string>();
    for (const row of existingRes.rows) {
      const kind = normalizeUtilityKind(String(row.utility_type));
      if (!kind) continue;
      existingByKey.set(`${row.room_id}:${kind}`, String(row.id));
    }

    const clearIds: string[] = [];
    const toUpdate: Array<{ id: string; write: ApartmentUtilityWrite }> = [];
    const toInsert: ApartmentUtilityWrite[] = [];

    for (const write of writes) {
      const existingId = existingByKey.get(`${write.roomId}:${write.kind}`);
      if (write.action === 'clear') {
        if (existingId) {
          clearIds.push(existingId);
        }
        continue;
      }
      if (existingId) {
        toUpdate.push({ id: existingId, write });
      } else {
        toInsert.push(write);
      }
    }

    if (clearIds.length > 0) {
      await client.query(
        'DELETE FROM utility_bills WHERE parent_bill_id = ANY($1::uuid[])',
        [clearIds]
      );
      const delRes = await client.query(
        'DELETE FROM utility_bills WHERE id = ANY($1::uuid[])',
        [clearIds]
      );
      cleared = delRes.rowCount ?? clearIds.length;
    }

    if (toUpdate.length > 0) {
      const ids = toUpdate.map((item) => item.id);
      const amounts = toUpdate.map((item) => item.write.amount);
      const statuses = toUpdate.map((item) => item.write.status);
      const updRes = await client.query<{
        id: string;
        building_id: string;
        room_id: string;
        utility_type: string;
        amount: unknown;
        bill_status: string;
        provider_name: string | null;
        notes: string | null;
      }>(
        `
        UPDATE utility_bills AS ub
        SET
          amount = v.amount,
          bill_status = v.bill_status,
          billing_period_start = $4::date,
          billing_period_end = $5::date,
          due_date = $5::date,
          updated_at = CURRENT_TIMESTAMP
        FROM UNNEST($1::uuid[], $2::numeric[], $3::text[]) AS v(id, amount, bill_status)
        WHERE ub.id = v.id
        RETURNING
          ub.id,
          ub.building_id,
          ub.room_id,
          ub.utility_type,
          ub.amount,
          ub.bill_status,
          ub.provider_name,
          ub.notes
        `,
        [ids, amounts, statuses, params.startDate, params.endDate]
      );
      updated = updRes.rowCount ?? toUpdate.length;
      for (const row of updRes.rows) {
        const meta = roomMetaById.get(String(row.room_id));
        if (!meta) continue;
        billsToSync.push({
          utilityBillId: String(row.id),
          utilityType: String(row.utility_type),
          amount: num(row.amount),
          billStatus: String(row.bill_status || 'pending'),
          dueDate: params.endDate,
          providerName:
            String(row.provider_name || '').trim() ||
            (row.utility_type === 'water' ? 'Water utility' : 'Electric utility'),
          buildingId: String(row.building_id || meta.buildingId),
          roomId: String(row.room_id),
          buildingName: meta.buildingName,
          roomNumber: meta.roomNumber,
          notes: row.notes ? String(row.notes) : null,
        });
      }
    }

    if (toInsert.length > 0) {
      let txnIds: Array<string | null> = new Array(toInsert.length).fill(null);
      try {
        const { allocateParentaTxnIdBatch } = await import(
          '@/lib/services/transaction-id-service'
        );
        txnIds = await allocateParentaTxnIdBatch('b', toInsert.length, undefined, client);
      } catch (err) {
        console.error('Parenta txn batch allocate failed for utility bills (non-fatal):', err);
      }

      const noteValue = params.notes || '[apartment-records-bulk]';
      const buildingIds: string[] = [];
      const insRoomIds: string[] = [];
      const utilityTypes: string[] = [];
      const providerNames: string[] = [];
      const amounts: number[] = [];
      const usageUnits: string[] = [];
      const statuses: string[] = [];
      const costBearers: string[] = [];

      for (const write of toInsert) {
        const meta = roomMetaById.get(write.roomId);
        if (!meta) throw new Error('Room not found');
        buildingIds.push(meta.buildingId);
        insRoomIds.push(write.roomId);
        utilityTypes.push(write.kind);
        providerNames.push(write.kind === 'electricity' ? 'Electric utility' : 'Water utility');
        amounts.push(write.amount);
        usageUnits.push(write.kind === 'electricity' ? 'kWh' : 'm³');
        statuses.push(write.status);
        costBearers.push(meta.costBearer);
      }

      const insRes = await client.query<{
        id: string;
        building_id: string;
        room_id: string;
        utility_type: string;
        amount: unknown;
        bill_status: string;
        provider_name: string | null;
        notes: string | null;
      }>(
        `
        INSERT INTO utility_bills (
          building_id,
          room_id,
          utility_type,
          provider_name,
          billing_period_start,
          billing_period_end,
          due_date,
          amount,
          usage_unit,
          allocation_method,
          bill_status,
          notes,
          cost_bearer,
          parenta_txn_id
        )
        SELECT
          v.building_id,
          v.room_id,
          v.utility_type,
          v.provider_name,
          $10::date,
          $11::date,
          $11::date,
          v.amount,
          v.usage_unit,
          'SUBMETERED',
          v.bill_status,
          $12::text,
          v.cost_bearer,
          v.parenta_txn_id
        FROM UNNEST(
          $1::uuid[],
          $2::uuid[],
          $3::text[],
          $4::text[],
          $5::numeric[],
          $6::text[],
          $7::text[],
          $8::text[],
          $9::text[]
        ) AS v(
          building_id,
          room_id,
          utility_type,
          provider_name,
          amount,
          usage_unit,
          bill_status,
          cost_bearer,
          parenta_txn_id
        )
        RETURNING
          id,
          building_id,
          room_id,
          utility_type,
          amount,
          bill_status,
          provider_name,
          notes
        `,
        [
          buildingIds,
          insRoomIds,
          utilityTypes,
          providerNames,
          amounts,
          usageUnits,
          statuses,
          costBearers,
          txnIds,
          params.startDate,
          params.endDate,
          noteValue,
        ]
      );
      created = insRes.rowCount ?? toInsert.length;
      for (const row of insRes.rows) {
        const meta = roomMetaById.get(String(row.room_id));
        if (!meta) continue;
        billsToSync.push({
          utilityBillId: String(row.id),
          utilityType: String(row.utility_type),
          amount: num(row.amount),
          billStatus: String(row.bill_status || 'pending'),
          dueDate: params.endDate,
          providerName:
            String(row.provider_name || '').trim() ||
            (row.utility_type === 'water' ? 'Water utility' : 'Electric utility'),
          buildingId: String(row.building_id || meta.buildingId),
          roomId: String(row.room_id),
          buildingName: meta.buildingName,
          roomNumber: meta.roomNumber,
          notes: row.notes ? String(row.notes) : null,
        });
      }
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  invalidateDashboardCache();

  // Sync affected bills to the hidden Expenses Kanban board after returning the HTTP response
  // so bulk utility saves finish in milliseconds instead of waiting on N pipeline queries.
  if (billsToSync.length > 0) {
    runInBackground(async () => {
      const { ensureUtilityBillPipelineCard } = await import('@/lib/api/pipeline');
      for (const bill of billsToSync) {
        try {
          await ensureUtilityBillPipelineCard(bill);
        } catch (err) {
          console.error('Expenses pipeline sync after utility bill failed:', err);
        }
      }
    });
  }

  return { created, updated, cleared };
}

export interface OpenApartmentPeriodResult {
  monthKey: string;
  periodLabel: string;
  periodShortLabel: string;
  startDate: string;
  endDate: string;
  invoicesCreated: number;
  invoicesSkipped: number;
  occupiedUnits: number;
}

export async function openApartmentBillingPeriod(params: {
  monthKey: string;
  buildingId?: string | null;
}): Promise<OpenApartmentPeriodResult> {
  await loadBillingCycleMode();
  const current = manilaMonthRange();
  const maxOpenKey = maxOpenApartmentMonthKey(current.monthKey);
  if (!/^\d{4}-\d{2}$/.test(params.monthKey) || params.monthKey > maxOpenKey) {
    throw new Error(
      `You can only open through ${rangeFromMonthKey(maxOpenKey).periodLabel}`
    );
  }

  const range = rangeFromMonthKey(params.monthKey);
  const [year, month] = [Number(params.monthKey.slice(0, 4)), Number(params.monthKey.slice(5, 7))];
  const monthIndex = month - 1;
  const periodStart = `${params.monthKey}-01`;
  const periodEndDate = new Date(Date.UTC(year, month, 0));
  const periodEnd = periodEndDate.toISOString().slice(0, 10);
  const issueDate = periodStart;
  const invoiceStatus = initialInvoiceStatusForIssueDate(new Date(year, monthIndex, 1));
  const monthLabel = new Date(Date.UTC(year, monthIndex, 1)).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const noteTag = `[apartment-records-period:${params.monthKey}]`;
  const buildingId = params.buildingId || null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tenantsRes = await client.query(
      `
      SELECT DISTINCT ON (t.id)
        t.id AS tenant_id,
        NULLIF(TRIM(CONCAT(COALESCE(t.first_name, ''), ' ', COALESCE(t.last_name, ''))), '') AS tenant_name,
        tra.room_id,
        tra.start_date,
        tra.monthly_rate,
        tra.billing_cycle_start_day,
        r.room_number,
        b.name AS building_name
      FROM tenant_room_assignments tra
      JOIN tenants t ON t.id = tra.tenant_id
      JOIN rooms r ON r.id = tra.room_id
      JOIN buildings b ON b.id = r.building_id
      WHERE tra.assignment_status = 'active'
        AND COALESCE(t.is_active, true)
        AND COALESCE(r.is_active, true)
        AND COALESCE(b.is_active, true)
        AND COALESCE(r.is_revenue_unit, true) = true
        AND r.room_number !~* '^MO-'
        AND LOWER(TRIM(r.room_number)) <> 'admin'
        AND (tra.end_date IS NULL OR tra.end_date >= $1::date)
        AND tra.start_date <= $2::date
        AND ($3::uuid IS NULL OR b.id = $3)
      ORDER BY t.id, tra.start_date DESC
      `,
      [range.startDate, range.endDate, buildingId]
    );

    const tenants = tenantsRes.rows as Array<{
      tenant_id: string;
      tenant_name: string | null;
      room_id: string;
      start_date: unknown;
      monthly_rate: unknown;
      billing_cycle_start_day: unknown;
      room_number: string;
      building_name: string;
    }>;

    let invoicesCreated = 0;
    let invoicesSkipped = 0;

    if (tenants.length > 0) {
      const tenantIds = tenants.map((t) => String(t.tenant_id));
      const existingRes = await client.query<{ tenant_id: string }>(
        `
        SELECT DISTINCT i.tenant_id
        FROM invoices i
        INNER JOIN invoice_line_items ili
          ON ili.invoice_id = i.id AND ili.item_type = 'rent'
        WHERE i.tenant_id = ANY($1::uuid[])
          AND i.invoice_status <> 'cancelled'
          AND TO_CHAR(COALESCE(i.billing_period_start, i.due_date, i.issue_date), 'YYYY-MM') = $2
        `,
        [tenantIds, params.monthKey]
      );
      const existingTenantSet = new Set(existingRes.rows.map((r) => String(r.tenant_id)));

      // Rent already received for this cycle (recorded without an invoice, e.g. imported ledger)
      // must not come back as a second, unpaid invoice.
      const receivedRes = await client.query<{ tenant_id: string; paid: unknown; advance: unknown }>(
        `
        SELECT p.tenant_id,
               COALESCE(SUM(p.amount) FILTER (WHERE LOWER(p.payment_type) = 'rent'), 0) AS paid,
               COALESCE(SUM(p.amount) FILTER (
                 WHERE LOWER(p.payment_type) = 'advance' OR p.notes ILIKE '%advance%'
               ), 0) AS advance
        FROM payments p
        WHERE p.tenant_id = ANY($1::uuid[])
          AND LOWER(COALESCE(p.payment_status, '')) IN ('completed', 'paid', 'confirmed')
          AND LOWER(COALESCE(p.payment_method, '')) NOT IN ('cheque', 'check')
          AND p.payment_date BETWEEN $2::date AND $3::date
        GROUP BY p.tenant_id
        `,
        [tenantIds, range.startDate, range.endDate]
      );
      const rentReceived = new Map(
        receivedRes.rows.map((r) => [String(r.tenant_id), num(r.paid)])
      );
      const advanceReceived = new Map(
        receivedRes.rows.map((r) => [String(r.tenant_id), num(r.advance)])
      );

      const invTenantIds: string[] = [];
      const invNumbers: string[] = [];
      const invDueDates: string[] = [];
      const invRents: number[] = [];
      const invNotes: string[] = [];

      for (const tenant of tenants) {
        if (existingTenantSet.has(String(tenant.tenant_id))) {
          invoicesSkipped += 1;
          continue;
        }
        const rent = num(tenant.monthly_rate);
        if (rent <= 0) {
          invoicesSkipped += 1;
          continue;
        }
        const rentPaid = rentReceived.get(String(tenant.tenant_id)) ?? 0;
        const advancePaid = advanceReceived.get(String(tenant.tenant_id)) ?? 0;
        // Imported rent is already the record. A new tenant's advance is next cycle's rent,
        // so this cycle must not grow an unpaid invoice the sheet does not have.
        if (rentPaid >= rent - 0.01 || (advancePaid > 0 && rentPaid <= 0.01)) {
          invoicesSkipped += 1;
          continue;
        }

        const rentDueDay = resolveRentDueDay({
          billingCycleStartDay:
            tenant.billing_cycle_start_day != null
              ? Number(tenant.billing_cycle_start_day)
              : null,
          startDate:
            tenant.start_date instanceof Date ? tenant.start_date : String(tenant.start_date || ''),
          fallbackDay: 5,
        });
        const dueDate = dueDateForBillingMonth(year, monthIndex, rentDueDay);
        const dueDateIso = `${dueDate.getFullYear()}-${String(dueDate.getMonth() + 1).padStart(2, '0')}-${String(dueDate.getDate()).padStart(2, '0')}`;
        const invoiceNumber = `INV-AR-${params.monthKey.replace('-', '')}-${String(tenant.room_number)
          .replace(/[^a-zA-Z0-9]/g, '')
          .slice(0, 12)
          .toUpperCase()}-${tenant.tenant_id.replace(/-/g, '').slice(0, 8)}`;

        invTenantIds.push(tenant.tenant_id);
        invNumbers.push(invoiceNumber);
        invDueDates.push(dueDateIso);
        invRents.push(rent);
        invNotes.push(
          `Monthly rent ${monthLabel} · ${String(tenant.building_name || '').trim()} ${tenant.room_number} ${noteTag}`
        );
      }

      if (invTenantIds.length > 0) {
        const insertedInvoices = await client.query<{ id: string; subtotal: unknown }>(
          `
          INSERT INTO invoices (
            tenant_id,
            invoice_number,
            issue_date,
            due_date,
            billing_period_start,
            billing_period_end,
            subtotal,
            tax_amount,
            total_amount,
            amount_paid,
            invoice_status,
            bill_status,
            notes
          )
          SELECT
            v.tenant_id,
            v.invoice_number,
            $6::date,
            v.due_date,
            $7::date,
            $8::date,
            v.rent,
            0,
            v.rent,
            0,
            $9::text,
            'UNPAID',
            v.notes
          FROM UNNEST(
            $1::uuid[],
            $2::text[],
            $3::date[],
            $4::numeric[],
            $5::text[]
          ) AS v(tenant_id, invoice_number, due_date, rent, notes)
          RETURNING id, subtotal
          `,
          [
            invTenantIds,
            invNumbers,
            invDueDates,
            invRents,
            invNotes,
            issueDate,
            periodStart,
            periodEnd,
            invoiceStatus,
          ]
        );

        const lineInvoiceIds = insertedInvoices.rows.map((r) => r.id);
        const linePrices = insertedInvoices.rows.map((r) => num(r.subtotal));
        await client.query(
          `
          INSERT INTO invoice_line_items (
            invoice_id, description, quantity, unit_price, item_type
          )
          SELECT
            v.invoice_id,
            $3::text,
            1,
            v.unit_price,
            'rent'
          FROM UNNEST($1::uuid[], $2::numeric[]) AS v(invoice_id, unit_price)
          `,
          [lineInvoiceIds, linePrices, `Monthly Rent - ${monthLabel}`]
        );

        invoicesCreated = insertedInvoices.rows.length;
      }
    }

    await client.query('COMMIT');
    invalidateDashboardCache();

    return {
      monthKey: range.monthKey,
      periodLabel: range.periodLabel,
      periodShortLabel: periodShortLabel(range.startDate, range.endDate),
      startDate: range.startDate,
      endDate: range.endDate,
      invoicesCreated,
      invoicesSkipped,
      occupiedUnits: tenants.length,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

