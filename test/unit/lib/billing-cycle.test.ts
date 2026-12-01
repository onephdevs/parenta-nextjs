import { describe, expect, it } from 'vitest';
import { cycleBounds, monthKeyForDate, parseBillingCycleMode } from '@/lib/billing-cycle';

const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('billing cycle: 16th to 15th', () => {
  it('names a period by the month it ends in', () => {
    const b = cycleBounds(2026, 12, 'cycle_16_15');
    expect([iso(b.start), iso(b.end)]).toEqual(['2026-11-16', '2026-12-15']);
    expect([iso(b.priorStart), iso(b.priorEnd)]).toEqual(['2026-10-16', '2026-11-15']);
  });
  it('rolls into the next year', () => {
    const b = cycleBounds(2027, 1, 'cycle_16_15');
    expect([iso(b.start), iso(b.end)]).toEqual(['2026-12-16', '2027-01-15']);
  });
  it('places a date in its period', () => {
    expect(monthKeyForDate('2026-12-01', 'cycle_16_15')).toBe('2026-12');
    expect(monthKeyForDate('2026-12-15', 'cycle_16_15')).toBe('2026-12');
    expect(monthKeyForDate('2026-12-16', 'cycle_16_15')).toBe('2027-01');
    expect(monthKeyForDate('2027-01-15', 'cycle_16_15')).toBe('2027-01');
    expect(monthKeyForDate('2026-11-16', 'cycle_16_15')).toBe('2026-12');
  });
});

describe('billing cycle: calendar month', () => {
  it('is the whole month', () => {
    const b = cycleBounds(2026, 12, 'calendar');
    expect([iso(b.start), iso(b.end)]).toEqual(['2026-12-01', '2026-12-31']);
    expect([iso(b.priorStart), iso(b.priorEnd)]).toEqual(['2026-11-01', '2026-11-30']);
    const feb = cycleBounds(2027, 2, 'calendar');
    expect(iso(feb.end)).toBe('2027-02-28');
  });
  it('places a date in its own month', () => {
    expect(monthKeyForDate('2026-12-16', 'calendar')).toBe('2026-12');
    expect(monthKeyForDate('2026-12-31', 'calendar')).toBe('2026-12');
  });
});

describe('parse', () => {
  it('only "calendar" switches the mode', () => {
    expect(parseBillingCycleMode('calendar')).toBe('calendar');
    expect(parseBillingCycleMode(' Calendar ')).toBe('calendar');
    expect(parseBillingCycleMode(null)).toBe('cycle_16_15');
    expect(parseBillingCycleMode('weird')).toBe('cycle_16_15');
  });
});
