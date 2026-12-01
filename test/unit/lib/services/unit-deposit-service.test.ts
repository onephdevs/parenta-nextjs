import type { PoolClient } from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { createMockClient, sqlOf } from '../../_support/mock-pg';
import {
  MoveInAmountError,
  moveInTag,
  normalizeMoveInAmount,
  normalizeMoveInAmounts,
  recordMoveInPayments,
  totalMoveInAmount,
} from '@/lib/services/unit-deposit-service';

const TENANT = '22222222-2222-4222-8222-222222222222';
const LEASE = '33333333-3333-4333-8333-333333333333';
const ROOM = '11111111-1111-4111-8111-111111111111';

describe('normalizeMoveInAmount', () => {
  it('treats empty values as zero', () => {
    expect(normalizeMoveInAmount(undefined, 'Security deposit')).toBe(0);
    expect(normalizeMoveInAmount(null, 'Security deposit')).toBe(0);
    expect(normalizeMoveInAmount('  ', 'Security deposit')).toBe(0);
    expect(normalizeMoveInAmount('', 'Security deposit')).toBe(0);
  });

  it('accepts numbers and numeric text, rounded to centavos', () => {
    expect(normalizeMoveInAmount(4800, 'x')).toBe(4800);
    expect(normalizeMoveInAmount('4800.555', 'x')).toBe(4800.56);
    expect(normalizeMoveInAmount(0, 'x')).toBe(0);
    expect(normalizeMoveInAmount(10_000_000, 'x')).toBe(10_000_000);
  });

  it('refuses negative, huge, non-finite and non-numeric values', () => {
    expect(() => normalizeMoveInAmount(-1, 'Advance rent')).toThrow(/Advance rent cannot be negative/);
    expect(() => normalizeMoveInAmount(10_000_000.01, 'Advance rent')).toThrow(/cannot be more than/);
    expect(() => normalizeMoveInAmount(Number.NaN, 'Advance rent')).toThrow(MoveInAmountError);
    expect(() => normalizeMoveInAmount(Infinity, 'Advance rent')).toThrow(MoveInAmountError);
    expect(() => normalizeMoveInAmount('abc', 'Advance rent')).toThrow(/must be a number/);
    expect(() => normalizeMoveInAmount({}, 'Advance rent')).toThrow(/must be a number/);
    expect(() => normalizeMoveInAmount(true, 'Advance rent')).toThrow(/must be a number/);
  });
});

describe('normalizeMoveInAmounts / totalMoveInAmount', () => {
  it('normalizes all three amounts and totals them', () => {
    const amounts = normalizeMoveInAmounts({ deposit: '9600', advance: 4800, utilityDeposit: undefined });
    expect(amounts).toEqual({ deposit: 9600, advance: 4800, utilityDeposit: 0 });
    expect(totalMoveInAmount(amounts)).toBe(14400);
  });

  it('names the field that is wrong', () => {
    expect(() => normalizeMoveInAmounts({ utilityDeposit: -5 })).toThrow(/Utility deposit/);
  });
});

