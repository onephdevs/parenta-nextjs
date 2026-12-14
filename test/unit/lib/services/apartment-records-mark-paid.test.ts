import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockClient = {
  query: vi.fn(),
  release: vi.fn(),
};

const mockPool = {
  query: vi.fn(),
  connect: vi.fn(async () => mockClient),
};

vi.mock('@/lib/db', () => ({
  default: mockPool,
  pool: mockPool,
}));

const createPayment = vi.fn();
const deletePayment = vi.fn();
vi.mock('@/lib/api/payments', () => ({ createPayment, deletePayment }));

vi.mock('@/lib/services/apartment-records-history', () => ({
  describeRoom: vi.fn(async () => ({ label: 'Unit 1', buildingId: 'b1', unit: '1' })),
  logApartmentActivity: vi.fn(),
}));

const allocatePaymentToInvoices = vi.fn();
vi.mock('@/lib/services/payment-allocator', () => ({ allocatePaymentToInvoices }));

vi.mock('@/lib/services/activity-logger', () => ({ logActivitySafe: vi.fn() }));
vi.mock('@/lib/db/tenant-money-lock', () => ({ lockTenantMoney: vi.fn() }));

const ensureLeaseForOccupiedUnit = vi.fn(async () => null);
vi.mock('@/lib/services/unit-lease-service', () => ({ ensureLeaseForOccupiedUnit }));

const bulkUpsertApartmentUtilities = vi.fn();
vi.mock('@/lib/services/apartment-records-service', () => ({ bulkUpsertApartmentUtilities }));

const { markApartmentRentPaid, markApartmentUtilityPaid, markApartmentUtilityUnpaid, resolvePaidDate, MarkPaidError } =
  await import('@/lib/services/apartment-records-mark-paid');

const ROOM = '11111111-1111-4111-8111-111111111111';
const START = '2026-10-16';
const END = '2026-11-15';

function queueClient(...rows: Array<unknown[]>) {
  mockClient.query.mockImplementation(async (sql: string) => {
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql.trim())) return { rows: [] };
    return { rows: rows.shift() ?? [] };
  });
}

describe('markApartmentRentPaid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPool.connect.mockResolvedValue(mockClient);
  });

  it('refuses a unit with no active tenant', async () => {
    queueClient([]);
    await expect(
      markApartmentRentPaid({ roomId: ROOM, startDate: START, endDate: END })
    ).rejects.toMatchObject({ code: 'no_tenant' });
    expect(createPayment).not.toHaveBeenCalled();
    expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
  });

  it('does not add a second payment when a tenant receipt is waiting', async () => {
    queueClient([{ assignment_id: 'a1', tenant_id: 't1' }], [{ id: 'pending-1' }]);
    const error = await markApartmentRentPaid({
      roomId: ROOM,
      startDate: START,
      endDate: END,
    }).catch((err) => err);
    expect(error).toBeInstanceOf(MarkPaidError);
    expect(error.code).toBe('pending_claim');
    expect(error.paymentId).toBe('pending-1');
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('needs an open rent invoice for the period', async () => {
    queueClient([{ assignment_id: 'a1', tenant_id: 't1' }], [], []);
    await expect(
      markApartmentRentPaid({ roomId: ROOM, startDate: START, endDate: END })
    ).rejects.toMatchObject({ code: 'no_invoice' });
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('reopens a cancelled rent invoice for the period and pays that bill', async () => {
    queueClient(
      [{ assignment_id: 'a1', tenant_id: 't1' }],
      [],
      [],
      [{ id: 'inv-closed', balance: '4800.00' }],
      []
    );
    createPayment.mockResolvedValue({ id: 'pay-closed', amount: 1209, orNumber: 'OR-14' });
    allocatePaymentToInvoices.mockResolvedValue({});

    const result = await markApartmentRentPaid({
      roomId: ROOM,
      startDate: START,
      endDate: END,
      amount: 1209,
      notes: 'next week balance',
      paidDate: '2026-10-20',
    });

    const reopened = mockClient.query.mock.calls.find((call) =>
      /invoice_status = 'cancelled'/.test(String(call[0]))
    );
    expect(reopened?.[1]).toEqual(['inv-closed']);
    expect(allocatePaymentToInvoices).toHaveBeenCalledWith(
      expect.objectContaining({ preferredInvoiceId: 'inv-closed', paymentAmount: 1209 }),
      mockClient
    );
    expect(result).toMatchObject({ invoiceId: 'inv-closed', amount: 1209, balance: 3591 });
  });

  it('pays the open invoice balance as cash and allocates to that invoice', async () => {
    queueClient(
      [{ assignment_id: 'a1', tenant_id: 't1' }],
      [],
      [{ id: 'inv-1', balance: '7500.00' }]
    );
    createPayment.mockResolvedValue({ id: 'pay-1', amount: 7500, orNumber: 'OR-1' });
    allocatePaymentToInvoices.mockResolvedValue({});

    const result = await markApartmentRentPaid({
      roomId: ROOM,
      startDate: START,
      endDate: END,
      actorUserId: 'u1',
    });

    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 't1',
        roomAssignmentId: 'a1',
        amount: 7500,
        paymentType: 'rent',
        paymentMethod: 'cash',
        paymentStatus: 'completed',
      }),
      mockClient
    );
    const paidAt = createPayment.mock.calls[0][0].paymentDate as Date;
    const paidIso = paidAt.toISOString().slice(0, 10);
    expect(paidIso >= START && paidIso <= END).toBe(true);

    expect(allocatePaymentToInvoices).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: 'pay-1',
        tenantId: 't1',
        paymentAmount: 7500,
        useDeposit: false,
        preferredInvoiceId: 'inv-1',
      }),
      mockClient
    );
    expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
    expect(result).toMatchObject({ kind: 'rent', amount: 7500, paymentId: 'pay-1', invoiceId: 'inv-1' });
    expect(createPayment).toHaveBeenCalledTimes(1);
    expect(createPayment.mock.calls[0][0].paymentType).toBe('rent');
  });

  it('records the date the office picked', async () => {
    queueClient(
      [{ assignment_id: 'a1', tenant_id: 't1' }],
      [],
      [{ id: 'inv-1', balance: '4800.00' }]
    );
    createPayment.mockResolvedValue({ id: 'pay-2', amount: 4800, orNumber: 'OR-2' });
    allocatePaymentToInvoices.mockResolvedValue({});

    const result = await markApartmentRentPaid({
      roomId: ROOM,
      startDate: START,
      endDate: END,
      paidDate: '2026-11-01',
    });

    const paidAt = createPayment.mock.calls[0][0].paymentDate as Date;
    expect(paidAt.toISOString().slice(0, 10)).toBe('2026-11-01');
    expect(result.paidDate).toBe('2026-11-01');
  });

  it('refuses a paid date outside the billing period', async () => {
    await expect(
      markApartmentRentPaid({ roomId: ROOM, startDate: START, endDate: END, paidDate: '2026-09-01' })
    ).rejects.toMatchObject({ code: 'invalid_date' });
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('refuses a paid date in the future', async () => {
    await expect(
      markApartmentRentPaid({ roomId: ROOM, startDate: START, endDate: END, paidDate: '2027-11-01' })
    ).rejects.toMatchObject({ code: 'invalid_date' });
  });
});

