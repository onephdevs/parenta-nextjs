/**
 * How the apartment records sheet groups and totals expenses. The server builds the sheet with
 * these rules and the browser re-applies them after an edit, so both always give the same total.
 */

export type ApartmentExpenseGroup = 'monthly' | 'other';
export type ApartmentUtilityKind = 'electricity' | 'water';

/** Categories the Add expense dialog ticks "Monthly expense" for. The admin can change it. */
export const MONTHLY_BY_DEFAULT_CATEGORIES = [
  'cleaning',
  'garbage_collection',
  'fuel_diesel',
  'staff_salary',
] as const;

export function isMonthlyByDefault(category: string): boolean {
  return (MONTHLY_BY_DEFAULT_CATEGORIES as readonly string[]).includes(category);
}

export interface ExpenseRuleItem {
  category: string;
  description: string;
  source?: 'expense' | 'utility_bill' | 'unit_utility';
}

/**
 * The electric or water bill for a whole building ("Electric Bill Aprt-1 Balibago - June").
 * Entered as a utility bill, with the Electric / Water category, or as an expense whose
 * description says it is a bill. Unit rollups are not building bills.
 */
export function buildingUtilityKind(item: ExpenseRuleItem): ApartmentUtilityKind | null {
  if (item.source === 'unit_utility') return null;
  const category = String(item.category || '').toLowerCase();
  if (category === 'electricity' || category === 'electric') return 'electricity';
  if (category === 'water') return 'water';
  const text = String(item.description || '');
  if (!/\bbill\b/i.test(text)) return null;
  if (/\b(electric|electricity)\b/i.test(text)) return 'electricity';
  if (/\bwater\b/i.test(text)) return 'water';
  return null;
}

/**
 * Label for the electric/water total rolled up from unit readings in one apartment.
 * Example: "Electric - Villasol". Used on apartment records, the dashboard, and exports.
 */
export function unitUtilityRollupDescription(
  kind: ApartmentUtilityKind,
  apartmentName: string | null | undefined
): string {
  const noun = kind === 'electricity' ? 'Electric' : 'Water';
  const name = String(apartmentName || '').trim();
  return name ? `${noun} - ${name}` : noun;
}

/**
 * The unit readings added up ("Electric - Balibago") stand in for the building bill only
 * when no building bill was entered. With a real bill, counting both would charge the same
 * utility twice.
 */
export function buildingHasUtilityBill(
  items: Array<ExpenseRuleItem & { buildingId: string | null }>,
  buildingId: string,
  kind: ApartmentUtilityKind
): boolean {
  return items.some(
    (item) => item.buildingId === buildingId && buildingUtilityKind(item) === kind
  );
}

export function expenseGroupFor(item: ExpenseRuleItem, isRecurring: boolean): ApartmentExpenseGroup {
  if (isRecurring) return 'monthly';
  if (item.source === 'utility_bill' || item.source === 'unit_utility') return 'monthly';
  return buildingUtilityKind(item) ? 'monthly' : 'other';
}
