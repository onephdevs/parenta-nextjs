/**
 * History for the Apartment records page.
 *
 * Every change made from the page (mark paid / unpaid, utilities, notes, expenses, opening a
 * period) writes one `activity_log` row tagged `metadata.source = 'apartment-records'` with the
 * billing cycle, apartment, and unit it belongs to. The page reads those rows back for the cycle
 * on screen, and the admin Activity page can filter to the same source. Rows are never edited,
 * so the history is a record of who changed what and when.
 */

import pool from '@/lib/db';
import { logActivitySafe } from '@/lib/services/activity-logger';
import {
  formatActivityDescription,
  formatActorName,
  getActionTitle,
  type ActivityCategory,
} from '@/lib/services/activity-taxonomy';
import { rangeFromMonthKey } from '@/lib/services/portfolio-ledger-service';

export const APARTMENT_HISTORY_SOURCE = 'apartment-records';
export const APARTMENT_RECORDS_LINK = '/admin/reports/apartment-records';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The 16th–15th cycle a date belongs to. 16 Jun to 15 Jul is the July cycle. */
export function periodForDate(iso: string): { startDate: string; endDate: string; monthKey: string } | null {
  const day = String(iso || '').slice(0, 10);
  if (!ISO_DATE.test(day)) return null;
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const dom = Number(day.slice(8, 10));
  const shift = dom >= 16 ? 1 : 0;
  const date = new Date(Date.UTC(year, month - 1 + shift, 1));
  const monthKey = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  const range = rangeFromMonthKey(monthKey);
  return { startDate: range.startDate, endDate: range.endDate, monthKey: range.monthKey };
}

