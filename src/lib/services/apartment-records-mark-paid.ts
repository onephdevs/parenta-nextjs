/**
 * One-click "Mark paid" for a single unit line on Apartment records.
 *
 * Rent settles the open balance of the tenant's rent invoice for the billing period by recording
 * a real cash payment (OR number, activity log, invoice balance) through the same payment and
 * allocation code as Process Payment. Electric and water flip the existing utility bill to paid
 * through the same writer as Edit bulk. Nothing here sets a bare status without a record behind it.
 */

import pool from '@/lib/db';
import { createPayment, deletePayment } from '@/lib/api/payments';
import { invalidateDashboardCache } from '@/lib/cache/memory-cache';
import { lockTenantMoney } from '@/lib/db/tenant-money-lock';
import { allocatePaymentToInvoices } from '@/lib/services/payment-allocator';
import { describeRoom, logApartmentActivity } from '@/lib/services/apartment-records-history';
import { utilityBillLiveSql } from '@/lib/services/period-money-rules';
import { bulkUpsertApartmentUtilities } from '@/lib/services/apartment-records-service';
import { ensureLeaseForOccupiedUnit } from '@/lib/services/unit-lease-service';

const UTILITY_BILL_LIVE = utilityBillLiveSql('ub');

export type MarkPaidKind = 'rent' | 'electric' | 'water';

export type MarkPaidErrorCode =
  | 'no_tenant'
  | 'no_invoice'
  | 'no_bill'
  | 'pending_claim'
  | 'invalid_amount'
  | 'invalid_date'
  | 'already_unpaid'
  | 'recorded_payment';

export class MarkPaidError extends Error {
  constructor(
    message: string,
    public readonly code: MarkPaidErrorCode,
    public readonly paymentId?: string
  ) {
    super(message);
    this.name = 'MarkPaidError';
  }
}

export interface MarkPaidResult {
  kind: MarkPaidKind;
  roomId: string;
  amount: number;
  /** ISO date the payment or bill was marked paid */
  paidDate: string;
  paymentId?: string;
  orNumber?: string;
  invoiceId?: string;
  alreadyPaid?: boolean;
  /** What is still owed after this payment. 0 when the line is settled. */
  balance?: number;
  /** The full charge when `amount` is only what this payment covered. */
  billAmount?: number;
  /** Utility only, on mark unpaid: payments voided, so the page can take them off Total collection. */
  voided?: number;
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function manilaToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Today when it falls inside the cycle; otherwise the nearest edge so the ledger still counts it. */
function paidDateWithin(startDate: string, endDate: string): string {
  const today = manilaToday();
  if (today < startDate) return startDate;
  if (today > endDate) return endDate;
  return today;
}

/**
 * The day the office says the money arrived. Empty means today (clamped to the cycle).
 * A chosen day must sit inside the billing period and cannot be in the future.
 */
export function resolvePaidDate(startDate: string, endDate: string, requested?: string | null): string {
  if (requested == null || requested === '') return paidDateWithin(startDate, endDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requested)) {
    throw new MarkPaidError('Choose the date it was paid.', 'invalid_date');
  }
  const today = manilaToday();
  if (requested > today) {
    throw new MarkPaidError('The paid date cannot be in the future.', 'invalid_date');
  }
  if (requested < startDate || requested > endDate) {
    throw new MarkPaidError('Use a date inside this billing period.', 'invalid_date');
  }
  return requested;
}

