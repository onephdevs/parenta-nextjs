import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPool } = vi.hoisted(() => ({
  mockPool: { query: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ default: mockPool, pool: mockPool }));

import { loadUtilityRateBook, missingBuildingIds } from '@/lib/apartment-utility-rates-settings';

const BALIBAGO = {
  water: 194,
  electric: 42,
  rent: 4800,
  securityDeposit: 9600,
  advanceDeposit: 4800,
  utilityDeposit: 1000,
};

describe('apartment utility rate settings', () => {
  beforeEach(() => {
    mockPool.query.mockReset();
  });

  it('reads the rate book stored for the apartments', async () => {
    mockPool.query.mockResolvedValue({
      rows: [
        {
          value: {
            periods: { '2026-07': { 'b-1': BALIBAGO } },
            shared: {},
          },
        },
      ],
    });

    const book = await loadUtilityRateBook();

    expect(book.periods['2026-07']['b-1']).toEqual(BALIBAGO);
    expect(mockPool.query).toHaveBeenCalledWith(expect.stringContaining('app_settings'), [
      'apartment_utility_rates',
    ]);
  });

  it('returns an empty book when no rates have been saved', async () => {
    mockPool.query.mockResolvedValue({ rows: [] });
    await expect(loadUtilityRateBook()).resolves.toEqual({ periods: {}, shared: {} });
  });

  it('does not query when there are no apartments to check', async () => {
    await expect(missingBuildingIds([])).resolves.toEqual([]);
    expect(mockPool.query).not.toHaveBeenCalled();
  });

  it('returns the apartment ids that are no longer on the books', async () => {
    mockPool.query.mockResolvedValue({ rows: [{ id: 'b-1' }] });

    await expect(missingBuildingIds(['b-1', 'gone'])).resolves.toEqual(['gone']);
    expect(mockPool.query).toHaveBeenCalledWith(expect.stringContaining('FROM buildings'), [['b-1', 'gone']]);
  });
});
