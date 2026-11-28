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
import { logActivitySafe } from '@/lib/services/activity-logger';
import { utilityBillLiveSql } from '@/lib/services/period-money-rules';
import { bulkUpsertApartmentUtilities } from '@/lib/services/apartment-records-service';

const UTILITY_BILL_LIVE = utilityBillLiveSql('ub');

export type MarkPaidKind = 'rent' | 'electric' | 'water';

export type MarkPaidErrorCode =
  | 'no_tenant'
  | 'no_invoice'
  | 'no_bill'
  | 'pending_claim'
  | 'invalid_amount'
  | 'already_unpaid';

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

export async function markApartmentRentPaid(params: {
  roomId: string;
  startDate: string;
  endDate: string;
  actorUserId?: string | null;
}): Promise<MarkPaidResult> {
  const { roomId, startDate, endDate } = params;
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
      throw new MarkPaidError('This unit has no active tenant to take rent from.', 'no_tenant');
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

    const invoiceRes = await client.query<{ id: string; balance: unknown }>(
      `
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
        AND i.invoice_status IN ('draft', 'sent', 'issued', 'partial', 'overdue', 'due')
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
      `,
      [tenantId, startDate, endDate]
    );
    const invoice = invoiceRes.rows[0];
    const amount = round2(Number(invoice?.balance));
    if (!invoice) {
      throw new MarkPaidError(
        'There is no open rent invoice for this period. Open the period first, or record it from Payments.',
        'no_invoice'
      );
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new MarkPaidError('The rent invoice has nothing left to pay.', 'invalid_amount');
    }

    const paidDate = paidDateWithin(startDate, endDate);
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
        notes: 'Marked paid from Apartment records',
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
  logActivitySafe({
    actorUserId: params.actorUserId || null,
    actorRole: 'admin',
    actionType: 'payment.recorded',
    category: 'payments',
    entityType: 'payment',
    entityId: result.paymentId || '',
    entityLabel: `₱${result.amount.toLocaleString()} (rent)`,
    afterData: paymentRow as unknown as Record<string, unknown>,
    link: '/admin/reports/apartment-records',
    metadata: {
      link: '/admin/reports/apartment-records',
      tenantId,
      source: 'apartment-records-mark-paid',
    },
  });

  return result;
}

export async function markApartmentUtilityPaid(params: {
  roomId: string;
  kind: 'electric' | 'water';
  startDate: string;
  endDate: string;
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
      `There is no ${kind} bill on this unit for the period. Add it with Edit bulk first.`,
      'no_bill'
    );
  }
  const amount = round2(Number(bill.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new MarkPaidError(`The ${kind} bill has no amount to pay.`, 'invalid_amount');
  }

  const paidDate = paidDateWithin(startDate, endDate);
  const base = { kind, roomId, amount, paidDate } as const;
  if (String(bill.bill_status || '').toLowerCase() === 'paid') {
    return { ...base, alreadyPaid: true };
  }

  // Same writer as Edit bulk, so the hidden Expenses card and cache stay in step.
  await bulkUpsertApartmentUtilities({
    startDate,
    endDate,
    billStatus: 'paid',
    updates: [kind === 'electric' ? { roomId, electric: amount } : { roomId, water: amount }],
  });

  return { ...base };
}

async function logMarkedUnpaid(params: {
  actorUserId?: string | null;
  roomId: string;
  kind: MarkPaidKind;
  amount: number;
  paymentId?: string;
}): Promise<void> {
  const label = params.kind === 'rent' ? 'Rent' : params.kind === 'electric' ? 'Electric' : 'Water';
  logActivitySafe({
    actorUserId: params.actorUserId || null,
    actorRole: 'admin',
    actionType: 'payment.marked_unpaid',
    category: 'payments',
    entityType: params.paymentId ? 'payment' : 'room',
    entityId: params.paymentId || params.roomId,
    entityLabel: `${label} marked unpaid`,
    link: '/admin/reports/apartment-records',
    metadata: {
      link: '/admin/reports/apartment-records',
      source: 'apartment-records-mark-unpaid',
      roomId: params.roomId,
      kind: params.kind,
      amount: params.amount,
    },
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
  });

  return {
    kind: 'rent',
    roomId,
    amount,
    paidDate: paidDateWithin(startDate, endDate),
    paymentId,
  };
}

/** Flip an electric or water bill back to unpaid. The amount stays on the row. */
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
  if (String(bill.bill_status || '').toLowerCase() !== 'paid') {
    throw new MarkPaidError(`The ${kind} bill is already unpaid.`, 'already_unpaid');
  }

  await bulkUpsertApartmentUtilities({
    startDate,
    endDate,
    billStatus: 'pending',
    updates: [kind === 'electric' ? { roomId, electric: amount } : { roomId, water: amount }],
  });

  await logMarkedUnpaid({
    actorUserId: params.actorUserId,
    roomId,
    kind,
    amount,
  });

  return {
    kind,
    roomId,
    amount,
    paidDate: paidDateWithin(startDate, endDate),
  };
}
