/**
 * Opening balance for the running collection total.
 *
 * The office sheet's "Previous Total Collection" is typed in by hand. It is imported once per
 * building here (from the sheet or typed) instead of being hard-coded, saved with its as-of date,
 * source and author, and every change is written to the page history. Payments recorded after the
 * as-of date add to it; payments on or before that date are already inside it.
 */

import ExcelJS from 'exceljs';
import pool from '@/lib/db';
import { invalidateDashboardCache } from '@/lib/cache/memory-cache';
import {
  buildingKeyFromText,
  dayBefore,
  findOpeningBalancesInGrid,
  parseCsvGrid,
  sheetAddsUp,
  type OpeningBuildingKey,
  type SheetOpeningFinding,
} from '@/lib/collection-opening-sheet';
import { getCollectionBefore } from '@/lib/services/collection-history';
import { logApartmentActivity } from '@/lib/services/apartment-records-history';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_AMOUNT = 1_000_000_000;

export class OpeningBalanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpeningBalanceError';
  }
}

export interface OpeningBalance {
  id: string;
  buildingId: string;
  buildingName: string;
  asOfDate: string;
  amount: number;
  source: 'sheet' | 'manual';
  sourceLabel: string | null;
  note: string | null;
  updatedAt: string;
}

export interface OpeningBuilding {
  id: string;
  name: string;
  key: OpeningBuildingKey | null;
}

export interface OpeningPreviewItem {
  buildingKey: OpeningBuildingKey | null;
  /** The system building it matched, or null when the admin must pick one. */
  buildingId: string | null;
  buildingName: string | null;
  heading: string;
  amount: number;
  /** The sheet's own collection for its cycle and overall figure, to check against. */
  sheetCycle: number | null;
  sheetOverall: number | null;
  sheetAddsUp: boolean | null;
  row: number;
  /** Payments the system already holds up to the as-of date, which this figure replaces. */
  coveredByOpening: number;
  /** What the building already has set, so a replacement is visible before saving. */
  existing: { amount: number; asOfDate: string } | null;
}

export interface OpeningPreview {
  fileName: string;
  asOfDate: string;
  items: OpeningPreviewItem[];
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function isoDay(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const date = value instanceof Date ? value : new Date(String(value));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function rowToBalance(row: Record<string, unknown>): OpeningBalance {
  return {
    id: String(row.id),
    buildingId: String(row.building_id),
    buildingName: String(row.building_name),
    asOfDate: isoDay(row.as_of_date),
    amount: round2(Number(row.amount)),
    source: row.source === 'sheet' ? 'sheet' : 'manual',
    sourceLabel: row.source_label ? String(row.source_label) : null,
    note: row.note ? String(row.note) : null,
    updatedAt: new Date(row.updated_at as string).toISOString(),
  };
}

const SELECT_BALANCE = `
  SELECT ob.id, ob.building_id, b.name AS building_name, ob.as_of_date, ob.amount,
         ob.source, ob.source_label, ob.note, ob.updated_at
  FROM collection_opening_balances ob
  JOIN buildings b ON b.id = ob.building_id
`;

export async function listOpeningBalances(): Promise<OpeningBalance[]> {
  try {
    const result = await pool.query(`${SELECT_BALANCE} ORDER BY b.name`);
    return result.rows.map(rowToBalance);
  } catch (error) {
    if ((error as { code?: string })?.code === '42P01') return [];
    throw error;
  }
}

export async function listOpeningBuildings(): Promise<OpeningBuilding[]> {
  const result = await pool.query(`SELECT id, name FROM buildings ORDER BY name`);
  return result.rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    key: buildingKeyFromText(String(row.name)),
  }));
}

/** Every cell of the first worksheet as text, so the same finder reads .xlsx and .csv. */
async function readExcelGrid(buffer: Buffer): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  const grid: string[][] = [];
  for (const sheet of workbook.worksheets) {
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        const value = cell.value as unknown;
        let text = '';
        if (value == null) text = '';
        else if (typeof value === 'object' && value !== null && 'result' in value) {
          text = String((value as { result?: unknown }).result ?? '');
        } else if (typeof value === 'object' && value !== null && 'richText' in value) {
          text = ((value as { richText: Array<{ text?: string }> }).richText || [])
            .map((part) => part.text || '')
            .join('');
        } else if (value instanceof Date) text = '';
        else text = String(value);
        cells[col - 1] = text;
      });
      grid.push(Array.from(cells, (cell) => cell ?? ''));
    });
  }
  return grid;
}

export async function readSheetGrid(buffer: Buffer, fileName: string): Promise<string[][]> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) return parseCsvGrid(buffer.toString('utf8'));
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) return readExcelGrid(buffer);
  throw new OpeningBalanceError('Upload the apartment records sheet as .xlsx or .csv');
}

/**
 * Read the sheet and show what would be saved, without saving. Each finding is matched to a
 * building, and the preview says how much money the system already holds up to the as-of date,
 * because that is what the opening balance replaces.
 */
export async function previewOpeningBalancesFromSheet(params: {
  buffer: Buffer;
  fileName: string;
  asOfDate: string;
}): Promise<OpeningPreview> {
  if (!ISO_DATE.test(params.asOfDate)) throw new OpeningBalanceError('Choose the date the balance stands as of');
  const grid = await readSheetGrid(params.buffer, params.fileName);
  const findings = findOpeningBalancesInGrid(grid);
  if (findings.length === 0) {
    throw new OpeningBalanceError(
      'No "Previous Total Collection" line was found. Check the file, or type the amount instead.'
    );
  }
  const [buildings, existing] = await Promise.all([listOpeningBuildings(), listOpeningBalances()]);
  const items = await Promise.all(findings.map((finding) => describeFinding(finding, buildings, existing, params.asOfDate)));
  return { fileName: params.fileName, asOfDate: params.asOfDate, items };
}

