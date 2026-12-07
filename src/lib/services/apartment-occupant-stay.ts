/**
 * One stay on Apartment records: a single lease and everything that happened in the unit
 * between move-in and move-out. The drawer, the PDF, and the Excel file all read this object.
 * They do not query again.
 *
 * The date window is `start_date` through `end_date`, or through today when the stay is still
 * open. Every module query uses that same window.
 */

import pool from '@/lib/db';
import { monthKeyForDate } from '@/lib/billing-cycle';
import { loadBillingCycleMode } from '@/lib/billing-cycle-settings';
import { rangeFromMonthKey } from '@/lib/billing-period-range';
import { round2 } from '@/lib/apartment-records-figures';
import { getRoomAssignmentHistory } from '@/lib/api/rooms';
import {
  withOccupancyHistoryBadges,
  type OccupancyHistoryBadge,
} from '@/lib/occupancy/history-badge';
import {
  expenseLiveSql,
  isCashAllowanceCategory,
  utilityBillLiveSql,
} from '@/lib/services/period-money-rules';
import {
  formatActivityDescription,
  formatActorName,
  getActionTitle,
} from '@/lib/services/activity-taxonomy';
import { manilaToday } from '@/lib/services/unit-lease-service';

export const STAY_CHANGE_LIMIT = 200;

const EXPENSE_LIVE = expenseLiveSql('e');
const UTILITY_LIVE = utilityBillLiveSql('ub');

export interface StayWindow {
  /** Inclusive YYYY-MM-DD. */
  start: string;
  /** Inclusive YYYY-MM-DD. */
  end: string;
}

export interface StayScope {
  assignmentId: string;
  tenantId: string;
  roomId: string;
  window: StayWindow;
}

export type StayLineKind = 'line' | 'deduct' | 'total' | 'note';

export interface StayStatementLine {
  label: string;
  /** Null on a note that carries no charge, such as a waived late fee. */
  amount: number | null;
  kind: StayLineKind;
}

export interface StayCycle {
  monthKey: string;
  periodLabel: string;
  dueDate: string | null;
  electric: number | null;
  water: number | null;
  rent: number | null;
}

export interface UnitOccupantSummary {
  assignmentId: string;
  tenantId: string | null;
  name: string;
  phone: string | null;
  startDate: string | null;
  endDate: string | null;
  monthlyRent: number;
  badge: OccupancyHistoryBadge;
}

export interface StayPaymentInput {
  id: string;
  assignmentId?: string | null;
  tenantId?: string | null;
  roomId?: string | null;
  amount: number;
  paymentType: string;
  paymentDate: string | null;
  paymentStatus?: string | null;
  paymentMethod?: string | null;
  notes?: string | null;
  reference?: string | null;
}

export interface StayExpenseInput {
  id: string;
  roomId?: string | null;
  amount: number;
  expenseDate: string | null;
  category?: string | null;
  description?: string | null;
}

export interface StayDocumentInput {
  id: string;
  tenantId?: string | null;
  roomId?: string | null;
  createdAt?: string | null;
  documentType?: string | null;
  documentName?: string | null;
}

export interface StayInvoiceInput {
  id: string;
  invoiceNumber?: string | null;
  totalAmount: number;
  amountPaid?: number;
  balanceDue?: number | null;
  dueDate?: string | null;
  issueDate?: string | null;
  billingPeriodStart?: string | null;
  billingPeriodEnd?: string | null;
  itemType?: string | null;
  status?: string | null;
}

export interface StayUtilityInput {
  id: string;
  utilityType: string;
  amount: number;
  dueDate?: string | null;
  billingPeriodStart?: string | null;
  billingPeriodEnd?: string | null;
  billStatus?: string | null;
}

export interface StayDepositInput {
  id: string;
  amount: number;
  transactionType: string;
  transactionDate?: string | null;
  description?: string | null;
}

export interface StayLateFeeInput {
  id: string;
  invoiceId: string;
  /** The invoice raised for the penalty, when one exists. It is not also counted as rent. */
  feeInvoiceId?: string | null;
  feeAmount: number;
  status: string;
  waivedReason?: string | null;
}

export interface StayMoveOutMoney {
  depositDeductionAmount?: number | null;
  depositReturnAmount?: number | null;
}

export interface StayAssemblyInput {
  scope: StayScope;
  payments: StayPaymentInput[];
  expenses: StayExpenseInput[];
  documents: StayDocumentInput[];
  invoices: StayInvoiceInput[];
  utilities: StayUtilityInput[];
  deposits: StayDepositInput[];
  lateFees: StayLateFeeInput[];
  moveOut: StayMoveOutMoney | null;
}

export interface AssembledStay {
  lines: StayStatementLine[];
  cycles: StayCycle[];
  payments: StayPaymentInput[];
  expenses: StayExpenseInput[];
  documents: StayDocumentInput[];
}

export interface StayDocument {
  id: string;
  name: string;
  type: string | null;
  date: string | null;
  href: string;
}

export interface StayLeaseEvent {
  id: string;
  kind: 'reservation' | 'renewal' | 'signature';
  date: string | null;
  title: string;
  detail: string | null;
}

export interface StayMoveOut {
  id: string;
  lastDay: string | null;
  status: string;
  inspectionResult: string | null;
  depositReturned: number | null;
  depositDeducted: number | null;
  deductionReason: string | null;
  items: Array<{ id: string; label: string; finding: string | null; deduction: number }>;
}

export interface StayMaintenance {
  id: string;
  title: string;
  status: string;
  priority: string | null;
  requestDate: string | null;
}

export interface StayPerson {
  id: string;
  name: string;
  relationship: string | null;
  moveIn: string | null;
  moveOut: string | null;
}

export interface StayAsset {
  id: string;
  name: string;
  type: string | null;
  assignedOn: string | null;
  returnedOn: string | null;
  status: string | null;
}

export interface StayTask {
  id: string;
  title: string;
  status: string;
  dueDate: string | null;
}

export interface StayNote {
  id: string;
  kind: 'unit' | 'communication' | 'entity';
  date: string | null;
  title: string;
  body: string;
}

