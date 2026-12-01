/**
 * Move-out note: the plain sentence that documents what happened to the security deposit when a
 * tenant left. Pure and free of server imports, so the dialog (client) and the service (server)
 * build exactly the same text and the server can tell "the auto note, untouched" from "typed by hand".
 */

export const MOVE_OUT_NOTE_MAX = 500;

const CENT = 0.005;

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function peso(value: number): string {
  return `₱${round2(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface MoveOutNoteInput {
  /** The security deposit held before the settlement. */
  depositBalance: number;
  /** Taken from the deposit to pay unpaid invoices. */
  appliedTotal?: number;
  /** Handed back to the tenant. */
  refundAmount?: number;
  /** Kept by the landlord. */
  forfeitAmount?: number;
}

/**
 * "Security deposit ₱9,600.00: ₱4,800.00 applied to unpaid invoices, ₱4,800.00 refunded, ₱0.00 kept."
 * Anything left on the ledger is added as a last sentence. Returns '' when there is no deposit to
 * document, or an amount is not a number.
 */
export function buildMoveOutDepositNote(input: MoveOutNoteInput): string {
  const deposit = Number(input.depositBalance);
  const applied = Number(input.appliedTotal ?? 0);
  const refund = Number(input.refundAmount ?? 0);
  const forfeit = Number(input.forfeitAmount ?? 0);
  if (![deposit, applied, refund, forfeit].every((n) => Number.isFinite(n) && n >= 0)) return '';
  if (!(deposit > CENT)) return '';

  const left = round2(deposit - applied - refund - forfeit);
  const base =
    `Security deposit ${peso(deposit)}: ${peso(applied)} applied to unpaid invoices, ` +
    `${peso(refund)} refunded, ${peso(forfeit)} kept.`;
  return left > CENT ? `${base} ${peso(left)} stays on the ledger.` : base;
}

/**
 * Cleans a note typed by the office: text only, no control characters, tidy line breaks, trimmed,
 * and cut to the maximum. Returns null when nothing is left.
 */
export function sanitizeMoveOutNote(value: unknown, max = MOVE_OUT_NOTE_MAX): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max)
    .trim();
  return cleaned || null;
}

/** One line for a list: line breaks become spaces and long text ends in an ellipsis. */
export function truncateNote(value: string, max = 160): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}
