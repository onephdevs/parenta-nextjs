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
import { invalidateDashboardCache } from '@/lib/cache/memory-cache';
import { ensureLeaseForUnit } from '@/lib/services/unit-lease-service';
import {
  addMonthsIso,
  classifyExpense,
  computeSheet3Totals,
  expenseFallbackDate,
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

/** The day the unit's rent falls due, which is also the day its lease "started" in the month before. */
export function assumedLeaseStart(unit: Sheet3Unit, model: Sheet3Model): string {
  if (unit.newTenantOn) return unit.newTenantOn;
  const day = Number((unit.dueDate || unit.rentPaidOn || model.periodStart).slice(8, 10)) || 1;
  const monthBefore = addMonthsIso(model.periodStart.slice(0, 7) + '-01', -1);
  const [year, month] = monthBefore.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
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

export async function preflightSheet3(model: Sheet3Model): Promise<PreflightResult> {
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
    if (Number(leases.rows[0]?.n) > 0) {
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

export async function importSheet3(model: Sheet3Model): Promise<ImportResult> {
  const preflight = await preflightSheet3(model);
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
  };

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
      await pool.query(`UPDATE rooms SET room_status = 'vacant', updated_at = CURRENT_TIMESTAMP WHERE id = $1::uuid`, [room.id]);
      result.vacantUnits += 1;
    }

    // Meter bills belong to the unit, vacant or not.
    const paidOn = unit.rentPaidOn ?? model.periodEnd;
    for (const [type, bill] of [['electricity', unit.electric], ['water', unit.water]] as const) {
      if (!bill || bill.billed <= 0) continue;
      const settled = unit.occupied ? bill.paid != null && bill.paid + 0.01 >= bill.billed : true;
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
      await insertPayment(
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
        const paymentId = await insertPayment(
          { tenantId, assignmentId, roomId: room.id, amount, type, paidOn: moveIn, dueOn: moveIn, notes: `${label} - ${unit.room}` },
          tag
        );
        result.payments += 1;
        if (type === 'deposit') {
          await pool.query(
            `INSERT INTO deposit_ledger (tenant_id, amount, transaction_type, payment_id, description, transaction_date)
             VALUES ($1::uuid,$2,'deposit',$3::uuid,$4,$5::date)`,
            [tenantId, amount, paymentId, `${label} - ${name} [${tag}]`, moveIn]
          );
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
    await pool.query(
      `INSERT INTO expenses (
         building_id, room_id, category, description, amount,
         expense_date, vendor_name, expense_status, notes, payment_method
       ) VALUES ($1::uuid,$2,$3,$4,$5,$6::date,$7,'paid',$8,'cash')`,
      [
        target.id,
        room?.id ?? null,
        forced?.category ?? info.category,
        info.description,
        item.amount,
        item.date ?? fallbackDate,
        forced?.vendor ?? info.vendor,
        `Monthly expenses ${model.periodStart} to ${model.periodEnd} [${tag}]`,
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

  invalidateDashboardCache();
  return result;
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
    const leases = await pool.query<{ room_number: string; rate: string | null; unit_rate: string | null; status: string | null; tenant: string }>(
      `SELECT r.room_number, a.monthly_rate::text AS rate, r.monthly_rate::text AS unit_rate, r.room_status AS status,
              concat_ws(' ', t.first_name, t.last_name) AS tenant
       FROM tenant_room_assignments a
       JOIN rooms r ON r.id = a.room_id
       JOIN tenants t ON t.id = a.tenant_id
       WHERE r.building_id = $1::uuid AND a.assignment_status = 'active'`,
      [building.id]
    );
    const leased = new Map<string, number>();
    for (const row of leases.rows) leased.set(row.room_number.toLowerCase(), (leased.get(row.room_number.toLowerCase()) ?? 0) + 1);

    const occupied = model.units.filter((u) => u.building === key && u.occupied);
    const vacant = model.units.filter((u) => u.building === key && !u.occupied);
    const missing = occupied.filter((u) => leased.get(u.room.toLowerCase()) !== 1).map((u) => u.room);
    const extra = vacant.filter((u) => leased.has(u.room.toLowerCase())).map((u) => u.room);
    check(
      `${buildingName(key)}: one active lease per occupied unit (${occupied.length})`,
      missing.length === 0 && leases.rows.length === occupied.length,
      missing.length ? `missing or duplicate: ${missing.join(', ')}` : `${leases.rows.length} leases`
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

  return checks;
}