export interface StayChange {
  id: string;
  createdAt: string;
  actorName: string;
  title: string;
  description: string;
  detail: string | null;
}

export interface StayCredit {
  id: string;
  amount: number;
  source: string | null;
  description: string | null;
  status: string | null;
  date: string | null;
}

export interface OccupantStay {
  assignmentId: string;
  tenantId: string;
  roomId: string;
  unit: string;
  buildingName: string;
  name: string;
  phone: string | null;
  email: string | null;
  startDate: string;
  endDate: string | null;
  window: StayWindow;
  monthlyRent: number;
  leaseNote: string | null;
  badge: OccupancyHistoryBadge;
  statement: StayStatementLine[];
  cycles: StayCycle[];
  payments: StayPaymentInput[];
  deposits: StayDepositInput[];
  credits: StayCredit[];
  invoices: StayInvoiceInput[];
  utilities: StayUtilityInput[];
  expenses: StayExpenseInput[];
  documents: StayDocument[];
  leaseEvents: StayLeaseEvent[];
  moveOut: StayMoveOut | null;
  maintenance: StayMaintenance[];
  people: StayPerson[];
  assets: StayAsset[];
  tasks: StayTask[];
  notes: StayNote[];
  changes: StayChange[];
  changesTruncated: boolean;
}

/** A DATE from Postgres is UTC midnight. A timestamp uses the local calendar day. */
export function isoDay(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const iso = value.match(/^(\d{4}-\d{2}-\d{2})/);
    return iso ? iso[1] : null;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    if (value.toISOString().endsWith('T00:00:00.000Z')) {
      return value.toISOString().slice(0, 10);
    }
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return null;
}

/**
 * The inclusive dates every stay query uses. An open lease runs through `today`
 * (Manila) when the caller does not pass an end date.
 */
export function stayWindow(
  startDate: string | Date | null | undefined,
  endDate: string | Date | null | undefined,
  today?: string
): StayWindow {
  const fallback = isoDay(today) ?? '1970-01-01';
  const start = isoDay(startDate) ?? fallback;
  let end = isoDay(endDate) ?? fallback;
  if (end < start) end = start;
  return { start, end };
}

export function dateInWindow(day: string | Date | null | undefined, window: StayWindow): boolean {
  const iso = isoDay(day);
  if (!iso) return false;
  return iso >= window.start && iso <= window.end;
}

/** True when [start, end] overlaps the stay. A missing end is the start (one day). */
export function rangesOverlap(
  start: string | Date | null | undefined,
  end: string | Date | null | undefined,
  window: StayWindow
): boolean {
  const from = isoDay(start);
  const to = isoDay(end) ?? from;
  if (!from || !to) return false;
  const lo = from <= to ? from : to;
  const hi = from <= to ? to : from;
  return lo <= window.end && hi >= window.start;
}

function blankId(value: string | null | undefined): boolean {
  return value == null || String(value).trim() === '';
}

/**
 * A payment belongs to the stay when its date is inside the window and it is this lease,
 * or it never received an assignment id and the tenant, unit, and date still match.
 * A payment after move-out is left out even when it still carries this assignment id.
 */
export function paymentInStay(payment: StayPaymentInput, scope: StayScope): boolean {
  if (!dateInWindow(payment.paymentDate, scope.window)) return false;
  if (payment.assignmentId && payment.assignmentId === scope.assignmentId) return true;
  if (!blankId(payment.assignmentId)) return false;
  return payment.tenantId === scope.tenantId && payment.roomId === scope.roomId;
}

/** A unit expense inside the stay. A building expense with no unit is left out. */
export function expenseInStay(expense: StayExpenseInput, scope: StayScope): boolean {
  if (!expense.roomId || expense.roomId !== scope.roomId) return false;
  return dateInWindow(expense.expenseDate, scope.window);
}

/**
 * A document for this tenant dated inside the stay, tagged to this unit or to no unit.
 * A file tagged to a different unit is left out. A lease agreement with no unit is included.
 */
export function documentInStay(document: StayDocumentInput, scope: StayScope): boolean {
  if (document.tenantId !== scope.tenantId) return false;
  if (!dateInWindow(document.createdAt, scope.window)) return false;
  if (blankId(document.roomId)) return true;
  return document.roomId === scope.roomId;
}

function money(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return round2(n);
}

function collectedStatus(status: string | null | undefined): boolean {
  const s = String(status || '').toLowerCase();
  return s === 'paid' || s === 'completed' || s === 'confirmed';
}

function isCheque(method: string | null | undefined): boolean {
  const s = String(method || '').toLowerCase();
  return s === 'cheque' || s === 'check';
}

type ReceiptBucket = 'rent' | 'electric' | 'water' | 'advance' | 'deposit' | 'utility' | 'other';

function receiptBucket(type: string, notes: string | null | undefined): ReceiptBucket {
  const t = String(type || '').toLowerCase();
  const n = String(notes || '').toLowerCase();
  if (t === 'rent') return 'rent';
  if (t === 'advance' || t.includes('advance')) return 'advance';
  if (t.includes('deposit')) return 'deposit';
  if (t === 'electric' || t === 'electricity') return 'electric';
  if (t === 'water') return 'water';
  if (t === 'utility' || t.includes('util')) {
    if (n.includes('water') && !n.includes('electric')) return 'water';
    if (n.includes('electric')) return 'electric';
    return 'utility';
  }
  return 'other';
}

function chargeKind(itemType: string | null | undefined): 'rent' | 'electric' | 'water' | 'late' | 'other' {
  const t = String(itemType || 'rent').toLowerCase();
  if (t.includes('electric')) return 'electric';
  if (t.includes('water')) return 'water';
  if (t.includes('late') || t.includes('penalt')) return 'late';
  if (t.includes('util')) return 'other';
  return 'rent';
}

function utilityKind(type: string): 'electric' | 'water' | null {
  const t = type.toLowerCase();
  if (t === 'electric' || t === 'electricity') return 'electric';
  if (t === 'water') return 'water';
  return null;
}

function billUnpaid(status: string | null | undefined): boolean {
  const s = String(status || 'pending').toLowerCase();
  return s !== 'paid' && s !== 'completed' && s !== 'confirmed' && s !== 'cancelled';
}

