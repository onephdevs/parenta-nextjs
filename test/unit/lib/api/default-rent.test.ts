import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockPool = { query: vi.fn(), connect: vi.fn() };
vi.mock('@/lib/db', () => ({ default: mockPool, pool: mockPool }));
vi.mock('@/lib/maps/google-maps-location', () => ({ parseStoredCoordinate: (v: unknown) => v ?? null }));
vi.mock('@/lib/occupancy/reconcile', () => ({
  assertOccupancyReconciles: vi.fn(),
  buildOccupancyReconciliation: vi.fn(),
}));
vi.mock('@/lib/landing-featured', () => ({
  LANDING_FEATURED_LIMIT: 3,
  LandingFeaturedFullError: class extends Error {},
}));

const { normalizeDefaultRate, updateBuilding, createBuilding } = await import('@/lib/api/buildings');
const { createRoom, updateRoom, propagateUnitRateToLeases } = await import('@/lib/api/rooms');

const buildingRow = (extra: Record<string, unknown> = {}) => ({
  id: 'b1',
  name: 'Balibago',
  city: 'Angeles',
  state: 'Pampanga',
  country: 'Philippines',
  building_type: 'residential',
  amenities: [],
  is_active: true,
  default_monthly_rate: '4800.00',
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('normalizeDefaultRate', () => {
  it('treats blank, zero and junk as no default', () => {
    expect(normalizeDefaultRate(undefined)).toBeNull();
    expect(normalizeDefaultRate('')).toBeNull();
    expect(normalizeDefaultRate(0)).toBeNull();
    expect(normalizeDefaultRate(-10)).toBeNull();
    expect(normalizeDefaultRate('abc')).toBeNull();
  });
  it('keeps a positive amount to the centavo', () => {
    expect(normalizeDefaultRate('4800')).toBe(4800);
    expect(normalizeDefaultRate(4800.456)).toBe(4800.46);
  });
});

describe('property default rent', () => {
  it('is saved when a property is created', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [buildingRow()] });
    const building = await createBuilding({
      name: 'Balibago',
      city: 'Angeles',
      state: 'Pampanga',
      defaultMonthlyRate: 4800,
    });
    expect(building.defaultMonthlyRate).toBe(4800);
    const values = mockPool.query.mock.calls[0][1] as unknown[];
    expect(values[values.length - 1]).toBe(4800);
  });

  it('lets units still at ₱0 take a new default, leaving owner and priced units alone', async () => {
    mockPool.query
      .mockResolvedValueOnce({ rows: [buildingRow({ default_monthly_rate: '5000.00' })] })
      .mockResolvedValueOnce({ rows: [] });
    const updated = await updateBuilding('b1', { defaultMonthlyRate: 5000 });
    expect(updated.defaultMonthlyRate).toBe(5000);
    const [sql, params] = mockPool.query.mock.calls[1];
    expect(sql).toMatch(/UPDATE rooms/);
    expect(sql).toMatch(/COALESCE\(monthly_rate, 0\) = 0/);
    expect(sql).toMatch(/<> 'admin'/);
    expect(params).toEqual(['b1', 5000]);
  });

  it('does not touch units when the default is cleared', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [buildingRow({ default_monthly_rate: null })] });
    const updated = await updateBuilding('b1', { defaultMonthlyRate: null });
    expect(updated.defaultMonthlyRate).toBeNull();
    expect(mockPool.query).toHaveBeenCalledTimes(1);
  });
});

describe('new units start with the property default', () => {
  const roomRow = { id: 'r1', building_id: 'b1', room_number: '31', monthly_rate: '4800.00' };

  it('uses the default when no rent is given', async () => {
    mockPool.query
      .mockResolvedValueOnce({ rows: [{ default_monthly_rate: '4800.00' }] })
      .mockResolvedValueOnce({ rows: [roomRow] });
    await createRoom({ buildingId: 'b1', roomNumber: '31', monthlyRate: 0 } as never);
    const insertValues = mockPool.query.mock.calls[1][1] as unknown[];
    expect(insertValues[5]).toBe(4800);
  });

  it('keeps a rent typed for this unit', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [roomRow] });
    await createRoom({ buildingId: 'b1', roomNumber: '31', monthlyRate: 5500 } as never);
    expect(mockPool.query).toHaveBeenCalledTimes(1);
    expect((mockPool.query.mock.calls[0][1] as unknown[])[5]).toBe(5500);
  });
});

describe('unit rent flows to the lease', () => {
  it('moves leases that follow the unit and skips leases with an agreed exception', async () => {
    mockPool.query.mockResolvedValueOnce({ rowCount: 2, rows: [] });
    const moved = await propagateUnitRateToLeases('r1', 4800, 5200);
    expect(moved).toBe(2);
    const [sql, params] = mockPool.query.mock.calls[0];
    expect(sql).toMatch(/monthly_rate = \$3::numeric/);
    expect(sql).toMatch(/assignment_status = 'active'/);
    expect(params).toEqual(['r1', 5200, 4800]);
  });

  it('moves unsent rent invoices to the new rent, but never ones already paid or sent', async () => {
    mockPool.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ tenant_id: 't1' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    await propagateUnitRateToLeases('r1', 4800, 5200);
    const [sql, params] = mockPool.query.mock.calls[1];
    expect(sql).toMatch(/invoice_status = 'draft'/);
    expect(sql).toMatch(/COALESCE\(i\.amount_paid, 0\) = 0/);
    expect(params).toEqual([['t1'], 4800, 5200]);
  });

  it('leaves invoices alone when no lease followed the unit', async () => {
    mockPool.query.mockResolvedValueOnce({ rowCount: 0, rows: [] });
    await propagateUnitRateToLeases('r1', 4800, 5200);
    expect(mockPool.query).toHaveBeenCalledTimes(1);
  });

  it('ignores a rent that is not positive', async () => {
    expect(await propagateUnitRateToLeases('r1', 4800, 0)).toBe(0);
    expect(mockPool.query).not.toHaveBeenCalled();
  });

  it('runs when a unit rent is edited', async () => {
    mockPool.query
      .mockResolvedValueOnce({ rows: [{ monthly_rate: '4800.00' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'r1', building_id: 'b1', room_number: '5', monthly_rate: '5200.00' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    await updateRoom('r1', { monthlyRate: 5200 });
    const last = mockPool.query.mock.calls[mockPool.query.mock.calls.length - 1];
    expect(last[0]).toMatch(/UPDATE tenant_room_assignments/);
    expect(last[1]).toEqual(['r1', 5200, 4800]);
  });
});
