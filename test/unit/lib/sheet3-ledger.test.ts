import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addMonthsIso,
  classifyExpense,
  computeSheet3Totals,
  parseSheet3,
  previousOpeningFromSheet,
  sheetAmount,
  sheetDate,
  shouldReplaceOpening,
  validateSheet3,
} from '@/lib/sheet3-ledger';

const csv = fs.readFileSync(path.join(process.cwd(), 'data/imports/alfonso-apartment-sheet3.csv'), 'utf8');
const unit = (model: ReturnType<typeof parseSheet3>, building: 'apt1' | 'apt2', room: string) =>
  model.units.find((u) => u.building === building && u.room === room)!;

describe('cells', () => {
  it('reads amounts and dates the way the sheet writes them', () => {
    expect(sheetAmount('4,800')).toBe(4800);
    expect(sheetAmount('₱1,030.50')).toBe(1030.5);
    expect(sheetAmount('-')).toBeNull();
    expect(sheetAmount('unpaid bills')).toBeNull();
    expect(sheetDate('15-Jul-26')).toBe('2026-07-15');
    expect(sheetDate('1-Jul-26')).toBe('2026-07-01');
    expect(sheetDate('New Tenant')).toBeNull();
    expect(addMonthsIso('2026-07-31', -1)).toBe('2026-06-30');
  });
});

