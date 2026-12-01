/**
 * CSV builders for the Apartment records export. Pure functions: no database, no file access.
 *
 * Units CSV layout. The first row is the header, with the same column names the page's
 * "Import CSV" reads (`building`, `unit`, `electric`, `water`, `electric_status`, `water_status`),
 * plus extra columns that the importer ignores. Below the unit rows come a TOTAL section and an
 * EXPENSE section. Every line in those sections starts with a word that is not a building, so the
 * importer skips them. The file can be saved from Excel and imported again to restore meter bills.
 *
 * Cells are safe to open in Excel: text that starts with = + - @ is prefixed with a quote so it can
 * never run as a formula, and the file starts with a UTF-8 byte order mark so names and the peso
 * sign display correctly.
 */

import type {
  ApartmentExpenseItem,
  ApartmentRecordsData,
  ApartmentUnitBlock,
} from '@/lib/apartment-records-types';
import {
  ledgerDayToIso,
  round2,
  unitPaidDate,
  unitRentCharge,
  unitRentPaid,
  unitUtilityBilled,
  unitUtilityUnpaid,
} from '@/lib/apartment-records-figures';
import { buildStatusReport } from '@/lib/apartment-records-status';

export const CSV_BOM = '\uFEFF';
const CSV_EOL = '\r\n';

export type CsvCell = string | number | null | undefined;

/** Characters that make a spreadsheet treat a cell as a formula (tab and CR are also abused). */
const FORMULA_START = /^[=+\-@\t\r]/;

