import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ default: { query: vi.fn() } }));

import { foldCollectionRows } from '@/lib/services/collection-history';

describe('foldCollectionRows', () => {
  it('totals cycles oldest first and reports the first cycle as the start', () => {
    const result = foldCollectionRows([
      { cyc: '2026-08', building_id: 'b1', cash: '12000.00', cheque: null },
      { cyc: '2026-07', building_id: 'b1', cash: '170340.00', cheque: '25000.00' },
      { cyc: '2026-07', building_id: 'b2', cash: '78452.00', cheque: null },
    ]);

    expect(result.cycles.map((c) => c.monthKey)).toEqual(['2026-07', '2026-08']);
    expect(result.cycles[0]).toMatchObject({
      startDate: '2026-06-16',
      endDate: '2026-07-15',
      cash: 248_792,
      cheque: 25_000,
    });
    expect(result.previousCash).toBe(260_792);
    expect(result.previousCheque).toBe(25_000);
    expect(result.cashByBuilding).toEqual({ b1: 182_340, b2: 78_452 });
    expect(result.since?.monthKey).toBe('2026-07');
  });

  it('is empty, not zero-filled, when nothing was collected earlier', () => {
    const result = foldCollectionRows([]);
    expect(result.cycles).toEqual([]);
    expect(result.previousCash).toBe(0);
    expect(result.since).toBeNull();
  });

  it('keeps payments with no resolvable building in the total but out of any apartment', () => {
    const result = foldCollectionRows([{ cyc: '2026-07', building_id: null, cash: 500, cheque: 0 }]);
    expect(result.previousCash).toBe(500);
    expect(result.cashByBuilding).toEqual({});
  });
});

describe('foldCollectionRows with an opening balance', () => {
  const opening = {
    buildingId: 'b1',
    buildingName: 'APARTMENT-1 BALIBAGO',
    amount: 5_980_891,
    asOfDate: '2026-06-15',
    source: 'sheet' as const,
    sourceLabel: 'Alfonso Apartment - Sheet3.csv',
  };

  it('adds the opening balance to the previous total and to its apartment only', () => {
    const result = foldCollectionRows(
      [{ cyc: '2026-08', building_id: 'b2', cash: '4000.00', cheque: null }],
      [opening]
    );
    expect(result.previousCash).toBe(5_984_891);
    expect(result.cashByBuilding).toEqual({ b1: 5_980_891, b2: 4_000 });
    expect(result.openings).toEqual([opening]);
  });

  it('does not make the opening look like a cycle, so each cycle still checks against its own page', () => {
    const result = foldCollectionRows([], [opening]);
    expect(result.cycles).toEqual([]);
    expect(result.since).toBeNull();
    expect(result.previousCash).toBe(5_980_891);
  });

  it('matches the sheet: previous plus this cycle is the sheet overall', () => {
    const result = foldCollectionRows([], [opening]);
    expect(result.cashByBuilding.b1 + 170_340).toBe(6_151_231);
  });
});

