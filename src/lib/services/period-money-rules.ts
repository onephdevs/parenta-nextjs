/**
 * One definition of period money, shared by every screen that totals expenses
 * or utility bills (TASK-M01). Change a rule here, not inside each query.
 *
 * Rules
 * - Cancelled expenses and cancelled utility bills never count.
 * - Cash allowance and owner draws are not operating expenses. They are a
 *   separate line on the period summary (the "Ima cash allowance" step).
 * - A utility bill belongs to a period when its billing window overlaps the
 *   period (start <= period end and end >= period start).
 *
 * Each helper takes the SQL table alias so it works in any query.
 */

export const CASH_ALLOWANCE_CATEGORIES = ['cash_allowance', 'owner_draw'] as const;

export function isCashAllowanceCategory(category: string | null | undefined): boolean {
  const normalized = (category ?? 'other');
  return (CASH_ALLOWANCE_CATEGORIES as readonly string[]).includes(normalized);
}

/** An expense row that has not been cancelled. */
export function expenseLiveSql(alias = 'e'): string {
  return `COALESCE(${alias}.expense_status, 'pending') IS DISTINCT FROM 'cancelled'`;
}

/** Operating expenses: everything except cash allowance and owner draws. */
export function operatingExpenseSql(alias = 'e'): string {
  return `COALESCE(${alias}.category, 'other') NOT IN ('cash_allowance', 'owner_draw')`;
}

/** Cash allowance and owner draws, shown on their own line. */
export function cashAllowanceExpenseSql(alias = 'e'): string {
  return `COALESCE(${alias}.category, 'other') IN ('cash_allowance', 'owner_draw')`;
}

/** A utility bill that has not been cancelled. */
export function utilityBillLiveSql(alias = 'ub'): string {
  return `COALESCE(${alias}.bill_status, 'pending') IS DISTINCT FROM 'cancelled'`;
}

/**
 * A utility bill whose billing window overlaps the period.
 * `startParam` and `endParam` are SQL placeholders, for example `$1` and `$2`.
 */
export function utilityBillInPeriodSql(
  startParam: string,
  endParam: string,
  alias = 'ub'
): string {
  return `${alias}.billing_period_start <= ${endParam}::date AND ${alias}.billing_period_end >= ${startParam}::date`;
}
