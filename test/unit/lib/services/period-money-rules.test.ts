import { describe, expect, it } from 'vitest';
import {
  CASH_ALLOWANCE_CATEGORIES,
  cashAllowanceExpenseSql,
  expenseLiveSql,
  isCashAllowanceCategory,
  operatingExpenseSql,
  utilityBillInPeriodSql,
  utilityBillLiveSql,
} from '@/lib/services/period-money-rules';

describe('period-money-rules', () => {
  it('treats cash allowance and owner draw as non-operating categories', () => {
    expect(CASH_ALLOWANCE_CATEGORIES).toEqual(['cash_allowance', 'owner_draw']);
    expect(isCashAllowanceCategory('cash_allowance')).toBe(true);
    expect(isCashAllowanceCategory('owner_draw')).toBe(true);
    expect(isCashAllowanceCategory('cleaning')).toBe(false);
    expect(isCashAllowanceCategory(null)).toBe(false);
    expect(operatingExpenseSql('e')).toBe(
      "COALESCE(e.category, 'other') NOT IN ('cash_allowance', 'owner_draw')"
    );
    expect(cashAllowanceExpenseSql('e')).toBe(
      "COALESCE(e.category, 'other') IN ('cash_allowance', 'owner_draw')"
    );
  });

  it('excludes cancelled expenses and utility bills', () => {
    expect(expenseLiveSql('e')).toBe(
      "COALESCE(e.expense_status, 'pending') IS DISTINCT FROM 'cancelled'"
    );
    expect(utilityBillLiveSql('ub')).toBe(
      "COALESCE(ub.bill_status, 'pending') IS DISTINCT FROM 'cancelled'"
    );
  });

  it('uses the table alias passed in', () => {
    expect(expenseLiveSql('expenses')).toContain('expenses.expense_status');
    expect(operatingExpenseSql('expenses')).toContain('expenses.category');
  });

  it('matches a utility bill by its billing window overlapping the period', () => {
    expect(utilityBillInPeriodSql('$1', '$2')).toBe(
      'ub.billing_period_start <= $2::date AND ub.billing_period_end >= $1::date'
    );
  });
});
