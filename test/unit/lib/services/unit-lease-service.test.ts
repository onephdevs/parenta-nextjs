import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockClient = { query: vi.fn(), release: vi.fn() };
const mockPool = {
  query: vi.fn(),
  connect: vi.fn(async () => mockClient),
};

vi.mock('@/lib/db', () => ({ default: mockPool, pool: mockPool }));
vi.mock('@/lib/cache/memory-cache', () => ({ invalidateDashboardCache: vi.fn() }));
vi.mock('@/lib/services/activity-logger', () => ({ logActivitySafe: vi.fn() }));

const logApartmentActivity = vi.fn();
vi.mock('@/lib/services/apartment-records-history', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/apartment-records-history')>(
    '@/lib/services/apartment-records-history'
  );
  return {
    ...actual,
    describeRoom: vi.fn(async () => ({
      roomId: 'r',
      unit: 'Unit 5',
      buildingId: 'b1',
      buildingName: 'Balibago',
      label: 'Balibago Unit 5',
    })),
    logApartmentActivity,
  };
});

const openApartmentBillingPeriod = vi.fn(async () => ({ invoicesCreated: 1 }));
vi.mock('@/lib/services/apartment-records-service', () => ({
  openApartmentBillingPeriod,
  maxOpenApartmentMonthKey: () => '2099-12',
}));

const releaseDueInvoices = vi.fn(async () => ({ releasedCount: 0, demotedCount: 0, releasedIds: [], tenantIds: [] }));
vi.mock('@/lib/services/invoice-issue-timing', () => ({ releaseDueInvoices }));

const endTenancyAndVacate = vi.fn();
vi.mock('@/lib/services/tenant-lifecycle', () => ({ endTenancyAndVacate }));

const {
  splitPersonName,
  placeholderTenantName,
  resolveLeaseRent,
  currentCycle,
  ensureLeaseForUnit,
  ensureLeaseForOccupiedUnit,
  setUnitOccupant,
  moveOutUnit,
  healApartmentLeases,
  UnitLeaseError,
} = await import('@/lib/services/unit-lease-service');

const ROOM = '11111111-1111-4111-8111-111111111111';

function roomRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ROOM,
    room_number: 'Unit 5',
    monthly_rate: '4800.00',
    room_status: 'vacant',
    is_revenue_unit: true,
    building_id: 'b1',
    default_monthly_rate: '4800.00',
    ...overrides,
  };
}

/** Routes statements by what they touch, so the order of calls can change without breaking tests. */
function routeClient(handlers: Array<[RegExp, unknown[] | (() => unknown[])]>) {
  const seen: string[] = [];
  mockClient.query.mockImplementation(async (sql: string, params?: unknown[]) => {
    const text = sql.trim();
    seen.push(text);
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(text)) return { rows: [], rowCount: 0 };
    for (const [pattern, rows] of handlers) {
      if (pattern.test(text)) {
        const out = typeof rows === 'function' ? rows() : rows;
        return { rows: out, rowCount: out.length, params };
      }
    }
    return { rows: [], rowCount: 0 };
  });
  return seen;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPool.connect.mockImplementation(async () => mockClient);
});

describe('pure helpers', () => {
  it('splits a full name into first and last', () => {
    expect(splitPersonName('Maria Dela Cruz')).toEqual({ firstName: 'Maria Dela', lastName: 'Cruz' });
    expect(splitPersonName('  Allan   Gundran ')).toEqual({ firstName: 'Allan', lastName: 'Gundran' });
    expect(splitPersonName('Madonna')).toEqual({ firstName: 'Madonna', lastName: '' });
    expect(splitPersonName('   ')).toEqual({ firstName: '', lastName: '' });
  });

  it('names a stand-in tenant after the unit', () => {
    expect(placeholderTenantName('Unit 5')).toEqual({ firstName: 'Tenant', lastName: 'Unit 5' });
  });

  it('resolves lease rent: agreed, then unit, then property default', () => {
    expect(resolveLeaseRent({ requested: 5200, unitRate: 4800, propertyDefault: 4000 })).toEqual({
      rate: 5200,
      source: 'requested',
    });
    expect(resolveLeaseRent({ unitRate: '4800.00', propertyDefault: 4000 })).toEqual({
      rate: 4800,
      source: 'unit',
    });
    expect(resolveLeaseRent({ unitRate: 0, propertyDefault: '6000.00' })).toEqual({
      rate: 6000,
      source: 'property_default',
    });
    expect(resolveLeaseRent({ requested: -5, unitRate: null, propertyDefault: null })).toEqual({
      rate: 0,
      source: 'none',
    });
  });

  it('puts a date in the 16th–15th cycle that ends in the next month', () => {
    expect(currentCycle(new Date('2026-11-30T05:00:00Z'))).toMatchObject({
      monthKey: '2026-12',
      startDate: '2026-11-16',
      endDate: '2026-12-15',
    });
    expect(currentCycle(new Date('2026-12-10T05:00:00Z')).monthKey).toBe('2026-12');
  });
});

