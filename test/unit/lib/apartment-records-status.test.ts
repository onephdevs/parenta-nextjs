import { describe, expect, it } from 'vitest';
import {
  buildStatusReport,
  UNIT_STATUS_GROUP_ORDER,
} from '@/lib/apartment-records-status';
import { ledgerDayToIso, daysBetweenIso, unitAmountOwed } from '@/lib/apartment-records-figures';
import { line, makeRecordsFixture, unit } from './apartment-records-fixture';

describe('ledgerDayToIso', () => {
  it('reads ledger dates and passes ISO through', () => {
    expect(ledgerDayToIso('05-Nov-26')).toBe('2026-11-05');
    expect(ledgerDayToIso('1-Sept-26')).toBe('2026-09-01');
    expect(ledgerDayToIso('2026-12-04')).toBe('2026-12-04');
    expect(ledgerDayToIso('not a date')).toBeNull();
    expect(ledgerDayToIso(null)).toBeNull();
  });

  it('counts whole days', () => {
    expect(daysBetweenIso('2026-12-10', '2026-12-20')).toBe(10);
    expect(daysBetweenIso('2026-12-20', '2026-12-10')).toBe(-10);
  });
});

describe('unitAmountOwed', () => {
  it('owes only the balance of a part-paid bill and the unpaid part of rent', () => {
    const partial = unit({
      roomId: 'x',
      unit: '9',
      tenantId: 't',
      tenantName: 'A',
      payStatus: 'partial',
      monthlyRate: 8000,
      lines: [
        line({ kind: 'rent', amountPaid: 5000 }),
        line({ kind: 'electric', electric: 1000, amountPaid: 400, unpaid: true, balance: 600 }),
        line({ kind: 'water', water: 200, unpaid: true }),
      ],
    });
    expect(unitAmountOwed(partial)).toBe(3000 + 600 + 200);
  });

  it('owes nothing when vacant or paid', () => {
    expect(unitAmountOwed(unit({ roomId: 'v', unit: '1', payStatus: 'vacant', monthlyRate: 5000 }))).toBe(0);
  });
});

describe('buildStatusReport', () => {
  const data = makeRecordsFixture();
  const report = buildStatusReport(data, { today: '2026-12-20' });
  const group = (g: string) => report.groups.find((x) => x.group === g)!;

  it('returns every group in the fixed order', () => {
    expect(report.groups.map((g) => g.group)).toEqual(UNIT_STATUS_GROUP_ORDER);
  });

  it('puts a past-due unit in Overdue with days late and the amount owed', () => {
    expect(group('overdue').count).toBe(1);
    const row = group('overdue').units[0];
    expect(row.unit).toBe('2');
    expect(row.daysLate).toBe(10);
    expect(row.amountOwed).toBe(10500);
    expect(row.note).toBe('Promised Friday');
    expect(group('overdue').total).toBe(10500);
  });

  it('puts the same unit in Unpaid before its due date', () => {
    const early = buildStatusReport(data, { today: '2026-12-08' });
    expect(early.groups.find((g) => g.group === 'unpaid')!.count).toBe(1);
    expect(early.groups.find((g) => g.group === 'overdue')!.count).toBe(0);
  });

  it('puts a part-paid unit in Part paid before its due date', () => {
    const partial = makeRecordsFixture();
    partial.sheets[0].units[1] = {
      ...partial.sheets[0].units[1],
      payStatus: 'partial',
      lines: [line({ kind: 'rent', amountPaid: 4000 })],
    };
    const r = buildStatusReport(partial, { today: '2026-12-08' });
    const g = r.groups.find((x) => x.group === 'partial')!;
    expect(g.count).toBe(1);
    expect(g.total).toBe(5000);
    expect(g.units[0].partRent).toBe(true);
  });

  it('lists paid units with rent received', () => {
    expect(group('paid').count).toBe(2);
    expect(group('paid').total).toBe(14500);
  });

  it('lists vacant units with since date, days vacant and lost monthly rent', () => {
    expect(group('vacant').count).toBe(2);
    const [known, unknown] = group('vacant').units;
    expect(known.vacantSince).toBe('2026-10-31');
    expect(known.daysVacant).toBe(50);
    expect(unknown.vacantSince).toBeNull();
    expect(unknown.daysVacant).toBeNull();
    expect(report.vacantUnits).toBe(2);
    expect(report.lostRentTotal).toBe(15000);
  });

  it('reports outstanding payments across overdue, unpaid and part paid', () => {
    expect(report.outstandingUnits).toBe(1);
    expect(report.outstandingTotal).toBe(10500);
    expect(report.totalUnits).toBe(5);
    expect(report.occupiedUnits).toBe(3);
  });

  it('filters by property', () => {
    const villasol = buildStatusReport(data, { buildingId: 'b2', today: '2026-12-20' });
    expect(villasol.buildingName).toBe('Villasol');
    expect(villasol.totalUnits).toBe(2);
    expect(villasol.outstandingTotal).toBe(0);
    expect(villasol.lostRentTotal).toBe(7500);
  });

  it('counts every unit exactly once', () => {
    const counted = report.groups.reduce((sum, g) => sum + g.count, 0);
    expect(counted).toBe(report.totalUnits);
  });
});
