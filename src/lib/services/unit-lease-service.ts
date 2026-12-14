/**
 * One place that decides who lives in a unit and on what rent.
 *
 * Apartment records is the working view, so the lease behind a unit is created and kept here, at
 * the backend, instead of by hand in Leasing:
 *   - `ensureLeaseForUnit`  gives an occupied unit its lease (tenant, rent, billing day, status).
 *   - `setUnitOccupant`     names the person in a unit (new move-in or correcting the record).
 *   - `moveOutUnit`         ends the tenancy and vacates the unit.
 *   - `healApartmentLeases` repairs the gaps the page used to work around, and opens the current
 *                           billing period so rent invoices exist without anyone clicking, sends
 *                           invoices when they fall due and marks late ones overdue.
 *
 * Rent has one source: the unit's `monthly_rate` (which starts from the property's default).
 * A lease inherits it. A different rent on a lease is an explicit exception.
 */

import type { PoolClient } from 'pg';
import { releaseDueInvoices } from '@/lib/services/invoice-issue-timing';
import pool from '@/lib/db';
import { loadBillingCycleMode } from '@/lib/billing-cycle-settings';
import { invalidateDashboardCache, invalidatePublicPortfolioCache } from '@/lib/cache/memory-cache';
import { endTenancyAndVacate } from '@/lib/services/tenant-lifecycle';
import {
  executeMoveOutSettlement,
  describeSettlement,
  hasSettlementRequest,
  MoveOutSettlementError,
  type MoveOutSettlementInput,
  type MoveOutSettlementSummary,
} from '@/lib/services/move-out-settlement-service';
import {
  buildMoveOutDepositNote,
  sanitizeMoveOutNote,
  truncateNote,
} from '@/lib/move-out-note';
import {
  MoveInAmountError,
  normalizeMoveInAmounts,
  recordMoveInPayments,
  totalMoveInAmount,
  type MoveInAmounts,
} from '@/lib/services/unit-deposit-service';
import {
  describeRoom,
  logApartmentActivity,
  periodForDate,
} from '@/lib/services/apartment-records-history';
import {
  maxOpenApartmentMonthKey,
  openApartmentBillingPeriod,
} from '@/lib/services/apartment-records-service';

export type UnitLeaseErrorCode =
  | 'unit_not_found'
  | 'no_rent'
  | 'no_active_lease'
  | 'invalid_date'
  | 'future_move_out'
  | 'before_lease_start'
  | 'overlaps_previous_tenant'
  | 'invalid_amount'
  | 'invalid_settlement';

export class UnitLeaseError extends Error {
  constructor(
    message: string,
    public readonly code: UnitLeaseErrorCode
  ) {
    super(message);
    this.name = 'UnitLeaseError';
  }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAID_STATUSES = `('completed', 'paid', 'confirmed')`;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** The 16th–15th cycle that today (Manila) falls in. */
export function currentCycle(now = new Date()): { monthKey: string; startDate: string; endDate: string } {
  const cycle = periodForDate(manilaToday(now));
  if (!cycle) throw new Error('Could not work out the current billing cycle');
  return cycle;
}

export function manilaToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** "Maria Dela Cruz" -> { first: "Maria Dela", last: "Cruz" }. One word keeps the last name empty. */
export function splitPersonName(name: string): { firstName: string; lastName: string } {
  const parts = String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] };
}

/** The stand-in name used until the office enters the real occupant, e.g. "Tenant Unit 5". */
export function placeholderTenantName(roomNumber: string): { firstName: string; lastName: string } {
  return { firstName: 'Tenant', lastName: String(roomNumber || '').trim() };
}

export function isPlaceholderTenantName(firstName: string | null | undefined): boolean {
  return String(firstName || '').trim().toLowerCase() === 'tenant';
}

export interface ResolvedRent {
  rate: number;
  source: 'requested' | 'unit' | 'property_default' | 'none';
}

/** Lease rent: an agreed amount wins, then the unit's rent, then the property's default. */
export function resolveLeaseRent(input: {
  requested?: number | null;
  unitRate?: number | string | null;
  propertyDefault?: number | string | null;
}): ResolvedRent {
  const positive = (value: unknown) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
  };
  const requested = positive(input.requested);
  if (requested) return { rate: requested, source: 'requested' };
  const unit = positive(input.unitRate);
  if (unit) return { rate: unit, source: 'unit' };
  const fallback = positive(input.propertyDefault);
  if (fallback) return { rate: fallback, source: 'property_default' };
  return { rate: 0, source: 'none' };
}

/**
 * A unit going occupied or vacant changes more than the Apartment records page: the cached
 * dashboard numbers and the landing page's available-unit count both read the room status.
 */
function invalidateOccupancyCaches(): void {
  invalidateDashboardCache();
  invalidatePublicPortfolioCache();
}

function assertIsoDate(value: string, label: string): string {
  const day = String(value || '').slice(0, 10);
  if (!ISO_DATE.test(day)) throw new UnitLeaseError(`${label} must be a valid date`, 'invalid_date');
  return day;
}

// ---------------------------------------------------------------------------
// ensureLeaseForUnit
// ---------------------------------------------------------------------------

export interface EnsureLeaseParams {
  roomId: string;
  /** Move-in date. Defaults to today (Manila). */
  startDate?: string | null;
  /** An agreed rent. Leave empty to follow the unit's rent. */
  monthlyRate?: number | null;
  person?: { name?: string | null; phone?: string | null; email?: string | null } | null;
  note?: string | null;
}

