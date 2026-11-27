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

vi.mock('@/lib/api/pipeline', () => ({
  ensureUtilityBillPipelineCard: vi.fn().mockResolvedValue({ card: { id: 'c1' }, created: true }),
}));

const { apartmentUtilityWrites, bulkUpsertApartmentUtilities } = await import(
  '@/lib/services/apartment-records-service'
);

describe('apartmentUtilityWrites', () => {
  it('treats 0 as a clear and keeps positive amounts as upserts', () => {
    const writes = apartmentUtilityWrites(
      [
        { roomId: '11111111-1111-4111-8111-111111111111', electric: 0, water: 350 },
        { roomId: '22222222-2222-4222-8222-222222222222', electric: 120.5, water: null },
      ],
      'pending'
    );

    expect(writes).toEqual([
      {
        roomId: '11111111-1111-4111-8111-111111111111',
        kind: 'electricity',
        action: 'clear',
        amount: 0,
        status: 'pending',
      },
      {
        roomId: '11111111-1111-4111-8111-111111111111',
        kind: 'water',
        action: 'upsert',
        amount: 350,
        status: 'pending',
      },
      {
        roomId: '22222222-2222-4222-8222-222222222222',
        kind: 'electricity',
        action: 'upsert',
        amount: 120.5,
        status: 'pending',
      },
    ]);
  });

  it('skips empty, null, and negative amounts', () => {
    const writes = apartmentUtilityWrites(
      [{ roomId: '11111111-1111-4111-8111-111111111111', electric: null, water: -1 }],
      'paid'
    );
    expect(writes).toEqual([]);
  });
});

describe('bulkUpsertApartmentUtilities', () => {
  const room1 = '11111111-1111-4111-8111-111111111111';
  const room2 = '22222222-2222-4222-8222-222222222222';
  const bldg1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  beforeEach(() => {
    vi.clearAllMocks();
    mockClient.query.mockImplementation(async (sql: string) => {
      const s = String(sql);
      if (/FROM rooms r/i.test(s)) {
        return {
          rows: [
            {
              id: room1,
              building_id: bldg1,
              room_number: '1',
              room_status: 'occupied',
              building_name: 'APARTMENT-1 BALIBAGO',
              has_active_tenant: true,
            },
            {
              id: room2,
              building_id: bldg1,
              room_number: '2',
              room_status: 'vacant',
              building_name: 'APARTMENT-1 BALIBAGO',
              has_active_tenant: false,
            },
          ],
          rowCount: 2,
        };
      }
      if (/SELECT DISTINCT ON/i.test(s)) {
        return {
          rows: [
            { id: 'ub-existing-1', room_id: room1, utility_type: 'electricity' },
            { id: 'ub-clear-2', room_id: room2, utility_type: 'water' },
          ],
          rowCount: 2,
        };
      }
      if (/DELETE FROM utility_bills WHERE id = ANY/i.test(s)) {
        return { rows: [], rowCount: 1 };
      }
      if (/UPDATE utility_bills AS ub/i.test(s)) {
        return {
          rows: [
            {
              id: 'ub-existing-1',
              building_id: bldg1,
              room_id: room1,
              utility_type: 'electricity',
              amount: 1500,
              bill_status: 'paid',
              provider_name: 'Electric utility',
              notes: '[apartment-records-bulk]',
            },
          ],
          rowCount: 1,
        };
      }
      if (/INSERT INTO txn_sequences/i.test(s)) {
        return { rows: [{ last_value: 2 }], rowCount: 1 };
      }
      if (/INSERT INTO utility_bills/i.test(s)) {
        return {
          rows: [
            {
              id: 'ub-new-1',
              building_id: bldg1,
              room_id: room1,
              utility_type: 'water',
              amount: 250,
              bill_status: 'paid',
              provider_name: 'Water utility',
              notes: '[apartment-records-bulk]',
            },
            {
              id: 'ub-new-2',
              building_id: bldg1,
              room_id: room2,
              utility_type: 'electricity',
              amount: 400,
              bill_status: 'paid',
              provider_name: 'Electric utility',
              notes: '[apartment-records-bulk]',
            },
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 0 };
    });
  });

  it('executes clears, updates, and inserts in one batched transaction', async () => {
    const result = await bulkUpsertApartmentUtilities({
      startDate: '2026-07-16',
      endDate: '2026-08-15',
      billStatus: 'paid',
      updates: [
        { roomId: room1, electric: 1500, water: 250 },
        { roomId: room2, electric: 400, water: 0 },
      ],
    });

    expect(result).toEqual({ created: 2, updated: 1, cleared: 1 });
    expect(mockPool.connect).toHaveBeenCalledTimes(1);
    expect(mockClient.release).toHaveBeenCalledTimes(1);

    const sqlCalls = mockClient.query.mock.calls.map((c) => String(c[0]));
    expect(sqlCalls.filter((s) => /UPDATE utility_bills AS ub/i.test(s))).toHaveLength(1);
    expect(sqlCalls.filter((s) => /INSERT INTO utility_bills/i.test(s))).toHaveLength(1);
    expect(sqlCalls.filter((s) => /DELETE FROM utility_bills WHERE id = ANY/i.test(s))).toHaveLength(1);
  });
});
