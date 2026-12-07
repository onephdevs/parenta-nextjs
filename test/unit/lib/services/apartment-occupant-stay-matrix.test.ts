import { afterEach, describe, expect, it } from 'vitest';
import { setActiveBillingCycleMode } from '@/lib/billing-cycle';
import {
  assembleStayStatement,
  dateInWindow,
  documentInStay,
  expenseInStay,
  activityInStay,
  invoiceInStay,
  leaseWindow,
  paymentInStay,
  paymentShare,
  rangesOverlap,
  recordInStay,
  settlementInStay,
  stayWindow,
  taskInStay,
  utilityBillIsUnitCharge,
  utilityInStay,
  type StayAssemblyInput,
  type StayExpenseInput,
  type StayInvoiceInput,
  type StayNeighbor,
  type StayPaymentInput,
  type StayScope,
  type StayUtilityInput,
} from '@/lib/services/apartment-occupant-stay';

/**
 * Journeys the office can hit on one stay: current and former tenants, money that
 * belongs to someone else, and the odd rows that still have to land on the right line.
 * Pure. No database.
 */

const scope: StayScope = {
  assignmentId: 'lease-a',
  tenantId: 'tenant-a',
  roomId: 'room-a',
  window: stayWindow('2026-06-01', '2026-07-15'),
};

function pay(over: Partial<StayPaymentInput> = {}): StayPaymentInput {
  return {
    id: 'pay',
    assignmentId: scope.assignmentId,
    tenantId: scope.tenantId,
    roomId: scope.roomId,
    amount: 1000,
    paymentType: 'rent',
    paymentDate: '2026-06-20',
    paymentStatus: 'paid',
    paymentMethod: 'cash',
    ...over,
  };
}

function expense(over: Partial<StayExpenseInput> = {}): StayExpenseInput {
  return {
    id: 'exp',
    roomId: scope.roomId,
    amount: 100,
    expenseDate: '2026-06-20',
    category: 'repairs',
    ...over,
  };
}

function invoice(over: Partial<StayInvoiceInput> = {}): StayInvoiceInput {
  return {
    id: 'inv',
    totalAmount: 5000,
    amountPaid: 0,
    balanceDue: 5000,
    dueDate: '2026-07-15',
    billingPeriodStart: '2026-06-16',
    billingPeriodEnd: '2026-07-15',
    itemType: 'rent',
    status: 'sent',
    ...over,
  };
}

function bill(over: Partial<StayUtilityInput> = {}): StayUtilityInput {
  return {
    id: 'bill',
    utilityType: 'electric',
    amount: 400,
    dueDate: '2026-07-15',
    billingPeriodStart: '2026-06-16',
    billingPeriodEnd: '2026-07-15',
    billStatus: 'pending',
    ...over,
  };
}

function assemble(over: Partial<StayAssemblyInput> = {}) {
  return assembleStayStatement({
    scope,
    payments: [],
    expenses: [],
    documents: [],
    invoices: [],
    utilities: [],
    deposits: [],
    lateFees: [],
    moveOut: null,
    ...over,
  });
}

function lineAmount(lines: { label: string; amount: number | null }[], label: string) {
  return lines.find((row) => row.label === label)?.amount;
}

afterEach(() => {
  setActiveBillingCycleMode('cycle_16_15');
});

describe('stay window edges', () => {
  it('keeps an open stay through the day the office is looking', () => {
    expect(stayWindow('2026-01-16', null, '2026-12-07')).toEqual({
      start: '2026-01-16',
      end: '2026-12-07',
    });
  });

  it('does not let a move-out dated before move-in invert the window', () => {
    expect(stayWindow('2026-08-01', '2026-07-01')).toEqual({
      start: '2026-08-01',
      end: '2026-08-01',
    });
  });

  it('includes the move-in day and the last day, and nothing outside them', () => {
    expect(dateInWindow('2026-06-01', scope.window)).toBe(true);
    expect(dateInWindow('2026-07-15', scope.window)).toBe(true);
    expect(dateInWindow('2026-05-31', scope.window)).toBe(false);
    expect(dateInWindow('2026-07-16', scope.window)).toBe(false);
  });

  it('counts a bill that only overlaps the stay by one day', () => {
    expect(rangesOverlap('2026-05-01', '2026-06-01', scope.window)).toBe(true);
    expect(rangesOverlap('2026-07-15', '2026-08-15', scope.window)).toBe(true);
    expect(rangesOverlap('2026-04-01', '2026-05-15', scope.window)).toBe(false);
  });
});

