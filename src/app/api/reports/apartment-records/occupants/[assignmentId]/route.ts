import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { getOccupantStay } from '@/lib/services/apartment-occupant-stay';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * GET /api/reports/apartment-records/occupants/[assignmentId]?format=json|pdf|xlsx
 * One stay. json is the drawer. pdf is Export. xlsx is Extract. Same object, no second query.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ assignmentId: string }> }
) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const { assignmentId } = await params;
    if (!UUID_RE.test(assignmentId)) {
      return NextResponse.json({ success: false, error: 'A valid stay is required' }, { status: 400 });
    }
    const format = request.nextUrl.searchParams.get('format') || 'json';
    if (format !== 'json' && format !== 'pdf' && format !== 'xlsx') {
      return NextResponse.json(
        { success: false, error: 'Format must be json, pdf, or xlsx' },
        { status: 400 }
      );
    }

    const stay = await getOccupantStay(assignmentId);
    if (!stay) {
      return NextResponse.json({ success: false, error: 'Stay not found' }, { status: 404 });
    }

    if (format === 'json') {
      return NextResponse.json({ success: true, data: { stay } });
    }

    const exporters = await import('@/lib/apartment-occupant-stay-export');
    const filename = exporters.stayDownloadName(stay, format);
    const disposition = `attachment; filename="${filename}"`;
    if (format === 'pdf') {
      const buffer = await exporters.generateOccupantStayPdf(stay);
      return new NextResponse(new Uint8Array(buffer), {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': disposition,
          'Cache-Control': 'no-store',
        },
      });
    }

    const buffer = await exporters.generateOccupantStayExcel(stay);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': disposition,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('GET /api/reports/apartment-records/occupants/[assignmentId] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load this stay' },
      { status: 500 }
    );
  }
}
