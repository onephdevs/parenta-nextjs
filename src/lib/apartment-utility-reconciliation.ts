/**
 * Utility bill from the provider vs what was billed to the units, per apartment and cycle.
 *
 * The office sheet carries both numbers (for example the Balibago electric bill of 32,046 against
 * 33,416 added up from the units). Nothing on the page compared them, so a gap looked like an
 * error. This is pure so the server, the browser after an edit, and the tests all agree.
 */

import {
  buildingUtilityKind,
  type ApartmentUtilityKind,
  type ExpenseRuleItem,
} from '@/lib/apartment-expense-rules';

export interface ReconciliationExpense extends ExpenseRuleItem {
  buildingId: string | null;
  amount: number;
}

export interface UtilityReconciliationLine {
  kind: ApartmentUtilityKind;
  /** Added up from the unit lines for the cycle. */
  billed: number;
  /** The building bill entered for the cycle, or null when none was entered. */
  providerBill: number | null;
  /** Billed minus provider bill. Positive means units were charged more than the provider charged. */
  difference: number | null;
}

export interface ApartmentUtilityReconciliation {
  electricity: UtilityReconciliationLine;
  water: UtilityReconciliationLine;
}

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function reconcileBuildingUtilities(params: {
  buildingId: string;
  billedElectric: number;
  billedWater: number;
  expenses: ReconciliationExpense[];
}): ApartmentUtilityReconciliation {
  const providerBills: Record<ApartmentUtilityKind, number | null> = {
    electricity: null,
    water: null,
  };

  for (const item of params.expenses) {
    if (item.buildingId !== params.buildingId) continue;
    const kind = buildingUtilityKind(item);
    if (!kind) continue;
    providerBills[kind] = round2((providerBills[kind] ?? 0) + item.amount);
  }

  const line = (kind: ApartmentUtilityKind, billedRaw: number): UtilityReconciliationLine => {
    const billed = round2(billedRaw);
    const providerBill = providerBills[kind];
    return {
      kind,
      billed,
      providerBill,
      difference: providerBill == null ? null : round2(billed - providerBill),
    };
  };

  return {
    electricity: line('electricity', params.billedElectric),
    water: line('water', params.billedWater),
  };
}
