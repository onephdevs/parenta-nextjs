import { describe, expect, it } from 'vitest';
import {
  MOVE_OUT_NOTE_MAX,
  buildMoveOutDepositNote,
  sanitizeMoveOutNote,
  truncateNote,
} from '@/lib/move-out-note';

describe('buildMoveOutDepositNote', () => {
  it('documents how one deposit was applied, refunded and kept', () => {
    expect(
      buildMoveOutDepositNote({ depositBalance: 9600, appliedTotal: 4800, refundAmount: 4800, forfeitAmount: 0 })
    ).toBe('Security deposit ₱9,600.00: ₱4,800.00 applied to unpaid invoices, ₱4,800.00 refunded, ₱0.00 kept.');
  });

  it('shows money kept and what stays on the ledger', () => {
    expect(
      buildMoveOutDepositNote({ depositBalance: 5000, appliedTotal: 0, refundAmount: 1000, forfeitAmount: 500 })
    ).toBe(
      'Security deposit ₱5,000.00: ₱0.00 applied to unpaid invoices, ₱1,000.00 refunded, ₱500.00 kept. ₱3,500.00 stays on the ledger.'
    );
  });

  it('treats missing amounts as zero and works in whole cents', () => {
    expect(buildMoveOutDepositNote({ depositBalance: 100.1 + 0.2, refundAmount: 100.3 })).toBe(
      'Security deposit ₱100.30: ₱0.00 applied to unpaid invoices, ₱100.30 refunded, ₱0.00 kept.'
    );
  });

  it('writes nothing when there is no deposit or an amount is not valid', () => {
    expect(buildMoveOutDepositNote({ depositBalance: 0 })).toBe('');
    expect(buildMoveOutDepositNote({ depositBalance: -50, refundAmount: 10 })).toBe('');
    expect(buildMoveOutDepositNote({ depositBalance: 1000, refundAmount: Number.NaN })).toBe('');
    expect(buildMoveOutDepositNote({ depositBalance: 1000, forfeitAmount: -1 })).toBe('');
  });
});

describe('sanitizeMoveOutNote', () => {
  it('trims, keeps line breaks tidy and drops control characters', () => {
    expect(sanitizeMoveOutNote('  Keys returned \r\n\r\n\r\n\r\nDoor fixed\u0007  ')).toBe('Keys returned\n\nDoor fixed');
  });

  it('cuts to the maximum length', () => {
    const out = sanitizeMoveOutNote('a'.repeat(MOVE_OUT_NOTE_MAX + 100));
    expect(out).toHaveLength(MOVE_OUT_NOTE_MAX);
  });

  it('returns null for empty or non-text input', () => {
    expect(sanitizeMoveOutNote('   \n ')).toBeNull();
    expect(sanitizeMoveOutNote(undefined)).toBeNull();
    expect(sanitizeMoveOutNote(42)).toBeNull();
    expect(sanitizeMoveOutNote({ note: 'x' })).toBeNull();
  });

  it('keeps markup as plain text (it is rendered as text, never as HTML)', () => {
    expect(sanitizeMoveOutNote('<b>hi</b>')).toBe('<b>hi</b>');
  });
});

describe('truncateNote', () => {
  it('flattens line breaks and ends long text with an ellipsis', () => {
    expect(truncateNote('one\ntwo   three')).toBe('one two three');
    const out = truncateNote('x'.repeat(300), 50);
    expect(out).toHaveLength(50);
    expect(out.endsWith('…')).toBe(true);
  });
});
