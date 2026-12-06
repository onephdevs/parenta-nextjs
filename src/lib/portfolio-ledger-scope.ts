import type {
  ExpenseCategoryRow,
  LedgerAlert,
  PortfolioLedgerData,
  WaterfallStep,
} from '@/lib/portfolio-ledger-types';
import { buildDashboardMoney } from '@/lib/dashboard-net-income';
import { filterMoneyBreakdown } from '@/lib/dashboard-money-breakdown';

function num(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function mergeExpenses(lines: ExpenseCategoryRow[]): ExpenseCategoryRow[] {
  const totals = new Map<string, ExpenseCategoryRow>();
  for (const line of lines) {
    const current = totals.get(line.key);
    if (current) current.value = num(current.value + line.value);
    else totals.set(line.key, { key: line.key, label: line.label, value: line.value });
  }
  return [...totals.values()].filter((row) => row.value > 0).sort((a, b) => b.value - a.value);
}

function alertsFor(data: PortfolioLedgerData): LedgerAlert[] {
  const alerts: LedgerAlert[] = [];
  for (const row of data.rentRoll) {
    if (row.status === 'atRisk') {
      alerts.push({
        id: `risk-${row.roomId}`,
        text: `${row.shortName} ${row.unit} — at risk${row.daysLate ? ` (${row.daysLate}d late)` : ''}`,
        href: row.href,
      });
    } else if (row.status === 'late' && (row.daysLate || 0) >= 7) {
      alerts.push({
        id: `late-${row.roomId}`,
        text: `${row.shortName} ${row.unit} — paid ${row.daysLate} days late this cycle`,
        href: row.href,
      });
    }
  }
  for (const row of data.utilityRecovery) {
    if (row.billed > 0 && row.pct < 90) {
      alerts.push({
        id: `util-${row.buildingId}-${row.type}`,
        text: `${row.prop} ${row.type.toLowerCase()} recovery at ${row.pct}%, lowest in view`,
        href: '/admin/bills-expenses/utility-bills',
      });
    }
  }
  return alerts.slice(0, 6);
}

/**
 * Narrow a full-portfolio payload to one property.
 * The full payload is fetched once per billing period and reused for every property.
 */
export function scopePortfolioLedger(
  data: PortfolioLedgerData,
  buildingId: string | null
): PortfolioLedgerData {
  if (!buildingId) return data;

  const properties = data.properties.filter((row) => row.buildingId === buildingId);
  const rentRoll = data.rentRoll.filter((row) => row.buildingId === buildingId);
  const expenseLines = (data.expenseLines || []).filter((row) => row.buildingId === buildingId);
  const utilityRecovery = data.utilityRecovery.filter((row) => row.buildingId === buildingId);
  const sumOf = (pick: (row: PortfolioLedgerData['properties'][number]) => number | undefined) =>
    num(properties.reduce((sum, row) => sum + (pick(row) || 0), 0));
  const collection = sumOf((row) => row.collection);
  const cashAllowance = sumOf((row) => row.cashAllowance);
  const cheque = sumOf((row) => row.cheque);
  const money = buildDashboardMoney({
    collection,
    electricityExpense: sumOf((row) => row.electricityExpense),
    waterExpense: sumOf((row) => row.waterExpense),
    // Whatever is not electricity or water, so the three always add up to the property's expenses.
    otherExpense: num(
      sumOf((row) => row.expenses) -
        sumOf((row) => row.electricityExpense) -
        sumOf((row) => row.waterExpense)
    ),
    cashAllowance,
    cheque,
    previousCollection: sumOf((row) => row.previousCollection),
    depositCollected: sumOf((row) => row.depositCollected),
    depositBalance: sumOf((row) => row.depositBalance),
  });
  const expenses = money.totalExpenses;
  const priorCollection = num(properties.reduce((sum, row) => sum + (row.priorCollection || 0), 0));
  const occupied = properties.reduce((sum, row) => sum + row.occupied, 0);
  const totalUnits = properties.reduce((sum, row) => sum + row.totalUnits, 0);
  const lateUnits = rentRoll.filter((row) => row.status === 'late' || row.status === 'atRisk').length;
  const trackableUnits = rentRoll.filter(
    (row) => row.status !== 'vacant' && row.status !== 'moveOut'
  ).length;

  const waterfall: WaterfallStep[] = [
    { label: 'Total collection', value: collection, sign: '+' },
    { label: 'Less expenses', value: -expenses, sign: '-' },
  ];
  if (cashAllowance !== 0) {
    waterfall.push({ label: 'Ima cash allowance', value: -cashAllowance, sign: '-' });
  }
  if (cheque !== 0) {
    waterfall.push({ label: 'Hardware / cheque', value: cheque, sign: '+' });
  }

  const scoped: PortfolioLedgerData = {
    ...data,
    buildingId,
    properties: data.properties,
    rentRoll,
    expenseLines,
    expenses: mergeExpenses(expenseLines),
    utilityRecovery,
    kpis: {
      collection,
      priorCollection,
      expenses,
      netIncome: money.netIncome,
      occupied,
      totalUnits,
      occupancyRate: totalUnits > 0 ? Math.round((occupied / totalUnits) * 1000) / 10 : 0,
      lateUnits,
      trackableUnits,
      lateRate: trackableUnits > 0 ? Math.round((lateUnits / trackableUnits) * 100) : 0,
    },
    waterfall,
    money,
    moneyBreakdown: data.moneyBreakdown
      ? filterMoneyBreakdown(data.moneyBreakdown, buildingId)
      : undefined,
    grandTotal: money.grandTotal,
    alerts: [],
  };
  scoped.alerts = alertsFor(scoped);
  return scoped;
}