export async function markApartmentRentPaid(params: {
  roomId: string;
  startDate: string;
  endDate: string;
  /** Day the rent was received. Defaults to today inside the cycle. */
  paidDate?: string | null;
  /** Optional part payment. Omit or match the open balance to settle in full. */
  amount?: number | null;
  /** Optional note stored on the payment (used for part payments). */
  notes?: string | null;
  actorUserId?: string | null;
}): Promise<MarkPaidResult> {
  const { roomId, startDate, endDate } = params;
  const paidDate = resolvePaidDate(startDate, endDate, params.paidDate);
  // An occupied unit with no lease gets one here, so Mark paid works without a trip to Leasing.
  await ensureLeaseForOccupiedUnit({ roomId, startDate, endDate });
  const client = await pool.connect();
  let created: MarkPaidResult | null = null;
  let tenantId = '';
  let paymentRow: Awaited<ReturnType<typeof createPayment>> | null = null;

  try {
    await client.query('BEGIN');

    const assignmentRes = await client.query<{ assignment_id: string; tenant_id: string }>(
      `
      SELECT tra.id AS assignment_id, tra.tenant_id
      FROM tenant_room_assignments tra
      WHERE tra.room_id = $1
        AND tra.assignment_status = 'active'
      ORDER BY tra.start_date DESC
      LIMIT 1
      `,
      [roomId]
    );
    const assignment = assignmentRes.rows[0];
    if (!assignment?.tenant_id) {
      throw new MarkPaidError(
        'This unit has no tenant yet. Use Set occupant on the unit first.',
        'no_tenant'
      );
    }
    tenantId = String(assignment.tenant_id);

    // Serialise per tenant so a double click cannot pay the same invoice twice.
    await lockTenantMoney(client, tenantId);

    // A tenant receipt waiting for confirmation is the real record. Confirm that one instead of
    // adding a second payment on top of it.
    const pendingRes = await client.query<{ id: string }>(
      `
      SELECT id
      FROM payments
      WHERE tenant_id = $1
        AND LOWER(COALESCE(payment_type, '')) = 'rent'
        AND LOWER(COALESCE(payment_status, '')) = 'pending'
      ORDER BY created_at DESC
      LIMIT 1
      `,
      [tenantId]
    );
    if (pendingRes.rows[0]) {
      throw new MarkPaidError(
        'This tenant has a receipt waiting for confirmation. Confirm it under Payments → Pending verification so rent is not counted twice.',
        'pending_claim',
        String(pendingRes.rows[0].id)
      );
    }

    const rentInvoiceSql = `
      SELECT
        i.id,
        COALESCE(i.balance_due, i.total_amount - COALESCE(i.amount_paid, 0)) AS balance
      FROM invoices i
      LEFT JOIN LATERAL (
        SELECT LOWER(COALESCE(ili.item_type, '')) AS item_type
        FROM invoice_line_items ili
        WHERE ili.invoice_id = i.id
        ORDER BY ili.created_at ASC, ili.id ASC
        LIMIT 1
      ) li ON true
      WHERE i.tenant_id = $1
        AND i.invoice_status = ANY($4::text[])
        AND COALESCE(i.balance_due, i.total_amount - COALESCE(i.amount_paid, 0)) > 0.009
        AND COALESCE(li.item_type, 'rent') NOT LIKE '%util%'
        AND COALESCE(li.item_type, 'rent') NOT IN ('electricity', 'water', 'deposit', 'late_fee', 'penalty')
        AND (
          COALESCE(i.negotiated_due_date, i.due_date) BETWEEN $2::date AND $3::date
          OR (
            COALESCE(i.billing_period_start, i.due_date) <= $3::date
            AND COALESCE(i.billing_period_end, i.due_date) >= $2::date
          )
        )
      ORDER BY COALESCE(i.negotiated_due_date, i.due_date) ASC NULLS LAST, i.created_at ASC
      LIMIT 1
    `;
    const openStatuses = ['draft', 'sent', 'issued', 'partial', 'overdue', 'due'];
    const invoiceRes = await client.query<{ id: string; balance: unknown }>(rentInvoiceSql, [
      tenantId,
      startDate,
      endDate,
      openStatuses,
    ]);
    let invoice = invoiceRes.rows[0];
    if (!invoice) {
      // The Sep 16–Oct 15 bills were closed when the opening balance replaced that cycle.
      // A payment recorded on this page reopens that unit's bill so the cash has an invoice.
      const closedRes = await client.query<{ id: string; balance: unknown }>(rentInvoiceSql, [
        tenantId,
        startDate,
        endDate,
        ['cancelled'],
      ]);
      const closed = closedRes.rows[0];
      if (closed) {
        await client.query(
          `
          UPDATE invoices
          SET invoice_status = CASE
                WHEN COALESCE(negotiated_due_date, due_date) < CURRENT_DATE THEN 'overdue'
                ELSE 'sent'
              END,
              notes = CONCAT_WS(E'\\n', NULLIF(notes, ''), 'Reopened to record a payment from Apartment records.'),
              updated_at = CURRENT_TIMESTAMP
          WHERE id = $1
            AND invoice_status = 'cancelled'
          `,
          [closed.id]
        );
        invoice = closed;
      }
    }
    const balance = round2(Number(invoice?.balance));
    if (!invoice) {
      throw new MarkPaidError(
        'There is no open rent invoice for this period. Open the period first, or record it from Payments.',
        'no_invoice'
      );
    }
    if (!Number.isFinite(balance) || balance <= 0) {
      throw new MarkPaidError('The rent invoice has nothing left to pay.', 'invalid_amount');
    }

    const requested =
      params.amount == null || params.amount === 0 ? null : round2(Number(params.amount));
    if (requested != null && (!Number.isFinite(requested) || requested <= 0)) {
      throw new MarkPaidError('Enter an amount greater than zero.', 'invalid_amount');
    }
    if (requested != null && requested > balance + 0.009) {
      throw new MarkPaidError(
        `Part payment must be less than the ₱${balance.toLocaleString()} still owed.`,
        'invalid_amount'
      );
    }
    const amount = requested != null && requested + 0.009 < balance ? requested : balance;
    const balanceAfter = round2(Math.max(0, balance - amount));
    const noteText = String(params.notes || '').trim();
    const paymentNotes = [
      'Marked paid from Apartment records',
      balanceAfter > 0.009 ? '(part payment)' : null,
      noteText || null,
    ]
      .filter(Boolean)
      .join(' — ');

    const paidAt = new Date(`${paidDate}T00:00:00Z`);

    paymentRow = await createPayment(
      {
        tenantId,
        roomAssignmentId: String(assignment.assignment_id),
        amount,
        paymentType: 'rent',
        paymentMethod: 'cash',
        paymentStatus: 'completed',
        paymentDate: paidAt,
        dueDate: paidAt,
        notes: paymentNotes,
      },
      client
    );

    await allocatePaymentToInvoices(
      {
        paymentId: String(paymentRow.id),
        tenantId,
        paymentAmount: paymentRow.amount,
        depositAmount: 0,
        useDeposit: false,
        preferredInvoiceId: String(invoice.id),
      },
      client
    );

    await client.query('COMMIT');

    created = {
      kind: 'rent',
      roomId,
      amount,
      paidDate,
      paymentId: String(paymentRow.id),
      orNumber: paymentRow.orNumber,
      invoiceId: String(invoice.id),
      balance: balanceAfter,
      billAmount: balance,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  if (!created || !paymentRow) {
    throw new Error('Payment was not recorded');
  }
  const result: MarkPaidResult = created;

  invalidateDashboardCache();
  const room = await describeRoom(roomId);
  logApartmentActivity({
    actorUserId: params.actorUserId || null,
    actionType: 'payment.recorded',
    category: 'payments',
    entityType: 'payment',
    entityId: result.paymentId || '',
    label: `${room ? `${room.label} · ` : ''}₱${result.amount.toLocaleString()} (rent)`,
    startDate,
    endDate,
    roomId,
    buildingId: room?.buildingId,
    summary:
      (result.balance ?? 0) > 0.009
        ? `Rent part payment ₱${result.amount.toLocaleString()} recorded${result.orNumber ? `, OR ${result.orNumber}` : ''}`
        : `Rent ₱${result.amount.toLocaleString()} marked paid${result.orNumber ? `, OR ${result.orNumber}` : ''}`,
    afterData: paymentRow as unknown as Record<string, unknown>,
    notify: true,
    extra: {
      tenantId,
      kind: 'rent',
      unitLabel: room?.label,
      via: 'mark-paid',
      balance: result.balance ?? 0,
    },
  });

  return result;
}

/** Marks payments made from this page, so Mark unpaid never voids a receipt entered elsewhere. */
const PAGE_PAYMENT_TAG = '[apartment-records]';

/** Notes on a utility payment say which bill it settles ("electric bill — Unit 4 [ledger:…]"). */
function utilityNotesFilter(kind: 'electric' | 'water'): string {
  return kind === 'electric'
    ? `p.notes ILIKE '%electric%'`
    : `p.notes ILIKE '%water%' AND p.notes NOT ILIKE '%electric%'`;
}

/** Completed utility payments for one unit's electric or water bill in the cycle. */
async function utilityPaymentsFor(params: {
  roomId: string;
  kind: 'electric' | 'water';
  startDate: string;
  endDate: string;
}): Promise<Array<{ id: string; amount: number; fromPage: boolean }>> {
  const result = await pool.query<{ id: string; amount: unknown; notes: string | null }>(
    `
    SELECT p.id, p.amount, p.notes
    FROM payments p
    LEFT JOIN LATERAL (
      SELECT ptra.room_id
      FROM tenant_room_assignments ptra
      WHERE ptra.tenant_id = p.tenant_id
      ORDER BY CASE WHEN ptra.assignment_status = 'active' THEN 0 ELSE 1 END, ptra.start_date DESC
      LIMIT 1
    ) tra ON p.room_id IS NULL
    WHERE COALESCE(p.room_id, tra.room_id) = $1
      AND LOWER(COALESCE(p.payment_type, '')) = 'utility'
      AND LOWER(COALESCE(p.payment_status, '')) IN ('paid', 'completed')
      AND p.payment_date BETWEEN $2::date AND $3::date
      AND (${utilityNotesFilter(params.kind)})
    ORDER BY p.payment_date DESC, p.created_at DESC
    `,
    [params.roomId, params.startDate, params.endDate]
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    amount: round2(Number(row.amount)),
    fromPage: String(row.notes || '').includes(PAGE_PAYMENT_TAG),
  }));
}

