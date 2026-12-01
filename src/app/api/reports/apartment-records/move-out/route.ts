import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { loadBillingCycleMode } from '@/lib/billing-cycle-settings';
import { moveOutUnit, UnitLeaseError } from '@/lib/services/unit-lease-service';
import { MOVE_OUT_NOTE_MAX, sanitizeMoveOutNote } from '@/lib/move-out-note';
import {
  getMoveOutSettlementPreview,
  type MoveOutSettlementInput,
} from '@/lib/services/move-out-settlement-service';

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function manilaToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Reads the optional `settlement` object. Returns an error message when it is not valid. */
function parseSettlement(value: unknown): { settlement?: MoveOutSettlementInput; error?: string } {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return { error: 'Settlement is not valid.' };
  const raw = value as Record<string, unknown>;
  const settlement: MoveOutSettlementInput = {};

  if (raw.applyToUnpaid !== undefined) {
    if (typeof raw.applyToUnpaid !== 'boolean') return { error: 'Apply to unpaid invoices must be true or false.' };
    settlement.applyToUnpaid = raw.applyToUnpaid;
  }
  for (const key of ['refundAmount', 'forfeitAmount'] as const) {
    const amount = raw[key];
    if (amount === undefined || amount === null) continue;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
      return { error: 'Settlement amounts must be numbers of zero or more.' };
    }
    settlement[key] = amount;
  }
  if (raw.note !== undefined && raw.note !== null) {
    if (typeof raw.note !== 'string') return { error: 'The settlement note must be text.' };
    settlement.note = raw.note.trim().slice(0, 500);
  }
  return { settlement };
}

/**
 * GET /api/reports/apartment-records/move-out?roomId=&endDate=
 * What the tenant holds and owes, so the office can settle the deposit before moving them out.
 */
export async function GET(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;
    await loadBillingCycleMode();

    const roomId = request.nextUrl.searchParams.get('roomId') || '';
    if (!UUID_RE.test(roomId)) {
      return NextResponse.json({ success: false, error: 'A valid unit is required' }, { status: 400 });
    }
    const rawDate = (request.nextUrl.searchParams.get('endDate') || '').trim();
    const endDate = rawDate ? rawDate.slice(0, 10) : manilaToday();
    if (!ISO_DATE.test(endDate)) {
      return NextResponse.json({ success: false, error: 'Move-out date must be a valid date' }, { status: 400 });
    }

    const preview = await getMoveOutSettlementPreview(roomId, endDate);
    if (!preview) {
      return NextResponse.json(
        { success: false, error: 'This unit has no active tenant to move out.', code: 'no_active_lease' },
        { status: 409 }
      );
    }
    return NextResponse.json({ success: true, data: preview });
  } catch (err) {
    console.error('GET /api/reports/apartment-records/move-out error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load the move-out summary' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/reports/apartment-records/move-out
 * Body: { roomId, endDate?, note?, settlement?: { applyToUnpaid?, refundAmount?, forfeitAmount?, note? } }
 * Ends the tenancy (the lease stays as history) and marks the unit vacant (or reserved when someone
 * is holding it). With a settlement, the tenant's deposit is applied, refunded and/or kept in the
 * same transaction. `note` (up to 500 characters) documents how the deposit was applied; it is
 * added to the lease notes, the unit history and the deposit ledger rows. `endDate` cannot be in
 * the future or before the lease started.
 */
export async function POST(request: NextRequest) {
  try {
    const { session, error } = await requireAdmin();
    if (error) return error;

    const body = await request.json().catch(() => ({}));
    const roomId = typeof body.roomId === 'string' ? body.roomId : '';
    if (!UUID_RE.test(roomId)) {
      return NextResponse.json({ success: false, error: 'A valid unit is required' }, { status: 400 });
    }
    const endDate = typeof body.endDate === 'string' && body.endDate.trim() ? body.endDate.trim() : null;
    const parsed = parseSettlement(body.settlement);
    if (parsed.error) {
      return NextResponse.json({ success: false, error: parsed.error, code: 'invalid_settlement' }, { status: 400 });
    }

    if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
      return NextResponse.json({ success: false, error: 'The note must be text.', code: 'invalid_note' }, { status: 400 });
    }
    if (typeof body.note === 'string' && body.note.trim().length > MOVE_OUT_NOTE_MAX) {
      return NextResponse.json(
        { success: false, error: `The note can be up to ${MOVE_OUT_NOTE_MAX} characters.`, code: 'invalid_note' },
        { status: 400 }
      );
    }
    const note = sanitizeMoveOutNote(body.note);

    const result = await moveOutUnit({
      roomId,
      endDate,
      actorUserId: session?.user?.id || null,
      settlement: parsed.settlement ?? null,
      note,
    });

    return NextResponse.json({
      success: true,
      data: result,
      message:
        result.roomStatus === 'reserved'
          ? 'Moved out. The unit is reserved for the next tenant.'
          : 'Moved out. The unit is vacant.',
    });
  } catch (err) {
    if (err instanceof UnitLeaseError) {
      const badRequest = [
        'invalid_settlement',
        'invalid_date',
        'future_move_out',
        'before_lease_start',
      ].includes(err.code);
      const status = badRequest ? 400 : 409;
      return NextResponse.json({ success: false, error: err.message, code: err.code }, { status });
    }
    console.error('POST /api/reports/apartment-records/move-out error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to move out' },
      { status: 500 }
    );
  }
}
