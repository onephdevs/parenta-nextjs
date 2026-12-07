/**
 * Reads the office's "Alfonso Apartment - Sheet3" (the Jun 16 - Jul 15 cash ledger) and checks it.
 *
 * Apartment 1 (Balibago) is on the left, Apartment 2 (Villasol) in the middle, and the month's
 * expenses and totals run down the right. Each unit is a short block of rows:
 *
 *   Unit 1 | due date | amount paid | date paid
 *          | Electric Bill | paid | | electric billed | water billed
 *          | Water Bill    | paid
 *
 * A new tenant has "New Tenant" in the due-date cell and advance / deposit rows underneath. A
 * vacant unit has a VACANT row with its meter bills.
 *
 * Pure functions only: no database, no file access. The same checks run before the import (on the
 * sheet alone) and after it (against what was saved), so a wrong total is caught either way.
 */

import { dayBefore, parseCsvGrid } from '@/lib/collection-opening-sheet';

export type Sheet3BuildingKey = 'apt1' | 'apt2';

export interface Sheet3Bill {
  /** What the meter bill was. */
  billed: number;
  /** What the sheet shows as paid; null when nothing is recorded under Amount Paid. */
  paid: number | null;
}

export interface Sheet3Unit {
  building: Sheet3BuildingKey;
  /** "Unit 5", "Store" or "Admin" - the same spelling the app uses for the room. */
  room: string;
  vacant: boolean;
  /** Anyone paying rent, a new tenant, or one living on their deposit. */
  occupied: boolean;
  dueDate: string | null;
  rentPaid: number | null;
  rentPaidOn: string | null;
  newTenantOn: string | null;
  advance: number | null;
  deposit: number | null;
  utilityDeposit: number | null;
  /** Text typed in the amount cell instead of a number, for example "USED ALL DEPOSIT TILL AUG. 4". */
  statusText: string | null;
  /** Text typed on a VACANT row, for example "moved out with refund 8,426". */
  vacantNote: string | null;
  /** The date on that VACANT row, when the sheet gives one. */
  vacantOn: string | null;
  electric: Sheet3Bill | null;
  water: Sheet3Bill | null;
  /** 1-based sheet rows this unit was read from, so a problem can be found in the file. */
  rows: number[];
}

export interface Sheet3Expense {
  /** Null when the sheet leaves the date empty. */
  date: string | null;
  description: string;
  amount: number;
  row: number;
}

export interface Sheet3Declared {
  apt1Collection: number | null;
  apt2Collection: number | null;
  totalCollection: number | null;
  previousCollection: number | null;
  overallCollection: number | null;
  totalExpenses: number | null;
  netAfterExpenses: number | null;
  cashAllowance: number | null;
  afterAllowance: number | null;
  hardwareCheque: number | null;
  grandTotal: number | null;
  apt1: { occupied: number | null; vacant: number | null; hasStore: boolean };
  apt2: { occupied: number | null; vacant: number | null };
  billed: {
    apt1: { electric: number | null; water: number | null };
    apt2: { electric: number | null; water: number | null };
  };
}

export interface Sheet3Model {
  periodStart: string;
  periodEnd: string;
  /** "2026-07": the month containing the cycle end, which is how the app names the cycle. */
  monthKey: string;
  units: Sheet3Unit[];
  expenses: Sheet3Expense[];
  hardwareChequeOn: string | null;
  declared: Sheet3Declared;
}

export interface Sheet3Issue {
  level: 'error' | 'warn' | 'info';
  code: string;
  message: string;
}

export interface Sheet3Totals {
  apt1Collection: number;
  apt2Collection: number;
  totalCollection: number;
  totalExpenses: number;
  netAfterExpenses: number;
  afterAllowance: number;
  grandTotal: number;
  occupied: { apt1Units: number; apt1Store: boolean; apt2Units: number };
  vacant: { apt1Units: number; apt2Units: number };
}

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function sheetAmount(text: string | undefined | null): number | null {
  const cleaned = String(text ?? '').replace(/[₱,\s]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '—') return null;
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? round2(value) : null;
}