/**
 * Settle an electric or water bill with a real payment, the same as rent: a cash payment with an OR
 * number, so Total collection and the Payments page agree with the ✓ on the row. `amount` records a
 * part payment; the bill turns paid only once payments cover it. A unit with no tenant (the owner
 * pays) has nobody to take cash from, so its bill is just flipped, as before.
 */
export async function markApartmentUtilityPaid(params: {
  roomId: string;
  kind: 'electric' | 'water';
  startDate: string;
  endDate: string;
  /** Part payment. Defaults to the whole balance. */
  amount?: number | null;
  /** Day the bill was received. Defaults to today inside the cycle. */
  paidDate?: string | null;
  actorUserId?: string | null;
}): Promise<MarkPaidResult> {
  const { roomId, kind, startDate, endDate } = params;
  const paidDate = resolvePaidDate(startDate, endDate, params.paidDate);
  const types = kind === 'electric' ? ['electric', 'electricity'] : ['water'];

  const billRes = await pool.query<{ amount: unknown; bill_status: string | null }>(
    `
    SELECT ub.amount, ub.bill_status
    FROM utility_bills ub
    WHERE ub.room_id = $1
      AND ub.parent_bill_id IS NULL
      AND LOWER(COALESCE(ub.utility_type, '')) = ANY($4::text[])
      AND ub.billing_period_start <= $3::date
      AND ub.billing_period_end >= $2::date
      AND ${UTILITY_BILL_LIVE}
    ORDER BY ub.due_date DESC NULLS LAST
    LIMIT 1
    `,
    [roomId, startDate, endDate, types]
  );
  const bill = billRes.rows[0];
  if (!bill) {
    throw new MarkPaidError(
      `There is no ${kind} bill on this unit for the period. Add it with Edit bulk first.`,
      'no_bill'
    );
  }
  const billAmount = round2(Number(bill.amount));
  if (!Number.isFinite(billAmount) || billAmount <= 0) {
    throw new MarkPaidError(`The ${kind} bill has no amount to pay.`, 'invalid_amount');
  }

  const requested =
    params.amount == null || params.amount === 0 ? null : round2(Number(params.amount));
  if (requested != null && (!Number.isFinite(requested) || requested <= 0)) {
    throw new MarkPaidError('Enter an amount greater than zero.', 'invalid_amount');
  }

  const billPaid = String(bill.bill_status || '').toLowerCase() === 'paid';
  if (billPaid && requested == null) {
    return { kind, roomId, amount: billAmount, paidDate, billAmount, balance: 0, alreadyPaid: true };
  }

  const tenantRes = await pool.query<{ assignment_id: string; tenant_id: string }>(
    `
    SELECT tra.id AS assignment_id, tra.tenant_id
    FROM tenant_room_assignments tra
    WHERE tra.room_id = $1 AND tra.assignment_status = 'active'
    ORDER BY tra.start_date DESC
    LIMIT 1
    `,
    [roomId]
  );
  const tenant = tenantRes.rows[0];

  const room = await describeRoom(roomId);
  const kindLabel = kind === 'electric' ? 'Electric' : 'Water';
  const unitPrefix = room ? `${room.label} · ` : '';

  // Nobody to take cash from: keep the old behaviour and flip the bill.
  if (!tenant?.tenant_id) {
    await bulkUpsertApartmentUtilities({
      startDate,
      endDate,
      billStatus: 'paid',
      updates: [kind === 'electric' ? { roomId, electric: billAmount } : { roomId, water: billAmount }],
    });
    logApartmentActivity({
      actorUserId: params.actorUserId || null,
      actionType: 'apartment.utility_marked_paid',
      category: 'utilities',
      entityType: 'room',
      entityId: roomId,
      label: `${unitPrefix}${kindLabel} ₱${billAmount.toLocaleString()}`,
      startDate,
      endDate,
      roomId,
      buildingId: room?.buildingId,
      summary: `${kindLabel} bill ₱${billAmount.toLocaleString()} marked paid (no tenant, no payment recorded)`,
      extra: { kind, amount: billAmount, unitLabel: room?.label, via: 'mark-paid' },
    });
    return { kind, roomId, amount: billAmount, paidDate, billAmount, balance: 0 };
  }

  const tenantId = String(tenant.tenant_id);
  const flipToPaid = () =>
    bulkUpsertApartmentUtilities({
      startDate,
      endDate,
      billStatus: 'paid',
      updates: [kind === 'electric' ? { roomId, electric: billAmount } : { roomId, water: billAmount }],
    });

  const client = await pool.connect();
  let payment: Awaited<ReturnType<typeof createPayment>> | null = null;
  let payNow = 0;
  let balanceAfter = 0;
  try {
    await client.query('BEGIN');
    await lockTenantMoney(client, tenantId);

    const earlier = await utilityPaymentsFor({ roomId, kind, startDate, endDate });
    const paidSoFar = round2(earlier.reduce((sum, row) => sum + row.amount, 0));
    const balance = round2(billAmount - paidSoFar);

    if (balance > 0.009) {
      if (requested != null && requested > balance + 0.009) {
        throw new MarkPaidError(
          `Only ${balance.toLocaleString()} is still owed on this ${kind} bill.`,
          'invalid_amount'
        );
      }
      payNow = round2(Math.min(requested ?? balance, balance));
      balanceAfter = round2(balance - payNow);

      const paidAt = new Date(`${paidDate}T00:00:00Z`);
      payment = await createPayment(
        {
          tenantId,
          roomAssignmentId: String(tenant.assignment_id),
          amount: payNow,
          paymentType: 'utility',
          paymentMethod: 'cash',
          paymentStatus: 'completed',
          paymentDate: paidAt,
          dueDate: paidAt,
          notes: `${kindLabel} bill — ${room?.label || 'Unit'}${balanceAfter > 0.009 ? ' (part payment)' : ''} ${PAGE_PAYMENT_TAG}`,
        },
        client
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  // Payments already cover the bill: only the status was behind.
  if (!payment) {
    await flipToPaid();
    return { kind, roomId, amount: billAmount, paidDate, billAmount, balance: 0, alreadyPaid: true };
  }

  if (balanceAfter <= 0.009) await flipToPaid();
  else invalidateDashboardCache();

  logApartmentActivity({
    actorUserId: params.actorUserId || null,
    actionType: 'apartment.utility_marked_paid',
    category: 'utilities',
    entityType: 'payment',
    entityId: String(payment.id),
    label: `${unitPrefix}${kindLabel} ₱${payNow.toLocaleString()}`,
    startDate,
    endDate,
    roomId,
    buildingId: room?.buildingId,
    summary:
      balanceAfter > 0.009
        ? `${kindLabel} part payment ₱${payNow.toLocaleString()} of ₱${billAmount.toLocaleString()}, ₱${balanceAfter.toLocaleString()} still owed${payment.orNumber ? `, OR ${payment.orNumber}` : ''}`
        : `${kindLabel} bill ₱${billAmount.toLocaleString()} paid${payment.orNumber ? `, OR ${payment.orNumber}` : ''}`,
    afterData: payment as unknown as Record<string, unknown>,
    notify: true,
    extra: { kind, amount: payNow, billAmount, balance: balanceAfter, unitLabel: room?.label, via: 'mark-paid' },
  });

  return {
    kind,
    roomId,
    amount: payNow,
    paidDate,
    paymentId: String(payment.id),
    orNumber: payment.orNumber,
    billAmount,
    balance: balanceAfter,
  };
}

async function logMarkedUnpaid(params: {
  actorUserId?: string | null;
  roomId: string;
  kind: MarkPaidKind;
  amount: number;
  paymentId?: string;
  startDate: string;
  endDate: string;
}): Promise<void> {
  const label = params.kind === 'rent' ? 'Rent' : params.kind === 'electric' ? 'Electric' : 'Water';
  const room = await describeRoom(params.roomId);
  logApartmentActivity({
    actorUserId: params.actorUserId || null,
    actionType: 'payment.marked_unpaid',
    category: 'payments',
    entityType: params.paymentId ? 'payment' : 'room',
    entityId: params.paymentId || params.roomId,
    label: `${room ? `${room.label} · ` : ''}${label}`,
    startDate: params.startDate,
    endDate: params.endDate,
    roomId: params.roomId,
    buildingId: room?.buildingId,
    summary: `${label} ₱${params.amount.toLocaleString()} marked unpaid${
      params.kind === 'rent' ? ' and the payment voided' : ''
    }`,
    extra: { kind: params.kind, amount: params.amount, unitLabel: room?.label, via: 'mark-unpaid' },
  });
}

/** Undo Mark paid for rent: void the completed rent payments in this cycle and restore the invoice. */
export async function markApartmentRentUnpaid(params: {
  roomId: string;
  startDate: string;
  endDate: string;
  actorUserId?: string | null;
}): Promise<MarkPaidResult> {
  const { roomId, startDate, endDate } = params;
  const found = await pool.query<{ id: string; amount: unknown }>(
    `
    SELECT p.id, p.amount
    FROM payments p
    LEFT JOIN LATERAL (
      SELECT ptra.room_id
      FROM tenant_room_assignments ptra
      WHERE ptra.tenant_id = p.tenant_id
      ORDER BY CASE WHEN ptra.assignment_status = 'active' THEN 0 ELSE 1 END, ptra.start_date DESC
      LIMIT 1
    ) tra ON p.room_id IS NULL
    WHERE COALESCE(p.room_id, tra.room_id) = $1
      AND LOWER(COALESCE(p.payment_type, '')) = 'rent'
      AND LOWER(COALESCE(p.payment_status, '')) IN ('paid', 'completed')
      AND p.payment_date BETWEEN $2::date AND $3::date
    ORDER BY p.payment_date DESC, p.created_at DESC
    `,
    [roomId, startDate, endDate]
  );
  if (found.rows.length === 0) {
    throw new MarkPaidError('Rent is already unpaid for this period.', 'already_unpaid');
  }

  let amount = 0;
  let paymentId = '';
  for (const row of found.rows) {
    amount = round2(amount + Number(row.amount));
    paymentId = String(row.id);
    await deletePayment(String(row.id));
  }

  invalidateDashboardCache();
  await logMarkedUnpaid({
    actorUserId: params.actorUserId,
    roomId,
    kind: 'rent',
    amount,
    paymentId,
    startDate,
    endDate,
  });

  return {
    kind: 'rent',
    roomId,
    amount,
    paidDate: paidDateWithin(startDate, endDate),
    paymentId,
  };
}

/**
 * Undo Mark paid for electric or water: void the utility payments for that bill in the cycle, as
 * rent does, then put the bill back to pending. The amount stays on the row.
 */
export async function markApartmentUtilityUnpaid(params: {
  roomId: string;
  kind: 'electric' | 'water';
  startDate: string;
  endDate: string;
  actorUserId?: string | null;
}): Promise<MarkPaidResult> {
  const { roomId, kind, startDate, endDate } = params;
  const types = kind === 'electric' ? ['electric', 'electricity'] : ['water'];
  const billRes = await pool.query<{ amount: unknown; bill_status: string | null }>(
    `
    SELECT ub.amount, ub.bill_status
    FROM utility_bills ub
    WHERE ub.room_id = $1
      AND ub.parent_bill_id IS NULL
      AND LOWER(COALESCE(ub.utility_type, '')) = ANY($4::text[])
      AND ub.billing_period_start <= $3::date
      AND ub.billing_period_end >= $2::date
      AND ${UTILITY_BILL_LIVE}
    ORDER BY ub.due_date DESC NULLS LAST
    LIMIT 1
    `,
    [roomId, startDate, endDate, types]
  );
  const bill = billRes.rows[0];
  if (!bill) {
    throw new MarkPaidError(
      `There is no ${kind} bill on this unit for the period.`,
      'no_bill'
    );
  }
  const amount = round2(Number(bill.amount));
  const allPayments = await utilityPaymentsFor({ roomId, kind, startDate, endDate });
  const payments = allPayments.filter((row) => row.fromPage);
  const elsewhere = round2(allPayments.filter((row) => !row.fromPage).reduce((sum, row) => sum + row.amount, 0));
  const billPaid = String(bill.bill_status || '').toLowerCase() === 'paid';
  if (!billPaid && allPayments.length === 0) {
    throw new MarkPaidError(`The ${kind} bill is already unpaid.`, 'already_unpaid');
  }
  // A receipt entered on Payments or imported from the ledger is a record of its own. Flipping the
  // bill back would leave that money counted, so it has to be voided where it was recorded.
  if (elsewhere + 0.01 >= amount && payments.length === 0) {
    throw new MarkPaidError(
      `This ${kind} bill was paid by a receipt recorded under Payments. Void that receipt there to mark it unpaid.`,
      'recorded_payment'
    );
  }

  let voided = 0;
  let lastPaymentId: string | undefined;
  for (const payment of payments) {
    await deletePayment(payment.id);
    voided = round2(voided + payment.amount);
    lastPaymentId = payment.id;
  }

  if (billPaid) {
    await bulkUpsertApartmentUtilities({
      startDate,
      endDate,
      billStatus: 'pending',
      updates: [kind === 'electric' ? { roomId, electric: amount } : { roomId, water: amount }],
    });
  } else {
    invalidateDashboardCache();
  }

  await logMarkedUnpaid({
    actorUserId: params.actorUserId,
    roomId,
    kind,
    amount,
    paymentId: lastPaymentId,
    startDate,
    endDate,
  });

  return {
    kind,
    roomId,
    amount,
    paidDate: paidDateWithin(startDate, endDate),
    billAmount: amount,
    // Receipts recorded elsewhere stay counted, so only the rest is owed.
    balance: round2(Math.max(0, amount - elsewhere)),
    ...(voided > 0 ? { paymentId: lastPaymentId, voided } : {}),
  };
}
