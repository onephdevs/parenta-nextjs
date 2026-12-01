/**
 * Money taken on the day someone moves in: the security deposit, the advance rent and the utility
 * deposit. Written the same way the Sheet3 import writes a new tenant's money:
 *   - one `payments` row per amount (paid, cash, dated the day it was received),
 *   - a `deposit_ledger` row for the security and utility deposits (they are refundable),
 *   - the matching total on the lease (`deposit_paid`, `advance_paid`, `utility_deposit_paid`).
 *
 * It runs inside the caller's transaction (Set occupant), so a failure here undoes the move-in
 * instead of leaving a tenant with half their money recorded.
 */

import type { PoolClient } from 'pg';
import { lockTenantMoney } from '@/lib/db/tenant-money-lock';

export const MAX_MOVE_IN_AMOUNT = 10_000_000;

export type MoveInPaymentKind = 'security' | 'advance' | 'utility';

export class MoveInAmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoveInAmountError';
  }
}

export interface MoveInAmounts {
  deposit: number;
  advance: number;
  utilityDeposit: number;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * One typed amount -> pesos rounded to centavos. Empty means "nothing was paid" (0).
 * Anything that is not a number from 0 to 10,000,000 is refused with a plain-English message.
 */
export function normalizeMoveInAmount(value: unknown, label: string): number {
  if (value == null) return 0;
  if (typeof value === 'string') {
    if (value.trim() === '') return 0;
  } else if (typeof value !== 'number') {
    throw new MoveInAmountError(`${label} must be a number`);
  }
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    throw new MoveInAmountError(`${label} must be a number`);
  }
  if (amount < 0) {
    throw new MoveInAmountError(`${label} cannot be negative`);
  }
  if (amount > MAX_MOVE_IN_AMOUNT) {
    throw new MoveInAmountError(`${label} cannot be more than ${MAX_MOVE_IN_AMOUNT.toLocaleString('en-US')}`);
  }
  return Math.round(amount * 100) / 100;
}

export function normalizeMoveInAmounts(input: {
  deposit?: unknown;
  advance?: unknown;
  utilityDeposit?: unknown;
}): MoveInAmounts {
  return {
    deposit: normalizeMoveInAmount(input.deposit, 'Security deposit'),
    advance: normalizeMoveInAmount(input.advance, 'Advance rent'),
    utilityDeposit: normalizeMoveInAmount(input.utilityDeposit, 'Utility deposit'),
  };
}

export function totalMoveInAmount(amounts: MoveInAmounts): number {
  return Math.round((amounts.deposit + amounts.advance + amounts.utilityDeposit) * 100) / 100;
}

/** The reference tag stored in the payment's notes. It is what makes a second run a no-op. */
export function moveInTag(kind: MoveInPaymentKind): string {
  return `[move-in:${kind}]`;
}

// ---------------------------------------------------------------------------
// recordMoveInPayments
// ---------------------------------------------------------------------------

export interface RecordMoveInPaymentsParams {
  tenantId: string;
  assignmentId: string;
  roomId: string;
  buildingId?: string | null;
  moveInDate: string;
  /** Day the money was received. Defaults to the move-in date. */
  paidOn?: string | null;
  deposit?: unknown;
  advance?: unknown;
  utilityDeposit?: unknown;
  actorUserId?: string | null;
}

export interface RecordMoveInPaymentsResult {
  /** What was written by this call (an amount already on file for the lease is skipped). */
  recorded: MoveInAmounts;
  paymentIds: string[];
  depositLedgerEntries: number;
}

const EMPTY: MoveInAmounts = { deposit: 0, advance: 0, utilityDeposit: 0 };