function isoDayOf(value: unknown): string | null {
  if (typeof value === 'string' && ISO_DATE.test(value.slice(0, 10))) return value.slice(0, 10);
  const date = value instanceof Date ? value : value ? new Date(String(value)) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  // A DATE column parsed by pg is local midnight, so read local parts to keep the same day.
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Metadata that ties an expense log row to the Apartment records cycle it lands in, so expenses
 * added or removed here or on the Expenses page both show in the page history. Expenses that
 * belong to no apartment return nothing and stay out of it.
 */
export function expenseHistoryMetadata(expense: {
  buildingId?: unknown;
  roomId?: unknown;
  expenseDate?: unknown;
  amount?: unknown;
  category?: unknown;
} | null | undefined): Record<string, unknown> {
  if (!expense || !expense.buildingId) return {};
  const day = isoDayOf(expense.expenseDate);
  const period = day ? periodForDate(day) : null;
  if (!period) return {};
  return {
    source: APARTMENT_HISTORY_SOURCE,
    periodStart: period.startDate,
    periodEnd: period.endDate,
    buildingId: String(expense.buildingId),
    roomId: expense.roomId ? String(expense.roomId) : null,
    link: `${APARTMENT_RECORDS_LINK}?month=${period.monthKey}`,
    summary:
      expense.amount != null
        ? `${peso(Number(expense.amount))}${expense.category ? ` · ${String(expense.category).replace(/_/g, ' ')}` : ''}`
        : undefined,
  };
}

function shortBuildingName(name: string): string {
  const upper = name.trim().toUpperCase();
  if (upper.includes('BALIBAGO')) return 'Balibago';
  if (upper.includes('VILLASOL')) return 'Villasol';
  return name.replace(/^APRT?MENT-?\d+\s*/i, '').trim() || name;
}

export interface RoomContext {
  roomId: string;
  unit: string;
  buildingId: string;
  buildingName: string;
  /** "Balibago Unit 5" */
  label: string;
}

export async function describeRoom(roomId: string): Promise<RoomContext | null> {
  try {
    const result = await pool.query(
      `SELECT r.id, r.room_number, b.id AS building_id, b.name AS building_name
       FROM rooms r
       JOIN buildings b ON b.id = r.building_id
       WHERE r.id = $1::uuid`,
      [roomId]
    );
    const row = result.rows[0];
    if (!row) return null;
    const unit = String(row.room_number || '').trim();
    const building = shortBuildingName(String(row.building_name || ''));
    const unitLabel = /^unit\b/i.test(unit) || /^(store|admin)$/i.test(unit) ? unit : `Unit ${unit}`;
    return {
      roomId: String(row.id),
      unit: unitLabel,
      buildingId: String(row.building_id),
      buildingName: building,
      label: `${building} ${unitLabel}`.trim(),
    };
  } catch {
    return null;
  }
}

export async function describeRooms(roomIds: string[]): Promise<Map<string, RoomContext>> {
  const map = new Map<string, RoomContext>();
  const ids = [...new Set(roomIds)].filter(Boolean);
  if (ids.length === 0) return map;
  try {
    const result = await pool.query(
      `SELECT r.id, r.room_number, b.id AS building_id, b.name AS building_name
       FROM rooms r
       JOIN buildings b ON b.id = r.building_id
       WHERE r.id = ANY($1::uuid[])`,
      [ids]
    );
    for (const row of result.rows) {
      const unit = String(row.room_number || '').trim();
      const building = shortBuildingName(String(row.building_name || ''));
      const unitLabel = /^unit\b/i.test(unit) || /^(store|admin)$/i.test(unit) ? unit : `Unit ${unit}`;
      map.set(String(row.id), {
        roomId: String(row.id),
        unit: unitLabel,
        buildingId: String(row.building_id),
        buildingName: building,
        label: `${building} ${unitLabel}`.trim(),
      });
    }
  } catch {
    // History must never block the change itself.
  }
  return map;
}

export interface ApartmentActivityInput {
  actorUserId: string | null;
  actionType: string;
  category: ActivityCategory;
  entityType: string;
  entityId?: string | null;
  /** The object of the sentence, e.g. "Balibago Unit 5 · Rent". */
  label: string;
  startDate: string;
  endDate: string;
  roomId?: string | null;
  buildingId?: string | null;
  /** One line of detail shown under the entry, e.g. "₱2,734 electric, ₱194 water". */
  summary?: string;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  /** Payments notify the admins as before. Quiet edits (notes, utilities) do not. */
  notify?: boolean;
  extra?: Record<string, unknown>;
}

export function logApartmentActivity(input: ApartmentActivityInput): void {
  const monthKey = periodForDate(input.endDate)?.monthKey;
  const link = monthKey ? `${APARTMENT_RECORDS_LINK}?month=${monthKey}` : APARTMENT_RECORDS_LINK;
  logActivitySafe({
    actorUserId: input.actorUserId,
    actorRole: 'admin',
    actionType: input.actionType,
    category: input.category,
    entityType: input.entityType,
    entityId: input.entityId || null,
    entityLabel: input.label,
    beforeData: input.beforeData ?? null,
    afterData: input.afterData ?? null,
    skipNotifications: input.notify !== true,
    link,
    metadata: {
      ...(input.extra || {}),
      link,
      source: APARTMENT_HISTORY_SOURCE,
      periodStart: input.startDate,
      periodEnd: input.endDate,
      roomId: input.roomId || null,
      buildingId: input.buildingId || null,
      ...(input.summary ? { summary: input.summary } : {}),
    },
  });
}

const peso = (value: number) => `₱${Number(value).toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;

/**
 * One history entry per apartment for a bulk utilities save or import. The summary lists the
 * first few units with their amounts so the admin can see what was typed without opening anything.
 */
export async function logUtilitiesChange(params: {
  actorUserId: string | null;
  startDate: string;
  endDate: string;
  updates: Array<{ roomId: string; electric?: number | null; water?: number | null }>;
  billStatus?: 'pending' | 'paid';
  imported?: boolean;
}): Promise<void> {
  try {
    const rooms = await describeRooms(params.updates.map((u) => u.roomId));
    const byBuilding = new Map<string, typeof params.updates>();
    for (const update of params.updates) {
      const key = rooms.get(update.roomId)?.buildingId || '';
      byBuilding.set(key, [...(byBuilding.get(key) || []), update]);
    }

    for (const [buildingId, updates] of byBuilding) {
      const first = rooms.get(updates[0].roomId);
      const buildingName = first?.buildingName || 'apartment';
      const parts = updates.slice(0, 4).map((u) => {
        const unit = rooms.get(u.roomId)?.unit || 'Unit';
        const bits = [
          u.electric != null ? `electric ${peso(u.electric)}` : null,
          u.water != null ? `water ${peso(u.water)}` : null,
        ].filter(Boolean);
        return `${unit}: ${bits.join(', ') || 'no change'}`;
      });
      const more = updates.length > 4 ? ` (+${updates.length - 4} more)` : '';
      const count = `${updates.length} unit${updates.length === 1 ? '' : 's'}`;
      logApartmentActivity({
        actorUserId: params.actorUserId,
        actionType: params.imported ? 'apartment.utilities_imported' : 'apartment.utilities_saved',
        category: 'utilities',
        entityType: 'bulk_operation',
        label: `${buildingName} (${count})`,
        startDate: params.startDate,
        endDate: params.endDate,
        buildingId: buildingId || null,
        summary: `${parts.join('; ')}${more}${params.billStatus === 'paid' ? ' · marked paid' : ''}`,
        afterData: {
          units: updates.map((u) => ({
            unit: rooms.get(u.roomId)?.unit || u.roomId,
            electric: u.electric ?? null,
            water: u.water ?? null,
          })),
        },
        extra: { unitCount: updates.length, billStatus: params.billStatus || 'pending' },
      });
    }
  } catch (error) {
    console.error('[apartment-records-history] logUtilitiesChange failed (soft):', error);
  }
}

export interface ApartmentHistoryItem {
  id: string;
  createdAt: string;
  actorName: string;
  actionType: string;
  title: string;
  description: string;
  detail: string | null;
  unit: string | null;
}

export async function listApartmentHistory(params: {
  startDate: string;
  endDate: string;
  buildingId?: string | null;
  roomId?: string | null;
  limit?: number;
}): Promise<ApartmentHistoryItem[]> {
  const limit = Math.min(100, Math.max(1, params.limit ?? 30));
  const result = await pool.query(
    `
    SELECT
      al.id, al.action_type, al.entity_label, al.metadata, al.created_at,
      al.actor_role, al.actor_user_id,
      u.first_name, u.last_name, u.email
    FROM activity_log al
    LEFT JOIN users u ON u.id = al.actor_user_id
    WHERE al.metadata->>'source' LIKE 'apartment-records%'
      AND al.metadata->>'periodStart' = $1
      AND al.metadata->>'periodEnd' = $2
      AND ($3::text IS NULL OR al.metadata->>'buildingId' IS NULL OR al.metadata->>'buildingId' = $3)
      AND ($4::text IS NULL OR al.metadata->>'roomId' = $4)
    ORDER BY al.created_at DESC
    LIMIT $5
    `,
    [params.startDate, params.endDate, params.buildingId || null, params.roomId || null, limit]
  );

  return result.rows.map((row) => {
    const metadata = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<
      string,
      unknown
    >;
    const actorName =
      formatActorName({
        firstName: row.first_name,
        lastName: row.last_name,
        email: row.email,
        actorRole: row.actor_role,
        hasActorUserId: Boolean(row.actor_user_id),
      }) || 'Someone';
    const entityLabel = row.entity_label ? String(row.entity_label) : null;
    return {
      id: String(row.id),
      createdAt: new Date(row.created_at).toISOString(),
      actorName,
      actionType: String(row.action_type),
      title: getActionTitle(String(row.action_type)),
      description: formatActivityDescription({
        actionType: String(row.action_type),
        entityLabel,
        actorName,
        metadata,
      }),
      detail: typeof metadata.summary === 'string' && metadata.summary ? metadata.summary : null,
      unit: typeof metadata.unitLabel === 'string' ? metadata.unitLabel : null,
    };
  });
}