describe('which payment belongs to this tenant', () => {
  it('keeps this lease on the boundary days', () => {
    expect(paymentInStay(pay({ id: 'in', paymentDate: '2026-06-01' }), scope)).toBe(true);
    expect(paymentInStay(pay({ id: 'out', paymentDate: '2026-07-15' }), scope)).toBe(true);
  });

  it('drops a payment that still carries this lease id after move-out', () => {
    expect(paymentInStay(pay({ paymentDate: '2026-08-01' }), scope)).toBe(false);
  });

  it('drops a payment for a different lease in the same dates', () => {
    expect(paymentInStay(pay({ assignmentId: 'lease-b' }), scope)).toBe(false);
  });

  it('keeps an unlinked payment when the person and the unit match', () => {
    expect(
      paymentInStay(pay({ assignmentId: null, id: 'orphan' }), scope)
    ).toBe(true);
  });

  it('drops an unlinked payment for another unit or another person', () => {
    expect(paymentInStay(pay({ assignmentId: null, roomId: 'room-b' }), scope)).toBe(false);
    expect(paymentInStay(pay({ assignmentId: null, tenantId: 'tenant-b' }), scope)).toBe(false);
  });

  it('puts cash rent, utilities, advance, and deposit into collection, and leaves the rest out', () => {
    const stay = assemble({
      payments: [
        pay({ id: 'rent', amount: 5000, paymentType: 'rent' }),
        pay({ id: 'advance', amount: 5000, paymentType: 'advance' }),
        pay({ id: 'deposit', amount: 10000, paymentType: 'deposit' }),
        pay({
          id: 'electric',
          amount: 300,
          paymentType: 'utility',
          notes: 'Electric bill — Unit 5',
        }),
        pay({
          id: 'water',
          amount: 80,
          paymentType: 'utility',
          notes: 'Water bill — Unit 5',
        }),
        pay({ id: 'cheque', amount: 5000, paymentType: 'rent', paymentMethod: 'check' }),
        pay({ id: 'pending', amount: 5000, paymentStatus: 'pending' }),
        pay({ id: 'partial', amount: 2000, paymentStatus: 'partial' }),
        pay({ id: 'refunded', amount: 500, paymentStatus: 'refunded' }),
        pay({ id: 'other', amount: 50, paymentType: 'other' }),
        pay({ id: 'next-lease', amount: 9000, assignmentId: 'lease-b' }),
        pay({ id: 'after', amount: 111, paymentDate: '2026-08-02' }),
      ],
    });
    expect(stay.payments.map((row) => row.id).sort()).toEqual(
      ['advance', 'cheque', 'deposit', 'electric', 'other', 'partial', 'pending', 'refunded', 'rent', 'water'].sort()
    );
    expect(lineAmount(stay.lines, 'Rent received')).toBe(7000);
    expect(lineAmount(stay.lines, 'Advance received')).toBe(5000);
    expect(lineAmount(stay.lines, 'Deposits received')).toBe(10000);
    expect(lineAmount(stay.lines, 'Electric received')).toBe(300);
    expect(lineAmount(stay.lines, 'Water received')).toBe(80);
    expect(lineAmount(stay.lines, 'Collection')).toBe(22380);
    expect(lineAmount(stay.lines, 'Plus cheque')).toBe(5000);
    expect(lineAmount(stay.lines, 'Net')).toBe(22380);
    expect(stay.lines.find((row) => row.label === 'Net')?.kind).toBe('subtotal');
    expect(lineAmount(stay.lines, 'Cash for deposit')).toBe(22380);
    expect(lineAmount(stay.lines, 'Grand total')).toBe(27380);
  });
});

