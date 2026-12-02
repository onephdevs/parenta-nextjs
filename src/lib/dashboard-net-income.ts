/**
 * Dashboard money block — one formula, shared with Apartment records.
 *
 *   Net income  = total collection − total expenses
 *   Grand total = net income − cash allowance + cheque   (the sheet's Grand Total)
 *   Overall     = previous collection + total collection (the sheet's running "Overall collection")
 *
 * Expenses are split into electricity, water and other with the same rule the Apartment records
 * sheet uses for building utility bills (see `buildingUtilityKind`), so the numbers match.
 */

import { buildingUtilityKind, type ExpenseRuleItem } from '@/lib/apartment-expense-rules';
import type { DashboardMoney } from '@/lib/portfolio-ledger-types';

export type DashboardExpenseKind = 'electricity' | 'water' | 'other';

export interface DashboardExpenseItem extends ExpenseRuleItem {
  amount: number;
}

export interface DashboardExpenseBuckets {
  electricity: number;
  water: number;
  other: number;
}

export function roundMoney(value: number): number {
  return Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;
}

/** Electricity, water or other — as the Apartment records sheet classifies an expense row. */
export function classifyDashboardExpense(item: ExpenseRuleItem): DashboardExpenseKind {
  if (item.source === 'unit_utility') {
    const category = String(item.category || '').toLowerCase();
    if (category === 'electricity' || category === 'electric') return 'electricity';
    if (category === 'water') return 'water';
    return 'other';
  }
  return buildingUtilityKind(item) ?? 'other';
}

export function bucketExpenses(items: DashboardExpenseItem[]): DashboardExpenseBuckets {
  const buckets: DashboardExpenseBuckets = { electricity: 0, water: 0, other: 0 };
  for (const item of items) {
    buckets[classifyDashboardExpense(item)] += Number(item.amount) || 0;
  }
  return {
    electricity: roundMoney(buckets.electricity),
    water: roundMoney(buckets.water),
    other: roundMoney(buckets.other),
  };
}

export interface DashboardMoneyInput {
  /** Rent + electric + water + advance + deposits received in the period. Cheques are separate. */
  collection: number;
  electricityExpense: number;
  waterExpense: number;
  otherExpense: number;
  cashAllowance?: number;
  cheque?: number;
  /** Collection before this period, from the running collection. */
  previousCollection?: number;
  /** Security deposits received this cycle (already inside collection). */
  depositCollected?: number;
  /** Deposit still held for tenants at cycle end. */
  depositBalance?: number;
}

export function buildDashboardMoney(input: DashboardMoneyInput): DashboardMoney {
  const collection = roundMoney(input.collection);
  const electricityExpense = roundMoney(input.electricityExpense);
  const waterExpense = roundMoney(input.waterExpense);
  const otherExpense = roundMoney(input.otherExpense);
  const cashAllowance = roundMoney(input.cashAllowance ?? 0);
  const cheque = roundMoney(input.cheque ?? 0);
  const previousCollection = roundMoney(input.previousCollection ?? 0);
  const depositCollected = roundMoney(input.depositCollected ?? 0);
  const depositBalance = roundMoney(input.depositBalance ?? 0);

  const totalExpenses = roundMoney(electricityExpense + waterExpense + otherExpense);
  const netIncome = roundMoney(collection - totalExpenses);
  const afterAllowance = roundMoney(netIncome - cashAllowance);
  const grandTotal = roundMoney(afterAllowance + cheque);

  return {
    collection,
    electricityExpense,
    waterExpense,
    otherExpense,
    totalExpenses,
    netIncome,
    cashAllowance,
    afterAllowance,
    cheque,
    grandTotal,
    previousCollection,
    overallCollection: roundMoney(previousCollection + collection),
    depositCollected,
    depositBalance,
  };
}