describe('resolvePaidDate', () => {
  it('keeps a day inside the cycle', () => {
    expect(resolvePaidDate(START, END, '2026-10-20')).toBe('2026-10-20');
  });

  it('falls back to a day inside the cycle when no date is chosen', () => {
    const chosen = resolvePaidDate(START, END, null);
    expect(chosen >= START && chosen <= END).toBe(true);
  });
});

/** Route pool.query by what it is asking for, so the order of calls does not matter. */
function utilityPool(opts: {
  bill?: { amount: string; bill_status: string } | null;
  tenant?: boolean;
  payments?: Array<{ id: string; amount: string; notes: string }>;
}) {
  mockPool.query.mockImplementation(async (sql: string) => {
    if (/FROM payments p/.test(sql)) return { rows: opts.payments ?? [] };
    if (/FROM utility_bills/.test(sql)) return { rows: opts.bill ? [opts.bill] : [] };
    if (/FROM tenant_room_assignments tra/.test(sql)) {
      return { rows: opts.tenant === false ? [] : [{ assignment_id: 'a1', tenant_id: 't1' }] };
    }
    return { rows: [] };
  });
}

describe('markApartmentUtilityPaid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPool.connect.mockResolvedValue(mockClient);
    queueClient();
    createPayment.mockResolvedValue({ id: 'pay-u1', orNumber: 'OR-1' });
  });

  it('records a cash utility payment for the open balance and marks the bill paid', async () => {
    utilityPool({ bill: { amount: '1250.50', bill_status: 'pending' } });
    const result = await markApartmentUtilityPaid({
      roomId: ROOM,
      kind: 'electric',
      startDate: START,
      endDate: END,
    });
    expect(createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 't1',
        amount: 1250.5,
        paymentType: 'utility',
        paymentMethod: 'cash',
        notes: expect.stringContaining('[apartment-records]'),
      }),
      mockClient
    );
    expect(bulkUpsertApartmentUtilities).toHaveBeenCalledWith({
      startDate: START,
      endDate: END,
      billStatus: 'paid',
      updates: [{ roomId: ROOM, electric: 1250.5 }],
    });
    expect(result).toMatchObject({ kind: 'electric', amount: 1250.5, balance: 0, paymentId: 'pay-u1' });
  });

  it('takes a part payment and leaves the bill open with the balance owed', async () => {
    utilityPool({
      bill: { amount: '2590', bill_status: 'pending' },
      payments: [{ id: 'old', amount: '835', notes: 'electricity bill [ledger:x]' }],
    });
    const result = await markApartmentUtilityPaid({
      roomId: ROOM,
      kind: 'electric',
      startDate: START,
      endDate: END,
      amount: 500,
    });
    expect(createPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 500 }), mockClient);
    expect(bulkUpsertApartmentUtilities).not.toHaveBeenCalled();
    expect(result).toMatchObject({ amount: 500, balance: 1255, billAmount: 2590 });
  });

  it('refuses more than is still owed', async () => {
    utilityPool({
      bill: { amount: '2590', bill_status: 'pending' },
      payments: [{ id: 'old', amount: '835', notes: 'electricity bill [ledger:x]' }],
    });
    await expect(
      markApartmentUtilityPaid({ roomId: ROOM, kind: 'electric', startDate: START, endDate: END, amount: 1800 })
    ).rejects.toMatchObject({ code: 'invalid_amount' });
    expect(createPayment).not.toHaveBeenCalled();
  });

  it('only fixes the status when payments already cover the bill', async () => {
    utilityPool({
      bill: { amount: '144', bill_status: 'pending' },
      payments: [{ id: 'old', amount: '144', notes: 'electricity bill [ledger:x]' }],
    });
    const result = await markApartmentUtilityPaid({ roomId: ROOM, kind: 'electric', startDate: START, endDate: END });
    expect(createPayment).not.toHaveBeenCalled();
    expect(bulkUpsertApartmentUtilities).toHaveBeenCalled();
    expect(result).toMatchObject({ alreadyPaid: true, balance: 0 });
  });

  it('does nothing when the water bill is already paid', async () => {
    utilityPool({ bill: { amount: '300', bill_status: 'paid' } });
    const result = await markApartmentUtilityPaid({ roomId: ROOM, kind: 'water', startDate: START, endDate: END });
    expect(bulkUpsertApartmentUtilities).not.toHaveBeenCalled();
    expect(createPayment).not.toHaveBeenCalled();
    expect(result.alreadyPaid).toBe(true);
  });

  it('says so when there is no bill to mark', async () => {
    utilityPool({ bill: null });
    await expect(
      markApartmentUtilityPaid({ roomId: ROOM, kind: 'water', startDate: START, endDate: END })
    ).rejects.toMatchObject({ code: 'no_bill' });
  });
});