/** "15-Jul-26" -> "2026-07-15". Anything else -> null. */
export function sheetDate(text: string | undefined | null): string | null {
  const match = String(text ?? '').trim().match(/^(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*[-\s](\d{2}|\d{4})$/);
  if (!match) return null;
  const month = MONTHS[match[2].toLowerCase()];
  if (!month) return null;
  const day = Number(match[1]);
  if (day < 1 || day > 31) return null;
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  return `${year}-${month}-${String(day).padStart(2, '0')}`;
}

function cell(grid: string[][], row: number, col: number): string {
  return String(grid[row]?.[col] ?? '').trim();
}

function blockIsEmpty(grid: string[][], row: number, base: number): boolean {
  for (let c = base; c <= base + 5; c += 1) if (cell(grid, row, c)) return false;
  return true;
}

const UNIT_LABEL = /^(unit\s*\d+|store|admin)$/i;

function normalizeRoom(label: string): string {
  const text = label.trim();
  if (/^store$/i.test(text)) return 'Store';
  if (/^admin$/i.test(text)) return 'Admin';
  const digits = text.match(/\d+/)?.[0] ?? '';
  return `Unit ${Number(digits)}`;
}

// ---------------------------------------------------------------------------
// One building's block of units
// ---------------------------------------------------------------------------

function readBlock(grid: string[][], building: Sheet3BuildingKey, base: number): Sheet3Unit[] {
  const units: Sheet3Unit[] = [];

  for (let r = 0; r < grid.length; r += 1) {
    const label = cell(grid, r, base);
    if (!UNIT_LABEL.test(label)) continue;

    const room = normalizeRoom(label);
    const isAdmin = room === 'Admin';

    // A VACANT row can sit directly above the unit's own row ("moved out with refund ...").
    const above = r > 0 ? cell(grid, r - 1, base) : '';
    const vacantAbove = /^vacant$/i.test(above);
    const vacantNote = vacantAbove ? cell(grid, r - 1, base + 2) || null : null;
    const vacantOn = vacantAbove ? sheetDate(cell(grid, r - 1, base + 1)) : null;

    // The unit's rows run to the first empty row or the next unit.
    const rowIndexes = [r];
    for (let k = r + 1; k < grid.length; k += 1) {
      if (blockIsEmpty(grid, k, base)) break;
      const next = cell(grid, k, base);
      if (UNIT_LABEL.test(next) || /collection\s*=/i.test(next)) break;
      rowIndexes.push(k);
    }

    const labelOf = (row: number) => cell(grid, row, base + 1);
    // Rows with a label are the unit's lines. The ones without are the sheet's own sub-totals,
    // except under ADMIN, whose single line has no label.
    const lines = rowIndexes.filter((row) => row === r || labelOf(row) || isAdmin);

    let electricRow: number | null = null;
    let waterRow: number | null = null;
    let advance: number | null = null;
    let deposit: number | null = null;
    let utilityDeposit: number | null = null;
    let vacantMark = false;
    for (const row of lines) {
      const text = labelOf(row);
      if (/^electric\s*bill/i.test(text)) electricRow = row;
      else if (/^water\s*bill/i.test(text)) waterRow = row;
      else if (/advance/i.test(text)) advance = sheetAmount(cell(grid, row, base + 2));
      else if (/utility\s*deposit/i.test(text)) utilityDeposit = sheetAmount(cell(grid, row, base + 2));
      else if (/deposit/i.test(text)) deposit = sheetAmount(cell(grid, row, base + 2));
      else if (/^vacant/i.test(text)) vacantMark = true;
    }

    const firstText = labelOf(r);
    const isNew = /new\s*tenant/i.test(firstText);
    const dueDate = sheetDate(firstText);
    const rentCell = cell(grid, r, base + 2);
    const rentPaid = sheetAmount(rentCell);
    const rentPaidOn = isNew ? null : sheetDate(cell(grid, r, base + 3));
    const newTenantOn = isNew ? sheetDate(cell(grid, r, base + 3)) : null;
    const statusText = rentCell && rentPaid == null && !sheetDate(rentCell) ? rentCell : null;

    const numberIn = (rows: number[], col: number): number | null => {
      for (const row of rows) {
        const value = sheetAmount(cell(grid, row, col));
        if (value != null) return value;
      }
      return null;
    };

    // Meter bills. The Electric Bill row carries the billed electric and water in the two
    // right-hand columns; some units spell them out on the rows instead.
    let billedElectric: number | null;
    let billedWater: number | null;
    let paidElectric: number | null = null;
    let paidWater: number | null = null;
    if (isAdmin) {
      const rows = lines.filter((row) => row !== r);
      billedElectric = numberIn(rows, base + 4);
      billedWater = numberIn(rows, base + 5);
    } else if (electricRow != null) {
      billedElectric =
        sheetAmount(cell(grid, electricRow, base + 4)) ?? sheetAmount(cell(grid, electricRow, base + 2));
      billedWater =
        sheetAmount(cell(grid, electricRow, base + 5)) ??
        (waterRow != null
          ? sheetAmount(cell(grid, waterRow, base + 2)) ?? sheetAmount(cell(grid, waterRow, base + 4))
          : null);
      paidElectric = sheetAmount(cell(grid, electricRow, base + 2));
      paidWater = waterRow != null ? sheetAmount(cell(grid, waterRow, base + 2)) : null;
    } else {
      billedElectric = numberIn(lines, base + 4);
      billedWater = numberIn(lines, base + 5);
      paidWater = waterRow != null ? sheetAmount(cell(grid, waterRow, base + 2)) : null;
    }

    const occupied =
      !isAdmin && (isNew || (rentPaid != null && rentPaid > 0) || /used\s+all\s+deposit/i.test(statusText || ''));
    const vacant = !occupied && !isAdmin && (vacantMark || vacantAbove || billedElectric != null);

    units.push({
      building,
      room,
      vacant,
      occupied,
      dueDate,
      rentPaid,
      rentPaidOn,
      newTenantOn,
      advance,
      deposit,
      utilityDeposit,
      statusText,
      vacantNote,
      vacantOn,
      electric: billedElectric != null ? { billed: billedElectric, paid: paidElectric } : null,
      water: billedWater != null ? { billed: billedWater, paid: paidWater } : null,
      rows: [...(vacantAbove ? [r] : []), ...rowIndexes.map((row) => row + 1)],
    });
  }

  return units;
}

// ---------------------------------------------------------------------------
// Right-hand block: expenses and totals
// ---------------------------------------------------------------------------

const EXPENSE_DATE = 14;
const EXPENSE_TEXT = 15;
const EXPENSE_AMOUNT = 16;

function readExpenses(grid: string[][]): { expenses: Sheet3Expense[]; totalRow: number } {
  const expenses: Sheet3Expense[] = [];
  let totalRow = -1;
  for (let r = 0; r < grid.length; r += 1) {
    const text = cell(grid, r, EXPENSE_TEXT);
    if (/total\s+expenses/i.test(text)) {
      totalRow = r;
      break;
    }
    const amount = sheetAmount(cell(grid, r, EXPENSE_AMOUNT));
    if (!text || amount == null) continue;
    expenses.push({
      date: sheetDate(cell(grid, r, EXPENSE_DATE)),
      description: text.replace(/\s+/g, ' '),
      amount,
      row: r + 1,
    });
  }
  return { expenses, totalRow };
}

function findPeriod(grid: string[][]): { start: string; end: string } | null {
  const header = grid.map((row) => row.join(' ')).find((line) => /rental fee dated/i.test(line)) ?? '';
  const match = header.match(/dated\s*:?\s*([A-Za-z]{3})[a-z]*\.?\s*(\d{1,2})\s*to\s*([A-Za-z]{3})[a-z]*\.?\s*(\d{1,2})/i);
  if (!match) return null;
  const startMonth = MONTHS[match[1].toLowerCase()];
  const endMonth = MONTHS[match[3].toLowerCase()];
  if (!startMonth || !endMonth) return null;
  // The sheet does not print the year in the heading; take it from the first date in the sheet.
  let year = 0;
  for (const row of grid) {
    for (const value of row) {
      const iso = sheetDate(value);
      if (iso) {
        year = Number(iso.slice(0, 4));
        break;
      }
    }
    if (year) break;
  }
  if (!year) return null;
  const startYear = Number(startMonth) > Number(endMonth) ? year - 1 : year;
  return {
    start: `${startYear}-${startMonth}-${match[2].padStart(2, '0')}`,
    end: `${year}-${endMonth}-${match[4].padStart(2, '0')}`,
  };
}

function readDeclared(grid: string[][], totalRow: number): { declared: Sheet3Declared; chequeOn: string | null } {
  const declared: Sheet3Declared = {
    apt1Collection: null,
    apt2Collection: null,
    totalCollection: null,
    previousCollection: null,
    overallCollection: null,
    totalExpenses: totalRow >= 0 ? sheetAmount(cell(grid, totalRow, EXPENSE_AMOUNT)) : null,
    netAfterExpenses: null,
    cashAllowance: null,
    afterAllowance: null,
    hardwareCheque: null,
    grandTotal: null,
    apt1: { occupied: null, vacant: null, hasStore: false },
    apt2: { occupied: null, vacant: null },
    billed: {
      apt1: { electric: null, water: null },
      apt2: { electric: null, water: null },
    },
  };
  let chequeOn: string | null = null;

  for (let r = 0; r < grid.length; r += 1) {
    const left = cell(grid, r, 0);
    const middle = cell(grid, r, 7);
    if (/balibago collection\s*=/i.test(left)) declared.apt1Collection = sheetAmount(cell(grid, r, 2));
    if (/previous total collection/i.test(left)) declared.previousCollection = sheetAmount(cell(grid, r, 2));
    if (/over\s*all collection/i.test(left)) declared.overallCollection = sheetAmount(cell(grid, r, 2));
    if (/villasol collection\s*=/i.test(middle)) declared.apt2Collection = sheetAmount(cell(grid, r, 9));

    // The sheet's own meter totals sit on the row above the "Electric / Water" heading.
    if (/^electri/i.test(cell(grid, r + 1, 4)) && blockIsEmptyBefore(grid, r, 0, 4)) {
      declared.billed.apt1 = {
        electric: sheetAmount(cell(grid, r, 4)),
        water: sheetAmount(cell(grid, r, 5)),
      };
    }
    if (/^electri/i.test(cell(grid, r + 1, 11)) && blockIsEmptyBefore(grid, r, 7, 11)) {
      declared.billed.apt2 = {
        electric: sheetAmount(cell(grid, r, 11)),
        water: sheetAmount(cell(grid, r, 12)),
      };
    }
  }

  // Right-hand column of totals and the occupancy text.
  let currentBuilding: Sheet3BuildingKey | null = null;
  let pending: 'net' | 'afterAllowance' | null = null;
  const start = totalRow >= 0 ? totalRow : 0;
  for (let r = start; r < grid.length; r += 1) {
    const text = cell(grid, r, EXPENSE_TEXT);
    const amount = sheetAmount(cell(grid, r, EXPENSE_AMOUNT));

    if (!text && amount != null && pending) {
      if (pending === 'net') declared.netAfterExpenses = amount;
      else declared.afterAllowance = amount;
      pending = null;
      continue;
    }
    if (!text && amount != null && !pending && declared.totalCollection == null && declared.apt2Collection != null) {
      // The unlabeled figure under the two collection lines is their sum.
      declared.totalCollection = amount;
      continue;
    }
    if (!text) continue;

    if (/^apartment-?\s*1/i.test(text)) currentBuilding = 'apt1';
    else if (/^aprt?ment-?\s*2/i.test(text)) currentBuilding = 'apt2';
    const occupancy = text.match(/occupied\s*-\s*(\d+)\s*units?(.*)$/i);
    if (occupancy && currentBuilding) {
      const count = Number(occupancy[1]);
      if (currentBuilding === 'apt1') {
        declared.apt1.occupied = count;
        declared.apt1.hasStore = /store/i.test(occupancy[2]);
      } else declared.apt2.occupied = count;
    }
    const vacancy = text.match(/^vacant\s*-\s*(\d+)\s*units?/i);
    if (vacancy && currentBuilding) {
      if (currentBuilding === 'apt1') declared.apt1.vacant = Number(vacancy[1]);
      else declared.apt2.vacant = Number(vacancy[1]);
    }

    if (/^collection\s+aprt?-?\s*1/i.test(text) && amount != null) declared.apt1Collection ??= amount;
    else if (/^collection\s+aprt?-?\s*2/i.test(text) && amount != null) declared.apt2Collection ??= amount;
    else if (/^total\s+collection/i.test(text)) declared.totalCollection = amount ?? declared.totalCollection;
    else if (/^less\s+expenses/i.test(text)) pending = 'net';
    else if (/ima\s+cash\s+allowance/i.test(text)) {
      declared.cashAllowance = amount;
      pending = 'afterAllowance';
    } else if (/hardware\s+rental\s+fee/i.test(text)) {
      declared.hardwareCheque = amount;
      const month = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})/i);
      if (month) chequeOn = `${month[1].toLowerCase()}:${month[2].padStart(2, '0')}`;
    } else if (/^grand\s+total/i.test(text)) declared.grandTotal = amount;
  }

  return { declared, chequeOn };
}

