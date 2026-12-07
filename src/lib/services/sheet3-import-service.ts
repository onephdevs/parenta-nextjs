/**
 * Imports the office's Sheet3 (the Jun 16 - Jul 15 cash ledger) into the app.
 *
 * What it writes, in the order a person would have entered it:
 *   1. A lease for every occupied unit, through the same service the Apartment records page uses
 *      (ensureLeaseForUnit), so the lease, the tenant record, the unit status and the billing day
 *      are made together. Nobody is named on the sheet, so each tenant is the stand-in
 *      "Tenant Unit N" until the office types the real name.
 *   2. The rent, advance and deposit payments, the deposit ledger, the meter bills and the
 *      utility payments, the month's expenses, the cash allowance and the hardware cheque.
 *
 * Everything it writes carries the tag `[sheet3:<start>:<end>]`, so a second run is refused instead
 * of doubling the money. `preflightSheet3` checks the sheet against the app before any write and
 * `verifySheet3Import` re-reads what was saved and compares it with the sheet's own totals.
 */

import pool from '@/lib/db';
import { deletePayment } from '@/lib/api/payments';
import { invalidateDashboardCache } from '@/lib/cache/memory-cache';
import { buildingUtilityKind, isMonthlyByDefault } from '@/lib/apartment-expense-rules';
import { ensureLeaseForUnit, moveOutUnit, UnitLeaseError } from '@/lib/services/unit-lease-service';
import { saveOpeningBalance } from '@/lib/services/collection-opening-balance';
import {
  addMonthsIso,
  classifyExpense,
  computeSheet3Totals,
  expenseFallbackDate,
  previousOpeningFromSheet,
  sheetAmount,
  shouldReplaceOpening,
  utilityPaymentAmount,
  validateSheet3,
  type Sheet3BuildingKey,
  type Sheet3Issue,
  type Sheet3Model,
  type Sheet3Unit,
} from '@/lib/sheet3-ledger';

const BUILDING_PATTERNS: Record<Sheet3BuildingKey, string[]> = {
  apt1: ['%apartment-1%', '%balibago%'],
  apt2: ['%aprtment-2%', '%apartment-2%', '%villasol%'],
};

export function sheet3Tag(model: Sheet3Model): string {
  return `sheet3:${model.periodStart}:${model.periodEnd}`;
}

interface BuildingRow {
  id: string;
  name: string;
}

interface RoomRow {
  id: string;
  room_number: string;
  monthly_rate: string | null;
  room_status: string | null;
}

interface AppContext {
  buildings: Partial<Record<Sheet3BuildingKey, BuildingRow>>;
  rooms: Record<Sheet3BuildingKey, Map<string, RoomRow>>;
}

async function loadContext(): Promise<AppContext> {
  const context: AppContext = { buildings: {}, rooms: { apt1: new Map(), apt2: new Map() } };
  for (const key of ['apt1', 'apt2'] as const) {
    const building = await pool.query<BuildingRow>(
      `SELECT id::text, name FROM buildings
       WHERE COALESCE(is_active, true) AND lower(trim(name)) LIKE ANY($1::text[])
       ORDER BY created_at ASC
       LIMIT 1`,
      [BUILDING_PATTERNS[key]]
    );
    if (!building.rows[0]) continue;
    context.buildings[key] = building.rows[0];
    const rooms = await pool.query<RoomRow>(
      `SELECT id::text, room_number, monthly_rate::text, room_status
       FROM rooms
       WHERE building_id = $1::uuid AND COALESCE(is_active, true)`,
      [building.rows[0].id]
    );
    for (const room of rooms.rows) context.rooms[key].set(room.room_number.trim().toLowerCase(), room);
  }
  return context;
}

function buildingName(key: Sheet3BuildingKey): string {
  return key === 'apt1' ? 'Balibago' : 'Villasol';
}

export interface Sheet3ImportOptions {
  /**
   * A later cycle is loaded onto leases that are already there. The first sheet (an empty
   * building) still refuses to run while any lease exists.
   */
  allowExistingLeases?: boolean;
}

