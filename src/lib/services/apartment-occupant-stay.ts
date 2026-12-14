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

/** Another lease used to decide which stay owns a shared day. */
export interface StayNeighbor {
  assignmentId: string;
  tenantId: string;
  roomId: string;
  window: StayWindow;
}

export type StayLineKind = 'line' | 'subtotal' | 'deduct' | 'total' | 'note';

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
  /** Amount on the payment before a split receipt was reduced to this stay. */
  recordedAmount?: number | null;
  /** Uploaded GCash or bank screenshot. */
  receiptHref?: string | null;
  /** Set when this payment is the deposit on the reservation that became this lease. */
  reservationAssignmentId?: string | null;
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
  filePath?: string | null;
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
  previousReading?: number | null;
  currentReading?: number | null;
}

export interface StayReading {
  id: string;
  utilityType: string;
  date: string | null;
  previous: number | null;
  current: number | null;
  usage: number | null;
}

export interface StayAllocationInput {
  paymentId: string;
  invoiceId: string;
  amount: number;
}

export interface StayDepositInput {
  id: string;
  amount: number;
  transactionType: string;
  transactionDate?: string | null;
  description?: string | null;
  /** A reservation deposit paid before move-in still belongs on this stay. */
  pinned?: boolean;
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

export interface StaySettlementInput {
  transactionDate?: string | null;
  assignmentId?: string | null;
  paymentId?: string | null;
  tenantId?: string | null;
  roomId?: string | null;
  invoiceId?: string | null;
  reservationAssignmentId?: string | null;
}

export interface StayAssemblyInput {
  scope: StayScope;
  /** Other leases for this person and this unit. Used when a date could belong to two stays. */
  neighbors?: StayNeighbor[];
  payments: StayPaymentInput[];
  expenses: StayExpenseInput[];
  documents: StayDocumentInput[];
  invoices: StayInvoiceInput[];
  utilities: StayUtilityInput[];
  deposits: StayDepositInput[];
  lateFees: StayLateFeeInput[];
  moveOut: StayMoveOutMoney | null;
  /** How a receipt was split across invoices. Absent means the whole payment counts. */
  allocations?: StayAllocationInput[];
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
  noticeDate: string | null;
  badge: OccupancyHistoryBadge;
  statement: StayStatementLine[];
  cycles: StayCycle[];
  payments: StayPaymentInput[];
  deposits: StayDepositInput[];
  credits: StayCredit[];
  invoices: StayInvoiceInput[];
  lateFees: StayLateFeeInput[];
  utilities: StayUtilityInput[];
  readings: StayReading[];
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

/**
 * The stay ends on the lease end date. When the lease is still open and notice
 * has been given, it ends on the notice date instead of running through today.
 */
export function leaseWindow(
  startDate: string | Date | null | undefined,
  endDate: string | Date | null | undefined,
  plannedMoveOut: string | Date | null | undefined,
  today?: string
): StayWindow {
  const actualEnd = isoDay(endDate);
  const notice = isoDay(plannedMoveOut);
  return stayWindow(startDate, actualEnd ?? notice, today);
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
  if (
    payment.reservationAssignmentId &&
    payment.reservationAssignmentId === scope.assignmentId
  ) {
    return true;
  }
  if (!dateInWindow(payment.paymentDate, scope.window)) return false;
  if (payment.assignmentId && payment.assignmentId === scope.assignmentId) return true;
  if (!blankId(payment.assignmentId)) return false;
  return payment.tenantId === scope.tenantId && payment.roomId === scope.roomId;
}

/**
 * The pesos from this receipt that belong on the stay. A receipt with no split
 * counts in full. A split counts the part allocated to this stay's invoices,
 * plus any unallocated remainder when the receipt itself is this stay.
 */
export function paymentShare(
  payment: StayPaymentInput,
  allocations: readonly StayAllocationInput[],
  stayInvoiceIds: ReadonlySet<string>,
  scope: StayScope
): number {
  const rows = allocations.filter((row) => row.paymentId === payment.id);
  const onStay = paymentInStay(payment, scope);
  if (rows.length === 0) return onStay ? money(payment.amount) : 0;
  const here = rows
    .filter((row) => stayInvoiceIds.has(row.invoiceId))
    .reduce((sum, row) => sum + money(row.amount), 0);
  const allocated = rows.reduce((sum, row) => sum + money(row.amount), 0);
  const remainder = round2(money(payment.amount) - allocated);
  const extra = onStay && remainder > 0 ? remainder : 0;
  return round2(here + extra);
}

/** A unit expense inside the stay. A building expense with no unit is left out. */
export function expenseInStay(expense: StayExpenseInput, scope: StayScope): boolean {
  if (!expense.roomId || expense.roomId !== scope.roomId) return false;
  return dateInWindow(expense.expenseDate, scope.window);
}

/**
 * A document for this tenant dated inside the stay, tagged to this unit or to no unit.
 * A file tagged to a different unit is left out. A lease with no unit stays with the
 * lease that owns that day when the person has another stay then.
 */
export function documentInStay(
  document: StayDocumentInput,
  scope: StayScope,
  neighbors?: StayNeighbor[]
): boolean {
  if (document.tenantId !== scope.tenantId) return false;
  const day = isoDay(document.createdAt);
  if (!day || !dateInWindow(day, scope.window)) return false;
  if (!blankId(document.roomId) && document.roomId !== scope.roomId) return false;
  if (!neighbors) return true;
  return stayOwnsDate(day, scope, neighbors, blankId(document.roomId) ? 'tenant' : 'room');
}

/**
 * True when this stay is the one that should keep a record dated `day`.
 * A later lease that also covers the day wins. Same start date: the smaller id wins,
 * so the row is not copied onto both stays.
 */
export function stayOwnsDate(
  day: string,
  scope: StayScope,
  neighbors: StayNeighbor[],
  match: 'tenant' | 'room'
): boolean {
  if (!dateInWindow(day, scope.window)) return false;
  for (const other of neighbors) {
    if (other.assignmentId === scope.assignmentId) continue;
    if (match === 'tenant' && other.tenantId !== scope.tenantId) continue;
    if (match === 'room' && other.roomId !== scope.roomId) continue;
    if (!dateInWindow(day, other.window)) continue;
    const later = other.window.start > scope.window.start;
    const sameDaySmallerId =
      other.window.start === scope.window.start && other.assignmentId < scope.assignmentId;
    if (later || sameDaySmallerId) return false;
  }
  return true;
}

function chargeAnchor(invoice: StayInvoiceInput): string | null {
  return isoDay(invoice.billingPeriodStart) || isoDay(invoice.issueDate) || isoDay(invoice.dueDate);
}

/**
 * An invoice has no unit. It stays with the lease that was open on the day the bill started.
 * A bill that only runs into this stay after move-in belongs to the previous stay.
 */
export function invoiceInStay(
  invoice: StayInvoiceInput,
  scope: StayScope,
  neighbors?: StayNeighbor[]
): boolean {
  if (String(invoice.status || '').toLowerCase() === 'cancelled') return false;
  const anchor = chargeAnchor(invoice);
  if (!anchor) return false;
  return stayOwnsDate(anchor, scope, neighbors ?? [], 'tenant');
}

/**
 * A meter bill stays with the occupant who was in the unit when the bill started.
 * It is not copied onto the next stay when the period crosses move-out.
 * Inside one stay it can still sit on every cycle the period touches.
 */
export function utilityInStay(
  bill: StayUtilityInput,
  scope: StayScope,
  neighbors?: StayNeighbor[]
): boolean {
  if (String(bill.billStatus || '').toLowerCase() === 'cancelled') return false;
  const start = isoDay(bill.billingPeriodStart);
  if (!start) return false;
  return stayOwnsDate(start, scope, neighbors ?? [], 'room');
}

/**
 * A deposit ledger row or a credit belongs here when its payment is this lease,
 * or the payment never got a lease id and the person and unit match,
 * or there is no payment and the row names an invoice that belongs to this stay.
 * A row with neither a payment nor an invoice is left out.
 */
export function settlementInStay(
  row: StaySettlementInput,
  scope: StayScope,
  invoiceIds: ReadonlySet<string>,
  neighbors: StayNeighbor[] = []
): boolean {
  if (row.reservationAssignmentId && row.reservationAssignmentId === scope.assignmentId) return true;
  if (!dateInWindow(row.transactionDate, scope.window)) return false;
  if (row.assignmentId) return row.assignmentId === scope.assignmentId;
  if (row.paymentId) {
    return row.tenantId === scope.tenantId && row.roomId === scope.roomId;
  }
  if (row.invoiceId) return invoiceIds.has(row.invoiceId);
  const day = isoDay(row.transactionDate);
  if (!day) return false;
  return stayOwnsDate(day, scope, neighbors, 'tenant');
}

/** A child bill is the unit charge. A parent that still has children is the building total. */
export function utilityBillIsUnitCharge(
  parentBillId: string | null | undefined,
  hasChildren: boolean
): boolean {
  if (!blankId(parentBillId)) return true;
  return !hasChildren;
}

/**
 * A repair, roommate, or appliance. Both the person and the unit name this stay,
 * or the missing side is filled by whoever owns that day.
 */
export function recordInStay(
  row: { tenantId?: string | null; roomId?: string | null; day?: string | null },
  scope: StayScope,
  neighbors: StayNeighbor[] = []
): boolean {
  const day = isoDay(row.day);
  if (!day || !dateInWindow(day, scope.window)) return false;
  const tenantId = text(row.tenantId);
  const roomId = text(row.roomId);
  if (tenantId && tenantId !== scope.tenantId) return false;
  if (roomId && roomId !== scope.roomId) return false;
  if (!tenantId && !roomId) return false;
  if (tenantId && roomId) return true;
  return stayOwnsDate(day, scope, neighbors, roomId ? 'room' : 'tenant');
}

/** A follow-up counts when its due date, or the day it was opened, falls in the stay. */
export function taskInStay(
  task: {
    assignmentId?: string | null;
    tenantId?: string | null;
    roomId?: string | null;
    dueDate?: string | null;
    createdAt?: string | null;
  },
  scope: StayScope,
  neighbors: StayNeighbor[] = []
): boolean {
  const day = isoDay(task.dueDate) || isoDay(task.createdAt);
  if (!day || !dateInWindow(day, scope.window)) return false;
  if (task.assignmentId && task.assignmentId === scope.assignmentId) return true;
  if (task.assignmentId) return false;
  return recordInStay({ tenantId: task.tenantId, roomId: task.roomId, day }, scope, neighbors);
}

/**
 * Apartment-records history follows the cycle it names. Other rows were already
 * limited to this lease by the query.
 */
export function activityInStay(
  row: { createdAt?: string | null; metadata?: Record<string, unknown> | null },
  scope: StayScope,
  neighbors: StayNeighbor[] = []
): boolean {
  const metadata = row.metadata ?? {};
  const source = String(metadata.source || '');
  if (!source.startsWith('apartment-records')) return true;
  const roomId = text(metadata.roomId);
  const tenantMeta = text(metadata.tenantId) || text(metadata.tenant_id);
  if (roomId && roomId !== scope.roomId) return false;
  if (tenantMeta && tenantMeta !== scope.tenantId) return false;
  const day = isoDay(metadata.periodStart) || isoDay(row.createdAt);
  if (!day) return false;
  return stayOwnsDate(day, scope, neighbors, roomId ? 'room' : 'tenant');
}

function money(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return round2(n);
}

/** Cash the office has received. A partial payment is money in, not a promise. */
function moneyReceived(status: string | null | undefined): boolean {
  const s = String(status || '').toLowerCase();
  return s === 'paid' || s === 'completed' || s === 'confirmed' || s === 'partial';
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
  const neighbors = input.neighbors;
  const invoices = input.invoices.filter((invoice) => invoiceInStay(invoice, scope, neighbors));
  const invoiceIds = new Set(invoices.map((invoice) => invoice.id));
  const payments = input.payments.flatMap((payment) => {
    const share = paymentShare(payment, input.allocations ?? [], invoiceIds, scope);
    if (!(share > 0)) return [];
    return [{ ...payment, amount: share, recordedAmount: money(payment.amount) }];
  });
  const expenses = input.expenses.filter((expense) => expenseInStay(expense, scope));
  const operating = expenses.filter((expense) => !isCashAllowanceCategory(expense.category));
  const allowanceRows = expenses.filter((expense) => isCashAllowanceCategory(expense.category));
  const documents = input.documents.filter((document) => documentInStay(document, scope, neighbors));
  const utilities = input.utilities.filter((bill) => utilityInStay(bill, scope, neighbors));
  const deposits = input.deposits.filter(
    (deposit) => deposit.pinned || dateInWindow(deposit.transactionDate, scope.window)
  );
  const lateFees = input.lateFees.filter((fee) => invoiceIds.has(fee.invoiceId));
  const feeInvoiceIds = new Set(
    lateFees.map((fee) => fee.feeInvoiceId).filter((id): id is string => Boolean(id))
  );

  const received = { rent: 0, electric: 0, water: 0, advance: 0, deposit: 0, utility: 0 };
  let cheque = 0;
  for (const payment of payments) {
    if (!moneyReceived(payment.paymentStatus)) continue;
    if (isCheque(payment.paymentMethod)) {
      cheque = round2(cheque + money(payment.amount));
      continue;
    }
    const bucket = receiptBucket(payment.paymentType, payment.notes);
    if (bucket === 'other') continue;
    received[bucket] = round2(received[bucket] + money(payment.amount));
  }
  const collection = round2(
    received.rent + received.electric + received.water + received.advance + received.deposit + received.utility
  );
  const expenseTotal = round2(operating.reduce((sum, expense) => sum + money(expense.amount), 0));
  const allowanceTotal = round2(allowanceRows.reduce((sum, expense) => sum + money(expense.amount), 0));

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
  const net = round2(collection - expenseTotal);
  const cashForDeposit = round2(net - allowanceTotal);
  const grandTotal = round2(cashForDeposit + cheque);
  const splitCash = allowanceTotal !== 0 || cheque !== 0;
  lines.push(line('Collection', collection), line('Less expenses', expenseTotal, 'deduct'));
  if (!splitCash) {
    lines.push(line('Net', net, 'total'));
  } else {
    lines.push(line('Net', net, 'subtotal'));
    if (allowanceTotal !== 0) lines.push(line('Less cash allowance', allowanceTotal, 'deduct'));
    lines.push(line('Cash for deposit', cashForDeposit, 'subtotal'));
    if (cheque !== 0) lines.push(line('Plus cheque', cheque));
    lines.push(line('Grand total', grandTotal, 'total'));
  }
  lines.push(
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
        moneyReceived(payment.paymentStatus) &&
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
  planned_move_out_date: string | Date | null;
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
    tra.planned_move_out_date,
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
  const [found] = await Promise.all([
    pool.query<AssignmentRow>(ASSIGNMENT_SQL, [assignmentId]),
    loadBillingCycleMode(),
  ]);
  const lease = found.rows[0];
  if (!lease) return null;

  const window = leaseWindow(
    lease.start_date,
    lease.end_date,
    lease.planned_move_out_date,
    manilaToday()
  );
  const scope: StayScope = {
    assignmentId: lease.id,
    tenantId: lease.tenant_id,
    roomId: lease.room_id,
    window,
  };
  // Each query binds only the values it mentions. Postgres rejects a parameter the statement never uses.
  const leaseId = scope.assignmentId;
  const tenantId = scope.tenantId;
  const roomId = scope.roomId;
  const stayArgs = [leaseId, tenantId, roomId, window.start, window.end];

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
    readingRows,
  ] = await Promise.all([
    pool.query(
      `SELECT tra.id::text, tra.tenant_id::text, tra.room_id::text, tra.start_date, tra.end_date,
              tra.planned_move_out_date, tra.assignment_status,
              COALESCE(
                NULLIF(tra.tenant_name_snapshot, ''),
                TRIM(CONCAT(COALESCE(t.first_name, ''), ' ', COALESCE(t.last_name, '')))
              ) AS tenant_name
       FROM tenant_room_assignments tra
       LEFT JOIN tenants t ON t.id = tra.tenant_id
       WHERE tra.room_id = $1::uuid
          OR ($2::uuid IS NOT NULL AND tra.tenant_id = $2::uuid)`,
      [roomId, tenantId]
    ),
    pool.query(
      `SELECT p.id::text, p.assignment_id::text, p.tenant_id::text, p.room_id::text,
              p.amount, p.payment_type, p.payment_method, p.payment_status,
              p.payment_date, p.notes, p.reference_number, p.receipt_file_path
       FROM payments p
       WHERE (
           p.payment_date BETWEEN $4::date AND $5::date
           AND (
             p.assignment_id = $1::uuid
             OR (
               p.assignment_id IS NULL
               AND p.tenant_id = $2::uuid
               AND p.room_id = $3::uuid
             )
           )
         )
         OR p.id IN (
           SELECT r.deposit_payment_id FROM reservations r
           WHERE r.converted_to_assignment_id = $1::uuid
             AND r.deposit_payment_id IS NOT NULL
         )
         OR p.id IN (
           SELECT pa.payment_id
           FROM payment_allocations pa
           JOIN invoices i ON i.id = pa.invoice_id
           WHERE i.tenant_id = $2::uuid
             AND COALESCE(i.billing_period_start, i.issue_date, i.due_date) BETWEEN $4::date AND $5::date
         )
       ORDER BY p.payment_date, p.id`,
      stayArgs
    ),
    pool.query(
      `SELECT dl.id::text, dl.amount, dl.transaction_type, dl.transaction_date, dl.description,
              dl.payment_id::text AS payment_id,
              dl.applied_to_invoice_id::text AS invoice_id,
              p.assignment_id::text AS assignment_id,
              p.room_id::text AS payment_room_id,
              p.payment_date
       FROM deposit_ledger dl
       LEFT JOIN payments p ON p.id = dl.payment_id
       WHERE (
           dl.tenant_id = $1::uuid
           AND dl.transaction_date BETWEEN $2::date AND $3::date
         )
         OR dl.payment_id IN (
           SELECT r.deposit_payment_id FROM reservations r
           WHERE r.converted_to_assignment_id = $4::uuid
             AND r.deposit_payment_id IS NOT NULL
         )
       ORDER BY dl.transaction_date, dl.id`,
      [tenantId, window.start, window.end, leaseId]
    ),
    pool.query(
      `SELECT tc.id::text, tc.amount, tc.source, tc.description, tc.status, tc.created_at,
              tc.payment_id::text AS payment_id,
              tc.applied_to_invoice_id::text AS invoice_id,
              p.assignment_id::text AS assignment_id,
              p.room_id::text AS payment_room_id,
              p.payment_date
       FROM tenant_credits tc
       LEFT JOIN payments p ON p.id = tc.payment_id
       WHERE tc.tenant_id = $1::uuid
         AND (
           p.assignment_id = $2::uuid
           OR (
             p.id IS NOT NULL
             AND p.assignment_id IS NULL
             AND p.tenant_id = $1::uuid
             AND p.room_id = $3::uuid
             AND p.payment_date BETWEEN $4::date AND $5::date
           )
           OR (
             tc.payment_id IS NULL
             AND tc.applied_to_invoice_id IS NOT NULL
             AND tc.created_at::date BETWEEN $4::date AND $5::date
           )
           OR (
             tc.payment_id IS NULL
             AND tc.applied_to_invoice_id IS NULL
             AND tc.created_at::date BETWEEN $4::date AND $5::date
           )
         )
       ORDER BY tc.created_at, tc.id`,
      [tenantId, leaseId, roomId, window.start, window.end]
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
       WHERE i.tenant_id = $1::uuid
         AND i.invoice_status IS DISTINCT FROM 'cancelled'
         AND COALESCE(i.billing_period_start, i.issue_date, i.due_date) BETWEEN $2::date AND $3::date
       ORDER BY i.due_date, i.id`,
      [tenantId, window.start, window.end]
    ),
    pool.query(
      `SELECT d.id::text, d.tenant_id::text, d.room_id::text, d.document_name, d.document_type,
              d.file_path, d.created_at
       FROM documents d
       WHERE d.tenant_id = $1::uuid
         AND (d.room_id = $2::uuid OR d.room_id IS NULL)
         AND d.created_at::date BETWEEN $3::date AND $4::date
       ORDER BY d.created_at, d.id`,
      [tenantId, roomId, window.start, window.end]
    ),
    pool.query(
      `SELECT e.id::text, e.document_id::text, e.signer_role, e.signer_name, e.signed_at, d.document_name
       FROM lease_signature_events e
       JOIN documents d ON d.id = e.document_id
       WHERE d.tenant_id = $1::uuid
         AND (d.room_id = $2::uuid OR d.room_id IS NULL)
         AND d.created_at::date BETWEEN $3::date AND $4::date
       ORDER BY e.signed_at, e.id`,
      [tenantId, roomId, window.start, window.end]
    ),
    pool.query(
      `SELECT ub.id::text, ub.utility_type, ub.amount, ub.due_date,
              ub.billing_period_start, ub.billing_period_end, ub.bill_status,
              ub.meter_reading_previous, ub.meter_reading_current, ub.parent_bill_id::text
       FROM utility_bills ub
       WHERE ub.room_id = $1::uuid
         AND (
           ub.parent_bill_id IS NOT NULL
           OR NOT EXISTS (
             SELECT 1 FROM utility_bills child WHERE child.parent_bill_id = ub.id
           )
         )
         AND ub.billing_period_start BETWEEN $2::date AND $3::date
         AND ${UTILITY_LIVE}
       ORDER BY ub.billing_period_start, ub.id`,
      [roomId, window.start, window.end]
    ),
    pool.query(
      `SELECT e.id::text, e.room_id::text, e.amount, e.expense_date, e.category, e.description
       FROM expenses e
       WHERE e.room_id = $1::uuid
         AND e.expense_date BETWEEN $2::date AND $3::date
         AND ${EXPENSE_LIVE}
       ORDER BY e.expense_date, e.id`,
      [roomId, window.start, window.end]
    ),
    pool.query(
      `SELECT id::text, tenant_id::text, room_id::text, title, status, priority, request_date
       FROM maintenance_requests
       WHERE request_date::date BETWEEN $3::date AND $4::date
         AND (
           (tenant_id = $1::uuid AND (room_id = $2::uuid OR room_id IS NULL))
           OR (room_id = $2::uuid AND tenant_id IS NULL)
         )
       ORDER BY request_date, id`,
      [tenantId, roomId, window.start, window.end]
    ),
    pool.query(
      `SELECT id::text, tenant_id::text, room_id::text, first_name, last_name, relationship_to_tenant,
              move_in_date, move_out_date
       FROM occupants
       WHERE room_id = $2::uuid
         AND (tenant_id = $1::uuid OR tenant_id IS NULL)
         AND COALESCE(move_in_date, $3::date) <= $4::date
         AND COALESCE(move_out_date, $4::date) >= $3::date
       ORDER BY move_in_date NULLS LAST, first_name`,
      [tenantId, roomId, window.start, window.end]
    ),
    pool.query(
      `SELECT aa.id::text, aa.tenant_id::text, aa.room_id::text, a.asset_name, a.asset_type,
              aa.assignment_date, aa.return_date, aa.assignment_status
       FROM asset_assignments aa
       JOIN assets a ON a.id = aa.asset_id
       WHERE aa.assignment_date <= $4::date
         AND COALESCE(aa.return_date, $4::date) >= $3::date
         AND (
           (aa.tenant_id = $1::uuid AND (aa.room_id = $2::uuid OR aa.room_id IS NULL))
           OR (aa.room_id = $2::uuid AND aa.tenant_id IS NULL)
         )
       ORDER BY aa.assignment_date, a.asset_name`,
      [tenantId, roomId, window.start, window.end]
    ),
    pool.query(
      `SELECT c.id::text, c.title, c.card_status, c.due_at, c.created_at,
              c.assignment_id::text, c.tenant_id::text, c.room_id::text
       FROM pipeline_cards c
       WHERE COALESCE(c.due_at::date, c.created_at::date) BETWEEN $4::date AND $5::date
         AND (
           c.assignment_id = $1::uuid
           OR c.room_id = $3::uuid
           OR (c.tenant_id = $2::uuid AND c.room_id IS NULL)
         )
       ORDER BY c.created_at, c.id`,
      stayArgs
    ),
    pool.query(
      `SELECT id::text, period_start, period_end, body, created_at
       FROM apartment_period_notes
       WHERE room_id = $1::uuid
         AND period_start BETWEEN $2::date AND $3::date
       ORDER BY period_start, id`,
      [roomId, window.start, window.end]
    ),
    pool.query(
      `SELECT id::text, communication_type, subject, message, direction, communication_date
       FROM communications
       WHERE tenant_id = $1::uuid
         AND communication_date::date BETWEEN $2::date AND $3::date
       ORDER BY communication_date, id`,
      [tenantId, window.start, window.end]
    ),
    pool.query(
      `SELECT n.id::text, n.entity_type, n.body, n.created_at
       FROM entity_notes n
       WHERE (n.entity_type = 'tenant' AND n.entity_id = $2::uuid AND n.created_at::date BETWEEN $4::date AND $5::date)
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
                AND d.created_at::date BETWEEN $4::date AND $5::date
                AND (
                  d.room_id = $3::uuid
                  OR (
                    d.room_id IS NULL
                    AND NOT EXISTS (
                      SELECT 1 FROM tenant_room_assignments other
                      WHERE other.tenant_id = d.tenant_id
                        AND other.id <> $1::uuid
                        AND other.start_date <= d.created_at::date
                        AND COALESCE(other.end_date, DATE '9999-12-31') >= d.created_at::date
                        AND (
                          other.start_date > $4::date
                          OR (other.start_date = $4::date AND other.id::text < $1::text)
                        )
                    )
                  )
                )
            )
          )
       ORDER BY n.created_at, n.id`,
      stayArgs
    ),
    pool.query(
      `SELECT lfa.id::text, lfa.invoice_id::text, lfa.late_fee_invoice_id::text, lfa.fee_amount, lfa.status, lfa.waived_reason
       FROM late_fee_applications lfa
       JOIN invoices i ON i.id = lfa.invoice_id
       WHERE lfa.tenant_id = $1::uuid
         AND i.invoice_status IS DISTINCT FROM 'cancelled'
         AND COALESCE(i.billing_period_start, i.issue_date, i.due_date) BETWEEN $2::date AND $3::date
       ORDER BY lfa.created_at, lfa.id`,
      [tenantId, window.start, window.end]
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
      `SELECT id::text, reservation_date, reservation_status, monthly_rate, notes,
              deposit_payment_id::text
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
       WHERE (
           al.created_at::date BETWEEN $4::date AND $5::date
           AND (
             (
               al.action_type IN ('tenant.assigned', 'tenant.unassigned')
               AND al.entity_type = 'lease'
               AND al.entity_id::text = $1::text
             )
             OR (
               (
                 al.metadata->>'roomId' = $3::text
                 OR (al.entity_type = 'room' AND al.entity_id::text = $3::text)
               )
               AND (
                 COALESCE(NULLIF(al.metadata->>'tenantId', ''), NULLIF(al.metadata->>'tenant_id', '')) = $2::text
                 OR (
                   COALESCE(NULLIF(al.metadata->>'tenantId', ''), NULLIF(al.metadata->>'tenant_id', '')) IS NULL
                   AND NOT EXISTS (
                     SELECT 1 FROM tenant_room_assignments other
                     WHERE other.room_id = $3::uuid
                       AND other.id <> $1::uuid
                       AND other.start_date <= al.created_at::date
                       AND COALESCE(other.end_date, DATE '9999-12-31') >= al.created_at::date
                       AND (
                         other.start_date > $4::date
                         OR (other.start_date = $4::date AND other.id::text < $1::text)
                       )
                   )
                 )
               )
             )
           )
         )
         OR (
           COALESCE(al.metadata->>'source', '') LIKE 'apartment-records%'
           AND al.metadata->>'roomId' = $3::text
           AND COALESCE(
             NULLIF(al.metadata->>'periodStart', ''),
             al.created_at::date::text
           )::date BETWEEN $4::date AND $5::date
         )
       ORDER BY al.created_at DESC
       LIMIT $6::int`,
      [...stayArgs, STAY_CHANGE_LIMIT + 1]
    ),
    pool.query(
      `SELECT id::text, utility_type, reading_date, previous_reading, reading_value, usage_calculated
       FROM utility_meter_readings
       WHERE room_id = $1::uuid
         AND reading_date BETWEEN $2::date AND $3::date
       ORDER BY reading_date, id`,
      [roomId, window.start, window.end]
    ),
  ]);

  const reservationPaymentIds = new Set(
    reservationRows.rows
      .map((row) => text(row.deposit_payment_id))
      .filter((value): value is string => Boolean(value))
  );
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
    receiptHref: text(row.receipt_file_path) ? `/api/payments/${String(row.id)}/receipt` : null,
    reservationAssignmentId: reservationPaymentIds.has(String(row.id)) ? lease.id : null,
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
    filePath: text(row.file_path),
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
    previousReading: row.meter_reading_previous == null ? null : money(row.meter_reading_previous),
    currentReading: row.meter_reading_current == null ? null : money(row.meter_reading_current),
  }));
  const neighbors: StayNeighbor[] = siblingRows.rows.map((row) => ({
    assignmentId: String(row.id),
    tenantId: text(row.tenant_id) || '',
    roomId: text(row.room_id) || '',
    window: leaseWindow(
      row.start_date as string | Date | null,
      row.end_date as string | Date | null,
      row.planned_move_out_date as string | Date | null,
      manilaToday()
    ),
  }));
  const stayInvoices = invoices.filter((invoice) => invoiceInStay(invoice, scope, neighbors));
  const stayUtilities = utilities.filter((bill) => utilityInStay(bill, scope, neighbors));
  const stayInvoiceIds = new Set(stayInvoices.map((invoice) => invoice.id));
  const deposits = depositRows.rows
    .filter((row) =>
      settlementInStay(
        {
          transactionDate: isoDay(row.transaction_date),
          assignmentId: text(row.assignment_id),
          paymentId: text(row.payment_id),
          tenantId: scope.tenantId,
          roomId: text(row.payment_room_id),
          invoiceId: text(row.invoice_id),
          reservationAssignmentId: reservationPaymentIds.has(text(row.payment_id) || '')
            ? scope.assignmentId
            : null,
        },
          scope,
          stayInvoiceIds,
          neighbors
        )
      )
    .map((row) => ({
      id: String(row.id),
      amount: money(row.amount),
      transactionType: String(row.transaction_type || ''),
      transactionDate: isoDay(row.transaction_date),
      description: text(row.description),
      pinned: reservationPaymentIds.has(text(row.payment_id) || ''),
    }));
  const lateFees = lateFeeRows.rows
    .filter((row) => stayInvoiceIds.has(String(row.invoice_id)))
    .map((row) => ({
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

  const allocationRows =
    payments.length === 0
      ? { rows: [] as Array<Record<string, unknown>> }
      : await pool.query(
          `SELECT payment_id::text, invoice_id::text, allocated_amount
           FROM payment_allocations
           WHERE payment_id = ANY($1::uuid[])`,
          [payments.map((payment) => payment.id)]
        );
  const allocations = allocationRows.rows.map((row) => ({
    paymentId: String(row.payment_id),
    invoiceId: String(row.invoice_id),
    amount: money(row.allocated_amount),
  }));

  const assembled = assembleStayStatement({
    scope,
    neighbors,
    payments,
    allocations,
    expenses,
    documents: documentsIn,
    invoices: stayInvoices,
    utilities: stayUtilities,
    deposits,
    lateFees,
    moveOut:
      deductionTotal > 0 || returnTotal > 0
        ? { depositDeductionAmount: deductionTotal, depositReturnAmount: returnTotal }
        : null,
  });

  const badged = withOccupancyHistoryBadges(
    siblingRows.rows.filter((row) => text(row.room_id) === scope.roomId).map((row) => ({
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
    href: document.filePath
      ? `/api/documents/${document.id}/download`
      : `/admin/documents/${document.id}/edit`,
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
    ...noteRows.rows
      .filter((row) => {
        const day = isoDay(row.period_start);
        return day != null && stayOwnsDate(day, scope, neighbors, 'room');
      })
      .map((row) => ({
      id: String(row.id),
      kind: 'unit' as const,
      date: isoDay(row.period_start),
      title: 'Unit note',
      body: String(row.body || '').trim(),
    })),
    ...communicationRows.rows
      .filter((row) => {
        const day = isoDay(row.communication_date);
        return day != null && stayOwnsDate(day, scope, neighbors, 'tenant');
      })
      .map((row) => ({
      id: String(row.id),
      kind: 'communication' as const,
      date: isoDay(row.communication_date),
      title: text(row.subject) || text(row.communication_type) || 'Message',
      body: String(row.message || '').trim(),
    })),
    ...entityRows.rows.filter((row) => {
      if (text(row.entity_type) !== 'tenant') return true;
      const day = isoDay(row.created_at);
      return day != null && stayOwnsDate(day, scope, neighbors, 'tenant');
    }).map((row) => ({
      id: String(row.id),
      kind: 'entity' as const,
      date: isoDay(row.created_at),
      title: `${text(row.entity_type) || 'Note'} note`,
      body: String(row.body || '').trim(),
    })),
  ].filter((note) => note.body);

  const ownedChanges = changeRows.rows.filter((row) =>
    activityInStay(
      { createdAt: isoDay(row.created_at), metadata: asRecord(row.metadata) },
      scope,
      neighbors
    )
  );
  const changeSlice = ownedChanges.slice(0, STAY_CHANGE_LIMIT);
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
    noticeDate: isoDay(lease.planned_move_out_date),
    badge,
    statement: assembled.lines,
    cycles: assembled.cycles,
    payments: assembled.payments,
    deposits,
    credits: creditRows.rows
      .filter((row) =>
        settlementInStay(
          {
            transactionDate: isoDay(row.created_at),
            assignmentId: text(row.assignment_id),
            paymentId: text(row.payment_id),
            tenantId: scope.tenantId,
            roomId: text(row.payment_room_id),
            invoiceId: text(row.invoice_id),
          },
          scope,
          stayInvoiceIds,
          neighbors
        )
      )
      .map((row) => ({
        id: String(row.id),
        amount: money(row.amount),
        source: text(row.source),
        description: text(row.description),
        status: text(row.status),
        date: isoDay(row.created_at),
      })),
    invoices: stayInvoices,
    lateFees,
    utilities: stayUtilities,
    readings: [
      ...stayUtilities
        .filter((bill) => bill.previousReading != null || bill.currentReading != null)
        .map((bill) => ({
          id: `bill-${bill.id}`,
          utilityType: bill.utilityType,
          date: bill.billingPeriodStart ?? null,
          previous: bill.previousReading ?? null,
          current: bill.currentReading ?? null,
          usage:
            bill.previousReading != null && bill.currentReading != null
              ? round2(bill.currentReading - bill.previousReading)
              : null,
        })),
      ...readingRows.rows
        .filter((row) => {
          const day = isoDay(row.reading_date);
          return day != null && stayOwnsDate(day, scope, neighbors, 'room');
        })
        .map((row) => ({
          id: String(row.id),
          utilityType: String(row.utility_type || ''),
          date: isoDay(row.reading_date),
          previous: row.previous_reading == null ? null : money(row.previous_reading),
          current: row.reading_value == null ? null : money(row.reading_value),
          usage: row.usage_calculated == null ? null : money(row.usage_calculated),
        })),
    ],
    expenses: assembled.expenses,
    documents,
    leaseEvents,
    moveOut,
    maintenance: maintenanceRows.rows
      .filter((row) =>
        recordInStay(
          {
            tenantId: text(row.tenant_id),
            roomId: text(row.room_id),
            day: isoDay(row.request_date),
          },
          scope,
          neighbors
        )
      )
      .map((row) => ({
      id: String(row.id),
      title: text(row.title) || 'Maintenance',
      status: String(row.status || ''),
      priority: text(row.priority),
      requestDate: isoDay(row.request_date),
    })),
    people: peopleRows.rows
      .filter((row) => {
        const tenantId = text(row.tenant_id);
        const roomId = text(row.room_id);
        if (tenantId === scope.tenantId && roomId === scope.roomId) return true;
        return recordInStay(
          { tenantId, roomId, day: isoDay(row.move_in_date) },
          scope,
          neighbors
        );
      })
      .map((row) => ({
      id: String(row.id),
      name: `${text(row.first_name) || ''} ${text(row.last_name) || ''}`.trim() || 'Person',
      relationship: text(row.relationship_to_tenant),
      moveIn: isoDay(row.move_in_date),
      moveOut: isoDay(row.move_out_date),
    })),
    assets: assetRows.rows
      .filter((row) => {
        const tenantId = text(row.tenant_id);
        const roomId = text(row.room_id);
        if (tenantId === scope.tenantId && roomId === scope.roomId) return true;
        return recordInStay(
          { tenantId, roomId, day: isoDay(row.assignment_date) },
          scope,
          neighbors
        );
      })
      .map((row) => ({
      id: String(row.id),
      name: text(row.asset_name) || 'Asset',
      type: text(row.asset_type),
      assignedOn: isoDay(row.assignment_date),
      returnedOn: isoDay(row.return_date),
      status: text(row.assignment_status),
    })),
    tasks: taskRows.rows
      .filter((row) =>
        taskInStay(
          {
            assignmentId: text(row.assignment_id),
            tenantId: text(row.tenant_id),
            roomId: text(row.room_id),
            dueDate: isoDay(row.due_at),
            createdAt: isoDay(row.created_at),
          },
          scope,
          neighbors
        )
      )
      .map((row) => ({
      id: String(row.id),
      title: text(row.title) || 'Task',
      status: String(row.card_status || ''),
      dueDate: isoDay(row.due_at) ?? isoDay(row.created_at),
    })),
    notes,
    changes,
    changesTruncated: ownedChanges.length > STAY_CHANGE_LIMIT,
  };
}