describe('expenses, documents, and charges', () => {
  it('puts cash allowance under its own line and leaves out an expense after move-out', () => {
    expect(expenseInStay(expense({ category: 'cash_allowance' }), scope)).toBe(true);
    expect(expenseInStay(expense({ category: 'owner_draw' }), scope)).toBe(true);
    const stay = assemble({
      expenses: [
        expense({ id: 'repair', amount: 800 }),
        expense({ id: 'allowance', amount: 20000, category: 'cash_allowance' }),
        expense({ id: 'draw', amount: 5000, category: 'owner_draw' }),
        expense({ id: 'after', expenseDate: '2026-07-16' }),
        expense({ id: 'blank-room', roomId: '' }),
      ],
    });
    expect(stay.expenses.map((row) => row.id)).toEqual(['repair', 'allowance', 'draw']);
    expect(lineAmount(stay.lines, 'Less expenses')).toBe(800);
    expect(lineAmount(stay.lines, 'Less cash allowance')).toBe(25000);
    expect(lineAmount(stay.lines, 'Net')).toBe(-800);
    expect(lineAmount(stay.lines, 'Cash for deposit')).toBe(-25800);
    expect(lineAmount(stay.lines, 'Grand total')).toBe(-25800);
    expect(lineAmount(stay.lines, 'Plus cheque')).toBeUndefined();
  });

  it('keeps this unit’s file and a lease with no unit, and drops the wrong person or the wrong dates', () => {
    const doc = {
      tenantId: scope.tenantId,
      roomId: scope.roomId,
      createdAt: '2026-06-02',
      documentType: 'lease',
      documentName: 'Lease',
    };
    expect(documentInStay({ ...doc, id: 'here' }, scope)).toBe(true);
    expect(documentInStay({ ...doc, id: 'blank', roomId: null }, scope)).toBe(true);
    expect(documentInStay({ ...doc, id: 'who', tenantId: 'tenant-b' }, scope)).toBe(false);
    expect(documentInStay({ ...doc, id: 'when', createdAt: '2025-01-01' }, scope)).toBe(false);
  });

  it('bills a straddling meter on every cycle it touches and leaves a cancelled bill out', () => {
    setActiveBillingCycleMode('cycle_16_15');
    const stay = assemble({
      utilities: [
        bill({
          id: 'straddle',
          amount: 400,
          billingPeriodStart: '2026-06-01',
          billingPeriodEnd: '2026-07-15',
          billStatus: 'pending',
        }),
        bill({
          id: 'water-paid',
          utilityType: 'water',
          amount: 90,
          billingPeriodStart: '2026-06-16',
          billingPeriodEnd: '2026-07-15',
          billStatus: 'paid',
        }),
        bill({
          id: 'cancelled',
          amount: 9999,
          billStatus: 'cancelled',
        }),
        bill({
          id: 'before',
          amount: 50,
          billingPeriodStart: '2026-04-16',
          billingPeriodEnd: '2026-05-15',
        }),
      ],
      invoices: [
        invoice({ id: 'rent-july', totalAmount: 5000, balanceDue: 2000, amountPaid: 3000 }),
        invoice({
          id: 'cancelled-rent',
          totalAmount: 5000,
          status: 'cancelled',
          balanceDue: 5000,
        }),
        invoice({
          id: 'old',
          totalAmount: 4000,
          billingPeriodStart: '2026-01-16',
          billingPeriodEnd: '2026-02-15',
          balanceDue: 0,
        }),
      ],
    });
    expect(lineAmount(stay.lines, 'Rent charged')).toBe(5000);
    expect(lineAmount(stay.lines, 'Electric charged')).toBe(400);
    expect(lineAmount(stay.lines, 'Water charged')).toBe(90);
    expect(lineAmount(stay.lines, 'Billed')).toBe(5490);
    expect(lineAmount(stay.lines, 'Still pending')).toBe(2400);
    const june = stay.cycles.find((cycle) => cycle.monthKey === '2026-06');
    const july = stay.cycles.find((cycle) => cycle.monthKey === '2026-07');
    expect(stay.cycles.map((cycle) => cycle.monthKey)).toEqual(['2026-06', '2026-07']);
    expect(june?.electric).toBe(400);
    expect(june?.rent).toBeNull();
    expect(july?.electric).toBe(400);
    expect(july?.water).toBe(90);
    expect(july?.rent).toBe(5000);
    expect(july?.dueDate).toBe('2026-07-15');
  });

  it('uses the rent payment on the cycle when no invoice was raised', () => {
    const stay = assemble({
      payments: [pay({ amount: 4500, paymentDate: '2026-06-10', paymentType: 'rent' })],
    });
    const june = stay.cycles.find((cycle) => cycle.monthKey === '2026-06');
    expect(june?.rent).toBe(4500);
    expect(lineAmount(stay.lines, 'Rent charged')).toBe(0);
    expect(lineAmount(stay.lines, 'Rent received')).toBe(4500);
  });

  it('counts a penalty once, on Billed, and does not also treat its invoice as rent', () => {
    const stay = assemble({
      invoices: [
        invoice({ id: 'rent', totalAmount: 5000, balanceDue: 0, amountPaid: 5000, status: 'paid' }),
        invoice({
          id: 'fee-inv',
          totalAmount: 200,
          balanceDue: 200,
          itemType: 'late_fee',
          status: 'sent',
        }),
      ],
      lateFees: [
        { id: 'applied', invoiceId: 'rent', feeInvoiceId: 'fee-inv', feeAmount: 200, status: 'applied' },
        { id: 'waived', invoiceId: 'rent', feeAmount: 75, status: 'waived', waivedReason: 'Grace' },
        { id: 'stray', invoiceId: 'missing', feeAmount: 999, status: 'applied' },
      ],
    });
    expect(lineAmount(stay.lines, 'Rent charged')).toBe(5000);
    expect(lineAmount(stay.lines, 'Late fee')).toBe(200);
    expect(lineAmount(stay.lines, 'Billed')).toBe(5200);
    expect(lineAmount(stay.lines, 'Collection')).toBe(0);
    expect(stay.lines.find((row) => row.label === 'Late fee waived — Grace')?.amount).toBeNull();
  });
});

