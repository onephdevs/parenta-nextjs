import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import {
  ApartmentNoteError,
  readApartmentPeriodNote,
  saveApartmentPeriodNote,
} from '@/lib/services/apartment-period-notes';
import { describeRoom, logApartmentActivity } from '@/lib/services/apartment-records-history';

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * POST /api/reports/apartment-records/note
 * Body: { roomId, startDate, endDate, body }
 * An empty body clears the note for that unit and cycle.
 */
export async function POST(request: NextRequest) {
  try {
    const { session, error } = await requireAdmin();
    if (error) return error;

    const body = await request.json().catch(() => ({}));
    const roomId = typeof body.roomId === 'string' ? body.roomId : '';
    const startDate = typeof body.startDate === 'string' ? body.startDate : '';
    const endDate = typeof body.endDate === 'string' ? body.endDate : '';
    const note = typeof body.body === 'string' ? body.body : '';

    if (!UUID_RE.test(roomId)) {
      return NextResponse.json({ success: false, error: 'A valid unit is required' }, { status: 400 });
    }
    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate) || endDate < startDate) {
      return NextResponse.json(
        { success: false, error: 'A valid billing period is required' },
        { status: 400 }
      );
    }

    const previous = await readApartmentPeriodNote(roomId, startDate, endDate);
    const saved = await saveApartmentPeriodNote({
      roomId,
      startDate,
      endDate,
      body: note,
      actorUserId: session?.user?.id || null,
    });

    if ((previous || null) !== (saved || null)) {
      const room = await describeRoom(roomId);
      const clip = (text: string | null) =>
        text ? (text.length > 140 ? `${text.slice(0, 137)}…` : text) : '(empty)';
      logApartmentActivity({
        actorUserId: session?.user?.id || null,
        actionType: saved ? 'apartment.note_saved' : 'apartment.note_cleared',
        category: 'buildings',
        entityType: 'room',
        entityId: roomId,
        label: room?.label || 'a unit',
        startDate,
        endDate,
        roomId,
        buildingId: room?.buildingId,
        summary: saved ? `Note: ${clip(saved)}` : `Removed note: ${clip(previous)}`,
        beforeData: { note: previous },
        afterData: { note: saved },
        extra: { unitLabel: room?.label },
      });
    }

    return NextResponse.json({
      success: true,
      data: { note: saved },
      message: saved ? 'Note saved' : 'Note cleared',
    });
  } catch (err) {
    if (err instanceof ApartmentNoteError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 400 });
    }
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
    if (code === '23503') {
      return NextResponse.json({ success: false, error: 'That unit was not found' }, { status: 400 });
    }
    console.error('POST /api/reports/apartment-records/note error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to save the note' },
      { status: 500 }
    );
  }
}
