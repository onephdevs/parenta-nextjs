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
vi.mock('@/lib/api/payments', () => ({ createPayment }));

const allocatePaymentToInvoices = vi.fn();
vi.mock('@/lib/services/payment-allocator', () => ({ allocatePaymentToInvoices }));

vi.mock('@/lib/services/activity-logger', () => ({ logActivitySafe: vi.fn() }));
vi.mock('@/lib/db/tenant-money-lock', () => ({ lockTenantMoney: vi.fn() }));

const bulkUpsertApartmentUtilities = vi.fn();
vi.mock('@/lib/services/apartment-records-service', () => ({ bulkUpsertApartmentUtilities }));

const { markApartmentRentPaid, markApartmentUtilityPaid, MarkPaidError } = await import(
  '@/lib/services/apartment-records-mark-paid'
);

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
  });
});

describe('markApartmentUtilityPaid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('flips an existing electric bill to paid with its current amount', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [{ amount: '1250.50', bill_status: 'pending' }] });
    const result = await markApartmentUtilityPaid({
      roomId: ROOM,
      kind: 'electric',
      startDate: START,
      endDate: END,
    });
    expect(bulkUpsertApartmentUtilities).toHaveBeenCalledWith({
      startDate: START,
      endDate: END,
      billStatus: 'paid',
      updates: [{ roomId: ROOM, electric: 1250.5 }],
    });
    expect(result).toMatchObject({ kind: 'electric', amount: 1250.5 });
  });

  it('does nothing when the water bill is already paid', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [{ amount: '300', bill_status: 'paid' }] });
    const result = await markApartmentUtilityPaid({
      roomId: ROOM,
      kind: 'water',
      startDate: START,
      endDate: END,
    });
    expect(bulkUpsertApartmentUtilities).not.toHaveBeenCalled();
    expect(result.alreadyPaid).toBe(true);
  });

  it('says so when there is no bill to mark', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    await expect(
      markApartmentUtilityPaid({ roomId: ROOM, kind: 'water', startDate: START, endDate: END })
    ).rejects.toMatchObject({ code: 'no_bill' });
  });
});