function invoiceOverlaps(invoice: StayInvoiceInput, window: StayWindow): boolean {
  const start = invoice.billingPeriodStart || invoice.dueDate || invoice.issueDate;
  const end = invoice.billingPeriodEnd || invoice.dueDate || invoice.issueDate || start;
  return rangesOverlap(start, end, window);
}

function utilityOverlaps(bill: StayUtilityInput, window: StayWindow): boolean {
  return rangesOverlap(bill.billingPeriodStart, bill.billingPeriodEnd || bill.dueDate, window);
}

function sumOrNull(values: number[]): number | null {
  if (values.length === 0) return null;
  return round2(values.reduce((sum, value) => sum + value, 0));
}

function addMonths(year: number, month: number, step: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + step;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function cyclesCovering(window: StayWindow): StayCycle[] {
  const startKey = monthKeyForDate(window.start);
  const endKey = monthKeyForDate(window.end);
  if (!startKey || !endKey) return [];
  const cycles: StayCycle[] = [];
  let year = Number(startKey.slice(0, 4));
  let month = Number(startKey.slice(5, 7));
  for (let guard = 0; guard < 240; guard += 1) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    const range = rangeFromMonthKey(key);
    cycles.push({
      monthKey: range.monthKey,
      periodLabel: range.periodLabel,
      dueDate: null,
      electric: null,
      water: null,
      rent: null,
    });
    if (key === endKey) break;
    const next = addMonths(year, month, 1);
    year = next.year;
    month = next.month;
  }
  return cycles;
}

function line(label: string, amount: number, kind: StayLineKind = 'line'): StayStatementLine {
  return { label, amount: round2(amount), kind };
}

/**
 * Turns the rows that fall inside the window into the period statement and the cycle ledger.
 * Late fees sit on Billed. A move-out deduction is a note under Held and is not a second deposit total.
 */
export function assembleStayStatement(input: StayAssemblyInput): AssembledStay {
  const { scope } = input;
  const payments = input.payments.filter((payment) => paymentInStay(payment, scope));
  const expenses = input.expenses.filter(
    (expense) => expenseInStay(expense, scope) && !isCashAllowanceCategory(expense.category)
  );
  const documents = input.documents.filter((document) => documentInStay(document, scope));
  const invoices = input.invoices.filter(
    (invoice) => String(invoice.status || '').toLowerCase() !== 'cancelled' && invoiceOverlaps(invoice, scope.window)
  );
  const utilities = input.utilities.filter(
    (bill) => String(bill.billStatus || '').toLowerCase() !== 'cancelled' && utilityOverlaps(bill, scope.window)
  );
  const deposits = input.deposits.filter((deposit) => dateInWindow(deposit.transactionDate, scope.window));
  const invoiceIds = new Set(invoices.map((invoice) => invoice.id));
  const lateFees = input.lateFees.filter((fee) => invoiceIds.has(fee.invoiceId));
  const feeInvoiceIds = new Set(
    lateFees.map((fee) => fee.feeInvoiceId).filter((id): id is string => Boolean(id))
  );

  const received = { rent: 0, electric: 0, water: 0, advance: 0, deposit: 0, utility: 0 };
  for (const payment of payments) {
    if (!collectedStatus(payment.paymentStatus) || isCheque(payment.paymentMethod)) continue;
    const bucket = receiptBucket(payment.paymentType, payment.notes);
    if (bucket === 'other') continue;
    received[bucket] = round2(received[bucket] + money(payment.amount));
  }
  const collection = round2(
    received.rent + received.electric + received.water + received.advance + received.deposit + received.utility
  );
  const expenseTotal = round2(expenses.reduce((sum, expense) => sum + money(expense.amount), 0));

  let rentCharged = 0;
  let pending = 0;
  for (const invoice of invoices) {
    const kind = chargeKind(invoice.itemType);
    if (kind === 'rent' && !feeInvoiceIds.has(invoice.id)) {
      rentCharged = round2(rentCharged + money(invoice.totalAmount));
    }
    const balance = invoice.balanceDue == null ? 0 : money(invoice.balanceDue);
    if (balance > 0) pending = round2(pending + balance);
  }
  let electricCharged = 0;
  let waterCharged = 0;
  for (const bill of utilities) {
    const kind = utilityKind(bill.utilityType);
    if (kind === 'electric') electricCharged = round2(electricCharged + money(bill.amount));
    if (kind === 'water') waterCharged = round2(waterCharged + money(bill.amount));
    if (billUnpaid(bill.billStatus)) pending = round2(pending + money(bill.amount));
  }

  let lateCharged = 0;
  const waived: StayLateFeeInput[] = [];
  for (const fee of lateFees) {
    if (String(fee.status || '').toLowerCase() === 'waived') {
      waived.push(fee);
      continue;
    }
    lateCharged = round2(lateCharged + money(fee.feeAmount));
  }
  const billed = round2(rentCharged + electricCharged + waterCharged + lateCharged);

  let depositCollected = 0;
  let applied = 0;
  let refunded = 0;
  let adjustment = 0;
  for (const deposit of deposits) {
    const type = String(deposit.transactionType || '').toLowerCase();
    const amount = money(deposit.amount);
    if (type === 'deposit') depositCollected = round2(depositCollected + amount);
    else if (type === 'applied') applied = round2(applied + amount);
    else if (type === 'refund') refunded = round2(refunded + amount);
    else if (type === 'adjustment') adjustment = round2(adjustment + amount);
  }
  const kept = round2(adjustment < 0 ? -adjustment : 0);
  const depositBalance = round2(depositCollected - applied - refunded + adjustment);
  const deducted = round2(Math.max(0, money(input.moveOut?.depositDeductionAmount)));

  const lines: StayStatementLine[] = [
    line('Rent received', received.rent),
    line('Electric received', received.electric),
    line('Water received', received.water),
    line('Advance received', received.advance),
    line('Deposits received', received.deposit),
  ];
  if (received.utility !== 0) lines.push(line('Utilities received', received.utility));
  lines.push(
    line('Collection', collection),
    line('Less expenses', expenseTotal, 'deduct'),
    line('Net', round2(collection - expenseTotal), 'total'),
    line('Rent charged', rentCharged),
    line('Electric charged', electricCharged),
    line('Water charged', waterCharged)
  );
  if (lateCharged !== 0) lines.push(line('Late fee', lateCharged));
  lines.push(line('Billed', billed), line('Still pending', pending));
  for (const fee of waived) {
    const reason = fee.waivedReason?.trim();
    lines.push({
      label: reason ? `Late fee waived — ${reason}` : 'Late fee waived',
      amount: null,
      kind: 'note',
    });
  }
  lines.push(line('Deposit collected', depositCollected), line('Deposit balance', depositBalance, 'total'));
  if (applied > 0) lines.push({ label: 'Applied', amount: applied, kind: 'note' });
  if (refunded > 0) lines.push({ label: 'Refunded', amount: refunded, kind: 'note' });
  if (kept > 0 && kept !== deducted) lines.push({ label: 'Kept', amount: kept, kind: 'note' });
  if (deducted > 0) lines.push({ label: 'Deposit deducted', amount: deducted, kind: 'note' });
  const returned = money(input.moveOut?.depositReturnAmount);
  if (returned > 0 && returned !== refunded) {
    lines.push({ label: 'Deposit returned', amount: returned, kind: 'note' });
  }

  const cycles = cyclesCovering(scope.window).map((cycle) => {
    const cycleWindow: StayWindow = {
      start: rangeFromMonthKey(cycle.monthKey).startDate,
      end: rangeFromMonthKey(cycle.monthKey).endDate,
    };
    const rentInvoices = invoices.filter(
      (invoice) =>
        chargeKind(invoice.itemType) === 'rent' &&
        !feeInvoiceIds.has(invoice.id) &&
        invoiceOverlaps(invoice, cycleWindow)
    );
    const rentPayments = payments.filter(
      (payment) =>
        receiptBucket(payment.paymentType, payment.notes) === 'rent' &&
        collectedStatus(payment.paymentStatus) &&
        !isCheque(payment.paymentMethod) &&
        dateInWindow(payment.paymentDate, cycleWindow)
    );
    const electricBills = utilities.filter(
      (bill) => utilityKind(bill.utilityType) === 'electric' && utilityOverlaps(bill, cycleWindow)
    );
    const waterBills = utilities.filter(
      (bill) => utilityKind(bill.utilityType) === 'water' && utilityOverlaps(bill, cycleWindow)
    );
    const due =
      rentInvoices.map((invoice) => isoDay(invoice.dueDate)).find((day): day is string => Boolean(day)) ??
      [...electricBills, ...waterBills]
        .map((bill) => isoDay(bill.dueDate))
        .find((day): day is string => Boolean(day)) ??
      null;
    return {
      ...cycle,
      dueDate: due,
      electric: sumOrNull(electricBills.map((bill) => money(bill.amount))),
      water: sumOrNull(waterBills.map((bill) => money(bill.amount))),
      rent: sumOrNull(
        rentInvoices.length > 0
          ? rentInvoices.map((invoice) => money(invoice.totalAmount))
          : rentPayments.map((payment) => money(payment.amount))
      ),
    };
  });

  return { lines, cycles, payments, expenses, documents };
}