/** True when the cells between `from` and `to` (exclusive) are empty on this row. */
function blockIsEmptyBefore(grid: string[][], row: number, from: number, to: number): boolean {
  for (let c = from; c < to; c += 1) if (cell(grid, row, c)) return false;
  return sheetAmount(cell(grid, row, to)) != null;
}

// ---------------------------------------------------------------------------
// Whole sheet
// ---------------------------------------------------------------------------

export class Sheet3ParseError extends Error {}

export function parseSheet3(text: string): Sheet3Model {
  const grid = parseCsvGrid(text);
  const period = findPeriod(grid);
  if (!period) {
    throw new Sheet3ParseError('Could not find the period ("Rental Fee Dated : Jun. 16 to Jul. 15") or any date in the sheet.');
  }

  const units = [...readBlock(grid, 'apt1', 0), ...readBlock(grid, 'apt2', 7)];
  const { expenses, totalRow } = readExpenses(grid);
  const { declared, chequeOn } = readDeclared(grid, totalRow);

  let hardwareChequeOn: string | null = null;
  if (chequeOn) {
    const [month, day] = chequeOn.split(':');
    const monthNumber = MONTHS[month];
    const year = Number(period.end.slice(0, 4));
    hardwareChequeOn = `${year}-${monthNumber}-${day}`;
  }

  return {
    periodStart: period.start,
    periodEnd: period.end,
    monthKey: period.end.slice(0, 7),
    units,
    expenses,
    hardwareChequeOn,
    declared,
  };
}

