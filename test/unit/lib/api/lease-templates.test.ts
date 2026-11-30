import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();

vi.mock('@/lib/db', () => ({
  default: { query: mockQuery, connect: vi.fn() },
  pool: { query: mockQuery, connect: vi.fn() },
}));

const { leaseTemplatesTableExists, resetLeaseTemplatesTableCache } = await import(
  '@/lib/api/lease-templates'
);

describe('leaseTemplatesTableExists', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    resetLeaseTemplatesTableCache();
  });

  it('returns true when the table is present', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 });

    await expect(leaseTemplatesTableExists()).resolves.toBe(true);
  });

  it('does not ask the database again once the table was found', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 });

    await leaseTemplatesTableExists();
    await expect(leaseTemplatesTableExists()).resolves.toBe(true);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('keeps checking while the table is missing', async () => {
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

    await expect(leaseTemplatesTableExists()).resolves.toBe(false);
    await expect(leaseTemplatesTableExists()).resolves.toBe(false);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('throws when the existence check fails instead of returning false', async () => {
    mockQuery.mockRejectedValueOnce(new Error('permission denied'));

    await expect(leaseTemplatesTableExists()).rejects.toThrow('permission denied');
  });
});
