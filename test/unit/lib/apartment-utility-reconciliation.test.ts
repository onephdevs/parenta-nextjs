import { describe, expect, it } from 'vitest';
import { reconcileBuildingUtilities } from '@/lib/apartment-utility-reconciliation';

const bill = (
  buildingId: string,
  category: string,
  description: string,
  amount: number,
  source: 'expense' | 'utility_bill' | 'unit_utility' = 'expense'
) => ({ buildingId, category, description, amount, source });

describe('reconcileBuildingUtilities', () => {
  it('matches the Balibago sheet: electric 32,046 billed 33,416', () => {
    const result = reconcileBuildingUtilities({
      buildingId: 'b1',
      billedElectric: 33_416,
      billedWater: 8_960,
      expenses: [
        bill('b1', 'other', 'Electric Bill Aprt-1 Balibago - June', 32_046),
        bill('b1', 'other', 'Water Bill Aprt-1 Balibago - June', 6_578),
        bill('b2', 'other', 'Electric Bill Aprt-2 Villasol - June', 15_435),
      ],
    });
    expect(result.electricity).toEqual({
      kind: 'electricity',
      billed: 33_416,
      providerBill: 32_046,
      difference: 1_370,
    });
    expect(result.water.difference).toBe(2_382);
  });

  it('adds several bills for the same utility together', () => {
    const result = reconcileBuildingUtilities({
      buildingId: 'b1',
      billedElectric: 1_000,
      billedWater: 0,
      expenses: [
        bill('b1', 'electricity', 'Meter A', 400, 'utility_bill'),
        bill('b1', 'electricity', 'Meter B', 500, 'utility_bill'),
      ],
    });
    expect(result.electricity.providerBill).toBe(900);
    expect(result.electricity.difference).toBe(100);
  });

  it('reports no provider bill instead of a false gap', () => {
    const result = reconcileBuildingUtilities({
      buildingId: 'b1',
      billedElectric: 500,
      billedWater: 100,
      expenses: [bill('b1', 'cleaning', 'Cleaning & Maintenance', 600)],
    });
    expect(result.electricity.providerBill).toBeNull();
    expect(result.electricity.difference).toBeNull();
    expect(result.water.providerBill).toBeNull();
  });

  it('ignores the unit rollup that stands in for a missing bill', () => {
    const result = reconcileBuildingUtilities({
      buildingId: 'b1',
      billedElectric: 500,
      billedWater: 0,
      expenses: [bill('b1', 'electricity', 'Electricity — all units', 500, 'unit_utility')],
    });
    expect(result.electricity.providerBill).toBeNull();
  });

  it('shows a negative difference when the owner absorbed part of the bill', () => {
    const result = reconcileBuildingUtilities({
      buildingId: 'b1',
      billedElectric: 900,
      billedWater: 0,
      expenses: [bill('b1', 'other', 'Electric Bill - June', 1_000)],
    });
    expect(result.electricity.difference).toBe(-100);
  });
});
