import { describe, expect, it } from 'vitest';
import { scopePortfolioLedger } from '@/lib/portfolio-ledger-scope';
import type { PortfolioLedgerData } from '@/lib/portfolio-ledger-types';

function property(id: string, collection: number, expenses: number) {
  return {
    buildingId: id,
    name: id,
    shortName: id,
    occupied: 1,
    vacant: 0,
    totalUnits: 1,
    collection,
    expenses,
    cashAllowance: 0,
    cheque: 0,
    priorCollection: 0,
    lateRate: 0,
    avgDaysLate: 0,
  };
}

const full: PortfolioLedgerData = {
  startDate: '2026-10-16',
  endDate: '2026-11-15',
  monthKey: '2026-11',
  periodLabel: 'November 2026',
  availableMonths: [],
  buildingId: null,
  buildings: [],
  kpis: {
    collection: 300,
    priorCollection: 0,
    expenses: 50,
    netIncome: 250,
    occupied: 2,
    totalUnits: 2,
    occupancyRate: 100,
    lateUnits: 0,
    trackableUnits: 2,
    lateRate: 0,
  },
  waterfall: [],
  grandTotal: 250,
  properties: [property('a', 100, 20), property('b', 200, 30)],
  rentRoll: [
    {
      roomId: 'r1',
      unit: 'Unit 1',
      buildingId: 'a',
      buildingName: 'A',
      shortName: 'A',
      status: 'onTime',
      due: null,
      paidDate: null,
      amount: 100,
      daysLate: null,
      elec: 10,
      water: 5,
      href: '/admin/rooms/r1',
    },
    {
      roomId: 'r2',
      unit: 'Unit 2',
      buildingId: 'b',
      buildingName: 'B',
      shortName: 'B',
      status: 'onTime',
      due: null,
      paidDate: null,
      amount: 200,
      daysLate: null,
      elec: 40,
      water: 0,
      href: '/admin/rooms/r2',
    },
  ],
  expenses: [],
  expenseLines: [
    { key: 'other', label: 'Other', value: 20, buildingId: 'a' },
    { key: 'other', label: 'Other', value: 30, buildingId: 'b' },
  ],
  utilityRecovery: [],
  alerts: [],
};

describe('scopePortfolioLedger', () => {
  it('reuses the full payload for one property without dropping the other property row', () => {
    const scoped = scopePortfolioLedger(full, 'a');
    expect(scoped.kpis.collection).toBe(100);
    expect(scoped.kpis.expenses).toBe(20);
    expect(scoped.kpis.netIncome).toBe(80);
    expect(scoped.rentRoll).toHaveLength(1);
    expect(scoped.rentRoll[0]?.elec).toBe(10);
    expect(scoped.properties).toHaveLength(2);
    expect(scopePortfolioLedger(full, null)).toBe(full);
  });
});
