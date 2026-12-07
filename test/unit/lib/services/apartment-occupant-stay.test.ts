import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ default: { query: vi.fn(), connect: vi.fn() } }));

import {
  assembleStayStatement,
  documentInStay,
  expenseInStay,
  paymentInStay,
  stayWindow,
  type StayAssemblyInput,
  type StayScope,
} from '@/lib/services/apartment-occupant-stay';

const scope: StayScope = {
  assignmentId: 'a1',
  tenantId: 't1',
  roomId: 'r1',
  window: stayWindow('2026-06-01', '2026-07-15'),
};

function amount(lines: StayAssemblyInput extends never ? never : { label: string; amount: number | null }[], label: string) {
  return lines.find((line) => line.label === label)?.amount;
}

describe('occupant stay window', () => {
  beforeEach(() => {
    expect(scope.window).toEqual({ start: '2026-06-01', end: '2026-07-15' });
  });

  it('uses today when the stay is still open', () => {
    expect(stayWindow('2026-06-01', null, '2026-12-07')).toEqual({
      start: '2026-06-01',
      end: '2026-12-07',
    });
  });

  it('leaves out a payment after move-out and keeps one inside the stay', () => {
    const inside = {
      id: 'paid-in',
      assignmentId: 'a1',
      tenantId: 't1',
      roomId: 'r1',
      amount: 5000,
      paymentType: 'rent',
      paymentDate: '2026-06-20',
      paymentStatus: 'paid',
    };
    const after = { ...inside, id: 'paid-after', paymentDate: '2026-07-20' };
    expect(paymentInStay(after, scope)).toBe(false);
    expect(paymentInStay(inside, scope)).toBe(true);
  });

  it('includes a unit expense inside the stay and leaves out a building expense', () => {
    const repair = {
      id: 'repair',
      roomId: 'r1',
      amount: 800,
      expenseDate: '2026-06-20',
      category: 'repairs',
      description: 'Lock',
    };
    const building = { ...repair, id: 'building', roomId: null, description: 'Building water' };
    expect(expenseInStay(repair, scope)).toBe(true);
    expect(expenseInStay(building, scope)).toBe(false);
  });

  it('leaves out a document for another unit and includes this tenant’s lease agreement', () => {
    const otherUnit = {
      id: 'other',
      tenantId: 't1',
      roomId: 'r-other',
      createdAt: '2026-06-10',
      documentType: 'lease',
      documentName: 'Other unit lease',
    };
    const lease = {
      id: 'lease',
      tenantId: 't1',
      roomId: null,
      createdAt: '2026-06-02',
      documentType: 'lease',
      documentName: 'Lease agreement',
    };
    expect(documentInStay(otherUnit, scope)).toBe(false);
    expect(documentInStay(lease, scope)).toBe(true);
  });

  it('puts a late fee on Billed and does not add it to Collection', () => {
    const input: StayAssemblyInput = {
      scope,
      payments: [
        {
          id: 'rent-pay',
          assignmentId: 'a1',
          tenantId: 't1',
          roomId: 'r1',
          amount: 5000,
          paymentType: 'rent',
          paymentDate: '2026-06-20',
          paymentStatus: 'paid',
        },
        {
          id: 'after',
          assignmentId: 'a1',
          tenantId: 't1',
          roomId: 'r1',
          amount: 900,
          paymentType: 'rent',
          paymentDate: '2026-08-01',
          paymentStatus: 'paid',
        },
      ],
      expenses: [
        {
          id: 'repair',
          roomId: 'r1',
          amount: 800,
          expenseDate: '2026-06-20',
          category: 'repairs',
        },
        {
          id: 'building',
          roomId: null,
          amount: 3000,
          expenseDate: '2026-06-20',
          category: 'utilities',
        },
      ],
      documents: [
        {
          id: 'lease',
          tenantId: 't1',
          roomId: null,
          createdAt: '2026-06-02',
          documentType: 'lease',
          documentName: 'Lease agreement',
        },
        {
          id: 'other',
          tenantId: 't1',
          roomId: 'r-other',
          createdAt: '2026-06-02',
          documentType: 'lease',
          documentName: 'Other',
        },
      ],
      invoices: [
        {
          id: 'inv-rent',
          totalAmount: 5000,
          amountPaid: 5000,
          balanceDue: 0,
          dueDate: '2026-07-15',
          billingPeriodStart: '2026-06-16',
          billingPeriodEnd: '2026-07-15',
          itemType: 'rent',
          status: 'paid',
        },
      ],
      utilities: [],
      deposits: [],
      lateFees: [
        { id: 'fee', invoiceId: 'inv-rent', feeAmount: 200, status: 'applied' },
        { id: 'stray', invoiceId: 'not-in-stay', feeAmount: 99, status: 'applied' },
        { id: 'waived', invoiceId: 'inv-rent', feeAmount: 50, status: 'waived', waivedReason: 'First month' },
      ],
      moveOut: null,
    };
    const stay = assembleStayStatement(input);
    const lines = stay.lines;
    expect(amount(lines, 'Collection')).toBe(5000);
    expect(amount(lines, 'Less expenses')).toBe(800);
    expect(amount(lines, 'Late fee')).toBe(200);
    expect(amount(lines, 'Billed')).toBe(5200);
    expect(lines.find((line) => line.label === 'Late fee')?.kind).toBe('line');
    const waived = lines.find((line) => line.label.startsWith('Late fee waived'));
    expect(waived?.kind).toBe('note');
    expect(waived?.amount).toBeNull();
    expect(stay.payments.map((payment) => payment.id)).toEqual(['rent-pay']);
    expect(stay.expenses.map((expense) => expense.id)).toEqual(['repair']);
    expect(stay.documents.map((document) => document.id)).toEqual(['lease']);
  });

  it('does not turn a move-out deduction into a second deposit total', () => {
    const stay = assembleStayStatement({
      scope,
      payments: [],
      expenses: [],
      documents: [],
      invoices: [],
      utilities: [],
      deposits: [
        {
          id: 'held',
          amount: 10000,
          transactionType: 'deposit',
          transactionDate: '2026-06-16',
        },
        {
          id: 'kept',
          amount: -1500,
          transactionType: 'adjustment',
          transactionDate: '2026-07-10',
          description: 'Forfeited at move-out',
        },
      ],
      lateFees: [],
      moveOut: { depositDeductionAmount: 1500, depositReturnAmount: 0 },
    });
    const collected = stay.lines.filter((line) => line.label === 'Deposit collected');
    const balance = stay.lines.filter((line) => line.label === 'Deposit balance');
    expect(collected).toHaveLength(1);
    expect(balance).toHaveLength(1);
    expect(collected[0]?.amount).toBe(10000);
    expect(balance[0]?.amount).toBe(8500);
    const deducted = stay.lines.find((line) => line.label === 'Deposit deducted');
    expect(deducted?.kind).toBe('note');
    expect(deducted?.amount).toBe(1500);
    expect(balance[0]?.kind).toBe('total');
  });
});
