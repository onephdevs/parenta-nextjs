/**
 * Deposit settlement at move-out.
 *
 * When a tenant leaves, the office decides what happens to the deposit they hold:
 *   1. apply it to what they still owe (oldest invoice first),
 *   2. refund some of it,
 *   3. keep (forfeit) some of it.
 *
 * Accounting follows the existing deposit ledger (see `get_tenant_deposit_balance`):
 *   - balance = SUM(deposit) + SUM(adjustment) - SUM(refund) - SUM(applied)
 *   - 'applied' rows are POSITIVE amounts tied to an invoice (`applied_to_invoice_id`); the invoice's
 *     `amount_paid` goes up by the same amount (same mechanism as `applyDepositToInvoice`).
 *   - 'refund' rows are POSITIVE amounts (the function subtracts them).
 *   - 'adjustment' rows are SIGNED (positive adds, negative removes). A forfeit is therefore a
 *     NEGATIVE adjustment.
 *
 * `planSettlement` is pure. `executeMoveOutSettlement` runs inside the caller's transaction and takes
 * the tenant money lock before reading the balance.
 */

import type { PoolClient } from 'pg';
import pool from '@/lib/db';
import { lockTenantMoney, selectTenantDepositBalance } from '@/lib/db/tenant-money-lock';
import { deriveBillStatusFromAmounts } from '@/lib/billing/invoice-due';
import { deriveInvoiceStatus } from '@/lib/services/invoice-status-recalculator';

export interface MoveOutSettlementInput {
  /** Apply the deposit to the oldest unpaid invoices first. */
  applyToUnpaid?: boolean;
  /** Money handed back to the tenant. */
  refundAmount?: number;
  /** Money the landlord keeps. */
  forfeitAmount?: number;
  note?: string;
}

export interface UnpaidInvoice {
  id: string;
  invoiceNumber: string;
  balanceDue: number;
  dueDate: string | null;
  status: string;
}

export interface MoveOutSettlementPreview {
  tenantId: string;
  tenantName: string;
  depositBalance: number;
  unpaidInvoices: UnpaidInvoice[];
  unpaidTotal: number;
  suggestedApply: number;
  suggestedRefund: number;
}

export interface SettlementAllocation {
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
}

export interface SettlementPlan {
  allocations: SettlementAllocation[];
  appliedTotal: number;
  refundAmount: number;
  forfeitAmount: number;
  /** Deposit still held after the settlement. */
  remainingBalance: number;
}

export type PlanSettlementResult =
  | { ok: true; plan: SettlementPlan }
  | { ok: false; error: string };

export interface MoveOutSettlementSummary extends SettlementPlan {
  depositBalanceBefore: number;
  invoicesPaidInFull: number;
  note: string | null;
}

export class MoveOutSettlementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoveOutSettlementError';
  }
}

const CENT = 0.005;

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Oldest due date first; undated invoices last; ties by invoice number so the order is stable. */
function byOldest(a: UnpaidInvoice, b: UnpaidInvoice): number {
  const da = a.dueDate ? String(a.dueDate).slice(0, 10) : '9999-12-31';
  const db = b.dueDate ? String(b.dueDate).slice(0, 10) : '9999-12-31';
  if (da !== db) return da < db ? -1 : 1;
  return a.invoiceNumber < b.invoiceNumber ? -1 : a.invoiceNumber > b.invoiceNumber ? 1 : 0;
}

export function suggestSettlement(depositBalance: number, unpaidTotal: number) {
  const deposit = Math.max(0, roundMoney(depositBalance));
  const unpaid = Math.max(0, roundMoney(unpaidTotal));
  const suggestedApply = Math.min(deposit, unpaid);
  return { suggestedApply, suggestedRefund: roundMoney(deposit - suggestedApply) };
}

