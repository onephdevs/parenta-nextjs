import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({
  default: { query: vi.fn(), connect: vi.fn() },
  pool: { query: vi.fn(), connect: vi.fn() },
}));

const { apartmentUtilityWrites } = await import('@/lib/services/apartment-records-service');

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