const KINDS: Array<{
  kind: MoveInPaymentKind;
  field: keyof MoveInAmounts;
  paymentType: 'deposit' | 'advance';
  label: string;
  column: 'deposit_paid' | 'advance_paid' | 'utility_deposit_paid';
  refundable: boolean;
}> = [
  { kind: 'security', field: 'deposit', paymentType: 'deposit', label: 'Security deposit', column: 'deposit_paid', refundable: true },
  { kind: 'advance', field: 'advance', paymentType: 'advance', label: '1-month advance', column: 'advance_paid', refundable: false },
  { kind: 'utility', field: 'utilityDeposit', paymentType: 'deposit', label: 'Utility deposit', column: 'utility_deposit_paid', refundable: true },
];

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function recordMoveInPayments(
  client: PoolClient,
  params: RecordMoveInPaymentsParams
): Promise<RecordMoveInPaymentsResult> {
  const amounts = normalizeMoveInAmounts(params);
  if (totalMoveInAmount(amounts) <= 0) {
    return { recorded: { ...EMPTY }, paymentIds: [], depositLedgerEntries: 0 };
  }

  const moveIn = String(params.moveInDate || '').slice(0, 10);
  if (!ISO_DATE.test(moveIn)) throw new MoveInAmountError('Move-in date must be a valid date');
  const paidOn = params.paidOn ? String(params.paidOn).slice(0, 10) : moveIn;
  if (!ISO_DATE.test(paidOn)) throw new MoveInAmountError('Paid-on date must be a valid date');

  // Same lock the deposit screens take, so a refund cannot read a balance halfway through this.
  await lockTenantMoney(client, params.tenantId);

  // Already recorded for this lease? Then writing it again would double the tenant's money.
  const existing = await client.query<{ notes: string | null }>(
    `SELECT notes FROM payments
     WHERE assignment_id = $1::uuid AND notes LIKE '%[move-in:%'`,
    [params.assignmentId]
  );
  const already = new Set<string>();
  for (const row of existing.rows) {
    for (const entry of KINDS) {
      if (String(row.notes || '').includes(moveInTag(entry.kind))) already.add(entry.kind);
    }
  }

  const recorded: MoveInAmounts = { ...EMPTY };
  const paymentIds: string[] = [];
  let depositLedgerEntries = 0;
  const columnTotals: Record<string, number> = {};

  for (const entry of KINDS) {
    const amount = amounts[entry.field];
    if (amount <= 0 || already.has(entry.kind)) continue;

    const payment = await client.query<{ id: string }>(
      `INSERT INTO payments (
         tenant_id, assignment_id, room_id, amount, payment_type, payment_method,
         payment_date, due_date, payment_status, notes
       ) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,'cash',$6::date,$7::date,'paid',$8)
       RETURNING id::text`,
      [
        params.tenantId,
        params.assignmentId,
        params.roomId,
        amount,
        entry.paymentType,
        paidOn,
        moveIn,
        `${entry.label} - move-in ${moveInTag(entry.kind)}`,
      ]
    );
    const paymentId = String(payment.rows[0]?.id || '');
    if (paymentId) paymentIds.push(paymentId);

    if (entry.refundable) {
      await client.query(
        `INSERT INTO deposit_ledger (
           tenant_id, amount, transaction_type, payment_id, description, transaction_date, created_by
         ) VALUES ($1::uuid,$2,'deposit',$3::uuid,$4,$5::date,$6)`,
        [
          params.tenantId,
          amount,
          paymentId || null,
          `${entry.label} - move-in ${moveInTag(entry.kind)}`,
          paidOn,
          params.actorUserId || null,
        ]
      );
      depositLedgerEntries += 1;
    }

    if (entry.kind === 'advance' && paymentId) {
      // The advance is prepaid rent: keep it as the tenant's advance (credit) so it is applied to
      // the rent invoices as they open, the same way every other advance works.
      await client.query(
        `INSERT INTO tenant_credits (tenant_id, amount, source, payment_id, description, status)
         VALUES ($1::uuid,$2,'excess_payment',$3::uuid,$4,'available')`,
        [params.tenantId, amount, paymentId, `Advance rent at move-in ${moveInTag('advance')}`]
      );
    }

    recorded[entry.field] = amount;
    columnTotals[entry.column] = amount;
  }

  if (paymentIds.length > 0) {
    await client.query(
      `UPDATE tenant_room_assignments
       SET deposit_paid = COALESCE(deposit_paid, 0) + $1::numeric,
           advance_paid = COALESCE(advance_paid, 0) + $2::numeric,
           utility_deposit_paid = COALESCE(utility_deposit_paid, 0) + $3::numeric,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $4::uuid`,
      [
        columnTotals.deposit_paid ?? 0,
        columnTotals.advance_paid ?? 0,
        columnTotals.utility_deposit_paid ?? 0,
        params.assignmentId,
      ]
    );
  }

  return { recorded, paymentIds, depositLedgerEntries };
}
