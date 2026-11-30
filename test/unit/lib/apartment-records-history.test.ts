import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ default: { query: vi.fn() } }));
vi.mock('@/lib/services/activity-logger', () => ({ logActivitySafe: vi.fn() }));

import {
  expenseHistoryMetadata,
  periodForDate,
} from '@/lib/services/apartment-records-history';

describe('periodForDate', () => {
  it('puts the 16th onward in the next month cycle', () => {
    expect(periodForDate('2026-06-16')).toMatchObject({
      startDate: '2026-06-16',
      endDate: '2026-07-15',
      monthKey: '2026-07',
    });
  });

  it('keeps the 1st to the 15th in the same month cycle', () => {
    expect(periodForDate('2026-07-15')).toMatchObject({
      startDate: '2026-06-16',
      endDate: '2026-07-15',
      monthKey: '2026-07',
    });
  });

  it('rolls December 16 into January of the next year', () => {
    expect(periodForDate('2026-12-20')).toMatchObject({
      startDate: '2026-12-16',
      endDate: '2027-01-15',
      monthKey: '2027-01',
    });
  });

  it('rejects anything that is not a date', () => {
    expect(periodForDate('soon')).toBeNull();
  });
});

describe('expenseHistoryMetadata', () => {
  it('tags a building expense with its cycle and apartment', () => {
    const meta = expenseHistoryMetadata({
      buildingId: 'b-1',
      expenseDate: '2026-07-01',
      amount: 1500,
      category: 'fuel_diesel',
    });
    expect(meta).toMatchObject({
      source: 'apartment-records',
      periodStart: '2026-06-16',
      periodEnd: '2026-07-15',
      buildingId: 'b-1',
    });
    expect(meta.summary).toContain('fuel diesel');
  });

  it('leaves expenses that belong to no apartment out of the history', () => {
    expect(expenseHistoryMetadata({ expenseDate: '2026-07-01', amount: 10 })).toEqual({});
    expect(expenseHistoryMetadata(null)).toEqual({});
  });
});