// ---------------------------------------------------------------------------
// Totals and checks
// ---------------------------------------------------------------------------

export function utilityPaymentAmount(bill: Sheet3Bill | null): number {
  return bill && bill.paid != null && bill.paid > 0 ? bill.paid : 0;
}

/** Cash collected from a unit in the period: rent, advance, deposits and the utilities paid. */
export function unitCollection(unit: Sheet3Unit): number {
  if (!unit.occupied) return 0;
  return round2(
    (unit.rentPaid ?? 0) +
      (unit.advance ?? 0) +
      (unit.deposit ?? 0) +
      (unit.utilityDeposit ?? 0) +
      utilityPaymentAmount(unit.electric) +
      utilityPaymentAmount(unit.water)
  );
}

export function computeSheet3Totals(model: Sheet3Model): Sheet3Totals {
  const sum = (building: Sheet3BuildingKey) =>
    round2(model.units.filter((unit) => unit.building === building).reduce((total, unit) => total + unitCollection(unit), 0));
  const apt1Collection = sum('apt1');
  const apt2Collection = sum('apt2');
  const totalCollection = round2(apt1Collection + apt2Collection);
  const totalExpenses = round2(model.expenses.reduce((total, item) => total + item.amount, 0));
  const netAfterExpenses = round2(totalCollection - totalExpenses);
  const allowance = model.declared.cashAllowance ?? 0;
  const cheque = model.declared.hardwareCheque ?? 0;
  const afterAllowance = round2(netAfterExpenses - allowance);
  return {
    apt1Collection,
    apt2Collection,
    totalCollection,
    totalExpenses,
    netAfterExpenses,
    afterAllowance,
    grandTotal: round2(afterAllowance + cheque),
    occupied: {
      apt1Units: model.units.filter((u) => u.building === 'apt1' && u.occupied && u.room.startsWith('Unit')).length,
      apt1Store: model.units.some((u) => u.building === 'apt1' && u.occupied && u.room === 'Store'),
      apt2Units: model.units.filter((u) => u.building === 'apt2' && u.occupied).length,
    },
    vacant: {
      apt1Units: model.units.filter((u) => u.building === 'apt1' && u.vacant && u.room.startsWith('Unit')).length,
      apt2Units: model.units.filter((u) => u.building === 'apt2' && u.vacant).length,
    },
  };
}