function text(value: unknown): string | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

interface AssignmentRow {
  id: string;
  tenant_id: string;
  room_id: string;
  start_date: string | Date | null;
  end_date: string | Date | null;
  monthly_rate: unknown;
  deposit_paid: unknown;
  assignment_status: string | null;
  notes: string | null;
  display_name: string | null;
  display_phone: string | null;
  display_email: string | null;
  live_tenant_id: string | null;
  room_number: string | null;
  building_name: string | null;
}

const ASSIGNMENT_SQL = `
  SELECT
    tra.id::text,
    tra.tenant_id::text,
    tra.room_id::text,
    tra.start_date,
    tra.end_date,
    tra.monthly_rate,
    tra.deposit_paid,
    tra.assignment_status,
    tra.notes,
    COALESCE(
      NULLIF(tra.tenant_name_snapshot, ''),
      TRIM(CONCAT(COALESCE(t.first_name, ''), ' ', COALESCE(t.last_name, '')))
    ) AS display_name,
    COALESCE(NULLIF(tra.tenant_phone_snapshot, ''), t.phone) AS display_phone,
    COALESCE(NULLIF(tra.tenant_email_snapshot, ''), t.email) AS display_email,
    t.id::text AS live_tenant_id,
    r.room_number,
    b.name AS building_name
  FROM tenant_room_assignments tra
  LEFT JOIN tenants t ON t.id = tra.tenant_id
  JOIN rooms r ON r.id = tra.room_id
  JOIN buildings b ON b.id = r.building_id
  WHERE tra.id = $1::uuid
`;

interface RoomHistoryRow {
  id: unknown;
  live_tenant_id?: unknown;
  tenant_id?: unknown;
  display_name?: unknown;
  display_phone?: unknown;
  start_date?: unknown;
  end_date?: unknown;
  monthly_rate?: unknown;
  assignment_status?: unknown;
}

/** Names, dates, rent, and the room-page badge. No money and no files. */
export async function listUnitOccupants(roomId: string): Promise<UnitOccupantSummary[]> {
  const history = (await getRoomAssignmentHistory(roomId)) as unknown as RoomHistoryRow[];
  const badged = withOccupancyHistoryBadges(
    history.map((row) => ({
      id: String(row.id),
      tenantId: (row.live_tenant_id as string | null) ?? (row.tenant_id as string | null),
      tenantName: (row.display_name as string | null) ?? null,
      startDate: (row.start_date as string | Date | null) ?? null,
      endDate: (row.end_date as string | Date | null) ?? null,
      assignmentStatus: String(row.assignment_status || ''),
    }))
  );
  const badgeById = new Map(badged.map((item) => [item.id, item.occupancyBadge]));
  return history.map((row) => ({
    assignmentId: String(row.id),
    tenantId: (row.live_tenant_id as string | null) ?? (row.tenant_id as string | null),
    name: text(row.display_name) || 'Tenant',
    phone: text(row.display_phone),
    startDate: isoDay(row.start_date),
    endDate: isoDay(row.end_date),
    monthlyRent: money(row.monthly_rate),
    badge: badgeById.get(String(row.id)) ?? 'terminated',
  }));
}

