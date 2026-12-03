import { describe, expect, it } from 'vitest';
import { manilaMonthRange, rangeFromMonthKey } from '@/lib/billing-period-range';
import { setActiveBillingCycleMode } from '@/lib/billing-cycle';

describe('manilaMonthRange', () => {
  it('uses the 16th–15th period for a mid-cycle Manila day', () => {
    setActiveBillingCycleMode('cycle_16_15');
    const anchor = new Date('2026-12-03T10:00:00+08:00');
    const range = manilaMonthRange(anchor);
    expect(range.startDate).toBe('2026-11-16');
    expect(range.endDate).toBe('2026-12-15');
    expect(range.monthKey).toBe('2026-12');
  });

  it('rolls to the next period on the 16th (Manila)', () => {
    setActiveBillingCycleMode('cycle_16_15');
    const anchor = new Date('2026-12-16T08:00:00+08:00');
    const range = manilaMonthRange(anchor);
    expect(range.startDate).toBe('2026-12-16');
    expect(range.endDate).toBe('2027-01-15');
    expect(range.monthKey).toBe('2027-01');
  });
});

describe('rangeFromMonthKey', () => {
  it('matches cycle bounds for October 2026', () => {
    setActiveBillingCycleMode('cycle_16_15');
    const range = rangeFromMonthKey('2026-10');
    expect([range.startDate, range.endDate]).toEqual(['2026-09-16', '2026-10-15']);
  });
});