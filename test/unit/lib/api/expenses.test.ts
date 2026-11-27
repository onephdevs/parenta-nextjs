import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();

vi.mock('@/lib/db', () => ({
  default: { query: mockQuery, connect: vi.fn() },
  pool: { query: mockQuery, connect: vi.fn() },
}));

const { getExpenses, deleteExpense } = await import('@/lib/api/expenses');

describe('getExpenses', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
  });

  it('pages expenses and caps oversized limits', async () => {
    const result = await getExpenses({}, 1, 1000);
    expect(result.limit).toBe(100);
    const listParams = mockQuery.mock.calls[1]?.[1] as unknown[];
    expect(listParams).toContain(100);
    expect(String(mockQuery.mock.calls[1]?.[0])).toMatch(/LIMIT \$/);
    expect(String(mockQuery.mock.calls[0]?.[0])).toMatch(/expense_status.*cancelled/i);
  });
});

describe('deleteExpense', () => {
  beforeEach(() => {
    mockQuery.mockReset();
  });

  it('cancels the expense instead of only touching updated_at', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'e1' }], rowCount: 1 });
    await deleteExpense('e1');
    const sql = String(mockQuery.mock.calls[0]?.[0]);
    expect(sql).toMatch(/expense_status = 'cancelled'/);
    expect(mockQuery.mock.calls[0]?.[1]).toEqual(['e1']);
  });

  it('throws when the expense is already gone', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(deleteExpense('missing')).rejects.toThrow(/not found/i);
  });

  it('self-heals expenses_expense_status_check when DB constraint lacks cancelled', async () => {
    const checkErr = Object.assign(
      new Error('new row for relation "expenses" violates check constraint "expenses_expense_status_check"'),
      { code: '23514' }
    );
    mockQuery
      .mockRejectedValueOnce(checkErr)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // DROP CONSTRAINT
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // ADD CONSTRAINT
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'e1',
            category: 'other',
            amount: '99.00',
            description: 'Test',
            expense_date: '2026-11-15',
            expense_status: 'cancelled',
            created_at: '2026-11-15T00:00:00Z',
            updated_at: '2026-11-15T00:00:00Z',
          },
        ],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // background pipeline_cards close

    const deleted = await deleteExpense('e1');
    expect(deleted?.expenseStatus).toBe('cancelled');
    expect(String(mockQuery.mock.calls[1]?.[0])).toMatch(/DROP CONSTRAINT/i);
    expect(String(mockQuery.mock.calls[2]?.[0])).toMatch(/ADD CONSTRAINT/i);
    expect(String(mockQuery.mock.calls[3]?.[0])).toMatch(/expense_status = 'cancelled'/);
  });
});
