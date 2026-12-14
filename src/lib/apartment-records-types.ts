import type { OccupantGap, OccupantsNeedingDetails } from './apartment-occupant-gaps';

export type { OccupantGap, OccupantsNeedingDetails };

export type ApartmentPayStatus =
  | 'paid'
  | 'partial'
  | 'unpaid'
  | 'vacant'
  | 'newTenant';

export type ApartmentLineKind =
  | 'rent'
  | 'electric'
  | 'water'
  | 'advance'
  | 'deposit'
  | 'utilityDeposit'
  | 'vacant'
  | 'newTenant';

export interface ApartmentBuilding {
  id: string;
  name: string;
  shortName: string;
}

export interface ApartmentMonthOption {
  value: string;
  label: string;
}

export interface ApartmentNextPeriod {
  monthKey: string;
  periodLabel: string;
  periodShortLabel: string;
  startDate: string;
  endDate: string;
}

export interface ApartmentLedgerLine {
  kind: ApartmentLineKind;
  label: string;
  amountPaid: number | null;
  datePaid: string | null;
  electric: number | null;
  water: number | null;
  unpaid: boolean;
  /**
   * Rent settled by applying the tenant's security deposit, with no cash taken. It shows as paid
   * on the unit but is not part of Total collection, as on the office sheet ("used all deposit").
   */
  fromDeposit?: boolean;
  /** Rent settled by an advance taken in the previous cycle. It is not collected again. */
  fromAdvance?: boolean;
  /** Electric or water part-paid: what is still owed. `amountPaid` holds what was received. */
  balance?: number;
}

export interface ApartmentUnitBlock {
  roomId: string;
  unit: string;
  tenantName: string | null;
  /** Free-text note for this unit in the billing cycle on screen. */
  note: string | null;
  tenantId: string | null;
  /** Kept for the full profile. The unit row opens a panel from this payload instead of navigating. */
  href: string;
  phone: string | null;
  email: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  emergencyContactRelationship?: string | null;
  leaseStart: string | null;
  leaseEnd: string | null;
  payStatus: ApartmentPayStatus;
  monthlyRate: number;
  dueDate: string | null;
  /** Vacant units only: end date (YYYY-MM-DD) of the most recent lease, when the system has one. */
  vacantSince?: string | null;
  /**
   * What the office still has to fill in for the occupant: `name` only for a stand-in name
   * ("Tenant Unit 5"), `phone` and `email` when empty. Empty for vacant units.
   */
  occupantGaps?: OccupantGap[];
  lines: ApartmentLedgerLine[];
  /** The tenant moved out during this cycle. `refund` is the deposit handed back, when recorded. */
  movedOut?: { date: string | null; refund: number | null };
}

export interface ApartmentExpenseItem {
  id: string;
  date: string;
  description: string;
  amount: number;
  category: string;
  categoryLabel: string;
  buildingId: string | null;
  buildingName: string | null;
  /** Room/unit number when the expense was entered against one unit */
  unit: string | null;
  /** Monthly = repeats every cycle (cleaning, salary, utility bills). Other = one-off. */
  group: 'monthly' | 'other';
  /**
   * `expense` rows can be edited and deleted. Other rows are read-only and listed for totals only:
   * `utility_bill` is an unmetered building bill; `unit_utility` is the electric or water total for
   * one apartment in the period (labeled "Electric - Balibago", etc.).
   */
  source?: 'expense' | 'utility_bill' | 'unit_utility';
}

export interface ApartmentBuildingSheet {
  buildingId: string;
  name: string;
  shortName: string;
  headerTitle: string;
  billsTitle: string;
  collection: number;
  electricTotal: number;
  waterTotal: number;
  paidUnits: number;
  unpaidUnits: number;
  vacantUnits: number;
  newTenantUnits: number;
  occupiedUnits: number;
  totalUnits: number;
  units: ApartmentUnitBlock[];
  expenses: ApartmentExpenseItem[];
  expenseTotal: number;
  cashAllowance?: number;
  cheque?: number;
  /** Security deposits received during this cycle. */
  depositCollected?: number;
  /** Security deposits still held at the end of this cycle. */
  depositBalance?: number;
}

export interface ApartmentRecordsSummary {
  collection: number;
  expenses: number;
  cashAllowance: number;
  cheque: number;
  netIncome: number;
  grandTotal: number;
  electricTotal: number;
  waterTotal: number;
  depositCollected: number;
  depositBalance: number;
  paidUnits: number;
  unpaidUnits: number;
  vacantUnits: number;
  newTenantUnits: number;
  occupiedUnits: number;
  totalUnits: number;
  /** Occupied units still missing a real name, phone or email. */
  occupantsNeedingDetails?: OccupantsNeedingDetails;
}

/**
 * Cash collected in earlier cycles, counted from the first payment the system holds. The sheet's
 * hand-typed "Previous total collection" has no source here, so each earlier cycle is listed and
 * can be opened to check the figure.
 */
export interface ApartmentRunningTotals {
  since: { monthKey: string; periodLabel: string } | null;
  previous: number;
  previousByBuilding: Record<string, number>;
  /** Imported opening balances counted in `previous`, with the date each stands as of. */
  openings: Array<{
    buildingId: string;
    buildingName: string;
    amount: number;
    asOfDate: string;
    source: 'sheet' | 'manual';
    sourceLabel: string | null;
  }>;
  cycles: Array<{ monthKey: string; periodLabel: string; cash: number }>;
}

export interface ApartmentRecordsData {
  startDate: string;
  endDate: string;
  monthKey: string;
  periodLabel: string;
  periodShortLabel: string;
  availableMonths: ApartmentMonthOption[];
  nextPeriod: ApartmentNextPeriod | null;
  defaultExpenseDate: string;
  buildingId: string | null;
  buildings: ApartmentBuilding[];
  summary: ApartmentRecordsSummary;
  runningTotals: ApartmentRunningTotals;
  expenses: ApartmentExpenseItem[];
  sheets: ApartmentBuildingSheet[];
}