describe('ensureLeaseForUnit', () => {
  it('returns the running lease without creating another', async () => {
    const seen = routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [
        /FROM tenant_room_assignments tra/i,
        [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00' }],
      ],
    ]);
    const result = await ensureLeaseForUnit({ roomId: ROOM });
    expect(result).toMatchObject({ created: false, assignmentId: 'a1', tenantId: 't1' });
    expect(seen.some((s) => /INSERT INTO tenants/i.test(s))).toBe(false);
  });

  it('creates a stand-in tenant and lease at the unit rent, and marks the unit occupied', async () => {
    const seen = routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/INSERT INTO tenants/i, [{ id: 'new-tenant' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'new-lease' }]],
    ]);
    const result = await ensureLeaseForUnit({ roomId: ROOM, startDate: '2026-11-16' });
    expect(result).toMatchObject({
      created: true,
      assignmentId: 'new-lease',
      tenantId: 'new-tenant',
      monthlyRate: 4800,
      placeholder: true,
      startDate: '2026-11-16',
    });
    const tenantCall = mockClient.query.mock.calls.find(([sql]) => /INSERT INTO tenants/i.test(sql));
    expect(tenantCall?.[1]).toEqual(['Tenant', 'Unit 5', null, null, '2026-11-16']);
    expect(seen.some((s) => /UPDATE rooms/i.test(s) && /occupied/.test(s))).toBe(true);
  });

  it('uses the property default when the unit has no rent, and writes it to the unit', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ monthly_rate: '0.00', default_monthly_rate: '6000.00' })]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    const result = await ensureLeaseForUnit({ roomId: ROOM, startDate: '2026-11-16' });
    expect(result.monthlyRate).toBe(6000);
    const roomUpdate = mockClient.query.mock.calls.find(([sql]) => /UPDATE rooms/i.test(sql));
    expect(roomUpdate?.[1]).toEqual([ROOM, 6000]);
  });

  it('refuses when there is no rent anywhere', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ monthly_rate: '0.00', default_monthly_rate: null })]],
    ]);
    await expect(ensureLeaseForUnit({ roomId: ROOM })).rejects.toMatchObject({
      name: 'UnitLeaseError',
      code: 'no_rent',
    });
  });

  it('reports a missing unit', async () => {
    routeClient([]);
    await expect(ensureLeaseForUnit({ roomId: ROOM })).rejects.toMatchObject({ code: 'unit_not_found' });
  });
});

describe('ensureLeaseForOccupiedUnit', () => {
  it('leaves a vacant unit alone', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [{ room_status: 'vacant', has_lease: false }] });
    expect(
      await ensureLeaseForOccupiedUnit({ roomId: ROOM, startDate: '2026-11-16', endDate: '2026-12-15' })
    ).toBeNull();
    expect(mockPool.connect).not.toHaveBeenCalled();
  });

  it('does nothing when a lease already exists', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [{ room_status: 'occupied', has_lease: true }] });
    expect(
      await ensureLeaseForOccupiedUnit({ roomId: ROOM, startDate: '2026-11-16', endDate: '2026-12-15' })
    ).toBeNull();
  });

  it('gives an occupied unit without a lease one, then opens its rent invoice', async () => {
    mockPool.query
      .mockResolvedValueOnce({ rows: [{ room_status: 'occupied', has_lease: false }] })
      .mockResolvedValueOnce({ rows: [{ building_id: 'b1' }] });
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    const result = await ensureLeaseForOccupiedUnit({
      roomId: ROOM,
      startDate: '2026-11-16',
      endDate: '2026-12-15',
    });
    expect(result?.created).toBe(true);
    expect(openApartmentBillingPeriod).toHaveBeenCalledWith(
      expect.objectContaining({ monthKey: '2026-12', buildingId: 'b1' })
    );
  });
});

