/**
 * The period statement shared by Print, the Records CSV, and the Records PDF.
 * Amounts are plain numbers. A deduction keeps a positive amount; the label says "Less"
 * and the page draws parentheses.
 */

import type {
  ApartmentBuildingSheet,
  ApartmentExpenseItem,
  ApartmentRecordsData,
} from '@/lib/apartment-records-types';
import { round2 } from '@/lib/apartment-records-figures';

/** Letterhead on the printed page and the Records export. The screen keeps the name Apartment records. */
export const PROPERTY_NAME = 'Alfonso Properties';
/** The document under that letterhead: the billing-cycle collection. */
export const COLLECTION_PAGE_NAME = 'Collection';

export type StatementKind = 'line' | 'indent' | 'deduct' | 'subtotal' | 'total' | 'rule';

export interface StatementLine {
  label: string;
  amount: number;
  kind: StatementKind;
}

export function buildingOrder(name: string): number {
  const upper = name.toUpperCase();
  if (upper.includes('BALIBAGO')) return 0;
  if (upper.includes('VILLASOL')) return 1;
  return 2;
}

export function recordsScope(data: ApartmentRecordsData): string {
  if (!data.buildingId) return 'All apartments';
  return data.buildings.find((building) => building.id === data.buildingId)?.shortName ?? 'Apartment';
}

/** One line for the CSV note and the PDF subtitle: Collection - All apartments - the period. */
export function collectionDocumentLine(data: ApartmentRecordsData): string {
  return `${COLLECTION_PAGE_NAME} - ${recordsScope(data)} - ${data.periodLabel}`;
}

export function orderedSheets(data: ApartmentRecordsData): ApartmentBuildingSheet[] {
  return [...data.sheets].sort(
    (left, right) =>
      buildingOrder(left.shortName || left.name) - buildingOrder(right.shortName || right.name)
  );
}

/** Collection, less expenses, cash for deposit, cheque, grand total. Same order as the page. */
export function statementLines(data: ApartmentRecordsData): StatementLine[] {
  const summary = data.summary;
  const sheets = orderedSheets(data);
  const lines: StatementLine[] = [];
  const several = sheets.length > 1;
  if (several) {
    for (const sheet of sheets) {
      lines.push({
        label: `Collection · ${sheet.shortName}`,
        amount: sheet.collection,
        kind: 'indent',
      });
    }
  }
  lines.push({
    label: several ? 'Total collection' : 'Collection',
    amount: summary.collection,
    kind: several ? 'subtotal' : 'line',
  });
  lines.push({ label: 'Less expenses', amount: summary.expenses, kind: 'deduct' });

  const splitGrand =
    summary.grandTotal !== summary.netIncome || summary.cashAllowance !== 0 || summary.cheque !== 0;
  if (!splitGrand) {
    lines.push({ label: 'Net income', amount: summary.netIncome, kind: 'total' });
    return lines;
  }

  lines.push({ label: 'Net income', amount: summary.netIncome, kind: 'subtotal' });
  if (summary.cashAllowance !== 0) {
    lines.push({ label: 'Less cash allowance', amount: summary.cashAllowance, kind: 'deduct' });
  }
  lines.push({
    label: 'Cash for deposit',
    amount: round2(summary.collection - summary.expenses - summary.cashAllowance),
    kind: 'subtotal',
  });
  if (summary.cheque !== 0) {
    lines.push({ label: 'Plus cheque', amount: summary.cheque, kind: 'line' });
  }
  lines.push({ label: 'Grand total', amount: summary.grandTotal, kind: 'total' });
  return lines;
}

export function billedLines(data: ApartmentRecordsData): StatementLine[] {
  const summary = data.summary;
  return [
    { label: 'Electric billed', amount: summary.electricTotal, kind: 'line' },
    { label: 'Water billed', amount: summary.waterTotal, kind: 'line' },
    { label: 'Deposit collected', amount: summary.depositCollected, kind: 'rule' },
    { label: 'Deposit balance', amount: summary.depositBalance, kind: 'line' },
  ];
}

export function countLines(data: ApartmentRecordsData): Array<[string, number]> {
  const summary = data.summary;
  return [
    ['Units paid', summary.paidUnits],
    ['Units unpaid', summary.unpaidUnits],
    ['Units vacant', summary.vacantUnits],
    ['Units new tenant', summary.newTenantUnits],
    ['Units occupied', summary.occupiedUnits],
    ['Units total', summary.totalUnits],
  ];
}

const STORE_OR_ADMIN = /^(store|admin)$/i;

export function occupancyOf(sheet: ApartmentBuildingSheet) {
  const regular = sheet.units.filter((unit) => !STORE_OR_ADMIN.test(unit.unit.trim()));
  const store = sheet.units.find((unit) => /^store$/i.test(unit.unit.trim()));
  const occupied = regular.filter((unit) => unit.payStatus !== 'vacant').length;
  return {
    occupied,
    vacant: regular.length - occupied,
    storeOccupied: Boolean(store && store.payStatus !== 'vacant'),
  };
}

export function unitsWord(count: number): string {
  return `${count} ${count === 1 ? 'unit' : 'units'}`;
}

export function occupancyText(sheet: ApartmentBuildingSheet): string {
  const count = occupancyOf(sheet);
  const occupied = `${unitsWord(count.occupied)}${count.storeOccupied ? ' & Store' : ''}`;
  return `${occupied} · ${unitsWord(count.vacant)} vacant`;
}

export function expenseSections(items: ApartmentExpenseItem[]) {
  const byDate = (a: ApartmentExpenseItem, b: ApartmentExpenseItem) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  return [
    {
      key: 'monthly',
      title: 'Monthly expenses',
      items: items.filter((item) => item.group === 'monthly').sort(byDate),
    },
    {
      key: 'other',
      title: 'Other expenses',
      items: items.filter((item) => item.group !== 'monthly').sort(byDate),
    },
  ]
    .filter((section) => section.items.length > 0)
    .map((section) => ({
      ...section,
      total: round2(section.items.reduce((sum, item) => sum + item.amount, 0)),
    }));
}