function validAmount(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

/**
 * Works out what the settlement does, or why it can't. Applying comes first (oldest invoice first),
 * so the refund and the forfeit can only take what is left.
 */
export function planSettlement(input: {
  depositBalance: number;
  unpaidInvoices: UnpaidInvoice[];
  applyToUnpaid?: boolean;
  refundAmount?: number;
  forfeitAmount?: number;
}): PlanSettlementResult {
  if (!validAmount(input.refundAmount) || !validAmount(input.forfeitAmount)) {
    return { ok: false, error: 'Amounts must be numbers of zero or more.' };
  }
  const balance = Number(input.depositBalance);
  if (!Number.isFinite(balance)) return { ok: false, error: 'The deposit balance is not valid.' };
  const deposit = Math.max(0, roundMoney(balance));
  const refund = roundMoney(input.refundAmount ?? 0);
  const forfeit = roundMoney(input.forfeitAmount ?? 0);

  const allocations: SettlementAllocation[] = [];
  let left = deposit;
  if (input.applyToUnpaid) {
    for (const invoice of [...input.unpaidInvoices].sort(byOldest)) {
      if (left < CENT) break;
      const owed = roundMoney(invoice.balanceDue);
      if (!(owed > 0)) continue;
      const amount = Math.min(owed, left);
      allocations.push({ invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, amount: roundMoney(amount) });
      left = roundMoney(left - amount);
    }
  }
  const appliedTotal = roundMoney(allocations.reduce((sum, row) => sum + row.amount, 0));

  if (refund + forfeit > left + CENT) {
    return {
      ok: false,
      error:
        `Refund and keep add up to more than the deposit left (${left.toFixed(2)}` +
        (appliedTotal > 0 ? ` after applying ${appliedTotal.toFixed(2)} to unpaid invoices` : '') +
        ').',
    };
  }

  return {
    ok: true,
    plan: {
      allocations,
      appliedTotal,
      refundAmount: refund,
      forfeitAmount: forfeit,
      remainingBalance: roundMoney(left - refund - forfeit),
    },
  };
}

/** Today in Manila, as a date the ledger's DATE column takes as-is. */
function manilaDay(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

interface Queryable {
  query: PoolClient['query'];
}

interface UnpaidInvoiceRow {
  id: string;
  invoice_number: string;
  total_amount: string | number;
  amount_paid: string | number;
  balance_due: string | number;
  invoice_status: string;
  due_date: string | null;
  negotiated_due_date: string | null;
  issue_date: string | null;
}

/**
 * What the tenant still owes once the move-out has run: money-bearing invoices with a balance, minus
 * the unissued, untouched ones after the last day (move-out cancels those).
 */
async function selectUnpaidInvoices(
  db: Queryable,
  tenantId: string,
  endDate: string,
  lock: boolean
): Promise<UnpaidInvoiceRow[]> {
  const res = await db.query(
    `SELECT i.id, i.invoice_number, i.total_amount, i.amount_paid, i.balance_due, i.invoice_status,
            i.due_date::text AS due_date,
            i.negotiated_due_date::text AS negotiated_due_date,
            i.issue_date::text AS issue_date
     FROM invoices i
     WHERE i.tenant_id = $1::uuid
       AND COALESCE(i.invoice_status, '') <> 'cancelled'
       AND i.balance_due > 0
       AND NOT (
         i.invoice_status IN ('draft', 'sent')
         AND COALESCE(i.amount_paid, 0) = 0
         AND i.issue_date > $2::date
       )
     ORDER BY COALESCE(i.negotiated_due_date, i.due_date) ASC NULLS LAST, i.created_at ASC
     ${lock ? 'FOR UPDATE OF i' : ''}`,
    [tenantId, endDate]
  );
  return res.rows as UnpaidInvoiceRow[];
}

function toUnpaidInvoice(row: UnpaidInvoiceRow): UnpaidInvoice {
  return {
    id: String(row.id),
    invoiceNumber: String(row.invoice_number),
    balanceDue: roundMoney(Number(row.balance_due)),
    dueDate: row.negotiated_due_date || row.due_date || null,
    status: String(row.invoice_status),
  };
}

/** Read-only: what the move-out dialog shows. Null when the unit has no active tenant. */
export async function getMoveOutSettlementPreview(
  roomId: string,
  endDate: string
): Promise<MoveOutSettlementPreview | null> {
  const lease = await pool.query(
    `SELECT tra.tenant_id, TRIM(CONCAT(t.first_name, ' ', t.last_name)) AS tenant_name
     FROM tenant_room_assignments tra
     JOIN tenants t ON t.id = tra.tenant_id
     WHERE tra.room_id = $1::uuid AND tra.assignment_status = 'active'
     ORDER BY tra.start_date DESC
     LIMIT 1`,
    [roomId]
  );
  const row = lease.rows[0];
  if (!row) return null;
  const tenantId = String(row.tenant_id);

  const [balanceRes, invoiceRows] = await Promise.all([
    pool.query('SELECT get_tenant_deposit_balance($1) AS balance', [tenantId]),
    selectUnpaidInvoices(pool, tenantId, endDate, false),
  ]);
  const depositBalance = Math.max(0, roundMoney(parseFloat(String(balanceRes.rows[0]?.balance ?? 0)) || 0));
  const unpaidInvoices = invoiceRows.map(toUnpaidInvoice);
  const unpaidTotal = roundMoney(unpaidInvoices.reduce((sum, invoice) => sum + invoice.balanceDue, 0));
  return {
    tenantId,
    tenantName: String(row.tenant_name || '').trim() || 'Tenant',
    depositBalance,
    unpaidInvoices,
    unpaidTotal,
    ...suggestSettlement(depositBalance, unpaidTotal),
  };
}

const peso = (value: number) =>
  `₱${value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One plain sentence for the activity log, e.g. "Deposit: ₱3,000.00 applied to unpaid invoices, ₱1,000.00 refunded." */
export function describeSettlement(summary: SettlementPlan): string {
  const parts: string[] = [];
  if (summary.appliedTotal > 0) parts.push(`${peso(summary.appliedTotal)} applied to unpaid invoices`);
  if (summary.refundAmount > 0) parts.push(`${peso(summary.refundAmount)} refunded`);
  if (summary.forfeitAmount > 0) parts.push(`${peso(summary.forfeitAmount)} kept`);
  if (parts.length === 0) return 'Deposit left as it was.';
  return `Deposit: ${parts.join(', ')}.`;
}

/** True when the request asks for something to happen to the money. */
export function hasSettlementRequest(settlement?: MoveOutSettlementInput | null): boolean {
  if (!settlement) return false;
  return (
    Boolean(settlement.applyToUnpaid) ||
    Number(settlement.refundAmount) > 0 ||
    Number(settlement.forfeitAmount) > 0
  );
}

/**
 * Runs inside the move-out transaction, after the unissued invoices were cancelled. Takes the tenant
 * money lock first, then reads the balance and the unpaid invoices on the same client.
 */
export async function executeMoveOutSettlement(
  client: PoolClient,
  params: {
    tenantId: string;
    endDate: string;
    actorUserId?: string | null;
    settlement: MoveOutSettlementInput;
  }
): Promise<MoveOutSettlementSummary> {
  const { tenantId, endDate, settlement } = params;
  const actor = params.actorUserId || null;
  // One line in the ledger: the note's line breaks become spaces.
  const note =
    typeof settlement.note === 'string' && settlement.note.trim()
      ? settlement.note.replace(/\s+/g, ' ').trim().slice(0, 500)
      : null;

  // Cheap input checks first so a bad request never takes the lock.
  if (!validAmount(settlement.refundAmount) || !validAmount(settlement.forfeitAmount)) {
    throw new MoveOutSettlementError('Amounts must be numbers of zero or more.');
  }

  await lockTenantMoney(client, tenantId);
  const balance = await selectTenantDepositBalance(client, tenantId);
  const rows = await selectUnpaidInvoices(client, tenantId, endDate, true);
  const unpaid = rows.map(toUnpaidInvoice);
  const planned = planSettlement({
    depositBalance: balance,
    unpaidInvoices: unpaid,
    applyToUnpaid: Boolean(settlement.applyToUnpaid),
    refundAmount: settlement.refundAmount,
    forfeitAmount: settlement.forfeitAmount,
  });
  if (!planned.ok) throw new MoveOutSettlementError(planned.error);
  const { plan } = planned;
  const day = manilaDay();
  const withNote = (text: string) => (note ? `${text} (${note})` : text);

  let invoicesPaidInFull = 0;
  if (plan.allocations.length > 0) {
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    for (const allocation of plan.allocations) {
      const invoice = byId.get(allocation.invoiceId);
      if (!invoice) throw new MoveOutSettlementError('An invoice changed while settling. Try again.');
      await client.query(
        `INSERT INTO deposit_ledger (
           tenant_id, amount, transaction_type, applied_to_invoice_id, description, transaction_date, created_by
         ) VALUES ($1, $2, 'applied', $3, $4, $5::date, $6)`,
        [
          tenantId,
          allocation.amount,
          allocation.invoiceId,
          withNote(`Deposit applied to invoice ${allocation.invoiceNumber} at move-out`),
          day,
          actor,
        ]
      );
      const totalAmount = Number(invoice.total_amount);
      const newPaid = roundMoney(Number(invoice.amount_paid) + allocation.amount);
      const { newStatus } = deriveInvoiceStatus({
        totalAmount,
        totalPaid: newPaid,
        dueDate: invoice.due_date,
        negotiatedDueDate: invoice.negotiated_due_date,
        issueDate: invoice.issue_date,
        currentStatus: invoice.invoice_status,
      });
      if (newStatus === 'paid') invoicesPaidInFull += 1;
      await client.query(
        `UPDATE invoices
         SET amount_paid = $1,
             invoice_status = $2,
             bill_status = $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $4::uuid`,
        [newPaid, newStatus, deriveBillStatusFromAmounts(totalAmount, newPaid), allocation.invoiceId]
      );
    }
  }

  if (plan.refundAmount > 0) {
    await client.query(
      `INSERT INTO deposit_ledger (
         tenant_id, amount, transaction_type, description, transaction_date, created_by
       ) VALUES ($1, $2, 'refund', $3, $4::date, $5)`,
      [tenantId, plan.refundAmount, withNote(`Deposit refunded at move-out on ${endDate}`), day, actor]
    );
  }

  if (plan.forfeitAmount > 0) {
    // Adjustments are signed in get_tenant_deposit_balance: negative removes from the balance.
    await client.query(
      `INSERT INTO deposit_ledger (
         tenant_id, amount, transaction_type, description, transaction_date, created_by
       ) VALUES ($1, $2, 'adjustment', $3, $4::date, $5)`,
      [tenantId, -plan.forfeitAmount, withNote('Forfeited at move-out'), day, actor]
    );
  }

  return { ...plan, depositBalanceBefore: roundMoney(balance), invoicesPaidInFull, note };
}