const BILL_TOTAL_NOTE =
  "The sheet's total adds its summary column only, so it skips bills written on the Electric Bill / Water Bill rows (for Balibago that is the Store's electric and the water of Units 21-26, Unit 29 and the Store, and it counts Unit 26's water in the electric column). Each unit's bills follow its own rows here.";

const APT1_UNIT_COUNT = 30;
const APT2_UNIT_COUNT = 10;

function formatMoney(value: number | null | undefined): string {
  if (value == null) return 'missing';
  return `₱${value.toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;
}

function sameMoney(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a == null || b == null) return false;
  return Math.abs(a - b) < 0.01;
}

export function addMonthsIso(iso: string, months: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

/**
 * Checks the sheet on its own: units, dates, and that its totals add up. Errors block the import.
 * `unitRates` (room -> monthly rate by building) adds the rent check when the app's units are known.
 */
export function validateSheet3(
  model: Sheet3Model,
  options: { unitRates?: Partial<Record<Sheet3BuildingKey, Record<string, number>>> } = {}
): { issues: Sheet3Issue[]; totals: Sheet3Totals } {
  const issues: Sheet3Issue[] = [];
  const add = (level: Sheet3Issue['level'], code: string, message: string) => issues.push({ level, code, message });
  const totals = computeSheet3Totals(model);
  const d = model.declared;
  const label = (unit: Sheet3Unit) => `${unit.building === 'apt1' ? 'Balibago' : 'Villasol'} ${unit.room}`;

  // Units present once each.
  const seen = new Set<string>();
  for (const unit of model.units) {
    const key = `${unit.building}:${unit.room}`;
    if (seen.has(key)) add('error', 'duplicate_unit', `${label(unit)} appears twice (sheet rows ${unit.rows.join(', ')}).`);
    seen.add(key);
  }
  const expected: Array<[Sheet3BuildingKey, string]> = [
    ...Array.from({ length: APT1_UNIT_COUNT }, (_, i): [Sheet3BuildingKey, string] => ['apt1', `Unit ${i + 1}`]),
    ['apt1', 'Store'],
    ['apt1', 'Admin'],
    ...Array.from({ length: APT2_UNIT_COUNT }, (_, i): [Sheet3BuildingKey, string] => ['apt2', `Unit ${i + 1}`]),
  ];
  for (const [building, room] of expected) {
    if (!seen.has(`${building}:${room}`)) {
      add('error', 'missing_unit', `${building === 'apt1' ? 'Balibago' : 'Villasol'} ${room} is not in the sheet.`);
    }
  }

  // Each unit's own figures.
  for (const unit of model.units) {
    const name = label(unit);
    if (unit.vacant && (unit.rentPaid || unit.advance || unit.deposit || unit.utilityDeposit)) {
      add('error', 'vacant_with_payment', `${name} is vacant but has a payment (sheet rows ${unit.rows.join(', ')}).`);
    }
    if (unit.occupied && !unit.vacant) {
      if ((unit.rentPaid ?? 0) > 0 && !unit.rentPaidOn) {
        add('error', 'rent_without_date', `${name} has rent paid but no date paid (sheet rows ${unit.rows.join(', ')}).`);
      }
      if (unit.rentPaidOn && !(unit.rentPaid && unit.rentPaid > 0)) {
        add('error', 'date_without_rent', `${name} has a date paid but no amount (sheet rows ${unit.rows.join(', ')}).`);
      }
      if (unit.newTenantOn === null && unit.advance == null && unit.deposit == null && unit.rentPaid == null && !unit.statusText) {
        add('error', 'occupied_without_figures', `${name} looks occupied but has nothing paid (sheet rows ${unit.rows.join(', ')}).`);
      }
      if ((unit.advance != null || unit.deposit != null || unit.utilityDeposit != null) && !unit.newTenantOn) {
        add('error', 'deposit_without_date', `${name} has an advance or deposit but no move-in date (sheet rows ${unit.rows.join(', ')}).`);
      }
    }
    for (const iso of [unit.rentPaidOn, unit.newTenantOn]) {
      if (iso && (iso < model.periodStart || iso > model.periodEnd)) {
        add('warn', 'date_outside_period', `${name}: ${iso} is outside ${model.periodStart} to ${model.periodEnd}.`);
      }
    }
    for (const [kind, bill] of [['electric', unit.electric], ['water', unit.water]] as const) {
      if (bill && bill.paid != null && bill.paid > bill.billed + 0.01) {
        add('error', 'bill_overpaid', `${name} ${kind}: paid ${formatMoney(bill.paid)} is more than billed ${formatMoney(bill.billed)}.`);
      }
    }

    const rate = options.unitRates?.[unit.building]?.[unit.room];
    if (rate && unit.occupied && unit.rentPaid != null && unit.rentPaid > 0) {
      if (unit.rentPaid > rate + 0.01) {
        add('error', 'rent_above_rate', `${name}: paid ${formatMoney(unit.rentPaid)} is above the unit rent ${formatMoney(rate)}.`);
      } else if (unit.rentPaid < rate - 0.01) {
        add('warn', 'partial_rent', `${name}: paid ${formatMoney(unit.rentPaid)} of ${formatMoney(rate)} (partial rent).`);
      }
    }
    if (unit.statusText) {
      add('warn', 'status_text', `${name}: "${unit.statusText}" is text, not an amount. It is recorded as a deposit used for rent.`);
    }
    if (unit.occupied) {
      for (const [kind, bill] of [['electric', unit.electric], ['water', unit.water]] as const) {
        if (bill && (bill.paid == null || bill.paid + 0.01 < bill.billed)) {
          add('info', 'utility_unpaid', `${name} ${kind}: ${formatMoney(bill.billed)} billed, ${formatMoney(bill.paid ?? 0)} paid. Stays open.`);
        }
      }
    }
  }

  // Occupancy against the sheet's own count. "26 UNITS & STORE" counts the store in the
  // number; "25 UNITS & STORE" counts numbered units only and names the store beside it.
  const apt1CountMatches =
    d.apt1.occupied == null ||
    d.apt1.occupied === totals.occupied.apt1Units ||
    (d.apt1.hasStore && d.apt1.occupied === totals.occupied.apt1Units + 1);
  if (!apt1CountMatches) {
    add('error', 'occupancy_apt1', `Balibago: sheet says ${d.apt1.occupied} units occupied, the rows show ${totals.occupied.apt1Units}.`);
  }
  if (d.apt1.hasStore && !totals.occupied.apt1Store) add('error', 'store_missing', 'Sheet says the Store is occupied, but it has no rent paid.');
  if (d.apt1.vacant != null && d.apt1.vacant !== totals.vacant.apt1Units) {
    add('error', 'vacancy_apt1', `Balibago: sheet says ${d.apt1.vacant} units vacant, the rows show ${totals.vacant.apt1Units}.`);
  }
  if (d.apt2.occupied != null && d.apt2.occupied !== totals.occupied.apt2Units) {
    add('error', 'occupancy_apt2', `Villasol: sheet says ${d.apt2.occupied} units occupied, the rows show ${totals.occupied.apt2Units}.`);
  }
  if (d.apt2.vacant != null && d.apt2.vacant !== totals.vacant.apt2Units) {
    add('error', 'vacancy_apt2', `Villasol: sheet says ${d.apt2.vacant} units vacant, the rows show ${totals.vacant.apt2Units}.`);
  }

  // Money against the sheet's own totals.
  const compare = (code: string, name: string, computed: number, declared: number | null, level: 'error' | 'warn' = 'error') => {
    if (declared == null) {
      add('warn', `${code}_missing`, `${name}: the sheet has no total to check against.`);
    } else if (!sameMoney(computed, declared)) {
      add(level, code, `${name}: rows add up to ${formatMoney(computed)}, the sheet says ${formatMoney(declared)} (difference ${formatMoney(round2(computed - declared))}).`);
    }
  };
  compare('collection_apt1', 'Balibago collection', totals.apt1Collection, d.apt1Collection);
  compare('collection_apt2', 'Villasol collection', totals.apt2Collection, d.apt2Collection);
  compare('collection_total', 'Total collection', totals.totalCollection, d.totalCollection);
  compare('expenses_total', 'Total expenses', totals.totalExpenses, d.totalExpenses);
  compare('net_after_expenses', 'Collection less expenses', totals.netAfterExpenses, d.netAfterExpenses);
  compare('after_allowance', 'After the cash allowance', totals.afterAllowance, d.afterAllowance);
  compare('grand_total', 'Grand total', totals.grandTotal, d.grandTotal);

  if (d.previousCollection != null && d.apt1Collection != null && d.overallCollection != null) {
    if (!sameMoney(d.previousCollection + d.apt1Collection, d.overallCollection)) {
      add('warn', 'overall_collection', `Previous ${formatMoney(d.previousCollection)} + Balibago ${formatMoney(d.apt1Collection)} is not the sheet's overall ${formatMoney(d.overallCollection)}.`);
    }
  }

  // Meter bills against the sheet's own bill totals.
  for (const building of ['apt1', 'apt2'] as const) {
    const rows = model.units.filter((unit) => unit.building === building);
    const electric = round2(rows.reduce((total, unit) => total + (unit.electric?.billed ?? 0), 0));
    const water = round2(rows.reduce((total, unit) => total + (unit.water?.billed ?? 0), 0));
    const declaredBills = d.billed[building];
    const name = building === 'apt1' ? 'Balibago' : 'Villasol';
    if (declaredBills.electric != null && !sameMoney(electric, declaredBills.electric)) {
      add('warn', `billed_electric_${building}`, `${name} electric bills add up to ${formatMoney(electric)}, the sheet's own total is ${formatMoney(declaredBills.electric)}. ${BILL_TOTAL_NOTE}`);
    }
    if (declaredBills.water != null && !sameMoney(water, declaredBills.water)) {
      add('warn', `billed_water_${building}`, `${name} water bills add up to ${formatMoney(water)}, the sheet's own total is ${formatMoney(declaredBills.water)}. ${BILL_TOTAL_NOTE}`);
    }
  }

  // Expenses.
  const undated = model.expenses.filter((item) => !item.date);
  if (undated.length) {
    add('warn', 'expense_without_date', `${undated.length} expenses have no date on the sheet. They are dated ${expenseFallbackDate(model)}, the last day of the first month of the cycle.`);
  }
  for (const item of model.expenses) {
    if (item.date && (item.date < model.periodStart || item.date > model.periodEnd)) {
      add('warn', 'expense_outside_period', `Expense "${item.description}" is dated ${item.date}, outside the period.`);
    }
  }
  if (model.hardwareChequeOn == null && d.hardwareCheque) {
    add('warn', 'cheque_date', `Hardware cheque has no readable date. It is dated ${model.periodEnd}.`);
  }

  return { issues, totals };
}

