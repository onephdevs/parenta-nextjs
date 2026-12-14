import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockClient = { query: vi.fn(), release: vi.fn() };
const mockPool = {
  query: vi.fn(),
  connect: vi.fn(async () => mockClient),
};

vi.mock('@/lib/db', () => ({ default: mockPool, pool: mockPool }));
const invalidateDashboardCache = vi.fn();
const invalidatePublicPortfolioCache = vi.fn();
vi.mock('@/lib/cache/memory-cache', () => ({ invalidateDashboardCache, invalidatePublicPortfolioCache }));
vi.mock('@/lib/billing-cycle-settings', () => ({ loadBillingCycleMode: vi.fn(async () => 'cycle_16_15') }));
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

const generateLeaseAgreementForTenant = vi.fn(async () => ({ documentId: 'doc-1', action: 'created' }));
vi.mock('@/lib/services/lease-agreement-document', () => ({ generateLeaseAgreementForTenant }));

const {
  splitPersonName,
  placeholderTenantName,
  resolveLeaseRent,
  currentCycle,
  ensureLeaseForUnit,
  ensureLeaseForOccupiedUnit,
  setUnitOccupant,
  moveOutUnit,
  moveOutDateProblem,
  previousTenantConflict,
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
  mockPool.query.mockResolvedValue({ rows: [], rowCount: 0 });
  generateLeaseAgreementForTenant.mockImplementation(async () => ({ documentId: 'doc-1', action: 'created' }));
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
  it('allows a blank name and uses the stand-in Tenant Unit N', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_number: 'Unit 9' })]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    const result = await setUnitOccupant({
      roomId: ROOM,
      name: '   ',
      moveInDate: '2026-11-20',
      monthKey: '2026-12',
    });
    expect(result).toMatchObject({ created: true, updated: false, placeholder: true, invoicesCreated: 1 });
    const tenantCall = mockClient.query.mock.calls.find(([sql]) => /INSERT INTO tenants/i.test(sql));
    expect(tenantCall?.[1]?.slice(0, 2)).toEqual(['Tenant', 'Unit 9']);
    // No real name yet: skip the draft lease agreement.
    expect(generateLeaseAgreementForTenant).not.toHaveBeenCalled();
    expect(result.leaseDocumentId).toBeNull();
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
    // New lease with a real name: the draft lease agreement is made, after the commit.
    expect(generateLeaseAgreementForTenant).toHaveBeenCalledWith('t', { userId: null });
    expect(result.leaseDocumentId).toBe('doc-1');
    expect(result.moveInPayments).toEqual({ deposit: 0, advance: 0, utilityDeposit: 0 });
    expect(result.additionalOccupantSaved).toBe(false);
    const order = mockClient.query.mock.calls.map(([sql]) => String(sql).trim());
    expect(order.some((s) => /INSERT INTO payments/i.test(s))).toBe(false);
  });

  it('writes the emergency contact on the tenant and the person living with them as an occupant', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    const result = await setUnitOccupant({
      roomId: ROOM,
      name: 'Maria Dela Cruz',
      moveInDate: '2026-11-20',
      emergencyContactName: 'Ana Cruz',
      emergencyContactPhone: '0918',
      emergencyContactRelationship: 'Sister',
      additionalOccupantName: 'Pedro Cruz',
      additionalOccupantRelationship: 'Child',
      additionalOccupantPhone: '0919',
    });
    expect(result.additionalOccupantSaved).toBe(true);
    const emergency = mockClient.query.mock.calls.find(([sql]) => /emergency_contact_name/i.test(String(sql)));
    expect(emergency?.[1]).toEqual(['t', 'Ana Cruz', '0918', 'Sister']);
    const occupant = mockClient.query.mock.calls.find(([sql]) => /INSERT INTO occupants/i.test(String(sql)));
    expect(occupant?.[1]).toEqual([ROOM, 't', 'Pedro', 'Cruz', 'Child', '0919', '2026-11-20']);
  });

  it('marks an open inquiry card won and attaches the new lease', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    mockPool.query.mockResolvedValue({ rows: [{ id: 'card-1' }], rowCount: 1 });
    const result = await setUnitOccupant({
      roomId: ROOM,
      name: 'Maria Dela Cruz',
      moveInDate: '2026-11-20',
    });
    expect(result.created).toBe(true);
    const call = mockPool.query.mock.calls.find(([sql]) => /pipeline_cards/i.test(String(sql)));
    expect(String(call?.[0])).toMatch(/card_status = 'won'/);
    expect(String(call?.[0])).toMatch(/slug = 'onboarding'/);
    expect(call?.[1]).toEqual(['t', 'l', '2026-11-20', ROOM]);
  });

  it('still moves the person in when the inquiry board is missing', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    mockPool.query.mockRejectedValueOnce(new Error('relation pipeline_cards does not exist'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await setUnitOccupant({ roomId: ROOM, name: 'Maria Dela Cruz', moveInDate: '2026-11-20' });
    spy.mockRestore();
    expect(result).toMatchObject({ created: true, tenantId: 't', assignmentId: 'l' });
  });

  it('does not close an inquiry when the unit already has a lease', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [
        /FROM tenant_room_assignments tra/i,
        [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00' }],
      ],
      [/SELECT first_name FROM tenants/i, [{ first_name: 'Maria' }]],
    ]);
    await setUnitOccupant({ roomId: ROOM, name: 'Maria Dela Cruz' });
    expect(mockPool.query.mock.calls.some(([sql]) => /pipeline_cards/i.test(String(sql)))).toBe(false);
  });

  it('records the deposit, advance and utility deposit inside the move-in transaction', async () => {
    const seen = routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
      [/INSERT INTO payments/i, [{ id: 'pay' }]],
    ]);
    const result = await setUnitOccupant({
      roomId: ROOM,
      name: 'Maria Dela Cruz',
      moveInDate: '2026-11-20',
      deposit: 9600,
      advance: '4800',
      utilityDeposit: 0,
      paidOn: '2026-11-19',
      actorUserId: 'admin-1',
    });
    expect(result.moveInPayments).toEqual({ deposit: 9600, advance: 4800, utilityDeposit: 0 });
    expect(seen.filter((s) => /INSERT INTO payments/i.test(s))).toHaveLength(2);
    expect(seen.filter((s) => /INSERT INTO deposit_ledger/i.test(s))).toHaveLength(1);
    const paymentCall = mockClient.query.mock.calls.find(([sql]) => /INSERT INTO payments/i.test(String(sql)));
    expect(paymentCall?.[1]).toEqual(
      expect.arrayContaining(['t', 'l', ROOM, 9600, 'deposit', '2026-11-19', '2026-11-20'])
    );
    // all of it happens before the commit
    const commitAt = seen.findIndex((s) => /^COMMIT/.test(s));
    const lastPaymentAt = seen.map((s) => /INSERT INTO (payments|deposit_ledger)/i.test(s)).lastIndexOf(true);
    expect(lastPaymentAt).toBeGreaterThan(-1);
    expect(lastPaymentAt).toBeLessThan(commitAt);
    // the lease draft is generated after the money is on the lease
    expect(generateLeaseAgreementForTenant).toHaveBeenCalledTimes(1);
  });

  it('rejects a bad move-in amount before touching the database', async () => {
    await expect(
      setUnitOccupant({ roomId: ROOM, name: 'Maria Dela Cruz', deposit: -1 })
    ).rejects.toMatchObject({ name: 'UnitLeaseError', code: 'invalid_amount' });
    await expect(
      setUnitOccupant({ roomId: ROOM, name: 'Maria Dela Cruz', advance: 'lots' })
    ).rejects.toMatchObject({ code: 'invalid_amount' });
    expect(mockPool.connect).not.toHaveBeenCalled();
  });

  it('still moves them in when the lease draft cannot be made', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/INSERT INTO tenants/i, [{ id: 't' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'l' }]],
    ]);
    generateLeaseAgreementForTenant.mockRejectedValueOnce(new Error('storage down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await setUnitOccupant({ roomId: ROOM, name: 'Maria Dela Cruz' });
    spy.mockRestore();
    expect(result).toMatchObject({ created: true, leaseDocumentId: null, invoicesCreated: 1 });
  });

  it('ignores move-in money for a unit that already has a tenant', async () => {
    const seen = routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [
        /FROM tenant_room_assignments tra/i,
        [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00' }],
      ],
      [/SELECT first_name FROM tenants/i, [{ first_name: 'Maria' }]],
    ]);
    const result = await setUnitOccupant({ roomId: ROOM, name: 'Maria Dela Cruz', deposit: 9600 });
    expect(seen.some((s) => /INSERT INTO payments/i.test(s))).toBe(false);
    expect(result.moveInPayments).toEqual({ deposit: 0, advance: 0, utilityDeposit: 0 });
    // already a real name: correcting a record does not make a new lease draft
    expect(generateLeaseAgreementForTenant).not.toHaveBeenCalled();
    expect(result.leaseDocumentId).toBeNull();
  });

  it('makes the lease draft when a stand-in tenant is renamed to a real name', async () => {
    routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
      [
        /FROM tenant_room_assignments tra/i,
        [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00' }],
      ],
      [/SELECT first_name FROM tenants/i, [{ first_name: 'Tenant' }]],
    ]);
    const result = await setUnitOccupant({ roomId: ROOM, name: 'Allan Gundran', actorUserId: 'admin-1' });
    expect(result).toMatchObject({ created: false, updated: true, leaseDocumentId: 'doc-1' });
    expect(generateLeaseAgreementForTenant).toHaveBeenCalledWith('t1', { userId: 'admin-1' });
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
    expect(result).toEqual({
      assignmentId: 'a1',
      tenantId: 't1',
      endDate: '2026-11-30',
      cancelledInvoices: 2,
      roomStatus: 'vacant',
      note: null,
    });
    const cancel = mockClient.query.mock.calls.find(([sql]) => /UPDATE invoices/i.test(String(sql)))!;
    expect(String(cancel[0])).toMatch(/COALESCE\(amount_paid, 0\) = 0/);
    expect(String(cancel[0])).toMatch(/issue_date > \$2::date/);
    expect(cancel[1]).toEqual(['t1', '2026-11-30']);
    expect(endTenancyAndVacate).toHaveBeenCalledWith(
      mockClient,
      expect.objectContaining({ roomId: ROOM, tenantId: 't1', endDate: '2026-11-30', assignmentId: 'a1' })
    );
  });

  const moveOutHandlers = (balance: string): Array<[RegExp, unknown[]]> => [
    [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
    [
      /FROM tenant_room_assignments tra/i,
      [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00' }],
    ],
    [/get_tenant_deposit_balance/i, [{ balance }]],
    [
      /FROM invoices i/i,
      [
        {
          id: 'inv1',
          invoice_number: 'INV-1',
          total_amount: '3000',
          amount_paid: '0',
          balance_due: '3000',
          invoice_status: 'sent',
          due_date: '2026-06-15',
          negotiated_due_date: null,
          issue_date: '2026-06-01',
        },
      ],
    ],
  ];

  it('settles the deposit inside the move-out transaction and reports it', async () => {
    const seen = routeClient(moveOutHandlers('5000'));
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({
      roomId: ROOM,
      endDate: '2026-11-30',
      actorUserId: 'u1',
      settlement: { applyToUnpaid: true, refundAmount: 2000 },
    });
    expect(result.settlement).toMatchObject({
      depositBalanceBefore: 5000,
      appliedTotal: 3000,
      refundAmount: 2000,
      forfeitAmount: 0,
      remainingBalance: 0,
    });
    const commitAt = seen.findIndex((s) => /^COMMIT/.test(s));
    const lastLedger = seen.map((s, i) => (/INSERT INTO deposit_ledger/.test(s) ? i : -1)).filter((i) => i >= 0);
    expect(lastLedger).toHaveLength(2);
    expect(Math.max(...lastLedger)).toBeLessThan(commitAt);
    // The unissued invoices are cancelled before the deposit is settled.
    const cancelAt = seen.findIndex((s) => /SET invoice_status = 'cancelled'/.test(s));
    const lockAt = seen.findIndex((s) => /pg_advisory_xact_lock/.test(s));
    expect(cancelAt).toBeGreaterThan(-1);
    expect(lockAt).toBeGreaterThan(cancelAt);
    const logged = logApartmentActivity.mock.calls[0][0];
    expect(logged.extra.settlement).toMatchObject({ appliedTotal: 3000, refundAmount: 2000 });
  });

  it('undoes the whole move-out when the settlement is more than the deposit', async () => {
    const seen = routeClient(moveOutHandlers('1000'));
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    await expect(
      moveOutUnit({ roomId: ROOM, endDate: '2026-11-30', settlement: { refundAmount: 5000 } })
    ).rejects.toMatchObject({ code: 'invalid_settlement' });
    expect(seen.some((s) => /^ROLLBACK/.test(s))).toBe(true);
    expect(seen.some((s) => /^COMMIT/.test(s))).toBe(false);
    expect(seen.some((s) => /INSERT INTO deposit_ledger/.test(s))).toBe(false);
  });

  it('leaves the deposit alone when the settlement asks for nothing', async () => {
    const seen = routeClient(moveOutHandlers('5000'));
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({ roomId: ROOM, endDate: '2026-11-30', settlement: {} });
    expect(result.settlement).toBeUndefined();
    expect(seen.some((s) => /pg_advisory_xact_lock|deposit_ledger/.test(s))).toBe(false);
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

describe('moveOutUnit: date conflicts', () => {
  const NOW = new Date('2026-12-01T04:00:00Z'); // 1 Dec 2026, noon in Manila
  const leaseRows = (start = '2026-06-16') => [
    [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]] as [RegExp, unknown[]],
    [
      /FROM tenant_room_assignments tra/i,
      [{ assignment_id: 'a1', tenant_id: 't1', start_date: start, monthly_rate: '4800.00' }],
    ] as [RegExp, unknown[]],
  ];

  it('judges a last day against today and the lease start', () => {
    const today = '2026-12-01';
    expect(moveOutDateProblem({ endDate: '2026-12-01', leaseStart: '2026-06-16', today })).toBeNull();
    expect(moveOutDateProblem({ endDate: '2026-06-16', leaseStart: '2026-06-16', today })).toBeNull();
    expect(moveOutDateProblem({ endDate: '2026-12-02', today })).toMatchObject({ code: 'future_move_out' });
    expect(moveOutDateProblem({ endDate: '2026-06-15', leaseStart: '2026-06-16', today })).toMatchObject({
      code: 'before_lease_start',
    });
    expect(moveOutDateProblem({ endDate: '2026-06-15', leaseStart: null, today })).toBeNull();
  });

  it('refuses a last day in the future before opening a connection', async () => {
    await expect(moveOutUnit({ roomId: ROOM, endDate: '2026-12-02', now: NOW })).rejects.toMatchObject({
      code: 'future_move_out',
    });
    expect(mockPool.connect).not.toHaveBeenCalled();
    expect(endTenancyAndVacate).not.toHaveBeenCalled();
  });

  it('accepts today (Manila), even when it is already tomorrow in UTC terms', async () => {
    // 1 Dec 2026 18:00 UTC is 2 Dec 02:00 in Manila.
    routeClient(leaseRows());
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({ roomId: ROOM, endDate: '2026-12-02', now: new Date('2026-12-01T18:00:00Z') });
    expect(result.endDate).toBe('2026-12-02');
  });

  it('rejects a last day before the lease started and undoes everything', async () => {
    const seen = routeClient(leaseRows('2026-11-20'));
    await expect(moveOutUnit({ roomId: ROOM, endDate: '2026-11-10', now: NOW })).rejects.toMatchObject({
      code: 'before_lease_start',
      message: expect.stringContaining('2026-11-20'),
    });
    expect(endTenancyAndVacate).not.toHaveBeenCalled();
    expect(seen.some((s) => /^ROLLBACK/.test(s))).toBe(true);
    expect(seen.some((s) => /^COMMIT/.test(s))).toBe(false);
  });

  it('allows moving out on the day the lease started', async () => {
    routeClient(leaseRows('2026-12-01'));
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW });
    expect(result.endDate).toBe('2026-12-01');
  });

  it('keeps the unit reserved when a reservation or paid onboarding card holds it', async () => {
    const seen = routeClient([
      ...leaseRows(),
      [/FROM reservations rv/i, [{ '?column?': 1 }]],
    ]);
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW });
    expect(result.roomStatus).toBe('reserved');
    const reserve = seen.find((s) => /UPDATE rooms SET room_status = 'reserved'/.test(s));
    expect(reserve).toBeDefined();
    expect(reserve).toMatch(/room_status = 'vacant'/);
    expect(seen.findIndex((s) => /^COMMIT/.test(s))).toBeGreaterThan(seen.indexOf(reserve!));
  });

  it('leaves the unit vacant when nobody holds it', async () => {
    const seen = routeClient(leaseRows());
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW });
    expect(result.roomStatus).toBe('vacant');
    expect(seen.some((s) => /room_status = 'reserved'/.test(s))).toBe(false);
  });

  it('still moves out when the reservation check fails (the unit just stays vacant)', async () => {
    const seen: string[] = [];
    mockClient.query.mockImplementation(async (sql: string) => {
      const text = sql.trim();
      seen.push(text);
      if (/FROM reservations rv/.test(text)) throw new Error('relation "reservations" does not exist');
      if (/FROM rooms r\s+JOIN buildings/i.test(text)) return { rows: [roomRow({ room_status: 'occupied' })], rowCount: 1 };
      if (/FROM tenant_room_assignments tra/i.test(text)) {
        return {
          rows: [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800' }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW });
    warn.mockRestore();
    expect(result.roomStatus).toBe('vacant');
    expect(seen.some((s) => /ROLLBACK TO SAVEPOINT/.test(s))).toBe(true);
    expect(seen.some((s) => /^COMMIT/.test(s))).toBe(true);
  });

  it('second click after a move-out stops before touching the deposit', async () => {
    // First click: lease found, moved out. Second click: the unit has no active lease any more.
    let leaseGone = false;
    const seen: string[] = [];
    mockClient.query.mockImplementation(async (sql: string) => {
      const text = sql.trim();
      seen.push(text);
      if (/FROM rooms r\s+JOIN buildings/i.test(text)) return { rows: [roomRow()], rowCount: 1 };
      if (/FROM tenant_room_assignments tra/i.test(text)) {
        const rows = leaseGone
          ? []
          : [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800' }];
        return { rows, rowCount: rows.length };
      }
      if (/get_tenant_deposit_balance/.test(text)) return { rows: [{ balance: '5000' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    endTenancyAndVacate.mockImplementationOnce(async () => {
      leaseGone = true;
      return { assignmentId: 'a1' };
    });
    const settlement = { refundAmount: 5000 };
    await moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW, settlement });
    const refundsAfterFirst = seen.filter((s) => /INSERT INTO deposit_ledger/.test(s)).length;
    expect(refundsAfterFirst).toBe(1);

    await expect(
      moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW, settlement })
    ).rejects.toMatchObject({ code: 'no_active_lease', message: expect.stringContaining('already') });
    expect(seen.filter((s) => /INSERT INTO deposit_ledger/.test(s))).toHaveLength(refundsAfterFirst);
    expect(endTenancyAndVacate).toHaveBeenCalledTimes(1);
  });

  it('refreshes the dashboard and landing page counts after the commit', async () => {
    const seen = routeClient(leaseRows());
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    await moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW });
    expect(invalidateDashboardCache).toHaveBeenCalledTimes(1);
    expect(invalidatePublicPortfolioCache).toHaveBeenCalledTimes(1);
    expect(seen.some((s) => /^COMMIT/.test(s))).toBe(true);
  });
});

describe('moveOutUnit: note', () => {
  const NOW = new Date('2026-12-01T04:00:00Z');
  const handlers = (notes?: string | null): Array<[RegExp, unknown[]]> => [
    [/FROM rooms r\s+JOIN buildings/i, [roomRow({ room_status: 'occupied' })]],
    [
      /FROM tenant_room_assignments tra/i,
      [{ assignment_id: 'a1', tenant_id: 't1', start_date: '2026-06-16', monthly_rate: '4800.00', notes }],
    ],
    [/get_tenant_deposit_balance/i, [{ balance: '9600' }]],
    [
      /FROM invoices i/i,
      [
        {
          id: 'inv1',
          invoice_number: 'INV-1',
          total_amount: '4800',
          amount_paid: '0',
          balance_due: '4800',
          invoice_status: 'sent',
          due_date: '2026-11-15',
          negotiated_due_date: null,
          issue_date: '2026-11-01',
        },
      ],
    ],
  ];

  it('appends the note to the lease notes without overwriting them', async () => {
    routeClient(handlers());
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    await moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW, note: 'Keys returned' });
    const append = mockClient.query.mock.calls.find(([sql]) =>
      /UPDATE tenant_room_assignments\s+SET notes/i.test(String(sql))
    )!;
    expect(String(append[0])).toMatch(/notes \|\| E'\\n' \|\| \$2::text/);
    expect(append[1]).toEqual(['a1', 'Moved out 2026-12-01 from Apartment records. Note: Keys returned']);
    // The lifecycle helper is no longer asked to overwrite the notes column.
    expect(endTenancyAndVacate.mock.calls[0][1]).not.toHaveProperty('notes');
  });

  it('writes the final note to the ledger rows, the history summary and its extra', async () => {
    routeClient(handlers());
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({
      roomId: ROOM,
      endDate: '2026-12-01',
      now: NOW,
      note: 'Tenant agreed to use one month of deposit',
      settlement: { applyToUnpaid: true, refundAmount: 4800 },
    });
    expect(result.note).toBe('Tenant agreed to use one month of deposit');
    const ledger = mockClient.query.mock.calls.filter(([sql]) => /INSERT INTO deposit_ledger/.test(String(sql)));
    expect(ledger).toHaveLength(2);
    expect(String(ledger[1][1][2])).toBe(
      'Deposit refunded at move-out on 2026-12-01 (Tenant agreed to use one month of deposit)'
    );
    const logged = logApartmentActivity.mock.calls[0][0];
    expect(logged.summary).toContain('Moved out on 2026-12-01.');
    expect(logged.summary).toContain('Deposit: ₱4,800.00 applied to unpaid invoices, ₱4,800.00 refunded.');
    expect(logged.summary).toContain('Note: Tenant agreed to use one month of deposit');
    expect(logged.extra.moveOutNote).toBe('Tenant agreed to use one month of deposit');
  });

  it('does not say the same thing twice when the note is the untouched auto note', async () => {
    routeClient(handlers());
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const auto =
      'Security deposit ₱9,600.00: ₱4,800.00 applied to unpaid invoices, ₱4,800.00 refunded, ₱0.00 kept.';
    await moveOutUnit({
      roomId: ROOM,
      endDate: '2026-12-01',
      now: NOW,
      note: auto,
      settlement: { applyToUnpaid: true, refundAmount: 4800 },
    });
    const logged = logApartmentActivity.mock.calls[0][0];
    expect(logged.summary).toBe(`Moved out on 2026-12-01. ${auto}`);
  });

  it('stores nothing extra and logs the plain line when there is no note', async () => {
    routeClient(handlers());
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({ roomId: ROOM, endDate: '2026-12-01', now: NOW });
    expect(result.note).toBeNull();
    const logged = logApartmentActivity.mock.calls[0][0];
    expect(logged.summary).toBe('Moved out on 2026-12-01.');
    expect(logged.extra).not.toHaveProperty('moveOutNote');
  });

  it('cleans the note before storing it', async () => {
    routeClient(handlers());
    endTenancyAndVacate.mockResolvedValueOnce({ assignmentId: 'a1' });
    const result = await moveOutUnit({
      roomId: ROOM,
      endDate: '2026-12-01',
      now: NOW,
      note: `  ${'x'.repeat(700)}\u0007 `,
    });
    expect(result.note).toHaveLength(500);
  });
});

describe('setUnitOccupant after a move-out', () => {
  it('judges a new move-in against the last tenant’s last day', () => {
    const today = '2026-12-01';
    expect(previousTenantConflict({ startDate: '2026-12-01', previousEndDate: '2026-12-01', today })).toBeNull();
    expect(previousTenantConflict({ startDate: '2026-12-05', previousEndDate: '2026-12-01', today })).toBeNull();
    expect(previousTenantConflict({ startDate: '2026-11-20', previousEndDate: '2026-12-01', today })).toContain(
      'on or after 2026-12-01'
    );
    expect(previousTenantConflict({ startDate: '2026-12-01', previousEndDate: null, today })).toBeNull();
    // A last day still in the future counts as today, so a move-in today is not blocked.
    expect(previousTenantConflict({ startDate: '2026-12-01', previousEndDate: '2026-12-15', today })).toBeNull();
    expect(previousTenantConflict({ startDate: '2026-11-30', previousEndDate: '2026-12-15', today })).toContain(
      '2026-12-01'
    );
  });

  it('refuses a move-in dated before the last tenant left, without creating anything', async () => {
    const seen = routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/FROM tenant_room_assignments prev/i, [{ end_date: '2026-11-30' }]],
    ]);
    await expect(
      setUnitOccupant({ roomId: ROOM, name: 'Maria Cruz', moveInDate: '2026-11-15' })
    ).rejects.toMatchObject({ code: 'overlaps_previous_tenant' });
    expect(seen.some((s) => /INSERT INTO tenants/i.test(s))).toBe(false);
    expect(seen.some((s) => /^ROLLBACK/.test(s))).toBe(true);
  });

  it('accepts a new tenant starting on the day the last one left', async () => {
    const seen = routeClient([
      [/FROM rooms r\s+JOIN buildings/i, [roomRow()]],
      [/FROM tenant_room_assignments prev/i, [{ end_date: '2026-11-30' }]],
      [/INSERT INTO tenants/i, [{ id: 't2' }]],
      [/INSERT INTO tenant_room_assignments/i, [{ id: 'a2' }]],
    ]);
    const result = await setUnitOccupant({ roomId: ROOM, name: 'Maria Cruz', moveInDate: '2026-11-30' });
    expect(result).toMatchObject({ created: true, tenantId: 't2', startDate: '2026-11-30' });
    expect(seen.some((s) => /SET room_status = 'occupied'/.test(s))).toBe(true);
    expect(invalidatePublicPortfolioCache).toHaveBeenCalled();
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
