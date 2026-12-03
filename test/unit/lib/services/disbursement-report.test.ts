import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cashAllowanceExpenseSql,
  expenseLiveSql,
  operatingExpenseSql,
} from '@/lib/services/period-money-rules';

const mockQuery = vi.fn();

vi.mock('@/lib/db', () => ({
  default: { query: mockQuery, connect: vi.fn() },
  pool: { query: mockQuery, connect: vi.fn() },
}));

const mockLifetime = vi.fn();
vi.mock('@/lib/services/collection-lifetime', () => ({
  previewLifetimeCollection: mockLifetime,
}));

const { generateDisbursementReport } = await import('@/lib/services/disbursement-report');

/** Answer each read by what it asks for, so the order the report fires them in does not matter. */
function routeQueries() {
  mockQuery.mockImplementation(async (sql: string) => {
    const text = sql.replace(/\s+/g, ' ');
    if (/FROM expenses e/.test(text) && /GROUP BY/.test(text)) {
      return { rows: [{ category: 'salary', amount: '15000', count: 1 }] };
    }
    if (/FROM expenses e/.test(text) && text.includes(operatingExpenseSql('e'))) {
      return { rows: [{ total: '110353' }] };
    }
    if (/FROM expenses e/.test(text) && text.includes(cashAllowanceExpenseSql('e'))) {
      return { rows: [{ total: '20000' }] };
    }
    if (/FROM expenses e/.test(text)) return { rows: [{ total: '0' }] };
    if (/p\.payment_type = 'deposit'/.test(text)) {
      return { rows: [{ id: 'd1', date: '2026-07-13', amount: '9600', tenant_name: 'A B' }] };
    }
    if (/GROUP BY 1/.test(text)) return { rows: [{ method: 'cash', amount: '248792', count: 90 }] };
    if (/LIMIT 100/.test(text)) {
      return { rows: [{ id: 'c1', date: '2026-07-15', amount: '25000', tenant_name: 'Store' }] };
    }
    if (/NOT IN \('cheque', 'check'\)/.test(text)) return { rows: [{ total: '248792' }] };
    return { rows: [{ total: '25000' }] };
  });
}

describe('generateDisbursementReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeQueries();
    mockLifetime.mockResolvedValue({ previousTotal: 1, currentPeriodCollection: 2, overallCollection: 3 });
  });

  it('builds the waterfall from collection, expenses, the owner draw and cheques', async () => {
    const report = await generateDisbursementReport({ startDate: '2026-06-16', endDate: '2026-07-15' });

    expect(report.waterfall).toEqual({
      totalCollection: 248792,
      expenses: 110353,
      afterExpenses: 138439,
      imaCashAllowance: 20000,
      cashForDeposit: 118439,
      chequePayments: 25000,
      grandTotal: 143439,
    });
    expect(report.lifetime).toMatchObject({ overallCollection: 3 });
    expect(report.breakdown.cheques).toEqual([
      { id: 'c1', date: '2026-07-15', amount: 25000, tenantName: 'Store' },
    ]);
  });

  it('applies shared period-money-rules on expense totals', async () => {
    const expenseSql: string[] = [];
    mockQuery.mockImplementation(async (sql: string) => {
      const text = sql.replace(/\s+/g, ' ');
      if (/FROM expenses e/.test(text) && !/GROUP BY/.test(text)) expenseSql.push(sql);
      if (/FROM expenses e/.test(text) && /GROUP BY/.test(text)) {
        return { rows: [{ category: 'salary', amount: '0', count: 0 }] };
      }
      if (
        /FROM expenses e/.test(text) &&
        text.includes(operatingExpenseSql('e'))
      ) {
        return { rows: [{ total: '110353' }] };
      }
      if (
        /FROM expenses e/.test(text) &&
        text.includes(cashAllowanceExpenseSql('e'))
      ) {
        return { rows: [{ total: '20000' }] };
      }
      if (/p\.payment_type = 'deposit'/.test(text)) return { rows: [] };
      if (/GROUP BY 1/.test(text)) return { rows: [] };
      if (/LIMIT 100/.test(text)) return { rows: [] };
      if (/NOT IN \('cheque', 'check'\)/.test(text)) return { rows: [{ total: '0' }] };
      return { rows: [{ total: '0' }] };
    });

    await generateDisbursementReport({ startDate: '2026-06-16', endDate: '2026-07-15' });

    const live = expenseLiveSql('e');
    const operating = operatingExpenseSql('e');
    const allowance = cashAllowanceExpenseSql('e');
    expect(expenseSql.some((s) => s.includes(live) && s.includes(operating))).toBe(true);
    expect(expenseSql.some((s) => s.includes(live) && s.includes(allowance))).toBe(true);
  });

  it('fires every read before waiting on any of them', async () => {
    const started: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockQuery.mockImplementation(async (sql: string) => {
      started.push(sql);
      await gate;
      return { rows: [{ total: '0' }] };
    });
    mockLifetime.mockImplementation(async () => {
      started.push('lifetime');
      await gate;
      return {};
    });

    const pending = generateDisbursementReport({ startDate: '2026-06-16', endDate: '2026-07-15' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Eight queries plus the lifetime preview are already in flight while none has answered.
    expect(started).toHaveLength(9);
    release();
    await pending;
  });
});