describe('setUnitOccupant', () => {
  it('requires a name', async () => {
    await expect(setUnitOccupant({ roomId: ROOM, name: '   ' })).rejects.toBeInstanceOf(UnitLeaseError);
    expect(mockPool.connect).not.toHaveBeenCalled();
  });

  it('moves someone into a vacant unit and opens the rent invoice', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    const result = await setUnitOccupant({
      roomId: ROOM,
      name: 'Maria Dela Cruz',
      phone: '0917',
      moveInDate: '2026-11-20',
      monthKey: '2026-12',
    });
    expect(result).toMatchObject({ created: true, updated: false, placeholder: false, invoicesCreated: 1 });
    const tenantCall = mockClient.query.mock.calls.find(([sql]) => /INSERT INTO tenants/i.test(sql));
    expect(tenantCall?.[1]).toEqual(['Maria Dela', 'Cruz', null, '0917', '2026-11-20']);
    expect(logApartmentActivity).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'tenant.assigned', roomId: ROOM })
    );
  });

  it('corrects the occupant of an occupied unit without a second lease', async () => {
    const seen = routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [
        /FROM tenant_room_assignments tra/i,
        [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00' }],
      ],
    ]);
    const result = await setUnitOccupant({ roomId: ROOM, name: 'Allan Gundran' });
    expect(result).toMatchObject({ created: false, updated: true, assignmentId: 'a1' });
    expect(seen.some((s) => /INSERT INTO tenants/i.test(s))).toBe(false);
    const leaseUpdate = mockClient.query.mock.calls.find(
      ([sql]) => /UPDATE tenant_room_assignments/i.test(sql) && /tenant_name_snapshot/.test(sql)
    );
    // No agreed rent was typed, so the lease keeps following the unit (0 = leave rate alone).
    expect(leaseUpdate?.[1]).toEqual(['a1', 'Allan Gundran', null, null, null, 0]);
  });

  it('keeps an agreed rent as a lease exception', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [
        /FROM tenant_room_assignments tra/i,
        [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00' }],
      ],
    ]);
    const result = await setUnitOccupant({ roomId: ROOM, name: 'Allan Gundran', monthlyRate: 4500 });
    expect(result.monthlyRate).toBe(4500);
    const leaseUpdate = mockClient.query.mock.calls.find(
      ([sql]) => /UPDATE tenant_room_assignments/i.test(sql) && /tenant_name_snapshot/.test(sql)
    );
    expect(leaseUpdate?.[1]?.[5]).toBe(4500);
  });
});

describe('moveOutUnit', () => {
  it('ends the tenancy and vacates the unit', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [
        /FROM tenant_room_assignments tra/i,
        [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00' }],
      ],
      [/UPDATE invoices/i, [{}, {}]],
    ]);
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({ roomId: ROOM, endDate: '2026-11-30' });
    expect(result).toEqual({ assignmentId: 'a1', tenantId: 't1', endDate: '2026-11-30', cancelledInvoices: 2 });
    const cancel = mockClient.query.mock.calls.find(([sql]) => /UPDATE invoices/i.test(String(sql)))!;
    expect(String(cancel[0])).toMatch(/COALESCE\(amount_paid, 0\) = 0/);
    expect(String(cancel[0])).toMatch(/issue_date > \$2::date/);
    expect(cancel[1]).toEqual(['t1', '2026-11-30']);
    expect(endTenancyAndVacate).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ roomId: ROOM, tenantId: 't1', endDate: '2026-11-30', assignmentId: 'a1' })
    );
  });

  it('refuses a unit with nobody to move out', async () => {
    routeClient([[/FROM rooms r\s+JOIN buildings/i, [roomRow()]]]);
    await expect(moveOutUnit({ roomId: ROOM })).rejects.toMatchObject({ code: 'no_active_lease' });
    expect(endTenancyAndVacate).not.toHaveBeenCalled();
  });

  it('rejects a bad date before touching the database', async () => {
    await expect(moveOutUnit({ roomId: ROOM, endDate: '30/11/2026' })).rejects.toMatchObject({
      code: 'invalid_date',
    });
    expect(mockPool.connect).not.toHaveBeenCalled();
  });
});

describe('healApartmentLeases', () => {
  it('repairs rents, gives orphan units a lease, and opens the current cycle', async () => {
    mockPool.query
      .mockResolvedValueOnce({ rowCount: 4, rows: [] }) // unit rate from property default
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // unit rate from lease
      .mockResolvedValueOnce({ rowCount: 2, rows: [] }) // lease rate from unit
      .mockResolvedValueOnce({ rows: [{ id: ROOM, first_pay: null }] }) // orphan units
      .mockResolvedValueOnce({ rowCount: 3, rows: [] }) // payments tied to a lease
      .mockResolvedValueOnce({ rowCount: 5, rows: [] }); // invoices marked overdue
    releaseDueInvoices.mockResolvedValueOnce({ releasedCount: 34, demotedCount: 0, releasedIds: [], tenantIds: [] });
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    openApartmentBillingPeriod.mockResolvedValueOnce({ invoicesCreated: 7 });

    const result = await healApartmentLeases();
    expect(result).toMatchObject({
      unitRatesFromPropertyDefault: 4,
      unitRatesFromLease: 1,
      leaseRatesFromUnit: 2,
      leasesCreated: 1,
      invoicesCreated: 7,
      paymentsLinked: 3,
      invoicesReleased: 34,
      invoicesMarkedOverdue: 5,
    });
    expect(openApartmentBillingPeriod).toHaveBeenCalledWith({
      monthKey: result.periodKey,
      buildingId: null,
    });
  });

  it('skips an orphan unit with no rent instead of failing the whole run', async () => {
    mockPool.query
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: ROOM, first_pay: null }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ monthly_rate: '0.00', default_monthly_rate: null })]],
    ]);
    const result = await healApartmentLeases();
    expect(result.leasesCreated).toBe(0);
  });
});
