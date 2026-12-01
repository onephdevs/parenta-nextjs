import type {
  ApartmentBuildingSheet,
  ApartmentExpenseItem,
  ApartmentLedgerLine,
  ApartmentRecordsData,
  ApartmentUnitBlock,
} from '@/lib/apartment-records-types';

/** Test helper: a small, hand-checked billing period for the export and status report tests. */
export function line(partial: Partial<ApartmentLedgerLine> & { kind: ApartmentLedgerLine['kind'] }): ApartmentLedgerLine {
  return {
    label: partial.kind,
    amountPaid: null,
    datePaid: null,
    electric: null,
    water: null,
    unpaid: false,
    ...partial,
  };
}

export function unit(partial: Partial<ApartmentUnitBlock> & { roomId: string; unit: string }): ApartmentUnitBlock {
  return {
    tenantName: null,
    note: null,
    tenantId: null,
    href: `/admin/rooms/${partial.roomId}`,
    phone: null,
    email: null,
    leaseStart: null,
    leaseEnd: null,
    payStatus: 'vacant',
    monthlyRate: 0,
    dueDate: null,
    lines: [],
    ...partial,
  };
}

function sheet(
  buildingId: string,
  shortName: string,
  units: ApartmentUnitBlock[],
  collection: number
): ApartmentBuildingSheet {
  return {
    buildingId,
    name: `${shortName} Apartment`,
    shortName,
    headerTitle: shortName,
    billsTitle: `Monthly Bills ${shortName}`,
    collection,
    electricTotal: 0,
    waterTotal: 0,
    paidUnits: 0,
    unpaidUnits: 0,
    vacantUnits: 0,
    newTenantUnits: 0,
    occupiedUnits: 0,
    totalUnits: units.length,
    units,
    expenses: [],
    expenseTotal: 0,
  };
}

const cleaning: ApartmentExpenseItem = {
  id: 'e1',
  date: '2026-12-01',
  description: 'Cleaning, monthly',
  amount: 1200,
  category: 'cleaning',
  categoryLabel: 'Cleaning',
  buildingId: 'b1',
  buildingName: 'Balibago',
  unit: null,
  group: 'monthly',
  source: 'expense',
};

const electricity: ApartmentExpenseItem = {
  id: 'e2',
  date: '2026-12-15',
  description: 'Electricity — all units',
  amount: 4234,
  category: 'electricity',
  categoryLabel: 'Utilities — electricity',
  buildingId: 'b1',
  buildingName: 'Balibago',
  unit: null,
  group: 'monthly',
  source: 'unit_utility',
};

export function makeRecordsFixture(): ApartmentRecordsData {
  const b1 = [
    unit({
      roomId: 'r1',
      unit: '1',
      tenantName: 'Maria Santos',
      tenantId: 't1',
      payStatus: 'paid',
      monthlyRate: 8000,
      dueDate: '05-Dec-26',
      lines: [
        line({ kind: 'rent', amountPaid: 8000, datePaid: '04-Dec-26' }),
        line({ kind: 'electric', electric: 2734 }),
        line({ kind: 'water', water: 194 }),
      ],
    }),
    unit({
      roomId: 'r2',
      unit: '2',
      tenantName: '=Evil Tenant',
      tenantId: 't2',
      payStatus: 'unpaid',
      monthlyRate: 9000,
      dueDate: '10-Dec-26',
      note: 'Promised Friday',
      lines: [
        line({ kind: 'rent', amountPaid: null }),
        line({ kind: 'electric', electric: 1500, unpaid: true }),
        line({ kind: 'water', water: 300 }),
      ],
    }),
    unit({
      roomId: 'r3',
      unit: '3',
      payStatus: 'vacant',
      monthlyRate: 7500,
      vacantSince: '2026-10-31',
      lines: [line({ kind: 'vacant' })],
    }),
  ];
  const b2 = [
    unit({
      roomId: 'r4',
      unit: '1',
      tenantName: 'Jun Reyes',
      tenantId: 't3',
      payStatus: 'paid',
      monthlyRate: 6500,
      dueDate: '16-Dec-26',
      lines: [
        line({ kind: 'rent', amountPaid: 6500, datePaid: '16-Dec-26' }),
        line({ kind: 'electric', electric: 6009 }),
        line({ kind: 'water', water: 683 }),
      ],
    }),
    unit({
      roomId: 'r5',
      unit: '2',
      payStatus: 'vacant',
      monthlyRate: 7500,
      lines: [line({ kind: 'vacant' })],
    }),
  ];
  const expenses = [cleaning, electricity];
  return {
    startDate: '2026-11-16',
    endDate: '2026-12-15',
    monthKey: '2026-12',
    periodLabel: 'Nov 16 – Dec 15, 2026',
    periodShortLabel: 'Nov 16 – Dec 15',
    availableMonths: [{ value: '2026-12', label: 'Nov 16 – Dec 15, 2026' }],
    nextPeriod: null,
    defaultExpenseDate: '2026-12-15',
    buildingId: null,
    buildings: [
      { id: 'b1', name: 'Balibago Apartment', shortName: 'Balibago' },
      { id: 'b2', name: 'Villasol Apartment', shortName: 'Villasol' },
    ],
    summary: {
      collection: 14500,
      expenses: 5434,
      cashAllowance: 0,
      cheque: 0,
      netIncome: 9066,
      grandTotal: 9066,
      electricTotal: 10243,
      waterTotal: 1177,
      depositCollected: 0,
      depositBalance: 0,
      paidUnits: 2,
      unpaidUnits: 1,
      vacantUnits: 2,
      newTenantUnits: 0,
      occupiedUnits: 3,
      totalUnits: 5,
    },
    runningTotals: { since: null, previous: 0, previousByBuilding: {}, openings: [], cycles: [] },
    expenses,
    sheets: [sheet('b1', 'Balibago', b1, 8000), sheet('b2', 'Villasol', b2, 6500)],
  };
}
