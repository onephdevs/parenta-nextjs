export type RentRollStatus =
  | 'onTime'
  | 'late'
  | 'vacant'
  | 'newTenant'
  | 'atRisk'
  | 'moveOut';

export interface LedgerBuilding {
  id: string;
  name: string;
  shortName: string;
}

export interface LedgerKpis {
  collection: number;
  priorCollection: number;
  expenses: number;
  netIncome: number;
  occupied: number;
  totalUnits: number;
  occupancyRate: number;
  lateUnits: number;
  trackableUnits: number;
  lateRate: number;
}

/**
 * The dashboard money block for one billing period. Same numbers as the Apartment records
 * Period summary: net income = collection − expenses; grand total = net − allowance + cheque.
 */
export interface DashboardMoney {
  /** Rent + electric + water + advance + deposits paid (cash and transfers; cheques are separate). */
  collection: number;
  electricityExpense: number;
  waterExpense: number;
  otherExpense: number;
  totalExpenses: number;
  /** collection − totalExpenses */
  netIncome: number;
  cashAllowance: number;
  /** netIncome − cashAllowance */
  afterAllowance: number;
  cheque: number;
  /** afterAllowance + cheque — the sheet's Grand Total */
  grandTotal: number;
  /** Collection before this period (running collection). */
  previousCollection: number;
  /** previousCollection + collection */
  overallCollection: number;
  /** Security deposits received this cycle (already inside collection). */
  depositCollected: number;
  /** Deposit still held for tenants at the end of this cycle. */
  depositBalance: number;
}

/** One line inside an expanded money-summary row. */
export interface MoneyBreakdownLine {
  label: string;
  amount: number;
  buildingId: string | null;
  /** Apartment name, shown when more than one apartment is in the list. */
  note?: string;
}

/** Parts of each money-summary figure. Lines carry a building id so a property filter can keep its own. */
export interface DashboardMoneyBreakdown {
  collection: MoneyBreakdownLine[];
  electricity: MoneyBreakdownLine[];
  water: MoneyBreakdownLine[];
  other: MoneyBreakdownLine[];
  depositCollected: MoneyBreakdownLine[];
  depositBalance: MoneyBreakdownLine[];
  previousCollection: MoneyBreakdownLine[];
  thisPeriod: MoneyBreakdownLine[];
  overallCollection: MoneyBreakdownLine[];
}

export interface WaterfallStep {
  label: string;
  value: number;
  sign: '+' | '-';
}

export interface PropertyCardData {
  buildingId: string;
  name: string;
  shortName: string;
  occupied: number;
  vacant: number;
  totalUnits: number;
  collection: number;
  /** Operating expenses plus unmetered utility bills for this property. */
  expenses: number;
  cashAllowance: number;
  cheque: number;
  /** Expense split for this property (electricity + water + other = expenses). */
  electricityExpense: number;
  waterExpense: number;
  otherExpense: number;
  depositCollected: number;
  depositBalance: number;
  /** Running collection before this period for this property. */
  previousCollection: number;
  priorCollection: number;
  lateRate: number;
  avgDaysLate: number;
}

export interface RentRollRow {
  roomId: string;
  unit: string;
  buildingId: string;
  buildingName: string;
  shortName: string;
  status: RentRollStatus;
  due: string | null;
  paidDate: string | null;
  amount: number;
  daysLate: number | null;
  elec: number | null;
  water: number | null;
  href: string;
}

export interface ExpenseCategoryRow {
  key: string;
  label: string;
  value: number;
  /** Set on the raw lines used to scope a property without another query. */
  buildingId?: string | null;
}

export interface UtilityRecoveryRow {
  buildingId: string;
  prop: string;
  type: 'Electric' | 'Water';
  billed: number;
  recovered: number;
  pct: number;
}

export interface LedgerAlert {
  id: string;
  text: string;
  href?: string;
}

export interface LedgerMonthOption {
  value: string;
  label: string;
}

export interface PortfolioLedgerData {
  startDate: string;
  endDate: string;
  monthKey: string;
  periodLabel: string;
  availableMonths: LedgerMonthOption[];
  buildingId: string | null;
  buildings: LedgerBuilding[];
  kpis: LedgerKpis;
  waterfall: WaterfallStep[];
  money: DashboardMoney;
  moneyBreakdown?: DashboardMoneyBreakdown;
  grandTotal: number;
  properties: PropertyCardData[];
  rentRoll: RentRollRow[];
  expenses: ExpenseCategoryRow[];
  /** Per-building category lines. The merged `expenses` list is what the page shows. */
  expenseLines: ExpenseCategoryRow[];
  utilityRecovery: UtilityRecoveryRow[];
  alerts: LedgerAlert[];
}
