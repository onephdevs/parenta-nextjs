/**
 * Reads the "Previous Total Collection" figure off the apartment records sheet.
 *
 * The sheet ends each apartment's block with three lines:
 *
 *   Aprt-1 Balibago Collection =        170,340
 *   Previous Total Collection =       5,980,891
 *   Over All Collection =             6,151,231
 *
 * The previous figure is typed by hand and cannot be rebuilt from payments, so it is imported once
 * as an opening balance. The other two lines are returned too, so the preview can show whether the
 * sheet adds up and how it compares with the system.
 *
 * Pure functions only: no database, no file access.
 */

export type OpeningBuildingKey = 'balibago' | 'villasol';

export interface SheetOpeningFinding {
  buildingKey: OpeningBuildingKey | null;
  /** The heading found above the previous line, for example "Aprt-1 Balibago Collection =". */
  heading: string;
  previous: number;
  /** The sheet's own collection for its cycle, when the heading line carries it. */
  cycle: number | null;
  /** The sheet's own overall figure, when it follows. */
  overall: number | null;
  /** 1-based row of the previous line, so the admin can find it in the file. */
  row: number;
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function amountOf(text: string): number | null {
  const cleaned = String(text || '').replace(/[₱,\s]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '—') return null;
  const value = Number(cleaned);
  return Number.isFinite(value) && value >= 0 ? round2(value) : null;
}

function firstAmountAfter(cells: string[], index: number): number | null {
  for (let i = index + 1; i < cells.length; i += 1) {
    const value = amountOf(cells[i]);
    if (value != null) return value;
  }
  return null;
}

export function buildingKeyFromText(text: string): OpeningBuildingKey | null {
  const upper = String(text || '').toUpperCase();
  if (upper.includes('BALIBAGO') || /APRT?MENT-?\s*1\b/.test(upper)) return 'balibago';
  if (upper.includes('VILLASOL') || /APRT?MENT-?\s*2\b/.test(upper)) return 'villasol';
  return null;
}

/** Cells and quoted fields as a spreadsheet would split them. Handles commas inside quotes. */
export function parseCsvGrid(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * Every "Previous Total Collection" line in the grid, with the apartment it belongs to. One entry
 * per apartment: if the sheet repeats a building, the first one wins.
 */
export function findOpeningBalancesInGrid(grid: string[][]): SheetOpeningFinding[] {
  const findings: SheetOpeningFinding[] = [];
  const seen = new Set<string>();

  for (let r = 0; r < grid.length; r += 1) {
    const cells = (grid[r] || []).map((cell) => String(cell ?? '').trim());
    const at = cells.findIndex((cell) => /previous\s+total\s+collection/i.test(cell));
    if (at < 0) continue;
    const previous = firstAmountAfter(cells, at);
    if (previous == null) continue;

    let heading = '';
    let cycle: number | null = null;
    for (let back = r - 1; back >= Math.max(0, r - 6); back -= 1) {
      const above = (grid[back] || []).map((cell) => String(cell ?? '').trim());
      const idx = above.findIndex((cell) => /collection\s*=/i.test(cell) && !/previous|over\s*all|total/i.test(cell));
      if (idx >= 0) {
        heading = above[idx];
        cycle = firstAmountAfter(above, idx);
        break;
      }
    }

    let overall: number | null = null;
    for (let next = r + 1; next <= Math.min(grid.length - 1, r + 3); next += 1) {
      const below = (grid[next] || []).map((cell) => String(cell ?? '').trim());
      const idx = below.findIndex((cell) => /over\s*all\s+collection/i.test(cell));
      if (idx >= 0) {
        overall = firstAmountAfter(below, idx);
        break;
      }
    }

    const buildingKey = buildingKeyFromText(heading);
    const key = buildingKey || `row-${r}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({ buildingKey, heading, previous, cycle, overall, row: r + 1 });
  }
  return findings;
}

/** True when the sheet's own arithmetic holds: previous + collection = overall. */
export function sheetAddsUp(finding: SheetOpeningFinding): boolean | null {
  if (finding.cycle == null || finding.overall == null) return null;
  return Math.abs(round2(finding.previous + finding.cycle) - finding.overall) < 0.01;
}

/** The day before a cycle starts: the date an opening balance stands as of. */
export function dayBefore(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - 1));
  return date.toISOString().slice(0, 10);
}