/** The stay, or null when the lease does not exist. */
export async function getOccupantStay(assignmentId: string): Promise<OccupantStay | null> {
  await loadBillingCycleMode();
  const found = await pool.query<AssignmentRow>(ASSIGNMENT_SQL, [assignmentId]);
  const lease = found.rows[0];
  if (!lease) return null;

  const window = stayWindow(lease.start_date, lease.end_date, manilaToday());
  const scope: StayScope = {
    assignmentId: lease.id,
    tenantId: lease.tenant_id,
    roomId: lease.room_id,
    window,
  };
  // One parameter list for every module query. Postgres refuses a bound value the
  // statement never mentions, so a query that does not filter on the lease, the
  // person, or the unit still names that value (`IS NOT DISTINCT FROM` itself).
  const args = [scope.assignmentId, scope.tenantId, scope.roomId, window.start, window.end];

  const [
    siblingRows,
    paymentRows,
    depositRows,
    creditRows,
    invoiceRows,
    documentRows,
    signatureRows,
    utilityRows,
    expenseRows,
    maintenanceRows,
    peopleRows,
    assetRows,
    taskRows,
    noteRows,
    communicationRows,
    entityRows,
    lateFeeRows,
    moveOutRows,
    inspectionRows,
    reservationRows,
    renewalRows,
    changeRows,
  ] = await Promise.all([
    pool.query(
      `SELECT tra.id::text, tra.tenant_id::text, tra.start_date, tra.end_date, tra.assignment_status,
              COALESCE(
                NULLIF(tra.tenant_name_snapshot, ''),
                TRIM(CONCAT(COALESCE(t.first_name, ''), ' ', COALESCE(t.last_name, '')))
              ) AS tenant_name
       FROM tenant_room_assignments tra
       LEFT JOIN tenants t ON t.id = tra.tenant_id
       WHERE tra.room_id = $1::uuid`,
      [scope.roomId]
    ),
    pool.query(
      `SELECT p.id::text, p.assignment_id::text, p.tenant_id::text, p.room_id::text,
              p.amount, p.payment_type, p.payment_method, p.payment_status,
              p.payment_date, p.notes, p.reference_number
       FROM payments p
       WHERE p.payment_date BETWEEN $4::date AND $5::date
         AND (
           p.assignment_id = $1::uuid
           OR (
             p.assignment_id IS NULL
             AND p.tenant_id = $2::uuid
             AND p.room_id = $3::uuid
           )
         )
       ORDER BY p.payment_date, p.id`,
      args
    ),
    pool.query(
      `SELECT dl.id::text, dl.amount, dl.transaction_type, dl.transaction_date, dl.description
       FROM deposit_ledger dl
       LEFT JOIN payments p ON p.id = dl.payment_id
       WHERE dl.tenant_id = $2::uuid
         AND dl.transaction_date BETWEEN $4::date AND $5::date
         AND (
           p.assignment_id = $1::uuid
           OR (
             p.id IS NOT NULL
             AND p.assignment_id IS NULL
             AND p.tenant_id = $2::uuid
             AND p.room_id = $3::uuid
           )
           OR (
             p.id IS NULL
             AND dl.transaction_type IN ('applied', 'refund', 'adjustment')
           )
         )
       ORDER BY dl.transaction_date, dl.id`,
      args
    ),
    pool.query(
      `SELECT tc.id::text, tc.amount, tc.source, tc.description, tc.status, tc.created_at
       FROM tenant_credits tc
       LEFT JOIN payments p ON p.id = tc.payment_id
       WHERE tc.tenant_id = $2::uuid
         AND (
           p.assignment_id = $1::uuid
           OR (
             p.assignment_id IS NULL
             AND p.tenant_id = $2::uuid
             AND p.room_id = $3::uuid
             AND p.payment_date BETWEEN $4::date AND $5::date
           )
           OR (
             tc.payment_id IS NULL
             AND tc.created_at::date BETWEEN $4::date AND $5::date
           )
         )
       ORDER BY tc.created_at, tc.id`,
      args
    ),
    pool.query(
      `SELECT i.id::text, i.invoice_number, i.issue_date, i.due_date,
              i.billing_period_start, i.billing_period_end,
              i.total_amount, i.amount_paid, i.balance_due, i.invoice_status,
              (
                SELECT LOWER(COALESCE(ili.item_type, 'rent'))
                FROM invoice_line_items ili
                WHERE ili.invoice_id = i.id
                ORDER BY ili.created_at, ili.id
                LIMIT 1
              ) AS item_type
       FROM invoices i
       WHERE $1::uuid IS NOT NULL
         AND $3::uuid IS NOT DISTINCT FROM $3::uuid
         AND i.tenant_id = $2::uuid
         AND i.invoice_status IS DISTINCT FROM 'cancelled'
         AND COALESCE(i.billing_period_start, i.issue_date, i.due_date) <= $5::date
         AND COALESCE(i.billing_period_end, i.due_date, i.issue_date) >= $4::date
       ORDER BY i.due_date, i.id`,
      args
    ),
    pool.query(
      `SELECT d.id::text, d.tenant_id::text, d.room_id::text, d.document_name, d.document_type, d.created_at
       FROM documents d
       WHERE $1::uuid IS NOT NULL
         AND d.tenant_id = $2::uuid
         AND (d.room_id = $3::uuid OR d.room_id IS NULL)
         AND d.created_at::date BETWEEN $4::date AND $5::date
       ORDER BY d.created_at, d.id`,
      args
    ),
    pool.query(
      `SELECT e.id::text, e.document_id::text, e.signer_role, e.signer_name, e.signed_at, d.document_name
       FROM lease_signature_events e
       JOIN documents d ON d.id = e.document_id
       WHERE $1::uuid IS NOT NULL
         AND d.tenant_id = $2::uuid
         AND (d.room_id = $3::uuid OR d.room_id IS NULL)
         AND d.created_at::date BETWEEN $4::date AND $5::date
       ORDER BY e.signed_at, e.id`,
      args
    ),
    pool.query(
      `SELECT ub.id::text, ub.utility_type, ub.amount, ub.due_date,
              ub.billing_period_start, ub.billing_period_end, ub.bill_status
       FROM utility_bills ub
       WHERE $1::uuid IS NOT NULL
         AND $2::uuid IS NOT DISTINCT FROM $2::uuid
         AND ub.room_id = $3::uuid
         AND ub.parent_bill_id IS NULL
         AND ub.billing_period_start <= $5::date
         AND ub.billing_period_end >= $4::date
         AND ${UTILITY_LIVE}
       ORDER BY ub.billing_period_start, ub.id`,
      args
    ),
    pool.query(
      `SELECT e.id::text, e.room_id::text, e.amount, e.expense_date, e.category, e.description
       FROM expenses e
       WHERE $1::uuid IS NOT NULL
         AND $2::uuid IS NOT DISTINCT FROM $2::uuid
         AND e.room_id = $3::uuid
         AND e.expense_date BETWEEN $4::date AND $5::date
         AND ${EXPENSE_LIVE}
       ORDER BY e.expense_date, e.id`,
      args
    ),
    pool.query(
      `SELECT id::text, title, status, priority, request_date
       FROM maintenance_requests
       WHERE $1::uuid IS NOT NULL
         AND tenant_id = $2::uuid
         AND room_id = $3::uuid
         AND request_date::date BETWEEN $4::date AND $5::date
       ORDER BY request_date, id`,
      args
    ),
    pool.query(
      `SELECT id::text, first_name, last_name, relationship_to_tenant, move_in_date, move_out_date
       FROM occupants
       WHERE $1::uuid IS NOT NULL
         AND tenant_id = $2::uuid
         AND room_id = $3::uuid
         AND COALESCE(move_in_date, $4::date) <= $5::date
         AND COALESCE(move_out_date, $5::date) >= $4::date
       ORDER BY move_in_date NULLS LAST, first_name`,
      args
    ),
    pool.query(
      `SELECT aa.id::text, a.asset_name, a.asset_type, aa.assignment_date, aa.return_date, aa.assignment_status
       FROM asset_assignments aa
       JOIN assets a ON a.id = aa.asset_id
       WHERE $1::uuid IS NOT NULL
         AND aa.tenant_id = $2::uuid
         AND aa.room_id = $3::uuid
         AND aa.assignment_date <= $5::date
         AND COALESCE(aa.return_date, $5::date) >= $4::date
       ORDER BY aa.assignment_date, a.asset_name`,
      args
    ),
    pool.query(
      `SELECT c.id::text, c.title, c.card_status, c.due_at
       FROM pipeline_cards c
       WHERE c.assignment_id = $1::uuid
       ORDER BY c.created_at, c.id`,
      [scope.assignmentId]
    ),
    pool.query(
      `SELECT id::text, period_start, period_end, body, created_at
       FROM apartment_period_notes
       WHERE $1::uuid IS NOT NULL
         AND $2::uuid IS NOT DISTINCT FROM $2::uuid
         AND room_id = $3::uuid
         AND period_start <= $5::date
         AND period_end >= $4::date
       ORDER BY period_start, id`,
      args
    ),
    pool.query(
      `SELECT id::text, communication_type, subject, message, direction, communication_date
       FROM communications
       WHERE $1::uuid IS NOT NULL
         AND $3::uuid IS NOT DISTINCT FROM $3::uuid
         AND tenant_id = $2::uuid
         AND communication_date::date BETWEEN $4::date AND $5::date
       ORDER BY communication_date, id`,
      args
    ),
    pool.query(
      `SELECT n.id::text, n.entity_type, n.body, n.created_at
       FROM entity_notes n
       WHERE (n.entity_type = 'tenant' AND n.entity_id = $2::uuid)
          OR (n.entity_type = 'lease' AND n.entity_id = $1::uuid)
          OR (
            n.entity_type = 'payment'
            AND n.entity_id IN (
              SELECT p.id FROM payments p
              WHERE p.payment_date BETWEEN $4::date AND $5::date
                AND (
                  p.assignment_id = $1::uuid
                  OR (p.assignment_id IS NULL AND p.tenant_id = $2::uuid AND p.room_id = $3::uuid)
                )
            )
          )
          OR (
            n.entity_type = 'document'
            AND n.entity_id IN (
              SELECT d.id FROM documents d
              WHERE d.tenant_id = $2::uuid
                AND (d.room_id = $3::uuid OR d.room_id IS NULL)
                AND d.created_at::date BETWEEN $4::date AND $5::date
            )
          )
       ORDER BY n.created_at, n.id`,
      args
    ),
    pool.query(
      `SELECT lfa.id::text, lfa.invoice_id::text, lfa.late_fee_invoice_id::text, lfa.fee_amount, lfa.status, lfa.waived_reason
       FROM late_fee_applications lfa
       JOIN invoices i ON i.id = lfa.invoice_id
       WHERE $1::uuid IS NOT NULL
         AND $3::uuid IS NOT DISTINCT FROM $3::uuid
         AND lfa.tenant_id = $2::uuid
         AND i.invoice_status IS DISTINCT FROM 'cancelled'
         AND COALESCE(i.billing_period_start, i.issue_date, i.due_date) <= $5::date
         AND COALESCE(i.billing_period_end, i.due_date, i.issue_date) >= $4::date
       ORDER BY lfa.created_at, lfa.id`,
      args
    ),
    pool.query(
      `SELECT id::text, moveout_date, actual_moveout_date, status, inspection_passed,
              inspection_notes, deposit_return_amount, deposit_deduction_amount, deduction_reason
       FROM moveout_processing
       WHERE room_assignment_id = $1::uuid
       ORDER BY moveout_date DESC NULLS LAST, created_at DESC`,
      [scope.assignmentId]
    ),
    pool.query(
      `SELECT i.id::text, i.moveout_id::text, i.label, i.finding_status, i.deduction_amount
       FROM moveout_inspection_items i
       JOIN moveout_processing mp ON mp.id = i.moveout_id
       WHERE mp.room_assignment_id = $1::uuid
       ORDER BY i.sort_order, i.label`,
      [scope.assignmentId]
    ),
    pool.query(
      `SELECT id::text, reservation_date, reservation_status, monthly_rate, notes
       FROM reservations
       WHERE converted_to_assignment_id = $1::uuid
       ORDER BY reservation_date DESC
       LIMIT 1`,
      [scope.assignmentId]
    ),
    pool.query(
      `SELECT id::text, status, proposed_lease_start_date, proposed_lease_end_date,
              proposed_monthly_rent, created_at
       FROM lease_renewal_requests
       WHERE room_assignment_id = $1::uuid
       ORDER BY created_at DESC`,
      [scope.assignmentId]
    ),
    pool.query(
      `SELECT al.id::text, al.action_type, al.entity_label, al.metadata, al.created_at,
              al.actor_role, al.actor_user_id, u.first_name, u.last_name, u.email
       FROM activity_log al
       LEFT JOIN users u ON u.id = al.actor_user_id
       WHERE $2::uuid IS NOT DISTINCT FROM $2::uuid
         AND al.created_at::date BETWEEN $4::date AND $5::date
         AND (
           al.metadata->>'roomId' = $3::text
           OR (al.entity_type = 'room' AND al.entity_id::text = $3::text)
           OR (
             al.action_type IN ('tenant.assigned', 'tenant.unassigned')
             AND al.entity_type = 'lease'
             AND al.entity_id::text = $1::text
           )
         )
       ORDER BY al.created_at DESC
       LIMIT $6::int`,
      [...args, STAY_CHANGE_LIMIT + 1]
    ),
  ]);

  const payments = paymentRows.rows.map((row) => ({
    id: String(row.id),
    assignmentId: text(row.assignment_id),
    tenantId: text(row.tenant_id),
    roomId: text(row.room_id),
    amount: money(row.amount),
    paymentType: String(row.payment_type || ''),
    paymentDate: isoDay(row.payment_date),
    paymentStatus: text(row.payment_status),
    paymentMethod: text(row.payment_method),
    notes: text(row.notes),
    reference: text(row.reference_number),
  }));
  const expenses = expenseRows.rows.map((row) => ({
    id: String(row.id),
    roomId: text(row.room_id),
    amount: money(row.amount),
    expenseDate: isoDay(row.expense_date),
    category: text(row.category),
    description: text(row.description),
  }));
  const documentsIn = documentRows.rows.map((row) => ({
    id: String(row.id),
    tenantId: text(row.tenant_id),
    roomId: text(row.room_id),
    createdAt: isoDay(row.created_at),
    documentType: text(row.document_type),
    documentName: text(row.document_name),
  }));
  const invoices = invoiceRows.rows.map((row) => ({
    id: String(row.id),
    invoiceNumber: text(row.invoice_number),
    totalAmount: money(row.total_amount),
    amountPaid: money(row.amount_paid),
    balanceDue: row.balance_due == null ? null : money(row.balance_due),
    dueDate: isoDay(row.due_date),
    issueDate: isoDay(row.issue_date),
    billingPeriodStart: isoDay(row.billing_period_start),
    billingPeriodEnd: isoDay(row.billing_period_end),
    itemType: text(row.item_type),
    status: text(row.invoice_status),
  }));
  const utilities = utilityRows.rows.map((row) => ({
    id: String(row.id),
    utilityType: String(row.utility_type || ''),
    amount: money(row.amount),
    dueDate: isoDay(row.due_date),
    billingPeriodStart: isoDay(row.billing_period_start),
    billingPeriodEnd: isoDay(row.billing_period_end),
    billStatus: text(row.bill_status),
  }));
  const deposits = depositRows.rows.map((row) => ({
    id: String(row.id),
    amount: money(row.amount),
    transactionType: String(row.transaction_type || ''),
    transactionDate: isoDay(row.transaction_date),
    description: text(row.description),
  }));
  const lateFees = lateFeeRows.rows.map((row) => ({
    id: String(row.id),
    invoiceId: String(row.invoice_id),
    feeInvoiceId: text(row.late_fee_invoice_id),
    feeAmount: money(row.fee_amount),
    status: String(row.status || ''),
    waivedReason: text(row.waived_reason),
  }));

  const moveOuts = moveOutRows.rows.map((row) => {
    const items = inspectionRows.rows
      .filter((item) => String(item.moveout_id) === String(row.id))
      .map((item) => ({
        id: String(item.id),
        label: String(item.label || 'Item'),
        finding: text(item.finding_status),
        deduction: money(item.deduction_amount),
      }));
    const passed = row.inspection_passed;
    return {
      id: String(row.id),
      lastDay: isoDay(row.actual_moveout_date) ?? isoDay(row.moveout_date),
      status: String(row.status || ''),
      inspectionResult:
        passed == null ? text(row.inspection_notes) : passed ? 'Passed' : 'Failed',
      depositReturned: row.deposit_return_amount == null ? null : money(row.deposit_return_amount),
      depositDeducted: row.deposit_deduction_amount == null ? null : money(row.deposit_deduction_amount),
      deductionReason: text(row.deduction_reason),
      items,
    } satisfies StayMoveOut;
  });
  const moveOut = moveOuts[0] ?? null;
  const deductionTotal = round2(
    moveOuts.reduce((sum, item) => sum + money(item.depositDeducted), 0)
  );
  const returnTotal = round2(moveOuts.reduce((sum, item) => sum + money(item.depositReturned), 0));

  const assembled = assembleStayStatement({
    scope,
    payments,
    expenses,
    documents: documentsIn,
    invoices,
    utilities,
    deposits,
    lateFees,
    moveOut:
      deductionTotal > 0 || returnTotal > 0
        ? { depositDeductionAmount: deductionTotal, depositReturnAmount: returnTotal }
        : null,
  });

  const badged = withOccupancyHistoryBadges(
    siblingRows.rows.map((row) => ({
      id: String(row.id),
      tenantId: text(row.tenant_id),
      tenantName: text(row.tenant_name),
      startDate: row.start_date as string | Date | null,
      endDate: (row.end_date as string | Date | null) ?? null,
      assignmentStatus: String(row.assignment_status || ''),
    }))
  );
  const badge = badged.find((item) => item.id === scope.assignmentId)?.occupancyBadge ?? 'terminated';

  const includedDocIds = new Set(assembled.documents.map((document) => document.id));
  const documents: StayDocument[] = assembled.documents.map((document) => ({
    id: document.id,
    name: document.documentName || 'Document',
    type: document.documentType ?? null,
    date: isoDay(document.createdAt),
    href: `/admin/documents/${document.id}/edit`,
  }));

  const leaseEvents: StayLeaseEvent[] = [];
  for (const row of reservationRows.rows) {
    leaseEvents.push({
      id: String(row.id),
      kind: 'reservation',
      date: isoDay(row.reservation_date),
      title: 'Reservation',
      detail: [text(row.reservation_status), text(row.notes)].filter(Boolean).join(' · ') || null,
    });
  }
  for (const row of renewalRows.rows) {
    leaseEvents.push({
      id: String(row.id),
      kind: 'renewal',
      date: isoDay(row.created_at),
      title: 'Renewal requested',
      detail:
        [
          text(row.status),
          isoDay(row.proposed_lease_start_date) && isoDay(row.proposed_lease_end_date)
            ? `${isoDay(row.proposed_lease_start_date)} – ${isoDay(row.proposed_lease_end_date)}`
            : null,
          row.proposed_monthly_rent != null ? `Rent ${money(row.proposed_monthly_rent)}` : null,
        ]
          .filter(Boolean)
          .join(' · ') || null,
    });
  }
  for (const row of signatureRows.rows) {
    if (!includedDocIds.has(String(row.document_id))) continue;
    leaseEvents.push({
      id: String(row.id),
      kind: 'signature',
      date: isoDay(row.signed_at),
      title: `${text(row.signer_name) || 'Signer'} signed`,
      detail: [text(row.signer_role), text(row.document_name)].filter(Boolean).join(' · ') || null,
    });
  }

  const notes: StayNote[] = [
    ...noteRows.rows.map((row) => ({
      id: String(row.id),
      kind: 'unit' as const,
      date: isoDay(row.period_start),
      title: 'Unit note',
      body: String(row.body || '').trim(),
    })),
    ...communicationRows.rows.map((row) => ({
      id: String(row.id),
      kind: 'communication' as const,
      date: isoDay(row.communication_date),
      title: text(row.subject) || text(row.communication_type) || 'Message',
      body: String(row.message || '').trim(),
    })),
    ...entityRows.rows.map((row) => ({
      id: String(row.id),
      kind: 'entity' as const,
      date: isoDay(row.created_at),
      title: `${text(row.entity_type) || 'Note'} note`,
      body: String(row.body || '').trim(),
    })),
  ].filter((note) => note.body);

  const changeSlice = changeRows.rows.slice(0, STAY_CHANGE_LIMIT);
  const changes: StayChange[] = changeSlice.map((row) => {
    const metadata = asRecord(row.metadata);
    const actorName =
      formatActorName({
        firstName: row.first_name as string | null,
        lastName: row.last_name as string | null,
        email: row.email as string | null,
        actorRole: row.actor_role as string | null,
        hasActorUserId: Boolean(row.actor_user_id),
      }) || 'Someone';
    const actionType = String(row.action_type || '');
    return {
      id: String(row.id),
      createdAt: new Date(row.created_at as string | Date).toISOString(),
      actorName,
      title: getActionTitle(actionType),
      description: formatActivityDescription({
        actionType,
        entityLabel: text(row.entity_label),
        actorName,
        metadata,
      }),
      detail: typeof metadata.summary === 'string' && metadata.summary ? metadata.summary : null,
    };
  });

  return {
    assignmentId: scope.assignmentId,
    tenantId: scope.tenantId,
    roomId: scope.roomId,
    unit: text(lease.room_number) || 'Unit',
    buildingName: text(lease.building_name) || '',
    name: text(lease.display_name) || 'Tenant',
    phone: text(lease.display_phone),
    email: text(lease.display_email),
    startDate: window.start,
    endDate: isoDay(lease.end_date),
    window,
    monthlyRent: money(lease.monthly_rate),
    leaseNote: text(lease.notes),
    badge,
    statement: assembled.lines,
    cycles: assembled.cycles,
    payments: assembled.payments,
    deposits: deposits.filter((deposit) => dateInWindow(deposit.transactionDate, window)),
    credits: creditRows.rows.map((row) => ({
      id: String(row.id),
      amount: money(row.amount),
      source: text(row.source),
      description: text(row.description),
      status: text(row.status),
      date: isoDay(row.created_at),
    })),
    invoices,
    utilities,
    expenses: assembled.expenses,
    documents,
    leaseEvents,
    moveOut,
    maintenance: maintenanceRows.rows.map((row) => ({
      id: String(row.id),
      title: text(row.title) || 'Maintenance',
      status: String(row.status || ''),
      priority: text(row.priority),
      requestDate: isoDay(row.request_date),
    })),
    people: peopleRows.rows.map((row) => ({
      id: String(row.id),
      name: `${text(row.first_name) || ''} ${text(row.last_name) || ''}`.trim() || 'Person',
      relationship: text(row.relationship_to_tenant),
      moveIn: isoDay(row.move_in_date),
      moveOut: isoDay(row.move_out_date),
    })),
    assets: assetRows.rows.map((row) => ({
      id: String(row.id),
      name: text(row.asset_name) || 'Asset',
      type: text(row.asset_type),
      assignedOn: isoDay(row.assignment_date),
      returnedOn: isoDay(row.return_date),
      status: text(row.assignment_status),
    })),
    tasks: taskRows.rows.map((row) => ({
      id: String(row.id),
      title: text(row.title) || 'Task',
      status: String(row.card_status || ''),
      dueDate: isoDay(row.due_at),
    })),
    notes,
    changes,
    changesTruncated: changeRows.rows.length > STAY_CHANGE_LIMIT,
  };
}