describe('Sheet3 as shipped', () => {
  const model = parseSheet3(csv);

  it('finds the period and every unit once', () => {
    expect(model.periodStart).toBe('2026-06-16');
    expect(model.periodEnd).toBe('2026-07-15');
    expect(model.monthKey).toBe('2026-07');
    expect(model.units.filter((u) => u.building === 'apt1')).toHaveLength(32);
    expect(model.units.filter((u) => u.building === 'apt2')).toHaveLength(10);
  });

  it('adds up to the sheet\'s own totals with no errors', () => {
    const { issues, totals } = validateSheet3(model);
    expect(issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(totals.apt1Collection).toBe(170340);
    expect(totals.apt2Collection).toBe(78452);
    expect(totals.totalCollection).toBe(248792);
    expect(totals.totalExpenses).toBe(110353);
    expect(totals.grandTotal).toBe(143439);
    expect(totals.occupied).toEqual({ apt1Units: 25, apt1Store: true, apt2Units: 8 });
    expect(totals.vacant).toEqual({ apt1Units: 5, apt2Units: 2 });
  });

  it('reads the awkward units', () => {
    const u3 = unit(model, 'apt1', 'Unit 3');
    expect(u3).toMatchObject({ occupied: true, newTenantOn: '2026-07-13', advance: 4800, deposit: 9600, utilityDeposit: 1000, rentPaid: null });
    expect(u3.electric).toEqual({ billed: 195, paid: null });

    const u5 = unit(model, 'apt1', 'Unit 5');
    expect(u5).toMatchObject({ vacant: true, occupied: false });
    expect(u5.vacantNote).toMatch(/refund 8,426/);

    const u26 = unit(model, 'apt1', 'Unit 26');
    expect(u26.electric).toEqual({ billed: 2590, paid: null });
    expect(u26.water).toEqual({ billed: 354, paid: null });

    const u27 = unit(model, 'apt1', 'Unit 27');
    expect(u27.occupied).toBe(true);
    expect(u27.statusText).toMatch(/USED ALL DEPOSIT/);
    expect(u27.electric).toEqual({ billed: 287, paid: 275 });
    expect(u27.water).toEqual({ billed: 224, paid: 194 });

    expect(unit(model, 'apt1', 'Unit 7')).toMatchObject({ rentPaid: 3000, rentPaidOn: '2026-06-23' });
    expect(unit(model, 'apt1', 'Store')).toMatchObject({ occupied: true, rentPaid: 3500 });
    expect(unit(model, 'apt1', 'Admin')).toMatchObject({ occupied: false, vacant: false });
    expect(unit(model, 'apt2', 'Unit 10')).toMatchObject({ occupied: true, newTenantOn: '2026-07-14', advance: 8000, deposit: 8000, utilityDeposit: 3000 });
    expect(unit(model, 'apt2', 'Unit 3')).toMatchObject({ vacant: true });
  });

  it('reads the expenses, allowance and cheque', () => {
    expect(model.expenses).toHaveLength(21);
    expect(model.declared.cashAllowance).toBe(20000);
    expect(model.declared.hardwareCheque).toBe(25000);
    expect(model.hardwareChequeOn).toBe('2026-07-15');
  });
});

describe('validation catches a bad sheet', () => {
  it('counts the store inside "26 UNITS & STORE" and still rejects a wrong count', () => {
    const includingStore = csv.replace('OCCUPIED - 25 UNITS & STORE', 'OCCUPIED - 26 UNITS & STORE');
    const { issues: storeIssues } = validateSheet3(parseSheet3(includingStore));
    expect(storeIssues.some((i) => i.code === 'occupancy_apt1')).toBe(false);

    const wrong = csv.replace('OCCUPIED - 25 UNITS & STORE', 'OCCUPIED - 27 UNITS & STORE');
    const { issues: wrongIssues } = validateSheet3(parseSheet3(wrong));
    expect(wrongIssues.some((i) => i.level === 'error' && i.code === 'occupancy_apt1')).toBe(true);
  });

  it('flags a changed rent amount against the totals', () => {
    const tampered = csv.replace('Unit 1,15-Jul-26,"4,800",11-Jul-26', 'Unit 1,15-Jul-26,"4,900",11-Jul-26');
    const { issues } = validateSheet3(parseSheet3(tampered));
    expect(issues.some((i) => i.level === 'error' && i.code === 'collection_apt1')).toBe(true);
    expect(issues.some((i) => i.level === 'error' && i.code === 'grand_total')).toBe(true);
  });

  it('flags rent paid without a date', () => {
    const tampered = csv.replace('Unit 2,8-Jul-26,"4,800",6-Jul-26', 'Unit 2,8-Jul-26,"4,800",');
    const { issues } = validateSheet3(parseSheet3(tampered));
    expect(issues.some((i) => i.code === 'rent_without_date')).toBe(true);
  });

  it('flags a unit that is missing', () => {
    const lines = csv.split('\n').filter((line) => !line.startsWith('Unit 29,'));
    const { issues } = validateSheet3(parseSheet3(lines.join('\n')));
    expect(issues.some((i) => i.code === 'missing_unit' && /Unit 29/.test(i.message))).toBe(true);
  });

  it('flags rent above the unit rent and a partial rent when rates are known', () => {
    const model = parseSheet3(csv);
    const { issues } = validateSheet3(model, { unitRates: { apt1: { 'Unit 1': 4000, 'Unit 7': 4800 } } });
    expect(issues.some((i) => i.code === 'rent_above_rate' && /Unit 1/.test(i.message))).toBe(true);
    expect(issues.some((i) => i.code === 'partial_rent' && /Unit 7/.test(i.message))).toBe(true);
  });

  it('refuses a file that is not the sheet', () => {
    expect(() => parseSheet3('a,b\n1,2')).toThrow();
  });
});

describe('expenses', () => {
  it('classifies the sheet lines', () => {
    expect(classifyExpense('Cleaning & Maintenance Villasol & Balibago')).toMatchObject({ category: 'cleaning', building: 'both' });
    expect(classifyExpense('Garbage Collector month of June Villasol')).toMatchObject({ category: 'garbage_collection', building: 'apt2' });
    expect(classifyExpense('Pick Up Diesel for apartment maitenace')).toMatchObject({ category: 'fuel_diesel' });
    expect(classifyExpense('Refund Aprt -1 Unit 5 moved out')).toMatchObject({ category: 'refund', building: 'apt1', room: 'Unit 5' });
    expect(classifyExpense('Surveyor Lunch')).toMatchObject({ category: 'food_allowance', building: 'apt2' });
    expect(classifyExpense('Salary for June 2026')).toMatchObject({ category: 'staff_salary' });
    expect(classifyExpense('3pcs Buld').category).toBe('maintenance');
  });

  it('totals the model', () => {
    const totals = computeSheet3Totals(parseSheet3(csv));
    expect(totals.netAfterExpenses).toBe(138439);
    expect(totals.afterAllowance).toBe(118439);
  });
});

describe('previous collection on import', () => {
  const june = parseSheet3(csv);
  const october = parseSheet3(
    fs.readFileSync(path.join(process.cwd(), 'data/imports/apartment-records-2026-10-16.csv'), 'utf8')
  );

  it('reads each sheet’s previous total and dates it the day before the period', () => {
    expect(previousOpeningFromSheet(june.declared, june.periodStart)).toEqual({
      amount: 5980891,
      asOfDate: '2026-06-15',
    });
    expect(previousOpeningFromSheet(october.declared, october.periodStart)).toEqual({
      amount: 6607440,
      asOfDate: '2026-10-15',
    });
  });

  it('lets a later sheet replace the opening and keeps a newer one', () => {
    expect(shouldReplaceOpening(null, '2026-06-15')).toBe(true);
    expect(shouldReplaceOpening('2026-06-15', '2026-10-15')).toBe(true);
    expect(shouldReplaceOpening('2026-10-15', '2026-10-15')).toBe(true);
    expect(shouldReplaceOpening('2026-10-15', '2026-06-15')).toBe(false);
  });
});
