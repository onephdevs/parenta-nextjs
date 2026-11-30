import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { moveOutUnit, UnitLeaseError } from '@/lib/services/unit-lease-service';

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * POST /api/reports/apartment-records/move-out
 * Body: { roomId, endDate? }
 * Ends the tenancy (the lease stays as history) and marks the unit vacant.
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

    const result = await moveOutUnit({
      roomId,
      endDate,
      actorUserId: session?.user?.id || null,
    });

    return NextResponse.json({ success: true, data: result, message: 'Moved out. The unit is vacant.' });
  } catch (err) {
    if (err instanceof UnitLeaseError) {
      return NextResponse.json({ success: false, error: err.message, code: err.code }, { status: 409 });
    }
    console.error('POST /api/reports/apartment-records/move-out error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to move out' },
      { status: 500 }
    );
  }
}
