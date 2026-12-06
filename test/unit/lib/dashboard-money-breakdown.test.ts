import { describe, expect, it } from 'vitest';
import { buildMoneyBreakdown, filterMoneyBreakdown } from '@/lib/dashboard-money-breakdown';

describe('buildMoneyBreakdown', () => {
  it('splits collection by kind and apartment, and expenses by description', () => {
    const breakdown = buildMoneyBreakdown({
      sheets: [
        {
          buildingId: 'bali',
          shortName: 'Balibago',
          units: [
            {
              lines: [
                { kind: 'rent', label: 'Rent', amountPaid: 4800, datePaid: null, electric: null, water: null, unpaid: false },
                { kind: 'electric', label: 'Electric', amountPaid: 42, datePaid: null, electric: 42, water: null, unpaid: false },
                { kind: 'rent', label: 'From deposit', amountPaid: 4800, datePaid: null, electric: null, water: null, unpaid: false, fromDeposit: true },
              ],
            },
          ],
        },
        {
          buildingId: 'villa',
          shortName: 'Villasol',
          units: [
            {
              lines: [
                { kind: 'water', label: 'Water', amountPaid: 153, datePaid: null, electric: null, water: 153, unpaid: false },
              ],
            },
          ],
        },
      ],
      expenses: [
        { description: 'Electric - Balibago', amount: 1000, category: 'electricity', buildingId: 'bali', buildingName: 'Balibago' },
        { description: 'Paint', amount: 5000, category: 'other', buildingId: 'bali', buildingName: 'Balibago' },
      ],
      properties: [
        { buildingId: 'bali', shortName: 'Balibago', collection: 4842, previousCollection: 100, depositCollected: 9600, depositBalance: 9600 },
        { buildingId: 'villa', shortName: 'Villasol', collection: 153, previousCollection: 50, depositCollected: 0, depositBalance: 0 },
      ],
    });

    expect(breakdown.collection.map((row) => [row.label, row.note, row.amount])).toEqual([
      ['Rent', 'Balibago', 4800],
      ['Electric', 'Balibago', 42],
      ['Water', 'Villasol', 153],
    ]);
    expect(breakdown.electricity[0]).toMatchObject({ label: 'Electric - Balibago', amount: 1000 });
    expect(breakdown.electricity[0].note).toBeUndefined();
    expect(breakdown.other[0]).toMatchObject({ label: 'Paint - Balibago', amount: 5000 });
    expect(breakdown.other[0].note).toBeUndefined();
    expect(filterMoneyBreakdown(breakdown, 'villa').collection).toEqual([
      expect.objectContaining({ label: 'Water', amount: 153 }),
    ]);
    expect(filterMoneyBreakdown(breakdown, 'villa').electricity).toEqual([]);
  });
});
