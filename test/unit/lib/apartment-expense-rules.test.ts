import { describe, expect, it } from 'vitest';
import {
  buildingHasUtilityBill,
  buildingUtilityKind,
  expenseGroupFor,
  isMonthlyByDefault,
  unitUtilityRollupDescription,
} from '@/lib/apartment-expense-rules';

describe('apartment expense rules', () => {
  it('recognises a building electric or water bill by description', () => {
    expect(
      buildingUtilityKind({ category: 'other', description: 'Electric Bill Aprt-1 Balibago - June' })
    ).toBe('electricity');
    expect(
      buildingUtilityKind({ category: 'other', description: 'Water Bill Aprt-2 Villasol - June' })
    ).toBe('water');
  });

  it('recognises the Electric and Water categories and ignores unit rollups', () => {
    expect(buildingUtilityKind({ category: 'electricity', description: 'June' })).toBe('electricity');
    expect(buildingUtilityKind({ category: 'water', description: 'June' })).toBe('water');
    expect(
      buildingUtilityKind({
        category: 'electricity',
        description: 'Electric - Balibago',
        source: 'unit_utility',
      })
    ).toBeNull();
  });

  it('does not treat other expenses as utility bills', () => {
    expect(buildingUtilityKind({ category: 'cleaning', description: 'Cleaning & Maintenance' })).toBeNull();
    expect(buildingUtilityKind({ category: 'other', description: 'Water tank repair' })).toBeNull();
  });

  it('skips the unit-reading rollup when the building bill is entered', () => {
    const items = [
      {
        buildingId: 'b1',
        category: 'other',
        description: 'Electric Bill Aprt-1 Balibago - June',
      },
    ];
    expect(buildingHasUtilityBill(items, 'b1', 'electricity')).toBe(true);
    expect(buildingHasUtilityBill(items, 'b1', 'water')).toBe(false);
    expect(buildingHasUtilityBill(items, 'b2', 'electricity')).toBe(false);
  });

  it('puts recurring costs and utility bills under Monthly, the rest under Other', () => {
    expect(expenseGroupFor({ category: 'cleaning', description: 'Cleaning' }, true)).toBe('monthly');
    expect(expenseGroupFor({ category: 'refund', description: 'Refund Unit 5' }, false)).toBe('other');
    expect(
      expenseGroupFor({ category: 'other', description: 'Water Bill Aprt-1 Balibago - June' }, false)
    ).toBe('monthly');
  });

  it('ticks Monthly by default for the usual recurring categories', () => {
    expect(isMonthlyByDefault('staff_salary')).toBe(true);
    expect(isMonthlyByDefault('refund')).toBe(false);
  });

  it('names unit rollups after the apartment', () => {
    expect(unitUtilityRollupDescription('electricity', 'Villasol')).toBe('Electric - Villasol');
    expect(unitUtilityRollupDescription('water', 'Balibago')).toBe('Water - Balibago');
    expect(unitUtilityRollupDescription('electricity', null)).toBe('Electric');
  });
});
