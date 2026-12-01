/**
 * Status report: every unit of a billing period grouped by how it stands today.
 * Pure grouping logic. The page, the CSV and the PDF all read the same result.
 */

import type { ApartmentRecordsData, ApartmentUnitBlock } from '@/lib/apartment-records-types';
import {
  daysBetweenIso,
  ledgerDayToIso,
  round2,
  todayInManilaIso,
  unitAmountOwed,
  unitPaidDate,
  unitRentCharge,
  unitRentPaid,
} from '@/lib/apartment-records-figures';

export type UnitStatusGroup = 'overdue' | 'unpaid' | 'partial' | 'paid' | 'vacant';

export const UNIT_STATUS_GROUP_ORDER: UnitStatusGroup[] = [
  'overdue',
  'unpaid',
  'partial',
  'paid',
  'vacant',
];

export const UNIT_STATUS_GROUP_LABELS: Record<UnitStatusGroup, string> = {
  overdue: 'Overdue',
  unpaid: 'Unpaid or due soon',
  partial: 'Part paid',
  paid: 'Paid',
  vacant: 'Vacant',
};

export const UNIT_STATUS_GROUP_HELP: Record<UnitStatusGroup, string> = {
  overdue: 'Past the due date and still owing. Follow these up first.',
  unpaid: 'Nothing paid yet, or only electric or water left. The due date has not passed.',
  partial: 'Some rent received, the rest is still owed.',
  paid: 'Rent, electric and water settled. New tenants are included here.',
  vacant: 'No tenant. The monthly rate is rent the unit could earn.',
};

export interface StatusReportUnit {
  roomId: string;
  group: UnitStatusGroup;
  buildingId: string;
  property: string;
  unit: string;
  occupant: string | null;
  /** ISO date, or null when the unit has none (vacant). */
  dueDate: string | null;
  /** Days past the due date. 0 unless the unit is overdue. */
  daysLate: number;
  /** Rent charged this cycle for an occupied unit. 0 for a vacant unit. */
  rent: number;
  rentPaid: number;
  /** Rent, electric and water still owed. */
  amountOwed: number;
  /** Rent the unit could earn each month. Set for vacant units only. */
  potentialRent: number;
  /** ISO date the unit became vacant, when the system knows it. */
  vacantSince: string | null;
  /** Days vacant as of today, when `vacantSince` is known. */
  daysVacant: number | null;
  /** Some rent is in, but not all of it. */
  partRent: boolean;
  note: string | null;
}

export interface StatusReportGroup {
  group: UnitStatusGroup;
  label: string;
  help: string;
  count: number;
  /** Overdue, unpaid and part paid: what is owed. Paid: rent received. Vacant: monthly rate. */
  total: number;
  units: StatusReportUnit[];
}

export interface StatusReport {
  monthKey: string;
  periodLabel: string;
  /** The date "days late" is counted to. */
  asOf: string;
  buildingId: string | null;
  buildingName: string;
  groups: StatusReportGroup[];
  totalUnits: number;
  occupiedUnits: number;
  /** Sum owed by overdue, unpaid and part paid units. */
  outstandingTotal: number;
  outstandingUnits: number;
  vacantUnits: number;
  /** Monthly rent the vacant units could earn. */
  lostRentTotal: number;
}

function classify(unit: ApartmentUnitBlock, owed: number, daysLate: number): UnitStatusGroup {
  if (unit.payStatus === 'vacant' || !unit.tenantId) return 'vacant';
  if (owed > 0 && daysLate > 0) return 'overdue';
  if (owed > 0) return unit.payStatus === 'partial' ? 'partial' : 'unpaid';
  return 'paid';
}

export function buildStatusReportUnit(
  unit: ApartmentUnitBlock,
  sheet: { buildingId: string; shortName: string },
  today: string
): StatusReportUnit {
  const owed = unitAmountOwed(unit);
  const dueIso = ledgerDayToIso(unit.dueDate);
  const daysLate = owed > 0 && dueIso && dueIso < today ? daysBetweenIso(dueIso, today) : 0;
  const group = classify(unit, owed, daysLate);
  const vacant = group === 'vacant';
  const vacantSince = vacant ? ledgerDayToIso(unit.vacantSince) : null;
  const rentPaid = vacant ? 0 : round2(unitRentPaid(unit));
  return {
    roomId: unit.roomId,
    group,
    buildingId: sheet.buildingId,
    property: sheet.shortName,
    unit: unit.unit,
    occupant: vacant ? null : unit.tenantName,
    dueDate: vacant ? null : dueIso ?? ledgerDayToIso(unitPaidDate(unit)),
    daysLate,
    rent: round2(unitRentCharge(unit)),
    rentPaid,
    amountOwed: vacant ? 0 : owed,
    potentialRent: vacant ? round2(Math.max(0, unit.monthlyRate)) : 0,
    vacantSince,
    daysVacant: vacantSince ? Math.max(0, daysBetweenIso(vacantSince, today)) : null,
    partRent: unit.payStatus === 'partial',
    note: unit.note?.trim() ? unit.note.trim() : null,
  };
}

/**
 * Group the period's units by status. `buildingId` narrows to one property; leave it out for all.
 * `today` is injectable so tests do not depend on the clock.
 */
export function buildStatusReport(
  data: ApartmentRecordsData,
  options: { buildingId?: string | null; today?: string } = {}
): StatusReport {
  const today = options.today ?? todayInManilaIso();
  const buildingId = options.buildingId ?? null;
  const sheets = data.sheets.filter((sheet) => !buildingId || sheet.buildingId === buildingId);

  const units: StatusReportUnit[] = [];
  for (const sheet of sheets) {
    for (const unit of sheet.units) {
      units.push(buildStatusReportUnit(unit, sheet, today));
    }
  }

  const groups: StatusReportGroup[] = UNIT_STATUS_GROUP_ORDER.map((group) => {
    const rows = units.filter((row) => row.group === group);
    // Worst first: most days late, then largest balance. Vacant: longest vacant first.
    rows.sort((a, b) => {
      if (group === 'vacant') return (b.daysVacant ?? -1) - (a.daysVacant ?? -1);
      return b.daysLate - a.daysLate || b.amountOwed - a.amountOwed;
    });
    const total = rows.reduce((sum, row) => {
      if (group === 'vacant') return sum + row.potentialRent;
      if (group === 'paid') return sum + row.rentPaid;
      return sum + row.amountOwed;
    }, 0);
    return {
      group,
      label: UNIT_STATUS_GROUP_LABELS[group],
      help: UNIT_STATUS_GROUP_HELP[group],
      count: rows.length,
      total: round2(total),
      units: rows,
    };
  });

  const byGroup = (group: UnitStatusGroup) => groups.find((g) => g.group === group)!;
  const outstanding = (['overdue', 'unpaid', 'partial'] as const).map(byGroup);
  const buildingName = buildingId
    ? data.buildings.find((b) => b.id === buildingId)?.shortName ?? 'Apartment'
    : 'All apartments';

  return {
    monthKey: data.monthKey,
    periodLabel: data.periodLabel,
    asOf: today,
    buildingId,
    buildingName,
    groups,
    totalUnits: units.length,
    occupiedUnits: units.length - byGroup('vacant').count,
    outstandingTotal: round2(outstanding.reduce((sum, g) => sum + g.total, 0)),
    outstandingUnits: outstanding.reduce((sum, g) => sum + g.count, 0),
    vacantUnits: byGroup('vacant').count,
    lostRentTotal: byGroup('vacant').total,
  };
}
