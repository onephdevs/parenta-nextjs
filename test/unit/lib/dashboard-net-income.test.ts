import { describe, expect, it } from 'vitest';
import {
  bucketExpenses,
  buildDashboardMoney,
  classifyDashboardExpense,
  type DashboardExpenseItem,
} from '@/lib/dashboard-net-income';
import { computeSheet3Totals, type Sheet3Model } from '@/lib/sheet3-ledger';

/** Expense rows of the Jun 16 – Jul 15 2026 sheet, as Apartment records lists them. */
const JULY_EXPENSES: DashboardExpenseItem[] = [
  { category: 'cleaning', description: 'Cleaning & Maintenance Villasol & Balibago', amount: 600, source: 'expense' },
  { category: 'cleaning', description: 'Cleaning & Maintenance Villasol & Balibago', amount: 600, source: 'expense' },
  { category: 'cleaning', description: 'Cleaning & Maintenance Villasol & Balibago', amount: 600, source: 'expense' },
  { category: 'cleaning', description: 'Cleaning & Maintenance Villasol & Balibago', amount: 600, source: 'expense' },
  { category: 'cleaning', description: 'Cleaning & Maintenance Villasol & Balibago', amount: 600, source: 'expense' },
  { category: 'maintenance', description: '1pc Gripo', amount: 280, source: 'expense' },
  { category: 'maintenance', description: '2pcs PVC', amount: 230, source: 'expense' },
  { category: 'maintenance', description: '3pcs Bulb', amount: 268, source: 'expense' },
  { category: 'other', description: 'Electric Bill Aprt-1 Balibago - June', amount: 32046, source: 'expense' },
  { category: 'other', description: 'Electric Bill Aprt-2 Villasol - June', amount: 15435, source: 'expense' },
  { category: 'food_allowance', description: 'Food Allowance for Cleaner and Me', amount: 1000, source: 'expense' },
  { category: 'garbage_collection', description: 'Garbage Collector month of June Balibago', amount: 1500, source: 'expense' },
  { category: 'garbage_collection', description: 'Garbage Collector month of June Villasol', amount: 1000, source: 'expense' },
  { category: 'fuel_diesel', description: 'Pick Up Diesel for apartment maintenance', amount: 5000, source: 'expense' },
  { category: 'refund', description: 'Refund Aprt -1 Unit 5 moved out', amount: 8426, source: 'expense' },
  { category: 'staff_salary', description: 'Salary for June 2026', amount: 15000, source: 'expense' },
  { category: 'food_allowance', description: 'Secretary Food', amount: 1596, source: 'expense' },
  { category: 'food_allowance', description: 'Surveyor Lunch', amount: 1242, source: 'expense' },
  { category: 'other', description: 'Surveyor Villasol', amount: 15000, source: 'expense' },
  { category: 'other', description: 'Water Bill Aprt-1 Balibago - June', amount: 6578, source: 'expense' },
  { category: 'other', description: 'Water Bill Aprt-2 Villasol - June', amount: 2752, source: 'expense' },
];

describe('classifyDashboardExpense', () => {
  it('reads building electric and water bills the way Apartment records does', () => {
    expect(classifyDashboardExpense({ category: 'other', description: 'Electric Bill Aprt-1 Balibago - June' })).toBe('electricity');
    expect(classifyDashboardExpense({ category: 'other', description: 'Water Bill Aprt-2 Villasol - June' })).toBe('water');
    expect(classifyDashboardExpense({ category: 'electricity', description: 'Meralco', source: 'utility_bill' })).toBe('electricity');
    expect(classifyDashboardExpense({ category: 'water', description: 'Building water bill', source: 'utility_bill' })).toBe('water');
  });

  it('counts the all-units electric and water rollups', () => {
    expect(classifyDashboardExpense({ category: 'electricity', description: 'Electricity — all units', source: 'unit_utility' })).toBe('electricity');
    expect(classifyDashboardExpense({ category: 'water', description: 'Water — all units', source: 'unit_utility' })).toBe('water');
  });

  it('leaves everything else as other', () => {
    expect(classifyDashboardExpense({ category: 'staff_salary', description: 'Salary for June 2026' })).toBe('other');
    expect(classifyDashboardExpense({ category: 'other', description: 'Surveyor Villasol' })).toBe('other');
    // "water" without "bill" is not a utility bill
    expect(classifyDashboardExpense({ category: 'maintenance', description: 'Water heater repair' })).toBe('other');
  });
});