/**
 * The sheet's "Previous Total Collection" is Balibago's running total, typed in by hand.
 * It stands the day before this cycle, and it replaces that apartment's opening balance on import.
 */
export function previousOpeningFromSheet(
  declared: { previousCollection: number | null },
  periodStart: string
): { amount: number; asOfDate: string } | null {
  if (declared.previousCollection == null) return null;
  return { amount: declared.previousCollection, asOfDate: dayBefore(periodStart) };
}

/** A later sheet replaces the opening. An older sheet must not roll a newer balance backward. */
export function shouldReplaceOpening(existingAsOf: string | null, sheetAsOf: string): boolean {
  if (!existingAsOf) return true;
  return sheetAsOf >= existingAsOf.slice(0, 10);
}

/** Where an expense with no date goes: the last day of the first month of the cycle. */
export function expenseFallbackDate(model: Sheet3Model): string {
  const [year, month] = model.periodStart.split('-').map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Expense classification
// ---------------------------------------------------------------------------

export interface ClassifiedExpense {
  category: string;
  building: Sheet3BuildingKey | 'both';
  room: string | null;
  vendor: string | null;
  /** The sheet text, with "(shared Balibago & Villasol)" added when it covers both. */
  description: string;
}

export function classifyExpense(description: string): ClassifiedExpense {
  const text = description.toLowerCase();
  const balibago = /balibago|aprt?\s*-?\s*1\b/.test(text);
  const villasol = /villasol|aprt?\s*-?\s*2\b|surveyor/.test(text);
  const building: ClassifiedExpense['building'] = balibago && !villasol ? 'apt1' : villasol && !balibago ? 'apt2' : 'both';

  let category = 'other';
  let vendor: string | null = null;
  if (/ima\s+cash\s+allowance/.test(text)) category = 'cash_allowance';
  else if (/refund/.test(text)) category = 'refund';
  else if (/salary/.test(text)) category = 'staff_salary';
  else if (/garbage/.test(text)) {
    category = 'garbage_collection';
    vendor = 'Garbage collector';
  } else if (/diesel/.test(text)) {
    category = 'fuel_diesel';
    vendor = 'Diesel';
  } else if (/electric\s+bill/.test(text)) vendor = 'Electric utility';
  else if (/water\s+bill/.test(text)) vendor = 'Water utility';
  else if (/surveyor\s+lunch|food|lunch/.test(text)) category = 'food_allowance';
  else if (/surveyor/.test(text)) vendor = 'Surveyor';
  else if (/clean/.test(text)) category = 'cleaning';
  else if (/pvc|bul[bd]|gripo|gripu|repair|maint/.test(text)) category = 'maintenance';

  const roomMatch = text.match(/unit\s*(\d+)/);
  const room = roomMatch && building !== 'both' ? `Unit ${Number(roomMatch[1])}` : null;
  const clean = description
    .replace(/\s+/g, ' ')
    .replace(/maitenace/i, 'maintenance')
    .replace(/\bbuld\b/i, 'Bulb')
    .replace(/\bgripu\b/i, 'Gripo')
    .trim();

  return {
    category,
    building,
    room,
    vendor,
    description: building === 'both' && !/shared/i.test(clean) ? `${clean} (shared Balibago & Villasol)` : clean,
  };
}
