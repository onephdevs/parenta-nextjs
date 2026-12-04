import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import {
  markApartmentRentPaid,
  markApartmentUtilityPaid,
  MarkPaidError,
} from '@/lib/services/apartment-records-mark-paid';

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * POST /api/reports/apartment-records/mark-paid
 * Body: { roomId, kind: 'rent' | 'electric' | 'water', startDate, endDate, amount?, paidDate? }
 * `amount` records a part payment on an electric or water bill. Rent is always settled in full.
 * `paidDate` is the day the office says it was received. It must fall inside the billing period.
 */
export async function POST(request: NextRequest) {
  try {
    const { session, error } = await requireAdmin();
    if (error) return error;

    const body = await request.json().catch(() => ({}));
    const roomId = typeof body.roomId === 'string' ? body.roomId : '';
    const kind = body.kind;
    const startDate = typeof body.startDate === 'string' ? body.startDate : '';
    const endDate = typeof body.endDate === 'string' ? body.endDate : '';
    const partAmount =
      body.amount == null || body.amount === '' ? null : Number(body.amount);
    const paidDate =
      body.paidDate == null || body.paidDate === ''
        ? null
        : typeof body.paidDate === 'string'
          ? body.paidDate
          : null;

    if (body.paidDate != null && body.paidDate !== '' && (typeof body.paidDate !== 'string' || !DATE_RE.test(body.paidDate))) {
      return NextResponse.json(
        { success: false, error: 'Choose the date it was paid' },
        { status: 400 }
      );
    }

    if (!UUID_RE.test(roomId)) {
      return NextResponse.json({ success: false, error: 'A valid unit is required' }, { status: 400 });
    }
    if (kind !== 'rent' && kind !== 'electric' && kind !== 'water') {
      return NextResponse.json(
        { success: false, error: 'Choose rent, electric, or water' },
        { status: 400 }
      );
    }
    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate) || endDate < startDate) {
      return NextResponse.json(
        { success: false, error: 'A valid billing period is required' },
        { status: 400 }
      );
    }

    if (partAmount != null && (!Number.isFinite(partAmount) || partAmount <= 0 || partAmount > 10_000_000)) {
      return NextResponse.json(
        { success: false, error: 'Enter an amount greater than zero' },
        { status: 400 }
      );
    }
    if (partAmount != null && kind === 'rent') {
      return NextResponse.json(
        { success: false, error: 'Rent is settled in full. Use Payment for a partial amount.' },
        { status: 400 }
      );
    }

    const result =
      kind === 'rent'
        ? await markApartmentRentPaid({
            roomId,
            startDate,
            endDate,
            paidDate,
            actorUserId: session?.user?.id || null,
          })
        : await markApartmentUtilityPaid({
            roomId,
            kind,
            startDate,
            endDate,
            amount: partAmount,
            paidDate,
            actorUserId: session?.user?.id || null,
          });

    const label = kind === 'rent' ? 'Rent' : kind === 'electric' ? 'Electric' : 'Water';
    return NextResponse.json({
      success: true,
      data: result,
      message: result.alreadyPaid
        ? `${label} was already paid`
        : result.balance && result.balance > 0
          ? `${label} part payment recorded`
          : `${label} marked paid`,
    });
  } catch (err) {
    if (err instanceof MarkPaidError) {
      return NextResponse.json(
        { success: false, error: err.message, code: err.code, paymentId: err.paymentId ?? null },
        { status: 409 }
      );
    }
    console.error('POST /api/reports/apartment-records/mark-paid error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to mark as paid',
      },
      { status: 500 }
    );
  }
}
