import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { listUnitOccupants } from '@/lib/services/apartment-occupant-stay';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * GET /api/reports/apartment-records/occupants?roomId=
 * Every stay in the unit: name, dates, rent, and badge. No money and no files.
 */
export async function GET(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const roomId = request.nextUrl.searchParams.get('roomId') || '';
    if (!UUID_RE.test(roomId)) {
      return NextResponse.json({ success: false, error: 'A valid unit is required' }, { status: 400 });
    }

    const occupants = await listUnitOccupants(roomId);
    return NextResponse.json({ success: true, data: { occupants } });
  } catch (err) {
    console.error('GET /api/reports/apartment-records/occupants error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load occupants' },
      { status: 500 }
    );
  }
}