async function describeFinding(
  finding: SheetOpeningFinding,
  buildings: OpeningBuilding[],
  existing: OpeningBalance[],
  asOfDate: string
): Promise<OpeningPreviewItem> {
  const building = finding.buildingKey ? buildings.find((b) => b.key === finding.buildingKey) : undefined;
  const current = building ? existing.find((e) => e.buildingId === building.id) : undefined;
  return {
    buildingKey: finding.buildingKey,
    buildingId: building?.id ?? null,
    buildingName: building?.name ?? null,
    heading: finding.heading,
    amount: finding.previous,
    sheetCycle: finding.cycle,
    sheetOverall: finding.overall,
    sheetAddsUp: sheetAddsUp(finding),
    row: finding.row,
    coveredByOpening: building ? await paymentsUpTo(building.id, asOfDate) : 0,
    existing: current ? { amount: current.amount, asOfDate: current.asOfDate } : null,
  };
}

/** Cash and cheques the system holds dated on or before the date, in one building. */
export async function paymentsUpTo(buildingId: string, asOfDate: string): Promise<number> {
  const next = new Date(`${asOfDate}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const before = await getCollectionBefore({
    beforeDate: next.toISOString().slice(0, 10),
    buildingId,
    includeOpenings: false,
  });
  return round2(before.previousCash + before.previousCheque);
}

export interface SaveOpeningInput {
  buildingId: string;
  amount: number;
  asOfDate: string;
  source: 'sheet' | 'manual';
  sourceLabel?: string | null;
  note?: string | null;
  actorUserId?: string | null;
  /** The cycle on screen, so the entry shows in that cycle's history. */
  startDate: string;
  endDate: string;
}

export async function saveOpeningBalance(input: SaveOpeningInput): Promise<OpeningBalance> {
  const amount = round2(Number(input.amount));
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) {
    throw new OpeningBalanceError('Enter an amount of zero or more');
  }
  if (!ISO_DATE.test(input.asOfDate)) throw new OpeningBalanceError('Choose the date the balance stands as of');

  const building = await pool.query(`SELECT id, name FROM buildings WHERE id = $1`, [input.buildingId]);
  if (!building.rows[0]) throw new OpeningBalanceError('That apartment was not found');

  const previous = (await pool.query(`${SELECT_BALANCE} WHERE ob.building_id = $1`, [input.buildingId])).rows[0];

  const saved = await pool.query(
    `
    INSERT INTO collection_opening_balances
      (building_id, as_of_date, amount, source, source_label, note, created_by)
    VALUES ($1, $2::date, $3, $4, $5, $6, $7)
    ON CONFLICT (building_id) DO UPDATE SET
      as_of_date = EXCLUDED.as_of_date,
      amount = EXCLUDED.amount,
      source = EXCLUDED.source,
      source_label = EXCLUDED.source_label,
      note = EXCLUDED.note,
      created_by = EXCLUDED.created_by,
      updated_at = NOW()
    RETURNING id
    `,
    [
      input.buildingId,
      input.asOfDate,
      amount,
      input.source,
      input.sourceLabel?.trim() || null,
      input.note?.trim() || null,
      input.actorUserId || null,
    ]
  );
  const row = (await pool.query(`${SELECT_BALANCE} WHERE ob.id = $1`, [saved.rows[0].id])).rows[0];
  const balance = rowToBalance(row);

  invalidateDashboardCache();
  const peso = (v: number) => `₱${v.toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;
  logApartmentActivity({
    actorUserId: input.actorUserId || null,
    actionType: 'apartment.opening_balance_set',
    category: 'payments',
    entityType: 'building',
    entityId: input.buildingId,
    label: `${balance.buildingName} ${peso(amount)}`,
    startDate: input.startDate,
    endDate: input.endDate,
    buildingId: input.buildingId,
    summary: previous
      ? `Opening balance changed from ${peso(Number(previous.amount))} to ${peso(amount)} as of ${input.asOfDate}`
      : `Opening balance ${peso(amount)} as of ${input.asOfDate}${
          balance.sourceLabel ? `, from ${balance.sourceLabel}` : ''
        }`,
    beforeData: previous ? (rowToBalance(previous) as unknown as Record<string, unknown>) : null,
    afterData: balance as unknown as Record<string, unknown>,
    notify: true,
    extra: { amount, asOfDate: input.asOfDate, source: input.source },
  });
  return balance;
}

export async function removeOpeningBalance(params: {
  buildingId: string;
  actorUserId?: string | null;
  startDate: string;
  endDate: string;
}): Promise<boolean> {
  const previous = (await pool.query(`${SELECT_BALANCE} WHERE ob.building_id = $1`, [params.buildingId])).rows[0];
  if (!previous) return false;
  await pool.query(`DELETE FROM collection_opening_balances WHERE building_id = $1`, [params.buildingId]);
  invalidateDashboardCache();
  const balance = rowToBalance(previous);
  logApartmentActivity({
    actorUserId: params.actorUserId || null,
    actionType: 'apartment.opening_balance_removed',
    category: 'payments',
    entityType: 'building',
    entityId: params.buildingId,
    label: balance.buildingName,
    startDate: params.startDate,
    endDate: params.endDate,
    buildingId: params.buildingId,
    summary: `Opening balance of ₱${balance.amount.toLocaleString('en-PH')} removed`,
    beforeData: balance as unknown as Record<string, unknown>,
    notify: true,
  });
  return true;
}

export { dayBefore };
