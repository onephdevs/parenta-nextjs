import pool from '@/lib/db';
import { invalidateDashboardCache } from '@/lib/cache/memory-cache';
import { planApartmentNoteWrite } from '@/lib/constants/apartment-period-notes';

export class ApartmentNoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApartmentNoteError';
  }
}

export async function listApartmentPeriodNotes(
  startDate: string,
  endDate: string,
  buildingId: string | null
): Promise<Map<string, string>> {
  const result = await pool.query(
    `
    SELECT n.room_id, n.body
    FROM apartment_period_notes n
    JOIN rooms r ON r.id = n.room_id
    WHERE n.period_start = $1::date
      AND n.period_end = $2::date
      AND ($3::uuid IS NULL OR r.building_id = $3::uuid)
    `,
    [startDate, endDate, buildingId]
  );
  const notes = new Map<string, string>();
  for (const row of result.rows) {
    const body = String(row.body || '').trim();
    if (body) notes.set(String(row.room_id), body);
  }
  return notes;
}

/** The saved note for one unit in one cycle, or null when there is none. */
export async function readApartmentPeriodNote(
  roomId: string,
  startDate: string,
  endDate: string
): Promise<string | null> {
  const result = await pool.query(
    `SELECT body FROM apartment_period_notes
     WHERE room_id = $1::uuid AND period_start = $2::date AND period_end = $3::date`,
    [roomId, startDate, endDate]
  );
  const body = String(result.rows[0]?.body || '').trim();
  return body || null;
}

/** Save or clear the note for one unit in one billing cycle. Returns the saved text, or null when cleared. */
export async function saveApartmentPeriodNote(input: {
  roomId: string;
  startDate: string;
  endDate: string;
  body: string;
  actorUserId: string | null;
}): Promise<string | null> {
  const plan = planApartmentNoteWrite(input.body);

  if (plan.action === 'delete') {
    await pool.query(
      `
      DELETE FROM apartment_period_notes
      WHERE room_id = $1::uuid
        AND period_start = $2::date
        AND period_end = $3::date
      `,
      [input.roomId, input.startDate, input.endDate]
    );
    invalidateDashboardCache();
    return null;
  }

  await pool.query(
    `
    INSERT INTO apartment_period_notes (
      room_id, period_start, period_end, body, created_by_user_id
    )
    VALUES ($1::uuid, $2::date, $3::date, $4, $5::uuid)
    ON CONFLICT (room_id, period_start, period_end)
    DO UPDATE SET
      body = EXCLUDED.body,
      updated_at = CURRENT_TIMESTAMP
    `,
    [input.roomId, input.startDate, input.endDate, plan.body, input.actorUserId]
  );
  invalidateDashboardCache();
  return plan.body;
}