describe('recordMoveInPayments', () => {
  let client: ReturnType<typeof createMockClient>;
  let existingNotes: string[];

  beforeEach(() => {
    client = createMockClient();
    existingNotes = [];
    client.query.mockImplementation(async (sql: string, params?: unknown) => {
      client.calls.push({ sql: String(sql), params });
      const text = String(sql);
      if (/FROM payments/.test(text) && /move-in/.test(text)) {
        return { rows: existingNotes.map((notes) => ({ notes })), rowCount: existingNotes.length };
      }
      if (/INSERT INTO payments/.test(text)) {
        return { rows: [{ id: `pay-${client.calls.length}` }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
  });

  const run = (extra: Record<string, unknown> = {}) =>
    recordMoveInPayments(client as unknown as PoolClient, {
      tenantId: TENANT,
      assignmentId: LEASE,
      roomId: ROOM,
      buildingId: 'b1',
      moveInDate: '2026-12-01',
      deposit: 9600,
      advance: 4800,
      utilityDeposit: 1000,
      actorUserId: 'admin-1',
      ...extra,
    });

  const callsMatching = (pattern: RegExp) => client.calls.filter((call) => pattern.test(sqlOf(call)));

  it('writes nothing when no amount was entered', async () => {
    const result = await run({ deposit: '', advance: 0, utilityDeposit: null });
    expect(result).toEqual({
      recorded: { deposit: 0, advance: 0, utilityDeposit: 0 },
      paymentIds: [],
      depositLedgerEntries: 0,
    });
    expect(client.calls).toHaveLength(0);
  });

  it('writes a payment per amount, ledger rows for the deposits, and the lease totals', async () => {
    const result = await run();

    expect(result.recorded).toEqual({ deposit: 9600, advance: 4800, utilityDeposit: 1000 });
    expect(result.paymentIds).toHaveLength(3);
    expect(result.depositLedgerEntries).toBe(2);

    expect(callsMatching(/pg_advisory_xact_lock/)).toHaveLength(1);

    const payments = callsMatching(/INSERT INTO payments/);
    expect(payments.map((call) => (call.params as unknown[])[4])).toEqual(['deposit', 'advance', 'deposit']);
    expect(payments.map((call) => (call.params as unknown[])[3])).toEqual([9600, 4800, 1000]);
    // paid on the move-in date by default, due on the move-in date
    expect((payments[0].params as unknown[]).slice(5, 7)).toEqual(['2026-12-01', '2026-12-01']);
    expect(String((payments[1].params as unknown[])[7])).toContain(moveInTag('advance'));
    expect(sqlOf(payments[0])).toMatch(/'cash'/);
    expect(sqlOf(payments[0])).toMatch(/'paid'/);

    const ledger = callsMatching(/INSERT INTO deposit_ledger/);
    expect(ledger).toHaveLength(2);
    expect(sqlOf(ledger[0])).toMatch(/'deposit'/);
    expect((ledger[0].params as unknown[]).slice(0, 2)).toEqual([TENANT, 9600]);
    expect((ledger[1].params as unknown[])[1]).toBe(1000);
    expect((ledger[0].params as unknown[])[5]).toBe('admin-1');

    const lease = callsMatching(/UPDATE tenant_room_assignments/);
    expect(lease).toHaveLength(1);
    expect(lease[0].params).toEqual([9600, 4800, 1000, LEASE]);
  });

  it('dates the money from "paid on" when given', async () => {
    await run({ paidOn: '2026-11-28' });
    const first = callsMatching(/INSERT INTO payments/)[0];
    expect((first.params as unknown[])[5]).toBe('2026-11-28');
    expect((first.params as unknown[])[6]).toBe('2026-12-01');
    expect((callsMatching(/INSERT INTO deposit_ledger/)[0].params as unknown[])[4]).toBe('2026-11-28');
  });

  it('records only what was entered', async () => {
    const result = await run({ deposit: 0, utilityDeposit: 0 });
    expect(result.recorded).toEqual({ deposit: 0, advance: 4800, utilityDeposit: 0 });
    expect(callsMatching(/INSERT INTO payments/)).toHaveLength(1);
    expect(callsMatching(/INSERT INTO deposit_ledger/)).toHaveLength(0);
    expect(callsMatching(/UPDATE tenant_room_assignments/)[0].params).toEqual([0, 4800, 0, LEASE]);
  });

  it('is a no-op for money already recorded on the lease (safe to run twice)', async () => {
    existingNotes = [
      `Security deposit - move-in ${moveInTag('security')}`,
      `1-month advance - move-in ${moveInTag('advance')}`,
      `Utility deposit - move-in ${moveInTag('utility')}`,
    ];
    const result = await run();
    expect(result.paymentIds).toEqual([]);
    expect(result.recorded).toEqual({ deposit: 0, advance: 0, utilityDeposit: 0 });
    expect(callsMatching(/INSERT INTO payments/)).toHaveLength(0);
    expect(callsMatching(/INSERT INTO deposit_ledger/)).toHaveLength(0);
    expect(callsMatching(/UPDATE tenant_room_assignments/)).toHaveLength(0);
  });

  it('skips only the kinds already on file', async () => {
    existingNotes = [`Security deposit - move-in ${moveInTag('security')}`];
    const result = await run();
    expect(result.recorded).toEqual({ deposit: 0, advance: 4800, utilityDeposit: 1000 });
    expect(callsMatching(/INSERT INTO payments/)).toHaveLength(2);
  });

  it('rejects bad amounts and dates before writing anything', async () => {
    await expect(run({ advance: -1 })).rejects.toThrow(MoveInAmountError);
    await expect(run({ moveInDate: '01/12/2026' })).rejects.toThrow(/Move-in date/);
    await expect(run({ paidOn: 'yesterday' })).rejects.toThrow(/Paid-on date/);
    expect(callsMatching(/INSERT INTO/)).toHaveLength(0);
  });
});
