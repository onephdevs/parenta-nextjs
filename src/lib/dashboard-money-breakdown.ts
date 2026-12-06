import type { ApartmentLedgerLine } from '@/lib/apartment-records-types';
import { classifyDashboardExpense, roundMoney } from '@/lib/dashboard-net-income';
import type { DashboardMoneyBreakdown, MoneyBreakdownLine } from '@/lib/portfolio-ledger-types';

const COLLECTION_KINDS: Array<{ kind: ApartmentLedgerLine['kind']; label: string }> = [
  { kind: 'rent', label: 'Rent' },
  { kind: 'electric', label: 'Electric' },
  { kind: 'water', label: 'Water' },
  { kind: 'advance', label: 'Advance' },
  { kind: 'deposit', label: 'Security deposit' },
  { kind: 'utilityDeposit', label: 'Utility deposit' },
];

interface SheetInput {
  buildingId: string;
  shortName: string;
  units: Array<{ lines: ApartmentLedgerLine[] }>;
}

interface ExpenseInput {
  description: string;
  amount: number;
  category: string;
  source?: 'expense' | 'utility_bill' | 'unit_utility';
  buildingId: string | null;
  buildingName: string | null;
}

interface PropertyInput {
  buildingId: string;
  shortName: string;
  collection: number;
  previousCollection: number;
  depositCollected: number;
  depositBalance: number;
}

function line(label: string, amount: number, buildingId: string | null, note?: string): MoneyBreakdownLine {
  return { label, amount: roundMoney(amount), buildingId, ...(note ? { note } : {}) };
}

function propertyLines(
  properties: PropertyInput[],
  pick: (row: PropertyInput) => number,
  labelFor: (row: PropertyInput) => string
): MoneyBreakdownLine[] {
  return properties
    .map((row) => line(labelFor(row), pick(row), row.buildingId, row.shortName))
    .filter((row) => row.amount !== 0);
}

export function buildMoneyBreakdown(input: {
  sheets: SheetInput[];
  expenses: ExpenseInput[];
  properties: PropertyInput[];
}): DashboardMoneyBreakdown {
  const kindOrder = new Map(COLLECTION_KINDS.map((item, index) => [item.kind, index]));
  const collected = new Map<string, MoneyBreakdownLine & { order: number }>();

  for (const sheet of input.sheets) {
    for (const unit of sheet.units) {
      for (const item of unit.lines) {
        if (item.fromDeposit) continue;
        const amount = item.amountPaid ?? 0;
        if (amount <= 0) continue;
        const kind = COLLECTION_KINDS.find((entry) => entry.kind === item.kind);
        if (!kind) continue;
        const key = `${sheet.buildingId}:${kind.kind}`;
        const current = collected.get(key);
        if (current) current.amount = roundMoney(current.amount + amount);
        else {
          collected.set(key, {
            ...line(kind.label, amount, sheet.buildingId, sheet.shortName),
            order: kindOrder.get(kind.kind) ?? 99,
          });
        }
      }
    }
  }

  const collection = [...collected.values()]
    .sort(
      (left, right) => left.order - right.order || (left.note || '').localeCompare(right.note || '')
    )
    .map(({ order: _order, ...row }) => row);

  const shortName = new Map(input.properties.map((row) => [row.buildingId, row.shortName]));
  const expenseLines = (kind: 'electricity' | 'water' | 'other') =>
    input.expenses
      .filter((item) => classifyDashboardExpense(item) === kind && item.amount !== 0)
      .map((item) => {
        const base = item.description?.trim() || item.category || 'Expense';
        const apartment =
          (item.buildingId && shortName.get(item.buildingId)) || item.buildingName?.trim() || undefined;
        // Other expenses: "Paint - Balibago". Electric/water already include the apartment in the description.
        if (kind === 'other' && apartment && !base.includes(apartment)) {
          return line(`${base} - ${apartment}`, item.amount, item.buildingId);
        }
        const note = apartment && !base.includes(apartment) ? apartment : undefined;
        return line(base, item.amount, item.buildingId, note);
      })
      .sort((left, right) => right.amount - left.amount);

  return {
    collection,
    electricity: expenseLines('electricity'),
    water: expenseLines('water'),
    other: expenseLines('other'),
    depositCollected: propertyLines(input.properties, (row) => row.depositCollected, (row) => row.shortName),
    depositBalance: propertyLines(input.properties, (row) => row.depositBalance, (row) => row.shortName),
    previousCollection: propertyLines(
      input.properties,
      (row) => row.previousCollection,
      (row) => row.shortName
    ),
    thisPeriod: propertyLines(input.properties, (row) => row.collection, (row) => row.shortName),
    overallCollection: propertyLines(
      input.properties,
      (row) => roundMoney(row.previousCollection + row.collection),
      (row) => row.shortName
    ),
  };
}

export function filterMoneyBreakdown(
  breakdown: DashboardMoneyBreakdown,
  buildingId: string
): DashboardMoneyBreakdown {
  const keep = (lines: MoneyBreakdownLine[]) => lines.filter((row) => row.buildingId === buildingId);
  return {
    collection: keep(breakdown.collection),
    electricity: keep(breakdown.electricity),
    water: keep(breakdown.water),
    other: keep(breakdown.other),
    depositCollected: keep(breakdown.depositCollected),
    depositBalance: keep(breakdown.depositBalance),
    previousCollection: keep(breakdown.previousCollection),
    thisPeriod: keep(breakdown.thisPeriod),
    overallCollection: keep(breakdown.overallCollection),
  };
}