/** The day the unit's rent falls due, which is also the day its lease "started" in the month before. */
export function assumedLeaseStart(unit: Sheet3Unit, model: Sheet3Model): string {
  if (unit.newTenantOn) return unit.newTenantOn;
  const day = Number((unit.dueDate || unit.rentPaidOn || model.periodStart).slice(8, 10)) || 1;
  const monthBefore = addMonthsIso(model.periodStart.slice(0, 7) + '-01', -1);
  const [year, month] = monthBefore.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

function dayBefore(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/**
 * A date the sheet wrote outside the cycle still belongs in this cycle: the office added the
 * row to this sheet. Keep it on the last day inside the cycle, and say what the sheet wrote.
 */
function dateInsideCycle(iso: string | null, model: Sheet3Model): { date: string; sheetNote: string } {
  if (!iso || (iso >= model.periodStart && iso <= model.periodEnd)) {
    return { date: iso && iso >= model.periodStart ? iso : model.periodEnd, sheetNote: '' };
  }
  const date = iso > model.periodEnd ? model.periodEnd : model.periodStart;
  return { date, sheetNote: ` (sheet date ${iso})` };
}

function refundFromNote(note: string | null): number | null {
  if (!note || !/refund/i.test(note)) return null;
  return sheetAmount(note.replace(/^.*?(\d[\d,]*(?:\.\d+)?).*$/, '$1'));
}

/** Move out a tenant the sheet shows as vacant, and record a refund when the note names one. */
async function alignVacancies(
  model: Sheet3Model,
  context: AppContext,
  tag: string,
  result: ImportResult
): Promise<void> {
  for (const unit of model.units) {
    if (!unit.vacant) continue;
    const room = context.rooms[unit.building].get(unit.room.toLowerCase());
    if (!room) continue;
    const active = await pool.query<{ tenant_id: string; start_date: string }>(
      `SELECT tenant_id::text, start_date::text
       FROM tenant_room_assignments
       WHERE room_id = $1::uuid AND assignment_status = 'active'
       ORDER BY start_date DESC
       LIMIT 1`,
      [room.id]
    );
    const lease = active.rows[0];
    // A lease that starts after this cycle is the next tenant. This cycle stays vacant.
    if (lease && lease.start_date <= model.periodEnd) {
      const endDate =
        unit.vacantOn && unit.vacantOn >= lease.start_date && unit.vacantOn <= model.periodEnd
          ? unit.vacantOn
          : dayBefore(model.periodStart);
      try {
        await moveOutUnit({
          roomId: room.id,
          endDate: endDate < lease.start_date ? lease.start_date : endDate,
          note: unit.vacantNote || `Vacant on the ${model.periodStart} to ${model.periodEnd} sheet`,
        });
      } catch (error) {
        if (!(error instanceof UnitLeaseError) || error.code !== 'no_active_lease') throw error;
      }
      result.vacantUnits += 1;
    }

    const refund = refundFromNote(unit.vacantNote);
    if (!refund || !lease) continue;
    const already = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM deposit_ledger
       WHERE tenant_id = $1::uuid AND transaction_type = 'refund' AND amount = $2
         AND description ILIKE $3`,
      [lease.tenant_id, refund, `%[${tag}]%`]
    );
    if (Number(already.rows[0]?.n) > 0) continue;
    const on = unit.vacantOn && unit.vacantOn <= model.periodEnd ? unit.vacantOn : model.periodEnd;
    await pool.query(
      `INSERT INTO deposit_ledger (tenant_id, amount, transaction_type, description, transaction_date)
       VALUES ($1::uuid, $2, 'refund', $3, $4::date)`,
      [lease.tenant_id, refund, `Deposit refunded at move-out (${unit.vacantNote}) [${tag}]`, dateInsideCycle(on, model).date]
    );
    result.depositLedger += 1;
  }
}

/**
 * Record one sheet amount. A matching payment already dated after this cycle (the office entered
 * it in the next month) is moved into the cycle instead of being copied. A smaller "part payment"
 * already inside the cycle is removed so it does not sit on top of the sheet's figure.
 */
async function recordCash(
  params: {
    tenantId: string;
    assignmentId: string;
    roomId: string;
    amount: number;
    type: 'rent' | 'advance' | 'deposit' | 'utility';
    method?: 'cash' | 'cheque';
    paidOn: string;
    dueOn: string;
    notes: string;
  },
  model: Sheet3Model,
  tag: string
): Promise<{ id: string; reused: boolean }> {
  const kept = dateInsideCycle(params.paidOn, model);
  if (params.type === 'rent') {
    const parts = await pool.query<{ id: string }>(
      `SELECT id::text FROM payments
       WHERE tenant_id = $1::uuid AND payment_type = 'rent'
         AND payment_date BETWEEN $2::date AND $3::date
         AND payment_status IN ('paid', 'completed', 'confirmed')
         AND amount < $4
         AND notes ILIKE '%part payment%'
         AND notes NOT ILIKE '%[sheet3:%'`,
      [params.tenantId, model.periodStart, model.periodEnd, params.amount]
    );
    for (const row of parts.rows) await deletePayment(row.id);
  }

  // Only a move-in payment dated after the cycle is this sheet's money entered on the lease
  // start. A later "Marked paid" rent stays in the month it was paid.
  const existing = await pool.query<{ id: string }>(
    `SELECT id::text FROM payments
     WHERE tenant_id = $1::uuid AND payment_type = $2 AND amount = $3
       AND payment_status IN ('paid', 'completed', 'confirmed')
       AND payment_date > $4::date
       AND notes ILIKE '%move-in%'
       AND COALESCE(notes, '') NOT ILIKE '%[sheet3:%'
       AND COALESCE(notes, '') NOT ILIKE '%[ledger:%'
     ORDER BY payment_date ASC
     LIMIT 1`,
    [params.tenantId, params.type, params.amount, model.periodEnd]
  );
  if (existing.rows[0]) {
    const id = existing.rows[0].id;
    await pool.query(
      `UPDATE payments
       SET payment_date = $2::date,
           due_date = $3::date,
           room_id = COALESCE(room_id, $4::uuid),
           assignment_id = COALESCE(assignment_id, $5::uuid),
           notes = notes || $6
       WHERE id = $1::uuid`,
      [id, kept.date, dateInsideCycle(params.dueOn, model).date, params.roomId, params.assignmentId, ` [${tag}]${kept.sheetNote}`]
    );
    if (params.type === 'deposit') {
      await pool.query(
        `UPDATE deposit_ledger
         SET transaction_date = $3::date,
             description = CASE
               WHEN description ILIKE $4 THEN description
               ELSE description || ' [' || $5 || ']'
             END
         WHERE tenant_id = $1::uuid AND transaction_type = 'deposit' AND amount = $2
           AND transaction_date > $6::date
           AND COALESCE(description, '') NOT ILIKE '%[sheet3:%'`,
        [params.tenantId, params.amount, kept.date, `%[${tag}]%`, tag, model.periodEnd]
      );
    }
    return { id, reused: true };
  }

  const id = await insertPayment(
    { ...params, paidOn: kept.date, dueOn: dateInsideCycle(params.dueOn, model).date, notes: `${params.notes}${kept.sheetNote}` },
    tag
  );
  return { id, reused: false };
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

export interface PreflightResult {
  issues: Sheet3Issue[];
  totals: ReturnType<typeof computeSheet3Totals>;
  plan: ImportPlan;
}

export interface ImportPlan {
  leases: number;
  payments: number;
  depositLedger: number;
  utilityBills: number;
  expenses: number;
  vacantUnits: number;
}

export function planSheet3(model: Sheet3Model): ImportPlan {
  const occupied = model.units.filter((unit) => unit.occupied);
  let payments = 0;
  let ledger = 0;
  for (const unit of occupied) {
    if ((unit.rentPaid ?? 0) > 0) payments += 1;
    for (const amount of [unit.advance, unit.deposit, unit.utilityDeposit]) {
      if (amount) payments += 1;
    }
    ledger += [unit.deposit, unit.utilityDeposit].filter(Boolean).length;
    if (utilityPaymentAmount(unit.electric) > 0) payments += 1;
    if (utilityPaymentAmount(unit.water) > 0) payments += 1;
    if (/used\s+all\s+deposit/i.test(unit.statusText || '')) ledger += 3;
  }
  if (model.declared.hardwareCheque) payments += 1;
  return {
    leases: occupied.length,
    payments,
    depositLedger: ledger,
    utilityBills: model.units.reduce((total, unit) => total + (unit.electric ? 1 : 0) + (unit.water ? 1 : 0), 0),
    expenses: model.expenses.length + (model.declared.cashAllowance ? 1 : 0),
    vacantUnits: model.units.filter((unit) => unit.vacant).length,
  };
}

export async function preflightSheet3(
  model: Sheet3Model,
  options: Sheet3ImportOptions = {}
): Promise<PreflightResult> {
  const context = await loadContext();
  const issues: Sheet3Issue[] = [];
  const add = (level: Sheet3Issue['level'], code: string, message: string) => issues.push({ level, code, message });

  const unitRates: Partial<Record<Sheet3BuildingKey, Record<string, number>>> = {};
  for (const key of ['apt1', 'apt2'] as const) {
    if (!context.buildings[key]) {
      add('error', 'building_missing', `${buildingName(key)} is not set up in the app.`);
      continue;
    }
    unitRates[key] = {};
    for (const room of context.rooms[key].values()) {
      const rate = Number(room.monthly_rate) || 0;
      if (rate > 0) unitRates[key]![normalizeRoomLabel(room.room_number)] = rate;
    }
  }

  const sheet = validateSheet3(model, { unitRates });
  issues.push(...sheet.issues);

  const tag = sheet3Tag(model);
  for (const unit of model.units) {
    const key = unit.building;
    const room = context.rooms[key].get(unit.room.toLowerCase());
    if (context.buildings[key] && !room) {
      add('error', 'room_missing', `${buildingName(key)} ${unit.room} is in the sheet but not in the app.`);
      continue;
    }
    if (unit.occupied && room && !(Number(room.monthly_rate) > 0)) {
      add('error', 'unit_without_rent', `${buildingName(key)} ${unit.room} has no rent set, so a lease cannot be made.`);
    }
  }

  // Units in the app the sheet does not mention.
  for (const key of ['apt1', 'apt2'] as const) {
    const inSheet = new Set(model.units.filter((u) => u.building === key).map((u) => u.room.toLowerCase()));
    for (const room of context.rooms[key].values()) {
      if (!inSheet.has(room.room_number.trim().toLowerCase())) {
        add('warn', 'room_not_in_sheet', `${buildingName(key)} ${room.room_number} is in the app but not in the sheet. It is left empty.`);
      }
    }
  }

  const buildingIds = (['apt1', 'apt2'] as const).map((key) => context.buildings[key]?.id).filter(Boolean) as string[];
  if (buildingIds.length) {
    const leases = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n
       FROM tenant_room_assignments a JOIN rooms r ON r.id = a.room_id
       WHERE r.building_id = ANY($1::uuid[]) AND a.assignment_status = 'active'`,
      [buildingIds]
    );
    if (!options.allowExistingLeases && Number(leases.rows[0]?.n) > 0) {
      add('error', 'leases_exist', `${leases.rows[0].n} active leases already exist in these buildings. Clean the data first.`);
    }
    const tagged = await pool.query<{ n: string }>(
      `SELECT (
         (SELECT COUNT(*) FROM payments WHERE notes ILIKE $1) +
         (SELECT COUNT(*) FROM utility_bills WHERE notes ILIKE $1) +
         (SELECT COUNT(*) FROM expenses WHERE notes ILIKE $1)
       )::text AS n`,
      [`%[${tag}]%`]
    );
    if (Number(tagged.rows[0]?.n) > 0) {
      add('error', 'already_imported', `This sheet is already imported (${tagged.rows[0].n} tagged rows). Clean the data first.`);
    }
  }

  return { issues, totals: sheet.totals, plan: planSheet3(model) };
}

function normalizeRoomLabel(roomNumber: string): string {
  const text = roomNumber.trim();
  if (/^store$/i.test(text)) return 'Store';
  if (/^admin$/i.test(text)) return 'Admin';
  const digits = text.match(/\d+/)?.[0];
  return digits ? `Unit ${Number(digits)}` : text;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export interface ImportResult {
  leases: number;
  standInTenants: number;
  payments: number;
  depositLedger: number;
  utilityBills: number;
  expenses: number;
  vacantUnits: number;
  /** Balibago's previous collection saved from the sheet, or null when the sheet has none. */
  previousCollection: number | null;
}

async function insertPayment(
  params: {
    tenantId: string;
    assignmentId: string;
    roomId: string;
    amount: number;
    type: 'rent' | 'advance' | 'deposit' | 'utility';
    method?: 'cash' | 'cheque';
    paidOn: string;
    dueOn: string;
    notes: string;
  },
  tag: string
): Promise<string> {
  const res = await pool.query<{ id: string }>(
    `INSERT INTO payments (
       tenant_id, assignment_id, room_id, amount, payment_type, payment_method,
       payment_date, due_date, payment_status, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::date,'paid',$9)
     RETURNING id::text`,
    [
      params.tenantId,
      params.assignmentId,
      params.roomId,
      params.amount,
      params.type,
      params.method ?? 'cash',
      params.paidOn,
      params.dueOn,
      `${params.notes} [${tag}]`,
    ]
  );
  return res.rows[0].id;
}

export async function importSheet3(
  model: Sheet3Model,
  options: Sheet3ImportOptions = {}
): Promise<ImportResult> {
  const preflight = await preflightSheet3(model, options);
  const errors = preflight.issues.filter((issue) => issue.level === 'error');
  if (errors.length) {
    throw new Error(`Import refused: ${errors.length} problems.\n${errors.map((e) => `- ${e.message}`).join('\n')}`);
  }

  const context = await loadContext();
  const tag = sheet3Tag(model);
  const result: ImportResult = {
    leases: 0,
    standInTenants: 0,
    payments: 0,
    depositLedger: 0,
    utilityBills: 0,
    expenses: 0,
    vacantUnits: 0,
    previousCollection: null,
  };

  if (options.allowExistingLeases) {
    await alignVacancies(model, context, tag, result);
  }

  for (const unit of model.units) {
    const building = context.buildings[unit.building]!;
    const room = context.rooms[unit.building].get(unit.room.toLowerCase())!;
    const name = `${buildingName(unit.building)} ${unit.room}`;

    let tenantId: string | null = null;
    let assignmentId: string | null = null;

    if (unit.occupied) {
      const lease = await ensureLeaseForUnit({
        roomId: room.id,
        startDate: assumedLeaseStart(unit, model),
        note: unit.newTenantOn
          ? `New tenant from Sheet3 [${tag}]`
          : `From Sheet3: move-in date not on the sheet, assumed from the rent due day [${tag}]`,
      });
      tenantId = lease.tenantId;
      assignmentId = lease.assignmentId;
      result.leases += lease.created ? 1 : 0;
      result.standInTenants += lease.placeholder ? 1 : 0;

      if (unit.advance || unit.deposit || unit.utilityDeposit) {
        await pool.query(
          `UPDATE tenant_room_assignments
           SET deposit_paid = COALESCE($1, deposit_paid),
               advance_paid = COALESCE($2, advance_paid),
               utility_deposit_paid = COALESCE($3, utility_deposit_paid),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $4::uuid`,
          [unit.deposit ?? null, unit.advance ?? null, unit.utilityDeposit ?? null, assignmentId]
        );
      }
    } else if (unit.vacant && room.room_status !== 'maintenance') {
      // A lease that starts after this cycle is the next tenant. Leave that room occupied.
      const cleared = await pool.query(
        `UPDATE rooms SET room_status = 'vacant', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1::uuid
           AND NOT EXISTS (
             SELECT 1 FROM tenant_room_assignments
             WHERE room_id = $1::uuid AND assignment_status = 'active'
           )
         RETURNING id`,
        [room.id]
      );
      if (cleared.rows.length) result.vacantUnits += 1;
    }

    // Meter bills belong to the unit, vacant or not.
    const paidOn = dateInsideCycle(unit.rentPaidOn, model).date;
    for (const [type, bill] of [['electricity', unit.electric], ['water', unit.water]] as const) {
      if (!bill || bill.billed <= 0) continue;
      // Unpaid meters stay unpaid, including vacant units, Admin, and a new tenant's first bills.
      const settled = bill.paid != null && bill.paid + 0.01 >= bill.billed;
      await pool.query(
        `INSERT INTO utility_bills (
           building_id, room_id, utility_type, provider_name,
           billing_period_start, billing_period_end, due_date,
           amount, bill_status, allocation_method, notes
         ) VALUES ($1::uuid,$2::uuid,$3,$4,$5::date,$6::date,$7::date,$8,$9,'SUBMETERED',$10)`,
        [
          building.id,
          room.id,
          type,
          type === 'electricity' ? 'Electric utility' : 'Water utility',
          model.periodStart,
          model.periodEnd,
          unit.dueDate ?? model.periodEnd,
          bill.billed,
          settled ? 'paid' : 'pending',
          `${name} ${type}${unit.vacant ? ' (vacant unit)' : ''} [${tag}]`,
        ]
      );
      result.utilityBills += 1;

      const paid = utilityPaymentAmount(bill);
      if (unit.occupied && paid > 0 && tenantId && assignmentId) {
        await insertPayment(
          {
            tenantId,
            assignmentId,
            roomId: room.id,
            amount: paid,
            type: 'utility',
            paidOn,
            dueOn: unit.dueDate ?? model.periodEnd,
            notes: `${type} bill - ${unit.room}`,
          },
          tag
        );
        result.payments += 1;
      }
    }

    if (!unit.occupied || !tenantId || !assignmentId) continue;

    if ((unit.rentPaid ?? 0) > 0 && unit.rentPaidOn) {
      await recordCash(
        {
          tenantId,
          assignmentId,
          roomId: room.id,
          amount: unit.rentPaid!,
          type: 'rent',
          paidOn: unit.rentPaidOn,
          dueOn: unit.dueDate ?? unit.rentPaidOn,
          notes: `Rent - ${unit.room}`,
        },
        model,
        tag
      );
      result.payments += 1;
    }

    // New tenant: advance, security deposit and utility deposit, paid on the move-in date.
    const moveIn = unit.newTenantOn;
    if (moveIn) {
      for (const [type, amount, label] of [
        ['advance', unit.advance, '1-month advance'],
        ['deposit', unit.deposit, 'Security deposit'],
        ['deposit', unit.utilityDeposit, 'Utility deposit'],
      ] as const) {
        if (!amount) continue;
        const recorded = await recordCash(
          { tenantId, assignmentId, roomId: room.id, amount, type, paidOn: moveIn, dueOn: moveIn, notes: `${label} - ${unit.room}` },
          model,
          tag
        );
        result.payments += 1;
        if (type === 'advance' && !recorded.reused) {
          // The advance is next cycle's rent. A credit lets that invoice close without collecting it again.
          await pool.query(
            `INSERT INTO tenant_credits (tenant_id, amount, source, payment_id, description, status)
             SELECT $1::uuid, $2, 'excess_payment', $3::uuid, $4, 'available'
             WHERE NOT EXISTS (SELECT 1 FROM tenant_credits WHERE payment_id = $3::uuid)`,
            [tenantId, amount, recorded.id, `Advance rent at move-in [${tag}]`]
          );
        }
        if (type === 'deposit' && !recorded.reused) {
          await pool.query(
            `INSERT INTO deposit_ledger (tenant_id, amount, transaction_type, payment_id, description, transaction_date)
             VALUES ($1::uuid,$2,'deposit',$3::uuid,$4,$5::date)`,
            [tenantId, amount, recorded.id, `${label} - ${name} [${tag}]`, dateInsideCycle(moveIn, model).date]
          );
          result.depositLedger += 1;
        } else if (type === 'deposit' && recorded.reused) {
          result.depositLedger += 1;
        }
      }
    }

    // "USED ALL DEPOSIT": two months of rent were taken from a two-month deposit, no cash.
    if (/used\s+all\s+deposit/i.test(unit.statusText || '') && unit.dueDate) {
      const rent = Number(room.monthly_rate) || 0;
      const earlier = addMonthsIso(unit.dueDate, -1);
      const entries: Array<[string, number, string, string]> = [
        ['deposit', rent * 2, earlier, `Security deposit - ${name}`],
        ['applied', rent, earlier, `Deposit applied to rent (sheet: "${unit.statusText}")`],
        ['applied', rent, unit.dueDate, `Deposit applied to rent (sheet: "${unit.statusText}")`],
      ];
      for (const [type, amount, on, description] of entries) {
        await pool.query(
          `INSERT INTO deposit_ledger (tenant_id, amount, transaction_type, description, transaction_date)
           VALUES ($1::uuid,$2,$3,$4,$5::date)`,
          [tenantId, amount, type, `${description} [${tag}]`, on]
        );
        result.depositLedger += 1;
      }
    }
  }

  // Hardware rental cheque: the Store's, not allocated to rent.
  if (model.declared.hardwareCheque) {
    const store = context.rooms.apt1.get('store');
    const lease = store
      ? await pool.query<{ id: string; tenant_id: string }>(
          `SELECT id::text, tenant_id::text FROM tenant_room_assignments
           WHERE room_id = $1::uuid AND assignment_status = 'active' LIMIT 1`,
          [store.id]
        )
      : null;
    if (store && lease?.rows[0]) {
      await insertPayment(
        {
          tenantId: lease.rows[0].tenant_id,
          assignmentId: lease.rows[0].id,
          roomId: store.id,
          amount: model.declared.hardwareCheque,
          type: 'rent',
          method: 'cheque',
          paidOn: model.hardwareChequeOn ?? model.periodEnd,
          dueOn: model.hardwareChequeOn ?? model.periodEnd,
          notes: 'Hardware Rental Fee cheque',
        },
        tag
      );
      result.payments += 1;
    }
  }

  // Expenses and the cash allowance.
  const fallbackDate = expenseFallbackDate(model);
  const addExpense = async (item: { date: string | null; description: string; amount: number }, forced?: { category: string; vendor: string }) => {
    const info = classifyExpense(item.description);
    const target = info.building === 'apt2' ? context.buildings.apt2! : context.buildings.apt1!;
    const room = info.room ? context.rooms[info.building === 'apt2' ? 'apt2' : 'apt1'].get(info.room.toLowerCase()) : null;
    const category = forced?.category ?? info.category;
    const kept = item.date ? dateInsideCycle(item.date, model) : { date: fallbackDate, sheetNote: '' };
    const recurring = isMonthlyByDefault(category) || buildingUtilityKind({ category, description: info.description }) != null;
    await pool.query(
      `INSERT INTO expenses (
         building_id, room_id, category, description, amount,
         expense_date, vendor_name, expense_status, notes, payment_method, is_recurring
       ) VALUES ($1::uuid,$2,$3,$4,$5,$6::date,$7,'paid',$8,'cash',$9)`,
      [
        target.id,
        room?.id ?? null,
        category,
        info.description,
        item.amount,
        kept.date,
        forced?.vendor ?? info.vendor,
        `Monthly expenses ${model.periodStart} to ${model.periodEnd}${kept.sheetNote} [${tag}]`,
        recurring,
      ]
    );
    result.expenses += 1;
  };
  for (const item of model.expenses) await addExpense(item);
  if (model.declared.cashAllowance) {
    await addExpense(
      { date: model.periodEnd, description: 'Ima Cash Allowance', amount: model.declared.cashAllowance },
      { category: 'cash_allowance', vendor: 'Ima' }
    );
  }

  result.previousCollection = await syncPreviousCollection(model, context);

  invalidateDashboardCache();
  return result;
}

/**
 * The sheet's Previous Total Collection is Balibago's running total. Save it as that apartment's
 * opening balance, as of the day before the cycle, so Previous collection on the dashboard matches
 * the sheet. A later sheet replaces it. An older sheet leaves a newer balance alone.
 */
async function syncPreviousCollection(model: Sheet3Model, context: AppContext): Promise<number | null> {
  const opening = previousOpeningFromSheet(model.declared, model.periodStart);
  const building = context.buildings.apt1;
  if (!opening || !building) return null;

  const existing = await pool.query<{ as_of: string; amount: string }>(
    `SELECT as_of_date::text AS as_of, amount::text AS amount
     FROM collection_opening_balances
     WHERE building_id = $1::uuid`,
    [building.id]
  );
  const row = existing.rows[0];
  const existingAsOf = row?.as_of ? row.as_of.slice(0, 10) : null;
  if (row && !shouldReplaceOpening(existingAsOf, opening.asOfDate)) return Number(row.amount);
  if (existingAsOf === opening.asOfDate && Math.abs(Number(row.amount) - opening.amount) < 0.01) {
    return opening.amount;
  }

  await saveOpeningBalance({
    buildingId: building.id,
    amount: opening.amount,
    asOfDate: opening.asOfDate,
    source: 'sheet',
    sourceLabel: `Sheet ${model.periodStart} to ${model.periodEnd}`,
    startDate: model.periodStart,
    endDate: model.periodEnd,
  });
  return opening.amount;
}

// ---------------------------------------------------------------------------
// Verify what was saved
// ---------------------------------------------------------------------------

export interface VerifyCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export async function verifySheet3Import(model: Sheet3Model): Promise<VerifyCheck[]> {
  const context = await loadContext();
  const tag = `%[${sheet3Tag(model)}]%`;
  const totals = computeSheet3Totals(model);
  const checks: VerifyCheck[] = [];
  const check = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

  for (const key of ['apt1', 'apt2'] as const) {
    const building = context.buildings[key];
    if (!building) {
      check(`${buildingName(key)} exists`, false, 'building not found');
      continue;
    }
    const leases = await pool.query<{
      room_number: string;
      rate: string | null;
      unit_rate: string | null;
      status: string | null;
      tenant: string;
      start_date: string;
    }>(
      `SELECT r.room_number, a.monthly_rate::text AS rate, r.monthly_rate::text AS unit_rate, r.room_status AS status,
              concat_ws(' ', t.first_name, t.last_name) AS tenant, a.start_date::text AS start_date
       FROM tenant_room_assignments a
       JOIN rooms r ON r.id = a.room_id
       JOIN tenants t ON t.id = a.tenant_id
       WHERE r.building_id = $1::uuid AND a.assignment_status = 'active'`,
      [building.id]
    );
    const leased = new Map<string, { count: number; start: string }>();
    for (const row of leases.rows) {
      const keyName = row.room_number.toLowerCase();
      const current = leased.get(keyName);
      leased.set(keyName, { count: (current?.count ?? 0) + 1, start: row.start_date });
    }

    const occupied = model.units.filter((u) => u.building === key && u.occupied);
    const vacant = model.units.filter((u) => u.building === key && u.vacant);
    const missing = occupied.filter((u) => leased.get(u.room.toLowerCase())?.count !== 1).map((u) => u.room);
    // A vacant unit may keep a lease only when that lease starts after this cycle.
    const extra = vacant
      .filter((u) => {
        const row = leased.get(u.room.toLowerCase());
        return row != null && row.start <= model.periodEnd;
      })
      .map((u) => u.room);
    check(
      `${buildingName(key)}: one active lease per occupied unit (${occupied.length})`,
      missing.length === 0,
      missing.length ? `missing or duplicate: ${missing.join(', ')}` : `${occupied.length} occupied`
    );
    check(`${buildingName(key)}: no lease on a vacant unit`, extra.length === 0, extra.length ? extra.join(', ') : 'none');
    const wrongRate = leases.rows.filter((row) => Number(row.rate) !== Number(row.unit_rate)).map((row) => row.room_number);
    check(`${buildingName(key)}: lease rent equals unit rent`, wrongRate.length === 0, wrongRate.length ? wrongRate.join(', ') : 'all equal');
    const notOccupied = leases.rows.filter((row) => row.status !== 'occupied').map((row) => row.room_number);
    check(`${buildingName(key)}: leased units are marked occupied`, notOccupied.length === 0, notOccupied.length ? notOccupied.join(', ') : 'all occupied');

    const cash = await pool.query<{ total: string; orphan: string }>(
      `SELECT COALESCE(SUM(p.amount) FILTER (WHERE p.payment_method <> 'cheque'), 0)::text AS total,
              COUNT(*) FILTER (WHERE p.room_id IS NULL OR p.assignment_id IS NULL)::text AS orphan
       FROM payments p JOIN rooms r ON r.id = p.room_id
       WHERE r.building_id = $1::uuid AND p.notes ILIKE $2 AND p.payment_status = 'paid'`,
      [building.id, tag]
    );
    const expected = key === 'apt1' ? totals.apt1Collection : totals.apt2Collection;
    check(`${buildingName(key)}: cash saved equals the sheet's collection`, near(Number(cash.rows[0].total), expected), `saved ${cash.rows[0].total}, sheet ${expected}`);
    check(`${buildingName(key)}: every payment has a unit and a lease`, Number(cash.rows[0].orphan) === 0, `${cash.rows[0].orphan} without`);

    const bills = await pool.query<{ electric: string; water: string }>(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE utility_type = 'electricity'), 0)::text AS electric,
              COALESCE(SUM(amount) FILTER (WHERE utility_type = 'water'), 0)::text AS water
       FROM utility_bills WHERE building_id = $1::uuid AND notes ILIKE $2`,
      [building.id, tag]
    );
    const rows = model.units.filter((u) => u.building === key);
    const electric = rows.reduce((total, u) => total + (u.electric?.billed ?? 0), 0);
    const water = rows.reduce((total, u) => total + (u.water?.billed ?? 0), 0);
    check(
      `${buildingName(key)}: meter bills saved equal the sheet's rows`,
      near(Number(bills.rows[0].electric), electric) && near(Number(bills.rows[0].water), water),
      `electric ${bills.rows[0].electric}/${electric}, water ${bills.rows[0].water}/${water}`
    );
  }

  const expenses = await pool.query<{ expenses: string; allowance: string }>(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE category <> 'cash_allowance'), 0)::text AS expenses,
            COALESCE(SUM(amount) FILTER (WHERE category = 'cash_allowance'), 0)::text AS allowance
     FROM expenses WHERE notes ILIKE $1`,
    [tag]
  );
  check('Expenses saved equal the sheet total', near(Number(expenses.rows[0].expenses), model.declared.totalExpenses ?? -1), `saved ${expenses.rows[0].expenses}, sheet ${model.declared.totalExpenses}`);
  check('Cash allowance saved', near(Number(expenses.rows[0].allowance), model.declared.cashAllowance ?? 0), `saved ${expenses.rows[0].allowance}`);

  const cheque = await pool.query<{ total: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS total FROM payments WHERE notes ILIKE $1 AND payment_method = 'cheque'`,
    [tag]
  );
  check('Hardware cheque saved', near(Number(cheque.rows[0].total), model.declared.hardwareCheque ?? 0), `saved ${cheque.rows[0].total}`);

  const open = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM payments WHERE payment_status <> 'paid' AND notes ILIKE $1`,
    [tag]
  );
  check('No imported payment is left pending', Number(open.rows[0].n) === 0, `${open.rows[0].n} pending`);

  // The page the office reads, for the same cycle.
  const { getApartmentRecords } = await import('@/lib/services/apartment-records-service');
  const records = await getApartmentRecords({ month: model.monthKey });
  const s = records.summary as unknown as Record<string, number>;
  const depositExpected = model.units.reduce((total, u) => total + (u.occupied ? (u.deposit ?? 0) + (u.utilityDeposit ?? 0) : 0), 0);
  const electricAll = model.units.reduce((total, u) => total + (u.electric?.billed ?? 0), 0);
  const waterAll = model.units.reduce((total, u) => total + (u.water?.billed ?? 0), 0);
  const pairs: Array<[string, number | undefined, number | null | undefined]> = [
    ['Apartment records: total collection', s.collection, model.declared.totalCollection],
    ['Apartment records: expenses', s.expenses, model.declared.totalExpenses],
    ['Apartment records: cash allowance', s.cashAllowance, model.declared.cashAllowance],
    ['Apartment records: hardware cheque', s.cheque, model.declared.hardwareCheque],
    ['Apartment records: net income', s.netIncome, model.declared.netAfterExpenses],
    ['Apartment records: grand total', s.grandTotal, model.declared.grandTotal],
    ['Apartment records: deposits collected', s.depositCollected, depositExpected],
    ['Apartment records: electric billed', s.electricTotal, electricAll],
    ['Apartment records: water billed', s.waterTotal, waterAll],
    ['Apartment records: occupied units', s.occupiedUnits, totals.occupied.apt1Units + (totals.occupied.apt1Store ? 1 : 0) + totals.occupied.apt2Units],
    ['Apartment records: new tenants', s.newTenantUnits, model.units.filter((u) => u.newTenantOn).length],
  ];
  for (const [name, actual, expected] of pairs) {
    check(name, actual != null && expected != null && near(Number(actual), Number(expected)), `app ${actual}, sheet ${expected}`);
  }

  if (model.declared.previousCollection != null) {
    check(
      'Apartment records: previous collection',
      near(records.runningTotals.previous, model.declared.previousCollection),
      `app ${records.runningTotals.previous}, sheet ${model.declared.previousCollection}`
    );
  }

  return checks;
}
