import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { listApartmentHistory } from '@/lib/services/apartment-records-history';

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * GET /api/reports/apartment-records/history?startDate=&endDate=&buildingId=&roomId=&limit=
 * Who changed what on Apartment records for one billing cycle, newest first. Admin only.
 */
export async function GET(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const { searchParams } = new URL(request.url);
    const startDate = searchParams.get('startDate') || '';
    const endDate = searchParams.get('endDate') || '';
    const buildingRaw = searchParams.get('buildingId') || '';
    const roomRaw = searchParams.get('roomId') || '';
    const limit = Number(searchParams.get('limit') || 30);

    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
      return NextResponse.json(
        { success: false, error: 'A valid billing period is required' },
        { status: 400 }
      );
    }

    const items = await listApartmentHistory({
      startDate,
      endDate,
      buildingId: UUID_RE.test(buildingRaw) ? buildingRaw : null,
      roomId: UUID_RE.test(roomRaw) ? roomRaw : null,
      limit: Number.isFinite(limit) ? limit : 30,
    });

    return NextResponse.json({ success: true, data: { items } });
  } catch (err) {
    console.error('GET /api/reports/apartment-records/history error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load history' },
      { status: 500 }
    );
  }
}
