import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockClient = { query: vi.fn(), release: vi.fn() };
const mockPool = { query: vi.fn(), connect: vi.fn(async () => mockClient) };
vi.mock('@/lib/db', () => ({ default: mockPool, pool: mockPool }));

const {
  planSettlement,
  suggestSettlement,
  describeSettlement,
  hasSettlementRequest,
  executeMoveOutSettlement,
  getMoveOutSettlementPreview,
  MoveOutSettlementError,
} = await import('@/lib/services/move-out-settlement-service');

const TENANT = '22222222-2222-4222-8222-222222222222';

const inv = (id: string, balanceDue: number, dueDate: string | null, status = 'sent') => ({
  id,
  invoiceNumber: `INV-${id}`,
  balanceDue,
  dueDate,
  status,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('suggestSettlement', () => {
  it('applies up to what is owed and suggests refunding the rest', () => {
    expect(suggestSettlement(5000, 3000)).toEqual({ suggestedApply: 3000, suggestedRefund: 2000 });
    expect(suggestSettlement(2000, 3000)).toEqual({ suggestedApply: 2000, suggestedRefund: 0 });
    expect(suggestSettlement(0, 3000)).toEqual({ suggestedApply: 0, suggestedRefund: 0 });
    expect(suggestSettlement(1500, 0)).toEqual({ suggestedApply: 0, suggestedRefund: 1500 });
  });
});

describe('planSettlement', () => {
  const unpaid = [inv('b', 1000, '2026-07-15'), inv('a', 2500, '2026-06-15'), inv('c', 800, null)];

  it('applies to the oldest invoice first, then refunds, then keeps', () => {
    const result = planSettlement({
      depositBalance: 5000,
      unpaidInvoices: unpaid,
      applyToUnpaid: true,
      refundAmount: 500,
      forfeitAmount: 200,
    });
    expect(result).toEqual({
      ok: true,
      plan: {
        allocations: [
          { invoiceId: 'a', invoiceNumber: 'INV-a', amount: 2500 },
          { invoiceId: 'b', invoiceNumber: 'INV-b', amount: 1000 },
          { invoiceId: 'c', invoiceNumber: 'INV-c', amount: 800 },
        ],
        appliedTotal: 4300,
        refundAmount: 500,
        forfeitAmount: 200,
        remainingBalance: 0,
      },
    });
  });

  it('part-pays the last invoice when the deposit runs out', () => {
    const result = planSettlement({ depositBalance: 3000, unpaidInvoices: unpaid, applyToUnpaid: true });
    expect(result.ok && result.plan.allocations).toEqual([
      { invoiceId: 'a', invoiceNumber: 'INV-a', amount: 2500 },
      { invoiceId: 'b', invoiceNumber: 'INV-b', amount: 500 },
    ]);
    expect(result.ok && result.plan.remainingBalance).toBe(0);
  });

  it('applies nothing when apply is off and leaves the balance on the ledger', () => {
    const result = planSettlement({ depositBalance: 3000, unpaidInvoices: unpaid, refundAmount: 1000 });
    expect(result).toMatchObject({
      ok: true,
      plan: { allocations: [], appliedTotal: 0, refundAmount: 1000, forfeitAmount: 0, remainingBalance: 2000 },
    });
  });

  it('rejects a refund that exceeds what is left after applying', () => {
    const result = planSettlement({
      depositBalance: 3000,
      unpaidInvoices: unpaid,
      applyToUnpaid: true,
      refundAmount: 100,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects refund plus forfeit above the deposit', () => {
    expect(
      planSettlement({ depositBalance: 1000, unpaidInvoices: [], refundAmount: 700, forfeitAmount: 400 }).ok
    ).toBe(false);
    expect(
      planSettlement({ depositBalance: 1000, unpaidInvoices: [], refundAmount: 600, forfeitAmount: 400 }).ok
    ).toBe(true);
  });

  it('rejects negative or non-finite amounts', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(planSettlement({ depositBalance: 1000, unpaidInvoices: [], refundAmount: bad }).ok).toBe(false);
      expect(planSettlement({ depositBalance: 1000, unpaidInvoices: [], forfeitAmount: bad }).ok).toBe(false);
    }
  });

  it('allows nothing against an empty or negative deposit', () => {
    expect(planSettlement({ depositBalance: 0, unpaidInvoices: unpaid, applyToUnpaid: true })).toMatchObject({
      ok: true,
      plan: { allocations: [], appliedTotal: 0 },
    });
    expect(planSettlement({ depositBalance: -50, unpaidInvoices: [], refundAmount: 1 }).ok).toBe(false);
  });

  it('works in whole cents', () => {
    const result = planSettlement({
      depositBalance: 100.1,
      unpaidInvoices: [inv('x', 33.33, '2026-01-01')],
      applyToUnpaid: true,
      refundAmount: 66.77,
    });
    expect(result).toMatchObject({ ok: true, plan: { appliedTotal: 33.33, remainingBalance: 0 } });
  });
});

describe('small helpers', () => {
  it('detects whether a settlement asks for anything', () => {
    expect(hasSettlementRequest(undefined)).toBe(false);
    expect(hasSettlementRequest({})).toBe(false);
    expect(hasSettlementRequest({ refundAmount: 0, forfeitAmount: 0, applyToUnpaid: false })).toBe(false);
    expect(hasSettlementRequest({ applyToUnpaid: true })).toBe(true);
    expect(hasSettlementRequest({ refundAmount: 10 })).toBe(true);
  });

  it('describes a settlement in a sentence', () => {
    const text = describeSettlement({
      allocations: [],
      appliedTotal: 3000,
      refundAmount: 1000,
      forfeitAmount: 0,
      remainingBalance: 0,
    });
    expect(text).toContain('applied to unpaid invoices');
    expect(text).toContain('refunded');
    expect(text).not.toContain('kept');
  });
});

function invoiceRow(id: string, total: number, paid: number, due: string, status = 'sent') {
  return {
    id,
    invoice_number: `INV-${id}`,
    total_amount: String(total),
    amount_paid: String(paid),
    balance_due: String(total - paid),
    invoice_status: status,
    due_date: due,
    negotiated_due_date: null,
    issue_date: '2026-06-01',
  };
}

function routeClient(balance: number, invoices: ReturnType<typeof invoiceRow>[]) {
  mockClient.query.mockImplementation(async (sql: string) => {
    const text = String(sql);
    if (/pg_advisory_xact_lock/.test(text)) return { rows: [], rowCount: 0 };
    if (/get_tenant_deposit_balance/.test(text)) return { rows: [{ balance: String(balance) }], rowCount: 1 };
    if (/FROM invoices i/.test(text)) return { rows: invoices, rowCount: invoices.length };
    return { rows: [], rowCount: 1 };
  });
}

describe('executeMoveOutSettlement', () => {
  it('takes the tenant money lock before reading the balance, then writes ledger and invoices', async () => {
    routeClient(5000, [invoiceRow('a', 3000, 0, '2026-06-15'), invoiceRow('b', 1000, 500, '2026-07-15', 'partial')]);
    const summary = await executeMoveOutSettlement(mockClient as never, {
      tenantId: TENANT,
      endDate: '2026-07-31',
      actorUserId: 'u1',
      settlement: { applyToUnpaid: true, refundAmount: 400, forfeitAmount: 100, note: 'Damaged door' },
    });

    const sqls = mockClient.query.mock.calls.map(([sql]) => String(sql));
    const lockAt = sqls.findIndex((s) => /pg_advisory_xact_lock/.test(s));
    const balanceAt = sqls.findIndex((s) => /get_tenant_deposit_balance/.test(s));
    expect(lockAt).toBe(0);
    expect(balanceAt).toBeGreaterThan(lockAt);

    const ledger = mockClient.query.mock.calls.filter(([sql]) => /INSERT INTO deposit_ledger/.test(String(sql)));
    expect(ledger).toHaveLength(4);
    // Applied: positive, tied to the invoice, oldest first.
    expect(ledger[0][0]).toMatch(/'applied'/);
    expect(ledger[0][1].slice(0, 3)).toEqual([TENANT, 3000, 'a']);
    expect(ledger[1][1].slice(0, 3)).toEqual([TENANT, 500, 'b']);
    // Refund: positive.
    expect(ledger[2][0]).toMatch(/'refund'/);
    expect(ledger[2][1][1]).toBe(400);
    // Forfeit: a NEGATIVE adjustment.
    expect(ledger[3][0]).toMatch(/'adjustment'/);
    expect(ledger[3][1][1]).toBe(-100);
    expect(ledger[3][1][2]).toBe('Forfeited at move-out (Damaged door)');

    const updates = mockClient.query.mock.calls.filter(([sql]) => /UPDATE invoices/.test(String(sql)));
    expect(updates).toHaveLength(2);
    expect(updates[0][1]).toEqual([3000, 'paid', 'PAID', 'a']);
    expect(updates[1][1]).toEqual([1000, 'paid', 'PAID', 'b']);

    expect(summary).toMatchObject({
      depositBalanceBefore: 5000,
      appliedTotal: 3500,
      refundAmount: 400,
      forfeitAmount: 100,
      remainingBalance: 1000,
      invoicesPaidInFull: 2,
      note: 'Damaged door',
    });
  });

  it('marks a part-paid invoice partial when the deposit does not cover it', async () => {
    routeClient(1000, [invoiceRow('a', 3000, 0, '2099-01-01')]);
    await executeMoveOutSettlement(mockClient as never, {
      tenantId: TENANT,
      endDate: '2026-07-31',
      settlement: { applyToUnpaid: true },
    });
    const update = mockClient.query.mock.calls.find(([sql]) => /UPDATE invoices/.test(String(sql)))!;
    expect(update[1]).toEqual([1000, 'partial', 'PARTIAL', 'a']);
  });

  it('refuses to move more than the balance and writes nothing', async () => {
    routeClient(500, []);
    await expect(
      executeMoveOutSettlement(mockClient as never, {
        tenantId: TENANT,
        endDate: '2026-07-31',
        settlement: { refundAmount: 400, forfeitAmount: 200 },
      })
    ).rejects.toBeInstanceOf(MoveOutSettlementError);
    const writes = mockClient.query.mock.calls.filter(([sql]) =>
      /INSERT INTO deposit_ledger|UPDATE invoices/.test(String(sql))
    );
    expect(writes).toHaveLength(0);
  });

  it('rejects bad amounts before taking the lock', async () => {
    routeClient(500, []);
    await expect(
      executeMoveOutSettlement(mockClient as never, {
        tenantId: TENANT,
        endDate: '2026-07-31',
        settlement: { refundAmount: -5 },
      })
    ).rejects.toBeInstanceOf(MoveOutSettlementError);
    expect(mockClient.query).not.toHaveBeenCalled();
  });
});

describe('getMoveOutSettlementPreview', () => {
  it('returns null when nobody lives in the unit', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect(await getMoveOutSettlementPreview('r1', '2026-07-31')).toBeNull();
  });

  it('sums unpaid invoices and suggests apply and refund', async () => {
    mockPool.query.mockImplementation(async (sql: string) => {
      const text = String(sql);
      if (/FROM tenant_room_assignments/.test(text)) {
        return { rows: [{ tenant_id: TENANT, tenant_name: 'Maria Cruz' }], rowCount: 1 };
      }
      if (/get_tenant_deposit_balance/.test(text)) return { rows: [{ balance: '5000.00' }], rowCount: 1 };
      return {
        rows: [invoiceRow('a', 3000, 0, '2026-06-15'), invoiceRow('b', 1000, 500, '2026-07-15', 'partial')],
        rowCount: 2,
      };
    });
    const preview = await getMoveOutSettlementPreview('r1', '2026-07-31');
    expect(preview).toMatchObject({
      tenantId: TENANT,
      tenantName: 'Maria Cruz',
      depositBalance: 5000,
      unpaidTotal: 3500,
      suggestedApply: 3500,
      suggestedRefund: 1500,
    });
    expect(preview?.unpaidInvoices.map((i) => i.id)).toEqual(['a', 'b']);
    // The query leaves out what move-out cancels (unissued, untouched, issued after the last day).
    const invoiceQuery = mockPool.query.mock.calls.find(([sql]) => /FROM invoices i/.test(String(sql)))!;
    expect(String(invoiceQuery[0])).toMatch(/<> 'cancelled'/);
    expect(String(invoiceQuery[0])).toMatch(/i\.issue_date > \$2::date/);
    expect(invoiceQuery[1]).toEqual([TENANT, '2026-07-31']);
  });
});