export interface UnitLeaseResult {
  created: boolean;
  assignmentId: string;
  tenantId: string;
  roomId: string;
  startDate: string;
  monthlyRate: number;
  placeholder: boolean;
}

interface RoomRow {
  id: string;
  room_number: string;
  monthly_rate: string | null;
  room_status: string | null;
  is_revenue_unit: boolean | null;
  building_id: string;
  default_monthly_rate: string | null;
}

async function lockRoom(client: PoolClient, roomId: string): Promise<RoomRow> {
  const res = await client.query<RoomRow>(
    `SELECT r.id, r.room_number, r.monthly_rate, r.room_status, r.is_revenue_unit,
            r.building_id, b.default_monthly_rate
     FROM rooms r
     JOIN buildings b ON b.id = r.building_id
     WHERE r.id = $1::uuid AND COALESCE(r.is_active, true)
     FOR UPDATE OF r`,
    [roomId]
  );
  if (!res.rows[0]) throw new UnitLeaseError('Unit not found', 'unit_not_found');
  return res.rows[0];
}

function isOwnerUnit(room: RoomRow): boolean {
  return room.room_number.trim().toLowerCase() === 'admin';
}

async function findActiveLease(
  client: PoolClient,
  roomId: string
): Promise<{ assignment_id: string; tenant_id: string; start_date: string; monthly_rate: string | null } | null> {
  const res = await client.query(
    `SELECT tra.id AS assignment_id, tra.tenant_id, tra.start_date::text AS start_date,
            tra.monthly_rate
     FROM tenant_room_assignments tra
     WHERE tra.room_id = $1::uuid AND tra.assignment_status = 'active'
     ORDER BY tra.start_date DESC
     LIMIT 1`,
    [roomId]
  );
  return res.rows[0] ?? null;
}

/**
 * A new tenant cannot start before the last tenant left. The database only allows one active lease
 * per unit, so it would not stop this: the history would just show two people in one unit.
 * A last day that is still in the future (left over from before moving out on a future date was
 * refused) counts as today, so it never blocks a move-in that starts today.
 */
export function previousTenantConflict(params: {
  startDate: string;
  previousEndDate: string | null | undefined;
  today: string;
}): string | null {
  const end = String(params.previousEndDate || '').slice(0, 10);
  if (!ISO_DATE.test(end)) return null;
  const effectiveEnd = end > params.today ? params.today : end;
  if (params.startDate >= effectiveEnd) return null;
  return (
    `The last tenant left this unit on ${effectiveEnd}. ` +
    `Choose a move-in date on or after ${effectiveEnd}.`
  );
}

/** Runs inside the caller's transaction. */
async function ensureLeaseInTx(
  client: PoolClient,
  room: RoomRow,
  params: EnsureLeaseParams
): Promise<UnitLeaseResult> {
  const existing = await findActiveLease(client, room.id);
  if (existing) {
    return {
      created: false,
      assignmentId: String(existing.assignment_id),
      tenantId: String(existing.tenant_id),
      roomId: room.id,
      startDate: existing.start_date,
      monthlyRate: Number(existing.monthly_rate) || 0,
      placeholder: false,
    };
  }

  const rent = resolveLeaseRent({
    requested: params.monthlyRate,
    unitRate: room.monthly_rate,
    propertyDefault: room.default_monthly_rate,
  });
  if (rent.rate <= 0 && !isOwnerUnit(room)) {
    throw new UnitLeaseError(
      `Set a rent for ${room.room_number} first (on the unit, or as the property default).`,
      'no_rent'
    );
  }

  const startDate = params.startDate
    ? assertIsoDate(params.startDate, 'Move-in date')
    : manilaToday();

  const named = splitPersonName(params.person?.name || '');
  const hasName = Boolean(named.firstName);
  const person = hasName ? named : placeholderTenantName(room.room_number);

  const tenantRes = await client.query(
    `INSERT INTO tenants (
       first_name, last_name, email, phone, tenant_status, is_active, is_tenant,
       move_in_date, lease_start_date
     )
     VALUES ($1, $2, $3, $4, 'active', true, true, $5::date, $5::date)
     RETURNING id`,
    [
      person.firstName,
      person.lastName,
      params.person?.email?.trim() || null,
      params.person?.phone?.trim() || null,
      startDate,
    ]
  );
  const tenantId = String(tenantRes.rows[0].id);
  const snapshotName = `${person.firstName} ${person.lastName}`.trim();

  const leaseRes = await client.query(
    `INSERT INTO tenant_room_assignments (
       tenant_id, room_id, start_date, monthly_rate, deposit_paid,
       assignment_status, billing_cycle_start_day, notes,
       tenant_name_snapshot, tenant_email_snapshot, tenant_phone_snapshot
     )
     VALUES (
       $1, $2, $3::date, $4, 0, 'active',
       LEAST(GREATEST(EXTRACT(DAY FROM $3::date)::int, 1), 31),
       $5, $6, $7, $8
     )
     RETURNING id`,
    [
      tenantId,
      room.id,
      startDate,
      rent.rate > 0 ? rent.rate : null,
      params.note ?? 'Created from Apartment records',
      snapshotName || null,
      params.person?.email?.trim() || null,
      params.person?.phone?.trim() || null,
    ]
  );

  // The unit follows the property default when it had no rent of its own.
  const unitRate = Number(room.monthly_rate) || 0;
  await client.query(
    `UPDATE rooms
     SET room_status = 'occupied',
         monthly_rate = CASE WHEN COALESCE(monthly_rate, 0) = 0 AND $2::numeric > 0 THEN $2::numeric ELSE monthly_rate END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1`,
    [room.id, unitRate > 0 ? unitRate : rent.source === 'property_default' ? rent.rate : 0]
  );

  return {
    created: true,
    assignmentId: String(leaseRes.rows[0].id),
    tenantId,
    roomId: room.id,
    startDate,
    monthlyRate: rent.rate,
    placeholder: !hasName,
  };
}