describe('bucketExpenses', () => {
  it('splits the July sheet expenses into electricity, water and other', () => {
    const buckets = bucketExpenses(JULY_EXPENSES);
    expect(buckets).toEqual({ electricity: 47481, water: 9330, other: 53542 });
    expect(buckets.electricity + buckets.water + buckets.other).toBe(110353);
  });
});

describe('buildDashboardMoney (Jun 16 – Jul 15 2026 sheet)', () => {
  const buckets = bucketExpenses(JULY_EXPENSES);
  const money = buildDashboardMoney({
    // Balibago 170,340 + Villasol 78,452
    collection: 170340 + 78452,
    electricityExpense: buckets.electricity,
    waterExpense: buckets.water,
    otherExpense: buckets.other,
    cashAllowance: 20000,
    cheque: 25000,
    previousCollection: 5980891,
  });

  it('adds up collection and expenses', () => {
    expect(money.collection).toBe(248792);
    expect(money.totalExpenses).toBe(110353);
  });

  it('net income = collection − expenses (expenses are subtracted, not added)', () => {
    expect(money.netIncome).toBe(138439);
    expect(money.netIncome).not.toBe(248792 + 110353);
  });

  it('grand total = net − allowance + cheque, as the sheet and Apartment records compute it', () => {
    expect(money.afterAllowance).toBe(118439);
    expect(money.grandTotal).toBe(143439);
  });

  it('keeps the running collection separate: previous + this period = overall', () => {
    expect(money.previousCollection).toBe(5980891);
    expect(money.overallCollection).toBe(6229683);
    // The previous total does not change the period's grand total.
    expect(money.grandTotal).toBe(143439);
  });

  it('matches computeSheet3Totals on the same sheet', () => {
    const unit = (building: 'apt1' | 'apt2', rentPaid: number) => ({ building, room: 'Unit 1', vacant: false, occupied: true, rentPaid });
    const model = {
      units: [unit('apt1', 170340), unit('apt2', 78452)],
      expenses: JULY_EXPENSES.map((item) => ({ amount: item.amount })),
      declared: { cashAllowance: 20000, hardwareCheque: 25000 },
    } as unknown as Sheet3Model;
    const sheet = computeSheet3Totals(model);
    expect(money.collection).toBe(sheet.totalCollection);
    expect(money.totalExpenses).toBe(sheet.totalExpenses);
    expect(money.netIncome).toBe(sheet.netAfterExpenses);
    expect(money.afterAllowance).toBe(sheet.afterAllowance);
    expect(money.grandTotal).toBe(sheet.grandTotal);
  });

  it('matches the Apartment records summary formulas', () => {
    // apartment-records-service: netIncome = collection − expenses;
    // grandTotal = collection − expenses − cashAllowance + cheque
    const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
    expect(money.netIncome).toBe(round2(248792 - 110353));
    expect(money.grandTotal).toBe(round2(248792 - 110353 - 20000 + 25000));
  });

  it('handles a period with no allowance or cheque, and rounds cents', () => {
    const m = buildDashboardMoney({
      collection: 42746,
      electricityExpense: 4350.1,
      waterExpense: 725.9,
      otherExpense: 5000,
    });
    expect(m.totalExpenses).toBe(10076);
    expect(m.netIncome).toBe(32670);
    expect(m.grandTotal).toBe(32670);
    expect(m.overallCollection).toBe(42746);
  });

  it('can be negative when expenses exceed collection', () => {
    const m = buildDashboardMoney({ collection: 1000, electricityExpense: 0, waterExpense: 0, otherExpense: 1500 });
    expect(m.netIncome).toBe(-500);
    expect(m.grandTotal).toBe(-500);
  });

  it('passes through deposit collected and balance without changing net income', () => {
    const m = buildDashboardMoney({
      collection: 10000,
      electricityExpense: 0,
      waterExpense: 0,
      otherExpense: 1000,
      depositCollected: 9600,
      depositBalance: 205000,
    });
    expect(m.depositCollected).toBe(9600);
    expect(m.depositBalance).toBe(205000);
    expect(m.netIncome).toBe(9000);
  });
});