describe('deposit held for this stay', () => {
  it('keeps applied, refunded, and kept under the balance without a second total', () => {
    const stay = assemble({
      deposits: [
        { id: 'in', amount: 10000, transactionType: 'deposit', transactionDate: '2026-06-01' },
        { id: 'used', amount: 2000, transactionType: 'applied', transactionDate: '2026-07-01' },
        { id: 'back', amount: 3000, transactionType: 'refund', transactionDate: '2026-07-10' },
        { id: 'forfeit', amount: -500, transactionType: 'adjustment', transactionDate: '2026-07-10' },
        { id: 'later', amount: 8000, transactionType: 'deposit', transactionDate: '2026-09-01' },
      ],
      moveOut: { depositDeductionAmount: 500, depositReturnAmount: 4500 },
    });
    expect(lineAmount(stay.lines, 'Deposit collected')).toBe(10000);
    expect(lineAmount(stay.lines, 'Deposit balance')).toBe(4500);
    expect(stay.lines.filter((row) => row.label === 'Deposit collected')).toHaveLength(1);
    expect(stay.lines.filter((row) => row.label === 'Deposit balance')).toHaveLength(1);
    expect(stay.lines.find((row) => row.label === 'Applied')?.kind).toBe('note');
    expect(stay.lines.find((row) => row.label === 'Refunded')?.amount).toBe(3000);
    expect(stay.lines.find((row) => row.label === 'Deposit deducted')?.kind).toBe('note');
    expect(stay.lines.find((row) => row.label === 'Deposit returned')?.amount).toBe(4500);
    expect(lineAmount(stay.lines, 'Collection')).toBe(0);
  });
});