describe('markApartmentUtilityUnpaid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPool.connect.mockResolvedValue(mockClient);
  });

  it('voids payments made from this page and reopens the bill', async () => {
    utilityPool({
      bill: { amount: '2590', bill_status: 'paid' },
      payments: [
        { id: 'old', amount: '835', notes: 'electricity bill [ledger:x]' },
        { id: 'mine', amount: '1755', notes: 'Electric bill — Unit 1 [apartment-records]' },
      ],
    });
    const result = await markApartmentUtilityUnpaid({ roomId: ROOM, kind: 'electric', startDate: START, endDate: END });
    expect(deletePayment).toHaveBeenCalledTimes(1);
    expect(deletePayment).toHaveBeenCalledWith('mine');
    expect(result.voided).toBe(1755);
    // The 835 recorded elsewhere stays counted, so only the rest is owed again.
    expect(result.balance).toBe(1755);
  });

  it('keeps the part already received on a bill billed above what was paid', async () => {
    utilityPool({
      bill: { amount: '287', bill_status: 'pending' },
      payments: [
        { id: 'old', amount: '275', notes: 'electricity bill [ledger:x]' },
        { id: 'mine', amount: '12', notes: 'Electric bill — Unit 27 (part payment) [apartment-records]' },
      ],
    });
    const result = await markApartmentUtilityUnpaid({ roomId: ROOM, kind: 'electric', startDate: START, endDate: END });
    expect(deletePayment).toHaveBeenCalledWith('mine');
    expect(result.balance).toBe(12);
  });

  it('will not void a receipt recorded elsewhere', async () => {
    utilityPool({
      bill: { amount: '144', bill_status: 'paid' },
      payments: [{ id: 'old', amount: '144', notes: 'electricity bill [ledger:x]' }],
    });
    await expect(
      markApartmentUtilityUnpaid({ roomId: ROOM, kind: 'electric', startDate: START, endDate: END })
    ).rejects.toMatchObject({ code: 'recorded_payment' });
    expect(deletePayment).not.toHaveBeenCalled();
  });
});
