import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import {
  markApartmentRentUnpaid,
  markApartmentUtilityUnpaid,
  MarkPaidError,
} from '@/lib/services/apartment-records-mark-paid';

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * POST /api/reports/apartment-records/mark-unpaid
 * Body: { roomId, kind: 'rent' | 'electric' | 'water', startDate, endDate }
 * Rent voids the completed rent payments in the cycle. Electric and water flip the bill to unpaid.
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

    const result =
      kind === 'rent'
        ? await markApartmentRentUnpaid({
            roomId,
            startDate,
            endDate,
            actorUserId: session?.user?.id || null,
          })
        : await markApartmentUtilityUnpaid({
            roomId,
            kind,
            startDate,
            endDate,
            actorUserId: session?.user?.id || null,
          });

    const label = kind === 'rent' ? 'Rent' : kind === 'electric' ? 'Electric' : 'Water';
    return NextResponse.json({
      success: true,
      data: result,
      message: `${label} marked unpaid`,
    });
  } catch (err) {
    if (err instanceof MarkPaidError) {
      return NextResponse.json(
        { success: false, error: err.message, code: err.code },
        { status: 409 }
      );
    }
    console.error('POST /api/reports/apartment-records/mark-unpaid error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to mark as unpaid',
      },
      { status: 500 }
    );
  }
}