describe('a record that could belong to two stays', () => {
  const later: StayNeighbor = {
    assignmentId: 'lease-b',
    tenantId: scope.tenantId,
    roomId: 'room-b',
    window: stayWindow('2026-07-01', '2026-08-15'),
  };
  const nextOccupant: StayNeighbor = {
    assignmentId: 'lease-c',
    tenantId: 'tenant-b',
    roomId: scope.roomId,
    window: stayWindow('2026-07-01', '2026-08-15'),
  };

  it('keeps an invoice with the stay that was open when the bill started', () => {
    const carriedIn = invoice({
      id: 'carried',
      billingPeriodStart: '2026-05-16',
      billingPeriodEnd: '2026-06-15',
      totalAmount: 4800,
    });
    const own = invoice({ id: 'own', billingPeriodStart: '2026-06-16', billingPeriodEnd: '2026-07-15' });
    const sharedDay = invoice({ id: 'shared', billingPeriodStart: '2026-07-01', billingPeriodEnd: '2026-07-15' });
    expect(invoiceInStay(carriedIn, scope)).toBe(false);
    expect(invoiceInStay(own, scope, [later])).toBe(true);
    expect(invoiceInStay(sharedDay, scope, [later])).toBe(false);
    const stay = assemble({ invoices: [carriedIn, own, sharedDay], neighbors: [later] });
    expect(stay.lines.find((row) => row.label === 'Rent charged')?.amount).toBe(5000);
  });

  it('does not copy a meter bill onto the next occupant when the period crosses move-out', () => {
    const startedHere = bill({
      id: 'here',
      billingPeriodStart: '2026-06-16',
      billingPeriodEnd: '2026-07-20',
      amount: 410,
    });
    const startedNext = bill({
      id: 'next',
      billingPeriodStart: '2026-07-01',
      billingPeriodEnd: '2026-07-15',
      amount: 90,
    });
    expect(utilityInStay(startedHere, scope, [nextOccupant])).toBe(true);
    expect(utilityInStay(startedNext, scope, [nextOccupant])).toBe(false);
    const stay = assemble({ utilities: [startedHere, startedNext], neighbors: [nextOccupant] });
    expect(lineAmount(stay.lines, 'Electric charged')).toBe(410);
  });

  it('leaves a file with no unit on the later stay that also covers that day', () => {
    const doc = {
      tenantId: scope.tenantId,
      roomId: null as string | null,
      createdAt: '2026-07-01',
      documentType: 'lease',
      documentName: 'Lease',
    };
    expect(documentInStay({ ...doc, id: 'shared' }, scope, [later])).toBe(false);
    expect(documentInStay({ ...doc, id: 'early', createdAt: '2026-06-02' }, scope, [later])).toBe(true);
  });

  it('keeps a deposit or credit with the stay that owns that day', () => {
    const invoices = new Set(['inv-1']);
    expect(
      settlementInStay({ transactionDate: '2026-06-02', assignmentId: scope.assignmentId }, scope, invoices)
    ).toBe(true);
    expect(
      settlementInStay({ transactionDate: '2026-06-02', assignmentId: 'lease-b' }, scope, invoices)
    ).toBe(false);
    expect(
      settlementInStay(
        { transactionDate: '2026-06-02', paymentId: 'pay-1', tenantId: scope.tenantId, roomId: scope.roomId },
        scope,
        invoices
      )
    ).toBe(true);
    expect(settlementInStay({ transactionDate: '2026-06-02' }, scope, invoices)).toBe(true);
    expect(settlementInStay({ transactionDate: '2026-07-01' }, scope, invoices, [later])).toBe(false);
    expect(settlementInStay({ transactionDate: '2026-06-02', invoiceId: 'inv-1' }, scope, invoices)).toBe(true);
    expect(settlementInStay({ transactionDate: '2026-06-02', invoiceId: 'other' }, scope, invoices)).toBe(false);
  });

  it('counts only the part of a receipt that was allocated to this stay', () => {
    const stay = assemble({
      payments: [pay({ id: 'split', amount: 3000, paymentDate: '2026-06-20' })],
      invoices: [invoice({ id: 'inv-1', billingPeriodStart: '2026-06-16' })],
      allocations: [
        { paymentId: 'split', invoiceId: 'inv-1', amount: 1000 },
        { paymentId: 'split', invoiceId: 'other', amount: 2000 },
      ],
    });
    expect(lineAmount(stay.lines, 'Rent received')).toBe(1000);
    expect(stay.payments[0]?.recordedAmount).toBe(3000);
    expect(
      paymentShare(
        pay({ id: 'split', amount: 3000 }),
        [
          { paymentId: 'split', invoiceId: 'inv-1', amount: 1000 },
          { paymentId: 'split', invoiceId: 'other', amount: 2000 },
        ],
        new Set(['inv-1']),
        scope
      )
    ).toBe(1000);
  });

  it('ends an open stay on the notice date', () => {
    expect(leaseWindow('2026-06-01', null, '2026-06-30', '2026-12-07')).toEqual({
      start: '2026-06-01',
      end: '2026-06-30',
    });
    expect(leaseWindow('2026-06-01', '2026-08-01', '2026-06-30', '2026-12-07').end).toBe('2026-08-01');
  });

  it('keeps a unit slice and leaves the building total off the stay', () => {
    expect(utilityBillIsUnitCharge('parent', false)).toBe(true);
    expect(utilityBillIsUnitCharge(null, true)).toBe(false);
    expect(utilityBillIsUnitCharge(null, false)).toBe(true);
  });

  it('keeps a unit-only repair with the occupant who owns that day', () => {
    expect(recordInStay({ roomId: scope.roomId, day: '2026-06-20' }, scope, [nextOccupant])).toBe(true);
    expect(recordInStay({ roomId: scope.roomId, day: '2026-07-10' }, scope, [nextOccupant])).toBe(false);
    expect(taskInStay({ assignmentId: scope.assignmentId, dueDate: '2026-08-01' }, scope)).toBe(false);
    expect(taskInStay({ assignmentId: scope.assignmentId, dueDate: '2026-06-20' }, scope)).toBe(true);
  });

  it('follows the cycle named on an apartment-records change', () => {
    expect(
      activityInStay(
        { createdAt: '2026-08-01', metadata: { source: 'apartment-records', roomId: scope.roomId, periodStart: '2026-06-16' } },
        scope,
        [nextOccupant]
      )
    ).toBe(true);
    expect(
      activityInStay(
        { createdAt: '2026-06-20', metadata: { source: 'apartment-records', roomId: scope.roomId, periodStart: '2026-07-16' } },
        scope,
        [nextOccupant]
      )
    ).toBe(false);
  });
});
