import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { getApartmentRecords } from '@/lib/services/apartment-records-service';
import {
  buildApartmentRecordsCsv,
  buildStatusReportCsv,
  exportFileName,
  isExportFormat,
} from '@/lib/apartment-records-export';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function bad(message: string) {
  return NextResponse.json({ success: false, error: message }, { status: 400 });
}

/**
 * GET /api/reports/apartment-records/export?month=YYYY-MM&format=csv|pdf|status-csv|status-pdf&buildingId=
 * Read-only. `month` is the billing period key the page uses. Leave `buildingId` out for all apartments.
 */
export async function GET(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const params = request.nextUrl.searchParams;
    const format = params.get('format') || 'csv';
    if (!isExportFormat(format)) {
      return bad('Format must be csv, pdf, status-csv or status-pdf');
    }
    const month = params.get('month') || undefined;
    if (month && !MONTH_RE.test(month)) return bad('Month must look like 2026-12');
    const buildingRaw = params.get('buildingId') || '';
    if (buildingRaw && !UUID_RE.test(buildingRaw)) return bad('Building is not valid');

    const data = await getApartmentRecords({ month, buildingId: buildingRaw || null });
    const buildingShort = data.buildingId
      ? data.buildings.find((b) => b.id === data.buildingId)?.shortName ?? null
      : null;
    const filename = exportFileName(format, data.monthKey, buildingShort);
    const disposition = `attachment; filename="${filename}"`;

    if (format === 'csv' || format === 'status-csv') {
      const body = format === 'csv' ? buildApartmentRecordsCsv(data) : buildStatusReportCsv(data);
      return new NextResponse(body, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': disposition,
          'Cache-Control': 'no-store',
        },
      });
    }

    // Loaded here so the PDF library is only pulled in for PDF downloads.
    const pdfModule = await import('@/lib/services/apartment-records-pdf');
    const buffer =
      format === 'pdf'
        ? await pdfModule.generateApartmentRecordsPdf(data)
        : await pdfModule.generateApartmentStatusReportPdf(data);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': disposition,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('GET /api/reports/apartment-records/export error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to export apartment records' },
      { status: 500 }
    );
  }
}