/** Escape one CSV cell. Text is guarded against formula injection. Numbers are written as-is. */
export function csvCell(value: CsvCell): string {
  if (value == null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(round2(value)) : '';
  let text = String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function csvLine(cells: CsvCell[]): string {
  return cells.map(csvCell).join(',');
}

function joinLines(lines: string[]): string {
  return `${CSV_BOM}${lines.join(CSV_EOL)}${CSV_EOL}`;
}

function iso(label: string | null | undefined): string {
  if (!label) return '';
  return ledgerDayToIso(label) ?? label;
}

export const UNIT_CSV_HEADERS = [
  'building',
  'unit',
  'occupant',
  'due_date',
  'rent',
  'rent_paid',
  'paid_date',
  'electric',
  'water',
  'electric_status',
  'water_status',
  'status',
  'note',
] as const;

const PAY_STATUS_LABEL: Record<ApartmentUnitBlock['payStatus'], string> = {
  paid: 'paid',
  partial: 'part paid',
  unpaid: 'unpaid',
  vacant: 'vacant',
  newTenant: 'new tenant',
};

/** `paid` or `pending` (what the importer reads), blank when there is no bill. */
function utilityStatus(unit: ApartmentUnitBlock, kind: 'electric' | 'water'): string {
  if (unitUtilityBilled(unit, kind) == null) return '';
  return unitUtilityUnpaid(unit, kind) ? 'pending' : 'paid';
}

export function unitCsvRow(unit: ApartmentUnitBlock, building: string): CsvCell[] {
  const vacant = unit.payStatus === 'vacant';
  return [
    building,
    unit.unit,
    vacant ? '' : unit.tenantName,
    vacant ? '' : iso(unit.dueDate),
    vacant ? null : round2(unitRentCharge(unit)),
    vacant ? null : round2(unitRentPaid(unit)),
    vacant ? '' : iso(unitPaidDate(unit)),
    unitUtilityBilled(unit, 'electric'),
    unitUtilityBilled(unit, 'water'),
    utilityStatus(unit, 'electric'),
    utilityStatus(unit, 'water'),
    PAY_STATUS_LABEL[unit.payStatus],
    unit.note,
  ];
}

function expenseRow(item: ApartmentExpenseItem): CsvCell[] {
  return [
    'EXPENSE',
    iso(item.date),
    item.description,
    item.categoryLabel,
    item.buildingName,
    item.unit,
    round2(item.amount),
    item.group === 'monthly' ? 'monthly' : 'one-off',
  ];
}

/** Everything the TOTAL section lists, as label and amount. Used by the CSV and its tests. */
export function totalsRows(data: ApartmentRecordsData): Array<[string, number]> {
  const s = data.summary;
  const rows: Array<[string, number]> = [
    ['Collection', s.collection],
    ['Expenses', s.expenses],
    ['Cash allowance', s.cashAllowance],
    ['Cheque', s.cheque],
    ['Net income', s.netIncome],
    ['Grand total', s.grandTotal],
    ['Electric billed', s.electricTotal],
    ['Water billed', s.waterTotal],
    ['Deposits collected', s.depositCollected],
    ['Deposits held', s.depositBalance],
    ['Units paid', s.paidUnits],
    ['Units unpaid', s.unpaidUnits],
    ['Units vacant', s.vacantUnits],
    ['Units new tenant', s.newTenantUnits],
    ['Units occupied', s.occupiedUnits],
    ['Units total', s.totalUnits],
  ];
  if (data.sheets.length > 1) {
    for (const sheet of data.sheets) {
      rows.push([`Collection ${sheet.shortName}`, sheet.collection]);
    }
  }
  return rows;
}

function periodHeading(data: ApartmentRecordsData): string {
  const scope = data.buildingId
    ? data.buildings.find((b) => b.id === data.buildingId)?.shortName ?? 'Apartment'
    : 'All apartments';
  return `# Apartment records - ${scope} - ${data.periodLabel}`;
}

/** The selected billing period as one tidy CSV: one row per unit, then totals and expenses. */
export function buildApartmentRecordsCsv(data: ApartmentRecordsData): string {
  const lines: string[] = [csvLine([...UNIT_CSV_HEADERS])];
  for (const sheet of data.sheets) {
    for (const unit of sheet.units) {
      lines.push(csvLine(unitCsvRow(unit, sheet.shortName)));
    }
  }

  lines.push('', csvLine([periodHeading(data)]));
  lines.push(csvLine(['# TOTALS: type, label, amount']));
  for (const [label, amount] of totalsRows(data)) {
    lines.push(csvLine(['TOTAL', label, amount]));
  }

  lines.push('', csvLine(['# EXPENSES: type, date, description, category, building, unit, amount, kind']));
  let listed = 0;
  for (const item of data.expenses) {
    lines.push(csvLine(expenseRow(item)));
    listed += item.amount;
  }
  lines.push(csvLine(['EXPENSE TOTAL', '', 'All expenses listed', '', '', '', round2(listed), '']));
  return joinLines(lines);
}

export const STATUS_CSV_HEADERS = [
  'status',
  'building',
  'unit',
  'occupant',
  'due_date',
  'days_late',
  'rent',
  'rent_paid',
  'amount_owed',
  'vacant_since',
  'days_vacant',
  'potential_rent',
  'note',
] as const;

/** The Status report as CSV: one row per unit, grouped by status, with a totals section. */
export function buildStatusReportCsv(
  data: ApartmentRecordsData,
  options: { today?: string } = {}
): string {
  const report = buildStatusReport(data, { buildingId: data.buildingId, today: options.today });
  const lines: string[] = [csvLine([...STATUS_CSV_HEADERS])];
  for (const group of report.groups) {
    for (const row of group.units) {
      lines.push(
        csvLine([
          group.label,
          row.property,
          row.unit,
          row.occupant,
          row.dueDate,
          row.group === 'overdue' ? row.daysLate : null,
          row.group === 'vacant' ? null : row.rent,
          row.group === 'vacant' ? null : row.rentPaid,
          row.group === 'vacant' ? null : row.amountOwed,
          row.vacantSince,
          row.daysVacant,
          row.group === 'vacant' ? row.potentialRent : null,
          row.note,
        ])
      );
    }
  }

  lines.push(
    '',
    csvLine([`# Status report - ${report.buildingName} - ${data.periodLabel} - as of ${report.asOf}`]),
    csvLine(['# TOTALS: type, label, units, amount'])
  );
  for (const group of report.groups) {
    lines.push(csvLine(['TOTAL', group.label, group.count, group.total]));
  }
  lines.push(
    csvLine(['TOTAL', 'Outstanding payments', report.outstandingUnits, report.outstandingTotal]),
    csvLine(['TOTAL', 'Vacant units and monthly rent not earned', report.vacantUnits, report.lostRentTotal])
  );
  return joinLines(lines);
}

export type ApartmentRecordsExportFormat = 'csv' | 'pdf' | 'status-csv' | 'status-pdf';

export const APARTMENT_RECORDS_EXPORT_FORMATS: ApartmentRecordsExportFormat[] = [
  'csv',
  'pdf',
  'status-csv',
  'status-pdf',
];

export function isExportFormat(value: string | null | undefined): value is ApartmentRecordsExportFormat {
  return APARTMENT_RECORDS_EXPORT_FORMATS.includes(value as ApartmentRecordsExportFormat);
}

/** `apartment-records-2026-12.csv`, `apartment-status-report-2026-12-balibago.pdf`. */
export function exportFileName(
  format: ApartmentRecordsExportFormat,
  monthKey: string,
  buildingShortName?: string | null
): string {
  const ext = format.endsWith('pdf') ? 'pdf' : 'csv';
  const base = format.startsWith('status') ? 'apartment-status-report' : 'apartment-records';
  const scope = buildingShortName
    ? `-${buildingShortName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
    : '';
  return `${base}-${monthKey}${scope}.${ext}`;
}