/** Make sure an occupied unit has an active lease. Creates one (a stand-in tenant if unnamed). */
export async function ensureLeaseForUnit(params: EnsureLeaseParams): Promise<UnitLeaseResult> {
  await loadBillingCycleMode();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const room = await lockRoom(client, params.roomId);
    const result = await ensureLeaseInTx(client, room, params);
    await client.query('COMMIT');
    if (result.created) invalidateOccupancyCaches();
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Used by Mark paid: a unit marked occupied that has no lease gets one (and its rent invoice for
 * the cycle) so the click works. A vacant unit is left alone; Set occupant is how it gets a tenant.
 */
export async function ensureLeaseForOccupiedUnit(params: {
  roomId: string;
  startDate: string;
  endDate: string;
}): Promise<UnitLeaseResult | null> {
  const res = await pool.query<{ room_status: string | null; has_lease: boolean }>(
    `SELECT r.room_status,
            EXISTS (
              SELECT 1 FROM tenant_room_assignments a
              WHERE a.room_id = r.id AND a.assignment_status = 'active'
            ) AS has_lease
     FROM rooms r
     WHERE r.id = $1::uuid`,
    [params.roomId]
  );
  const row = res.rows[0];
  if (!row || row.has_lease) return null;
  if (!['occupied', 'reserved'].includes(String(row.room_status || '').toLowerCase())) return null;

  const lease = await ensureLeaseForUnit({
    roomId: params.roomId,
    startDate: params.startDate,
    note: 'Created automatically: unit was occupied without a lease',
  });
  const room = await pool.query<{ building_id: string }>(
    'SELECT building_id FROM rooms WHERE id = $1::uuid',
    [params.roomId]
  );
  await openPeriodsForLease({
    buildingId: String(room.rows[0]?.building_id || ''),
    startDate: params.startDate,
    monthKey: periodForDate(params.endDate)?.monthKey,
  });
  return lease;
}

// ---------------------------------------------------------------------------
// setUnitOccupant
// ---------------------------------------------------------------------------

export interface SetOccupantParams {
  roomId: string;
  /** Optional. Blank keeps or creates the stand-in "Tenant Unit N". */
  name: string;
  phone?: string | null;
  email?: string | null;
  moveInDate?: string | null;
  /** An agreed rent that differs from the unit's rent. Leave empty to follow the unit. */
  monthlyRate?: number | null;
  /** The billing period on screen, so its rent invoice exists right after saving. */
  monthKey?: string | null;
  actorUserId?: string | null;
  /**
   * Money taken at move-in. Only used when this call creates the lease (a vacant unit); for a
   * unit that already has a tenant these are ignored.
   */
  deposit?: number | string | null;
  advance?: number | string | null;
  utilityDeposit?: number | string | null;
  /** Day that money was received. Defaults to the move-in date. */
  paidOn?: string | null;
  /** Written onto the tenant when any of these is filled. Blank leaves the current value. */
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  emergencyContactRelationship?: string | null;
  /** A person living with the tenant. Written to occupants, not as a second lease. */
  additionalOccupantName?: string | null;
  additionalOccupantRelationship?: string | null;
  additionalOccupantPhone?: string | null;
}

export interface SetOccupantResult extends UnitLeaseResult {
  invoicesCreated: number;
  updated: boolean;
  /** What was written as move-in payments (all 0 when nothing was entered). */
  moveInPayments: MoveInAmounts;
  /** The draft lease agreement made for the tenant, or null when none was made. */
  leaseDocumentId: string | null;
  /** True when a person living with the tenant was saved on the occupants list. */
  additionalOccupantSaved: boolean;
}

export async function setUnitOccupant(params: SetOccupantParams): Promise<SetOccupantResult> {
  await loadBillingCycleMode();
  const named = splitPersonName(params.name);
  const hasRealName = Boolean(named.firstName);
  const moveIn = params.moveInDate ? assertIsoDate(params.moveInDate, 'Move-in date') : null;
  const paidOn = params.paidOn ? assertIsoDate(params.paidOn, 'Paid-on date') : null;
  let amounts: MoveInAmounts;
  try {
    amounts = normalizeMoveInAmounts(params);
  } catch (error) {
    if (error instanceof MoveInAmountError) throw new UnitLeaseError(error.message, 'invalid_amount');
    throw error;
  }

  const client = await pool.connect();
  let result: UnitLeaseResult;
  let updated = false;
  let becameNamed = false;
  let buildingId = '';
  let displayName = params.name.trim();
  let moveInPayments: MoveInAmounts = { deposit: 0, advance: 0, utilityDeposit: 0 };
  let additionalOccupantSaved = false;
  try {
    await client.query('BEGIN');
    const room = await lockRoom(client, params.roomId);
    buildingId = room.building_id;
    const existing = await findActiveLease(client, room.id);
    const person = hasRealName ? named : placeholderTenantName(room.room_number);
    displayName = `${person.firstName} ${person.lastName}`.trim();

    if (existing) {
      updated = true;
      const tenantId = String(existing.tenant_id);
      // A stand-in ("Tenant Unit 5") becoming a real name is a move-in on paper: it gets its draft lease.
      const before = await client.query<{ first_name: string | null }>(
        'SELECT first_name FROM tenants WHERE id = $1',
        [tenantId]
      );
      becameNamed = isPlaceholderTenantName(before.rows[0]?.first_name) && hasRealName;
      await client.query(
        `UPDATE tenants
         SET first_name = $2, last_name = $3,
             phone = COALESCE($4, phone), email = COALESCE($5, email),
             move_in_date = COALESCE($6::date, move_in_date),
             lease_start_date = COALESCE($6::date, lease_start_date),
             is_tenant = true, tenant_status = 'active', is_active = true,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          tenantId,
          person.firstName,
          person.lastName,
          params.phone?.trim() || null,
          params.email?.trim() || null,
          moveIn,
        ]
      );
      const rent = resolveLeaseRent({
        requested: params.monthlyRate,
        unitRate: existing.monthly_rate ?? room.monthly_rate,
        propertyDefault: room.default_monthly_rate,
      });
      await client.query(
        `UPDATE tenant_room_assignments
         SET tenant_name_snapshot = $2,
             tenant_phone_snapshot = COALESCE($3, tenant_phone_snapshot),
             tenant_email_snapshot = COALESCE($4, tenant_email_snapshot),
             start_date = COALESCE($5::date, start_date),
             billing_cycle_start_day = CASE
               WHEN $5::date IS NULL THEN billing_cycle_start_day
               ELSE LEAST(GREATEST(EXTRACT(DAY FROM $5::date)::int, 1), 31)
             END,
             monthly_rate = CASE WHEN $6::numeric > 0 THEN $6::numeric ELSE monthly_rate END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [
          existing.assignment_id,
          displayName,
          params.phone?.trim() || null,
          params.email?.trim() || null,
          moveIn,
          rent.source === 'requested' ? rent.rate : 0,
        ]
      );
      result = {
        created: false,
        assignmentId: String(existing.assignment_id),
        tenantId,
        roomId: room.id,
        startDate: moveIn || existing.start_date,
        monthlyRate: rent.source === 'requested' ? rent.rate : Number(existing.monthly_rate) || rent.rate,
        placeholder: !hasRealName,
      };
    } else {
      const previous = await client.query<{ end_date: string | null }>(
        `SELECT prev.end_date::text AS end_date
         FROM tenant_room_assignments prev
         WHERE prev.room_id = $1::uuid
           AND prev.assignment_status = 'terminated'
           AND prev.end_date IS NOT NULL
         ORDER BY prev.end_date DESC
         LIMIT 1`,
        [room.id]
      );
      const conflict = previousTenantConflict({
        startDate: moveIn || manilaToday(),
        previousEndDate: previous.rows[0]?.end_date,
        today: manilaToday(),
      });
      if (conflict) throw new UnitLeaseError(conflict, 'overlaps_previous_tenant');
      result = await ensureLeaseInTx(client, room, {
        roomId: room.id,
        startDate: moveIn,
        monthlyRate: params.monthlyRate,
        person: { name: params.name, phone: params.phone, email: params.email },
      });
      // New move-in only: record the deposit, advance and utility deposit in the same transaction.
      if (result.created && totalMoveInAmount(amounts) > 0) {
        const written = await recordMoveInPayments(client, {
          tenantId: result.tenantId,
          assignmentId: result.assignmentId,
          roomId: room.id,
          buildingId: room.building_id,
          moveInDate: result.startDate,
          paidOn,
          ...amounts,
          actorUserId: params.actorUserId || null,
        });
        moveInPayments = written.recorded;
      }
    }

    additionalOccupantSaved = await syncLinkedPeople(client, {
      tenantId: result.tenantId,
      roomId: room.id,
      moveInDate: result.startDate,
      emergencyContactName: params.emergencyContactName,
      emergencyContactPhone: params.emergencyContactPhone,
      emergencyContactRelationship: params.emergencyContactRelationship,
      additionalOccupantName: params.additionalOccupantName,
      additionalOccupantRelationship: params.additionalOccupantRelationship,
      additionalOccupantPhone: params.additionalOccupantPhone,
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  invalidateOccupancyCaches();

  // The draft lease agreement is a convenience: it must never fail or undo the move-in.
  // Only write one when there is a real name (new move-in or stand-in renamed).
  let leaseDocumentId: string | null = null;
  if ((result.created && !result.placeholder) || becameNamed) {
    try {
      const { generateLeaseAgreementForTenant } = await import('@/lib/services/lease-agreement-document');
      const doc = await generateLeaseAgreementForTenant(result.tenantId, {
        userId: params.actorUserId || null,
      });
      leaseDocumentId = doc?.documentId ?? null;
    } catch (error) {
      console.error('[unit-lease] could not generate the lease agreement draft', result.tenantId, error);
    }
  }

  const invoicesCreated = await openPeriodsForLease({
    buildingId,
    startDate: result.startDate,
    monthKey: params.monthKey,
  });

  // An advance taken at move-in pays the rent invoices that just opened (oldest first).
  if (moveInPayments && moveInPayments.advance > 0) {
    try {
      const { autoApplyAdvanceToUnpaidRentInvoices } = await import('@/lib/services/payment-allocator');
      await autoApplyAdvanceToUnpaidRentInvoices(result.tenantId);
    } catch (error) {
      console.error('[unit-lease] could not apply the move-in advance', error);
    }
  }

  if (result.created) {
    await linkOpenInquiryToLease({
      tenantId: result.tenantId,
      assignmentId: result.assignmentId,
      roomId: params.roomId,
      startDate: result.startDate,
    });
  }

  const describe = await describeRoom(params.roomId);
  const period = periodForDate(result.startDate) || periodForDate(manilaToday());
  if (period) {
    logApartmentActivity({
      actorUserId: params.actorUserId || null,
      actionType: updated ? 'tenant.updated' : 'tenant.assigned',
      category: 'leases',
      entityType: 'lease',
      entityId: result.assignmentId,
      label: `${describe ? `${describe.label} · ` : ''}${displayName}`,
      startDate: period.startDate,
      endDate: period.endDate,
      roomId: params.roomId,
      buildingId: describe?.buildingId,
      summary: updated
        ? `Occupant updated to ${displayName}`
        : `${displayName} moved in${result.startDate ? ` on ${result.startDate}` : ''}`,
      extra: { tenantId: result.tenantId, via: 'set-occupant' },
    });
  }

  return { ...result, invoicesCreated, updated, moveInPayments, leaseDocumentId, additionalOccupantSaved };
}

/**
 * Connects the tenant saved on Apartment records to the rest of the person records.
 * Emergency contact stays on the tenant. A person living with them is an occupant, not a second lease.
 */
async function syncLinkedPeople(
  client: PoolClient,
  params: {
    tenantId: string;
    roomId: string;
    moveInDate: string;
    emergencyContactName?: string | null;
    emergencyContactPhone?: string | null;
    emergencyContactRelationship?: string | null;
    additionalOccupantName?: string | null;
    additionalOccupantRelationship?: string | null;
    additionalOccupantPhone?: string | null;
  }
): Promise<boolean> {
  const emergencyName = params.emergencyContactName?.trim() || null;
  const emergencyPhone = params.emergencyContactPhone?.trim() || null;
  const emergencyRelationship = params.emergencyContactRelationship?.trim() || null;
  if (emergencyName || emergencyPhone || emergencyRelationship) {
    await client.query(
      `UPDATE tenants
       SET emergency_contact_name = COALESCE($2, emergency_contact_name),
           emergency_contact_phone = COALESCE($3, emergency_contact_phone),
           emergency_contact_relationship = COALESCE($4, emergency_contact_relationship),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [params.tenantId, emergencyName, emergencyPhone, emergencyRelationship]
    );
  }

  const named = splitPersonName(params.additionalOccupantName || '');
  if (!named.firstName) return false;
  const relationship = params.additionalOccupantRelationship?.trim() || null;
  const phone = params.additionalOccupantPhone?.trim() || null;
  const existing = await client.query<{ id: string }>(
    `SELECT id
     FROM occupants
     WHERE room_id = $1::uuid
       AND tenant_id = $2::uuid
       AND is_active = true
       AND lower(first_name) = lower($3)
       AND lower(COALESCE(last_name, '')) = lower($4)
     LIMIT 1`,
    [params.roomId, params.tenantId, named.firstName, named.lastName]
  );
  if (existing.rows[0]) {
    await client.query(
      `UPDATE occupants
       SET relationship_to_tenant = COALESCE($2, relationship_to_tenant),
           phone = COALESCE($3, phone),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [existing.rows[0].id, relationship, phone]
    );
    return true;
  }
  await client.query(
    `INSERT INTO occupants (
       room_id, tenant_id, first_name, last_name, relationship_to_tenant,
       phone, move_in_date, is_active, notes
     )
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::date, true, 'Added from Apartment records')`,
    [params.roomId, params.tenantId, named.firstName, named.lastName, relationship, phone, params.moveInDate]
  );
  return true;
}

/**
 * An open Inquiry card for this unit is the same move-in. Attach the new tenant and lease and
 * mark the card won. A missing board must not undo the move-in.
 */
async function linkOpenInquiryToLease(params: {
  tenantId: string;
  assignmentId: string;
  roomId: string;
  startDate: string;
}): Promise<number> {
  try {
    const updated = await pool.query(
      `UPDATE pipeline_cards c
       SET tenant_id = $1::uuid,
           assignment_id = $2::uuid,
           card_status = 'won',
           move_in_date = COALESCE($3::date, c.move_in_date),
           lease_start_date = COALESCE($3::date, c.lease_start_date),
           won_at = COALESCE(c.won_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       FROM pipeline_boards b
       WHERE c.board_id = b.id
         AND b.slug = 'onboarding'
         AND c.room_id = $4::uuid
         AND c.card_status = 'open'
       RETURNING c.id`,
      [params.tenantId, params.assignmentId, params.startDate, params.roomId]
    );
    return updated.rowCount ?? updated.rows.length;
  } catch (error) {
    console.error('[unit-lease] could not close the inquiry card', params.roomId, error);
    return 0;
  }
}

/** Opens the rent invoice for the period on screen and the one the move-in date falls in. */
async function openPeriodsForLease(params: {
  buildingId: string;
  startDate: string;
  monthKey?: string | null;
}): Promise<number> {
  const maxKey = maxOpenApartmentMonthKey();
  const keys = new Set<string>();
  const moveInKey = periodForDate(params.startDate)?.monthKey;
  if (moveInKey) keys.add(moveInKey);
  if (params.monthKey && /^\d{4}-\d{2}$/.test(params.monthKey)) keys.add(params.monthKey);
  keys.add(currentCycle().monthKey);

  let created = 0;
  for (const key of keys) {
    if (key > maxKey) continue;
    try {
      const res = await openApartmentBillingPeriod({ monthKey: key, buildingId: params.buildingId });
      created += res.invoicesCreated;
    } catch (error) {
      console.error('[unit-lease] could not open period', key, error);
    }
  }
  return created;
}

// ---------------------------------------------------------------------------
// moveOutUnit
// ---------------------------------------------------------------------------

export interface MoveOutParams {
  roomId: string;
  /** Last day in the unit. Defaults to today (Manila). Cannot be in the future. */
  endDate?: string | null;
  actorUserId?: string | null;
  /**
   * What happens to the deposit the tenant holds: apply it to unpaid invoices (oldest first), refund
   * some, keep (forfeit) some. Absent means the deposit is left untouched.
   */
  settlement?: MoveOutSettlementInput | null;
  /**
   * The move-out note: how the deposit was applied (auto-generated or typed). Stored on the lease,
   * in the history entry and on the deposit ledger rows the settlement writes.
   */
  note?: string | null;
  /** Clock for tests. */
  now?: Date;
}

export interface MoveOutResult {
  assignmentId: string;
  tenantId: string;
  endDate: string;
  cancelledInvoices: number;
  /** The unit's status once the tenant left: 'vacant', or 'reserved' when someone is holding it. */
  roomStatus: 'vacant' | 'reserved';
  /** The note that was stored, or null when none was given. */
  note: string | null;
  /** Present only when a settlement was requested. */
  settlement?: MoveOutSettlementSummary;
}

/**
 * Says why a last day cannot be used, or null when it can. A last day in the future would end the
 * lease and empty the unit today while the tenant is still living there; one before the lease
 * started would give a lease that ended before it began.
 */
export function moveOutDateProblem(params: {
  endDate: string;
  leaseStart?: string | null;
  today: string;
}): { code: 'future_move_out' | 'before_lease_start'; message: string } | null {
  if (params.endDate > params.today) {
    return {
      code: 'future_move_out',
      message:
        `The last day (${params.endDate}) is after today (${params.today}). ` +
        'Moving out now would empty the unit while the tenant is still there. ' +
        'Pick today or an earlier day, or come back on the last day.',
    };
  }
  const start = String(params.leaseStart || '').slice(0, 10);
  if (ISO_DATE.test(start) && params.endDate < start) {
    return {
      code: 'before_lease_start',
      message: `The last day (${params.endDate}) is before the lease started on ${start}. Pick a day on or after ${start}.`,
    };
  }
  return null;
}

/**
 * After a tenant leaves, a unit someone has already claimed stays reserved instead of going back
 * on the market: an active reservation that has not expired, or an open onboarding card whose
 * move-in payment is confirmed. Runs inside the move-out transaction behind a savepoint, so a
 * missing optional table can never undo the move-out; in that case the unit is just vacant.
 */
async function vacantOrReserved(client: PoolClient, roomId: string): Promise<'vacant' | 'reserved'> {
  await client.query('SAVEPOINT move_out_reservation');
  try {
    const held = await client.query(
      `SELECT 1
       FROM reservations rv
       WHERE rv.room_id = $1::uuid
         AND rv.reservation_status = 'active'
         AND rv.expiry_date >= CURRENT_DATE
       UNION ALL
       SELECT 1
       FROM pipeline_cards c
       JOIN pipeline_boards pb ON pb.id = c.board_id AND pb.slug = 'onboarding'
       WHERE c.room_id = $1::uuid
         AND c.card_status = 'open'
         AND c.move_in_payment_status = 'paid'
       LIMIT 1`,
      [roomId]
    );
    await client.query('RELEASE SAVEPOINT move_out_reservation');
    if (!held.rows[0]) return 'vacant';
    await client.query(
      `UPDATE rooms SET room_status = 'reserved', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1::uuid AND room_status = 'vacant'`,
      [roomId]
    );
    return 'reserved';
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT move_out_reservation');
    await client.query('RELEASE SAVEPOINT move_out_reservation');
    console.warn('[unit-lease] could not check reservations after move-out', error);
    return 'vacant';
  }
}

export async function moveOutUnit(params: MoveOutParams): Promise<MoveOutResult> {
  await loadBillingCycleMode();
  const today = manilaToday(params.now);
  const endDate = params.endDate ? assertIsoDate(params.endDate, 'Move-out date') : today;
  const futureProblem = moveOutDateProblem({ endDate, today });
  if (futureProblem) throw new UnitLeaseError(futureProblem.message, futureProblem.code);
  const note = sanitizeMoveOutNote(params.note ?? params.settlement?.note);

  const client = await pool.connect();
  let assignmentId = '';
  let tenantId = '';
  let cancelledInvoices = 0;
  let roomStatus: 'vacant' | 'reserved' = 'vacant';
  let settlement: MoveOutSettlementSummary | undefined;
  try {
    await client.query('BEGIN');
    // The room row lock makes a second click (or a second admin) wait here; once the first
    // move-out commits, the lease is gone and the second one stops below.
    const room = await lockRoom(client, params.roomId);
    const lease = await findActiveLease(client, room.id);
    if (!lease) {
      throw new UnitLeaseError(
        'This unit has no active tenant to move out. It may already have been moved out.',
        'no_active_lease'
      );
    }
    const dateProblem = moveOutDateProblem({ endDate, leaseStart: lease.start_date, today });
    if (dateProblem) throw new UnitLeaseError(dateProblem.message, dateProblem.code);
    tenantId = String(lease.tenant_id);
    const ended = await endTenancyAndVacate(client, {
      roomId: room.id,
      tenantId,
      endDate,
      assignmentId: String(lease.assignment_id),
    });
    if (!ended) {
      throw new UnitLeaseError(
        'This unit has no active tenant to move out. It may already have been moved out.',
        'no_active_lease'
      );
    }
    assignmentId = ended.assignmentId;
    roomStatus = await vacantOrReserved(client, room.id);
    // The lease keeps its earlier notes: the move-out is added as a new line, never overwritten.
    await client.query(
      `UPDATE tenant_room_assignments
       SET notes = CASE
             WHEN COALESCE(BTRIM(notes), '') = '' THEN $2::text
             ELSE notes || E'\\n' || $2::text
           END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1::uuid`,
      [assignmentId, `Moved out ${endDate} from Apartment records.${note ? ` Note: ${note}` : ''}`]
    );
    // Rent invoices for a period that starts after the last day are not owed. Anything already
    // paid or part-paid is left alone.
    const cancelled = await client.query(
      `UPDATE invoices
       SET invoice_status = 'cancelled', updated_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1::uuid
         AND invoice_status IN ('draft', 'sent')
         AND COALESCE(amount_paid, 0) = 0
         AND issue_date > $2::date`,
      [tenantId, endDate]
    );
    cancelledInvoices = cancelled.rowCount ?? 0;
    // People living with this tenant leave with them. Their occupant rows stay, marked moved out.
    await client.query(
      `UPDATE occupants
       SET is_active = false,
           move_out_date = COALESCE(move_out_date, $3::date),
           updated_at = CURRENT_TIMESTAMP
       WHERE room_id = $1::uuid
         AND is_active = true
         AND (tenant_id = $2::uuid OR tenant_id IS NULL)`,
      [room.id, tenantId, endDate]
    );
    // The deposit is settled last, in the same transaction, so what is owed no longer includes the
    // invoices cancelled above and a failure here undoes the whole move-out.
    if (hasSettlementRequest(params.settlement)) {
      try {
        settlement = await executeMoveOutSettlement(client, {
          tenantId,
          endDate,
          actorUserId: params.actorUserId || null,
          settlement: { ...(params.settlement as MoveOutSettlementInput), note: note ?? undefined },
        });
      } catch (error) {
        if (error instanceof MoveOutSettlementError) {
          throw new UnitLeaseError(error.message, 'invalid_settlement');
        }
        throw error;
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  invalidateOccupancyCaches();
  const describe = await describeRoom(params.roomId);
  const period = periodForDate(endDate);
  if (period) {
    // The history line states the facts of the settlement; the note is added unless it is just
    // the auto-generated sentence saying the same thing.
    const autoNote = settlement
      ? buildMoveOutDepositNote({
          depositBalance: settlement.depositBalanceBefore,
          appliedTotal: settlement.appliedTotal,
          refundAmount: settlement.refundAmount,
          forfeitAmount: settlement.forfeitAmount,
        })
      : '';
    const summaryParts = [`Moved out on ${endDate}.`];
    if (note && note === autoNote) {
      summaryParts.push(truncateNote(note, 300));
    } else {
      if (settlement) summaryParts.push(describeSettlement(settlement));
      if (note) summaryParts.push(`Note: ${truncateNote(note, 240)}`);
    }
    logApartmentActivity({
      actorUserId: params.actorUserId || null,
      actionType: 'tenant.unassigned',
      category: 'leases',
      entityType: 'lease',
      entityId: assignmentId,
      label: describe?.label || 'Unit',
      startDate: period.startDate,
      endDate: period.endDate,
      roomId: params.roomId,
      buildingId: describe?.buildingId,
      summary: summaryParts.join(' '),
      extra: {
        tenantId,
        via: 'move-out',
        cancelledInvoices,
        roomStatus,
        ...(note ? { moveOutNote: note } : {}),
        ...(settlement ? { settlement } : {}),
      },
    });
  }
  return {
    assignmentId,
    tenantId,
    endDate,
    cancelledInvoices,
    roomStatus,
    note,
    ...(settlement ? { settlement } : {}),
  };
}

// ---------------------------------------------------------------------------
// healApartmentLeases
// ---------------------------------------------------------------------------

export interface HealLeasesResult {
  unitRatesFromPropertyDefault: number;
  unitRatesFromLease: number;
  leaseRatesFromUnit: number;
  leasesCreated: number;
  periodKey: string;
  invoicesCreated: number;
  paymentsLinked: number;
  invoicesReleased: number;
  invoicesMarkedOverdue: number;
  ranAt: string;
}

/**
 * Repairs what drifts between leases and Apartment records, then opens the current billing
 * period. Safe to run any number of times.
 */
export async function healApartmentLeases(): Promise<HealLeasesResult> {
  await loadBillingCycleMode();
  const current = currentCycle();

  // 1. Units still at ₱0 take the property's default rent (owner and non-revenue units stay at 0).
  const fromDefault = await pool.query(
    `UPDATE rooms r
     SET monthly_rate = b.default_monthly_rate, updated_at = CURRENT_TIMESTAMP
     FROM buildings b
     WHERE b.id = r.building_id
       AND COALESCE(b.default_monthly_rate, 0) > 0
       AND COALESCE(r.is_active, true) AND COALESCE(b.is_active, true)
       AND COALESCE(r.is_revenue_unit, true)
       AND COALESCE(r.monthly_rate, 0) = 0
       AND LOWER(TRIM(r.room_number)) <> 'admin'
       AND r.room_number !~* '^MO-'`
  );

  // 2. A unit with no rent and no default still learns it from its running lease.
  const fromLease = await pool.query(
    `UPDATE rooms r
     SET monthly_rate = tra.monthly_rate, updated_at = CURRENT_TIMESTAMP
     FROM tenant_room_assignments tra
     WHERE tra.room_id = r.id
       AND tra.assignment_status = 'active'
       AND COALESCE(tra.monthly_rate, 0) > 0
       AND COALESCE(r.monthly_rate, 0) = 0
       AND COALESCE(r.is_revenue_unit, true)
       AND LOWER(TRIM(r.room_number)) <> 'admin'`
  );

  // 3. A lease with no rent follows the unit.
  const leaseRates = await pool.query(
    `UPDATE tenant_room_assignments tra
     SET monthly_rate = r.monthly_rate, updated_at = CURRENT_TIMESTAMP
     FROM rooms r
     WHERE r.id = tra.room_id
       AND tra.assignment_status = 'active'
       AND COALESCE(tra.monthly_rate, 0) = 0
       AND COALESCE(r.monthly_rate, 0) > 0`
  );

  // 4. Units marked occupied (or paid this cycle) with no lease get one.
  let leasesCreated = 0;
  const orphans = await pool.query<{ id: string; first_pay: string | null }>(
    `SELECT r.id, MIN(p.payment_date)::date::text AS first_pay
     FROM rooms r
     JOIN buildings b ON b.id = r.building_id
     LEFT JOIN payments p
       ON p.room_id = r.id
      AND LOWER(COALESCE(p.payment_status, '')) IN ${PAID_STATUSES}
      AND p.payment_date >= $1::date
     WHERE COALESCE(r.is_active, true) AND COALESCE(b.is_active, true)
       AND COALESCE(r.is_revenue_unit, true)
       AND LOWER(TRIM(r.room_number)) <> 'admin'
       AND r.room_number !~* '^MO-'
       AND NOT EXISTS (
         SELECT 1 FROM tenant_room_assignments a
         WHERE a.room_id = r.id AND a.assignment_status = 'active'
       )
     GROUP BY r.id, r.room_status
     HAVING r.room_status = 'occupied' OR COUNT(p.id) > 0`,
    [current.startDate]
  );
  for (const row of orphans.rows) {
    try {
      await ensureLeaseForUnit({
        roomId: row.id,
        startDate: row.first_pay && row.first_pay > current.startDate ? row.first_pay : current.startDate,
        note: 'Created automatically: unit was occupied without a lease',
      });
      leasesCreated += 1;
    } catch (error) {
      if (!(error instanceof UnitLeaseError)) throw error;
      console.warn('[unit-lease] skipped', row.id, error.message);
    }
  }

  // 5. The current billing period always has its rent invoices.
  let invoicesCreated = 0;
  try {
    const opened = await openApartmentBillingPeriod({ monthKey: current.monthKey, buildingId: null });
    invoicesCreated = opened.invoicesCreated;
  } catch (error) {
    console.error('[unit-lease] could not open current period', error);
  }

  // 6. A payment recorded without its unit or lease is tied to the tenant's lease (the one that
  //    covered the payment date, else the latest), so it shows on the unit and in its totals.
  const linked = await pool.query(
    `UPDATE payments p
     SET room_id = COALESCE(p.room_id, x.room_id),
         assignment_id = COALESCE(p.assignment_id, x.assignment_id),
         updated_at = CURRENT_TIMESTAMP
     FROM (
       SELECT DISTINCT ON (p2.id) p2.id AS payment_id, a.id AS assignment_id, a.room_id
       FROM payments p2
       JOIN tenant_room_assignments a ON a.tenant_id = p2.tenant_id
       WHERE p2.room_id IS NULL OR p2.assignment_id IS NULL
       ORDER BY p2.id,
                (a.start_date <= p2.payment_date AND (a.end_date IS NULL OR a.end_date >= p2.payment_date)) DESC,
                a.start_date DESC
     ) x
     WHERE p.id = x.payment_id`
  );

  // 7. Invoices whose issue date has arrived are sent, so tenants see them and they can be paid.
  let invoicesReleased = 0;
  try {
    const released = await releaseDueInvoices();
    invoicesReleased = released.releasedCount;
  } catch (error) {
    console.error('[unit-lease] could not release due invoices', error);
  }

  // 8. Unpaid or part-paid invoices past their due date are marked overdue.
  const overdue = await pool.query(
    `UPDATE invoices
     SET invoice_status = 'overdue', updated_at = CURRENT_TIMESTAMP
     WHERE invoice_status IN ('sent', 'partial')
       AND balance_due > 0
       AND COALESCE(negotiated_due_date, due_date) < $1::date`,
    [manilaToday()]
  );

  invalidateDashboardCache();
  return {
    unitRatesFromPropertyDefault: fromDefault.rowCount ?? 0,
    unitRatesFromLease: fromLease.rowCount ?? 0,
    leaseRatesFromUnit: leaseRates.rowCount ?? 0,
    leasesCreated,
    periodKey: current.monthKey,
    invoicesCreated,
    paymentsLinked: linked.rowCount ?? 0,
    invoicesReleased,
    invoicesMarkedOverdue: overdue.rowCount ?? 0,
    ranAt: new Date().toISOString(),
  };
}
