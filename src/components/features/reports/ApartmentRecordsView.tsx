'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowLeft,
  Calendar,
  Check,
  ChevronDown,
  Mail,
  Pencil,
  Phone,
  Plus,
  Printer,
  Trash2,
  Upload,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { ApartmentHistoryAllLink, ApartmentHistoryList } from './ApartmentHistory';
import { ApartmentRecordsExportMenu } from './ApartmentRecordsExportMenu';
import { MoveOutDialog, SetOccupantDialog } from './UnitOccupantDialogs';
import {
  Checkbox,
  Dialog,
  FileDropzone,
  FormField,
  IconButton,
  Input,
  Select,
  TableCard,
  Textarea,
  WorkItemHeader,
  WorkItemRow,
  type WorkItemTone,
} from '@/components/ui';
import { formatCurrency } from '@/lib/utils/formatCurrency';
import { useNotifications } from '@/hooks/useNotifications';
import { useAppDialog } from '@/hooks/useAppDialog';
import { clearCachedJson } from '@/lib/client/cached-json';
import type {
  ApartmentBuildingSheet,
  ApartmentExpenseItem,
  ApartmentLedgerLine,
  ApartmentPayStatus,
  ApartmentRecordsData,
  ApartmentUnitBlock,
} from '@/lib/apartment-records-types';
import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  formatReportCategoryLabel,
  type ExpenseCategory,
} from '@/lib/constants/bills-expenses';
import { isCashAllowanceCategory } from '@/lib/services/period-money-rules';
import {
  buildingHasUtilityBill,
  expenseGroupFor,
  isMonthlyByDefault,
} from '@/lib/apartment-expense-rules';

function sheetAnchorId(buildingId: string): string {
  return `apartment-sheet-${buildingId}`;
}

function buildingTabOrder(name: string): number {
  const upper = name.toUpperCase();
  if (upper.includes('BALIBAGO')) return 0;
  if (upper.includes('VILLASOL')) return 1;
  return 2;
}

interface ImportPreviewRow {
  roomId?: string | null;
  buildingKey: string;
  unitKey: string;
  unitLabel: string;
  electric: number | null;
  water: number | null;
  electricStatus: 'pending' | 'paid';
  waterStatus: 'pending' | 'paid';
  matched: boolean;
  buildingName: string | null;
}

interface ImportPreview {
  fileName: string;
  rows: ImportPreviewRow[];
  matched: number;
  unmatched: number;
}

function statusTone(status: ApartmentPayStatus, overdue = false): WorkItemTone {
  if (status === 'paid' || status === 'newTenant') return 'success';
  if (overdue) return 'danger';
  return 'neutral';
}

function unitRentAmount(unit: ApartmentUnitBlock): number | null {
  if (unit.payStatus === 'vacant') return unit.monthlyRate > 0 ? unit.monthlyRate : null;
  const rentLine = unit.lines.find((line) => line.kind === 'rent' && line.amountPaid);
  if (rentLine?.amountPaid) return rentLine.amountPaid;
  if (unit.monthlyRate > 0) return unit.monthlyRate;
  return null;
}

/** Rent charged to an occupied unit this cycle. Vacant rates are not a charge. */
function cycleRentCharge(unit: ApartmentUnitBlock): number {
  if (!unit.tenantId || unit.payStatus === 'vacant') return 0;
  if (unit.monthlyRate > 0) return unit.monthlyRate;
  return unitRentAmount(unit) ?? 0;
}

/**
 * Still owed by an occupied unit: unpaid or partial rent, plus unpaid electric and water.
 * Vacant meter amounts are not tenant collection.
 */
function amountPending(unit: ApartmentUnitBlock): number {
  if (!unit.tenantId || unit.payStatus === 'vacant') return 0;
  let owed = 0;
  if (unit.payStatus === 'unpaid' || unit.payStatus === 'partial') {
    const paid = unit.lines.find((line) => line.kind === 'rent')?.amountPaid ?? 0;
    owed += Math.max(0, cycleRentCharge(unit) - paid);
  }
  // A part-paid bill owes only its balance, not the whole bill.
  for (const kind of ['electric', 'water'] as const) {
    if (!utilityUnpaid(unit, kind)) continue;
    const line = unit.lines.find((row) => row.kind === kind);
    owed += line?.balance ?? unitUtilityAmount(unit, kind) ?? 0;
  }
  return owed;
}

function cycleChargeTotals(sheets: ApartmentBuildingSheet[]): { rent: number; pending: number } {
  let rent = 0;
  let pending = 0;
  for (const sheet of sheets) {
    for (const unit of sheet.units) {
      rent += cycleRentCharge(unit);
      pending += amountPending(unit);
    }
  }
  return { rent: round2(rent), pending: round2(pending) };
}

function rentStatusWord(unit: ApartmentUnitBlock): string {
  if (unit.payStatus === 'vacant') return 'Vacant';
  if (unit.payStatus === 'newTenant') return 'New tenant';
  if (unit.payStatus === 'unpaid') return 'Unpaid';
  if (unit.payStatus === 'partial') {
    const paid = unit.lines.find((line) => line.kind === 'rent')?.amountPaid ?? 0;
    const balance = Math.round(Math.max(0, unit.monthlyRate - paid) * 100) / 100;
    return balance > 0 ? `Owes ${formatCurrency(balance)}` : 'Partial';
  }
  return 'Paid';
}

function rentStatusTone(status: ApartmentPayStatus): StatusTone {
  switch (status) {
    case 'unpaid':
      return 'unpaid';
    case 'partial':
      return 'partial';
    case 'vacant':
      return 'muted';
    case 'newTenant':
      return 'new';
    default:
      return 'paid';
  }
}

/** "Moved out 17-Jun-26 · refund ₱8,426" for a unit whose tenant left during the cycle. */
function movedOutText(unit: ApartmentUnitBlock): string | null {
  if (!unit.movedOut) return null;
  const parts = [`Moved out${unit.movedOut.date ? ` ${unit.movedOut.date}` : ''}`];
  if (unit.movedOut.refund && unit.movedOut.refund > 0) {
    parts.push(`refund ${formatCurrency(unit.movedOut.refund)}`);
  }
  return parts.join(' · ');
}

/** Rent settled from the tenant's deposit. No cash, so there is no payment to undo. */
function rentFromDeposit(unit: ApartmentUnitBlock): boolean {
  return unit.lines.some((line) => line.kind === 'rent' && line.fromDeposit);
}

function unitDate(unit: ApartmentUnitBlock): { text: string; paid: boolean } | null {
  const paid = unit.lines.find((line) => line.datePaid)?.datePaid;
  if (paid) return { text: paid, paid: true };
  if (unit.dueDate) return { text: unit.dueDate, paid: false };
  return null;
}

function unitUtilityAmount(unit: ApartmentUnitBlock, kind: 'electric' | 'water'): number | null {
  const line = unit.lines.find((row) => row.kind === kind);
  if (!line) return null;
  return kind === 'electric' ? line.electric : line.water;
}

function utilityUnpaid(unit: ApartmentUnitBlock, kind: 'electric' | 'water'): boolean {
  return Boolean(unit.lines.find((row) => row.kind === kind)?.unpaid);
}

const EXCEL_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function manilaTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/** Ledger dates are `05-Nov-26`. Returns ISO `YYYY-MM-DD` when the label parses. */
function excelDayToIso(value: string | null): string | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d{1,2})-([A-Za-z]{3,4})-(\d{2})$/);
  if (!match) return null;
  const token = match[2].toLowerCase();
  const month = token === 'sept' ? 8 : EXCEL_MONTHS.indexOf(token.slice(0, 3));
  if (month < 0) return null;
  const year = 2000 + Number(match[3]);
  const day = Number(match[1]);
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isPastDue(dueLabel: string | null): boolean {
  const iso = excelDayToIso(dueLabel);
  if (!iso) return false;
  return iso < manilaTodayIso();
}

type FeeLook = 'paid' | 'unpaid' | 'overdue' | 'empty';

function feeLook(paid: boolean, hasAmount: boolean, dueLabel: string | null): FeeLook {
  if (!hasAmount) return 'empty';
  if (paid) return 'paid';
  return isPastDue(dueLabel) ? 'overdue' : 'unpaid';
}

function feeColor(look: FeeLook): string {
  if (look === 'paid') return 'text-emerald-600';
  if (look === 'overdue') return 'text-rose-600';
  if (look === 'empty') return 'text-gray-400';
  return 'text-gray-900';
}

function draftFromUnit(unit: ApartmentUnitBlock): UtilityDraft {
  const electric = unitUtilityAmount(unit, 'electric');
  const water = unitUtilityAmount(unit, 'water');
  return {
    electric: electric != null ? String(electric) : '',
    water: water != null ? String(water) : '',
  };
}

function parseDraftAmount(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const amount = Number(trimmed);
  if (!Number.isFinite(amount)) return null;
  return Math.round(amount * 100) / 100;
}

interface UtilityDraft {
  electric: string;
  water: string;
}

function round2(v: number): number {
  return Math.round((Number(v) || 0) * 100) / 100;
}

function formatClientExcelDay(iso: string): string {
  const clean = iso.slice(0, 10);
  const d = new Date(`${clean}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return clean;
  const day = d.toLocaleDateString('en-GB', { day: '2-digit', timeZone: 'UTC' });
  const month = d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  const year = d.toLocaleDateString('en-GB', { year: '2-digit', timeZone: 'UTC' });
  return `${day}-${month}-${year}`;
}

/**
 * Recompute unit utility rollups, per-building sheets, and period summary after
 * any optimistic edit so UI numbers update in 0ms without waiting on a round-trip.
 */
function rebuildRecordsState(params: {
  base: ApartmentRecordsData;
  sheets: ApartmentBuildingSheet[];
  nonUnitExpenses: ApartmentExpenseItem[];
  cashAllowance: number;
  cashAllowanceByBuilding?: Map<string, number>;
}): ApartmentRecordsData {
  const { base, nonUnitExpenses, cashAllowance, cashAllowanceByBuilding } = params;
  const unitUtilityItems: ApartmentExpenseItem[] = [];

  const updatedSheets = params.sheets.map((sheet) => {
    const electricTotal = round2(
      sheet.units.reduce(
        (s, u) => s + u.lines.reduce((ls, line) => ls + (line.electric || 0), 0),
        0
      )
    );
    const waterTotal = round2(
      sheet.units.reduce(
        (s, u) => s + u.lines.reduce((ls, line) => ls + (line.water || 0), 0),
        0
      )
    );
    // Same rule as the server: a real building bill replaces the unit readings.
    if (electricTotal > 0 && !buildingHasUtilityBill(nonUnitExpenses, sheet.buildingId, 'electricity')) {
      unitUtilityItems.push({
        id: `unit-util-${sheet.buildingId}-electricity`,
        date: base.endDate,
        description: 'Electricity — all units',
        amount: electricTotal,
        category: 'electricity',
        categoryLabel: 'Utilities — electricity',
        buildingId: sheet.buildingId,
        buildingName: sheet.shortName,
        unit: null,
        group: 'monthly',
        source: 'unit_utility',
      });
    }
    if (waterTotal > 0 && !buildingHasUtilityBill(nonUnitExpenses, sheet.buildingId, 'water')) {
      unitUtilityItems.push({
        id: `unit-util-${sheet.buildingId}-water`,
        date: base.endDate,
        description: 'Water — all units',
        amount: waterTotal,
        category: 'water',
        categoryLabel: 'Utilities — water',
        buildingId: sheet.buildingId,
        buildingName: sheet.shortName,
        unit: null,
        group: 'monthly',
        source: 'unit_utility',
      });
    }
    return {
      ...sheet,
      electricTotal,
      waterTotal,
    };
  });

  const allExpenses = [...nonUnitExpenses, ...unitUtilityItems].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );

  const finalSheets = updatedSheets.map((sheet) => {
    const sheetExpenses = base.buildingId
      ? allExpenses
      : allExpenses.filter((item) => item.buildingId === sheet.buildingId);
    return {
      ...sheet,
      expenses: sheetExpenses,
      expenseTotal: round2(sheetExpenses.reduce((s, e) => s + e.amount, 0)),
      cashAllowance:
        cashAllowanceByBuilding?.get(sheet.buildingId) ?? sheet.cashAllowance ?? 0,
    };
  });

  const expensesTotal = round2(allExpenses.reduce((s, e) => s + e.amount, 0));
  const electricTotal = round2(finalSheets.reduce((s, sh) => s + sh.electricTotal, 0));
  const waterTotal = round2(finalSheets.reduce((s, sh) => s + sh.waterTotal, 0));
  const collection = base.summary.collection;
  const cheque = base.summary.cheque;
  const roundedCashAllowance = round2(cashAllowance);

  return {
    ...base,
    expenses: allExpenses,
    sheets: finalSheets,
    summary: {
      ...base.summary,
      expenses: expensesTotal,
      electricTotal,
      waterTotal,
      cashAllowance: roundedCashAllowance,
      netIncome: round2(collection - expensesTotal),
      grandTotal: round2(collection - expensesTotal - roundedCashAllowance + cheque),
    },
  };
}

function applyOptimisticUtilitiesToRecords(
  prev: ApartmentRecordsData,
  updates: Array<{
    roomId: string;
    electric?: number | null;
    water?: number | null;
    electricStatus?: 'pending' | 'paid';
    waterStatus?: 'pending' | 'paid';
  }>,
  defaultBillStatus: 'pending' | 'paid'
): ApartmentRecordsData {
  const byRoom = new Map(updates.map((u) => [u.roomId, u]));
  const paidDateLabel = formatClientExcelDay(prev.defaultExpenseDate);

  const nextSheets = prev.sheets.map((sheet) => ({
    ...sheet,
    units: sheet.units.map((unit) => {
      const change = byRoom.get(unit.roomId);
      if (!change) return unit;

      const prevElectricLine = unit.lines.find((l) => l.kind === 'electric');
      const prevWaterLine = unit.lines.find((l) => l.kind === 'water');

      const nextElectric =
        change.electric !== undefined && change.electric !== null
          ? change.electric > 0
            ? change.electric
            : null
          : (prevElectricLine?.electric ?? null);
      const nextWater =
        change.water !== undefined && change.water !== null
          ? change.water > 0
            ? change.water
            : null
          : (prevWaterLine?.water ?? null);

      const elecPaid =
        change.electric !== undefined && change.electric !== null
          ? (change.electricStatus ?? defaultBillStatus) === 'paid'
          : Boolean(prevElectricLine && !prevElectricLine.unpaid);
      const waterPaid =
        change.water !== undefined && change.water !== null
          ? (change.waterStatus ?? defaultBillStatus) === 'paid'
          : Boolean(prevWaterLine && !prevWaterLine.unpaid);

      const baseLines: ApartmentLedgerLine[] = unit.lines.filter(
        (l) => l.kind !== 'electric' && l.kind !== 'water'
      );
      if (nextElectric != null && nextElectric > 0) {
        baseLines.push({
          kind: 'electric',
          label: 'Electric Bill',
          amountPaid: elecPaid ? nextElectric : null,
          datePaid: elecPaid ? prevElectricLine?.datePaid || paidDateLabel : null,
          electric: nextElectric,
          water: null,
          unpaid: !elecPaid,
        });
      }
      if (nextWater != null && nextWater > 0) {
        baseLines.push({
          kind: 'water',
          label: 'Water Bill',
          amountPaid: waterPaid ? nextWater : null,
          datePaid: waterPaid ? prevWaterLine?.datePaid || paidDateLabel : null,
          electric: null,
          water: nextWater,
          unpaid: !waterPaid,
        });
      }

      return { ...unit, lines: baseLines };
    }),
  }));

  const nonUnitExpenses = prev.expenses.filter((item) => item.source !== 'unit_utility');
  return rebuildRecordsState({
    base: prev,
    sheets: nextSheets,
    nonUnitExpenses,
    cashAllowance: prev.summary.cashAllowance,
  });
}

/** Move Total collection by a signed amount for the sheet that owns this unit. */
function shiftCollectionForRoom(
  prev: ApartmentRecordsData,
  roomId: string,
  delta: number
): ApartmentRecordsData {
  if (!delta) return prev;
  const collection = round2(Math.max(0, prev.summary.collection + delta));
  return {
    ...prev,
    sheets: prev.sheets.map((sheet) =>
      sheet.units.some((unit) => unit.roomId === roomId)
        ? { ...sheet, collection: round2(Math.max(0, sheet.collection + delta)) }
        : sheet
    ),
    summary: {
      ...prev.summary,
      collection,
      netIncome: round2(collection - prev.summary.expenses),
      grandTotal: round2(
        collection - prev.summary.expenses - prev.summary.cashAllowance + prev.summary.cheque
      ),
    },
  };
}

/** Show a part-paid electric or water line: what was received and what is still owed. */
function applyUtilityPartToRecords(
  prev: ApartmentRecordsData,
  roomId: string,
  kind: 'electric' | 'water',
  received: number,
  balance: number,
  paidDate: string
): ApartmentRecordsData {
  const paidLabel = formatClientExcelDay(paidDate);
  const patched = {
    ...prev,
    sheets: prev.sheets.map((sheet) => ({
      ...sheet,
      units: sheet.units.map((unit) =>
        unit.roomId !== roomId
          ? unit
          : {
              ...unit,
              lines: unit.lines.map((line) =>
                line.kind === kind
                  ? {
                      ...line,
                      amountPaid: round2((line.amountPaid ?? 0) + received),
                      datePaid: paidLabel,
                      unpaid: true,
                      balance,
                    }
                  : line
              ),
            }
      ),
    })),
  };
  return shiftCollectionForRoom(patched, roomId, received);
}

type MarkPaidKind = 'rent' | 'electric' | 'water';

/** Today when it sits in the cycle; otherwise the nearest edge the calendar can offer. */
function defaultPaidOn(startDate: string, endDate: string): string {
  const today = manilaTodayIso();
  if (today < startDate) return startDate;
  if (today > endDate) return endDate;
  return today;
}

function paidOnLabel(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  if (!year || !month || !day) return iso;
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Patch one unit after the server confirmed Mark paid, so the row and totals move at once. */
function applyMarkPaidToRecords(
  prev: ApartmentRecordsData,
  roomId: string,
  kind: MarkPaidKind,
  amount: number,
  paidDate: string
): ApartmentRecordsData {
  if (kind !== 'rent') {
    return applyOptimisticUtilitiesToRecords(
      prev,
      [
        kind === 'electric'
          ? { roomId, electric: amount, electricStatus: 'paid' }
          : { roomId, water: amount, waterStatus: 'paid' },
      ],
      'paid'
    );
  }

  const paidLabel = formatClientExcelDay(paidDate);
  const nextSheets = prev.sheets.map((sheet) => {
    if (!sheet.units.some((unit) => unit.roomId === roomId)) return sheet;
    const units = sheet.units.map((unit) => {
      if (unit.roomId !== roomId) return unit;
      return {
        ...unit,
        payStatus: 'paid' as const,
        lines: unit.lines.map((line) =>
          line.kind === 'rent'
            ? {
                ...line,
                amountPaid: round2((line.amountPaid ?? 0) + amount),
                datePaid: paidLabel,
                unpaid: false,
              }
            : line
        ),
      };
    });
    return {
      ...sheet,
      units,
      collection: round2(sheet.collection + amount),
      paidUnits: units.filter((u) => u.payStatus === 'paid' || u.payStatus === 'partial').length,
      unpaidUnits: units.filter((u) => u.payStatus === 'unpaid').length,
    };
  });

  const collection = round2(prev.summary.collection + amount);
  return {
    ...prev,
    sheets: nextSheets,
    summary: {
      ...prev.summary,
      collection,
      paidUnits: nextSheets.reduce((s, sh) => s + sh.paidUnits, 0),
      unpaidUnits: nextSheets.reduce((s, sh) => s + sh.unpaidUnits, 0),
      netIncome: round2(collection - prev.summary.expenses),
      grandTotal: round2(
        collection - prev.summary.expenses - prev.summary.cashAllowance + prev.summary.cheque
      ),
    },
  };
}

function applyMarkUnpaidToRecords(
  prev: ApartmentRecordsData,
  roomId: string,
  kind: MarkPaidKind,
  amount: number
): ApartmentRecordsData {
  if (kind !== 'rent') {
    return applyOptimisticUtilitiesToRecords(
      prev,
      [
        kind === 'electric'
          ? { roomId, electric: amount, electricStatus: 'pending' }
          : { roomId, water: amount, waterStatus: 'pending' },
      ],
      'pending'
    );
  }

  const nextSheets = prev.sheets.map((sheet) => {
    if (!sheet.units.some((unit) => unit.roomId === roomId)) return sheet;
    const units = sheet.units.map((unit) => {
      if (unit.roomId !== roomId) return unit;
      return {
        ...unit,
        payStatus: 'unpaid' as const,
        lines: unit.lines.map((line) =>
          line.kind === 'rent'
            ? { ...line, amountPaid: null, datePaid: null, unpaid: true }
            : line
        ),
      };
    });
    return {
      ...sheet,
      units,
      collection: round2(Math.max(0, sheet.collection - amount)),
      paidUnits: units.filter((u) => u.payStatus === 'paid' || u.payStatus === 'partial').length,
      unpaidUnits: units.filter((u) => u.payStatus === 'unpaid').length,
    };
  });

  const collection = round2(Math.max(0, prev.summary.collection - amount));
  return {
    ...prev,
    sheets: nextSheets,
    summary: {
      ...prev.summary,
      collection,
      paidUnits: nextSheets.reduce((s, sh) => s + sh.paidUnits, 0),
      unpaidUnits: nextSheets.reduce((s, sh) => s + sh.unpaidUnits, 0),
      netIncome: round2(collection - prev.summary.expenses),
      grandTotal: round2(
        collection - prev.summary.expenses - prev.summary.cashAllowance + prev.summary.cheque
      ),
    },
  };
}

function applyNoteToRecords(
  prev: ApartmentRecordsData,
  roomId: string,
  note: ApartmentUnitBlock['note']
): ApartmentRecordsData {
  return {
    ...prev,
    sheets: prev.sheets.map((sheet) => ({
      ...sheet,
      units: sheet.units.map((unit) => (unit.roomId === roomId ? { ...unit, note } : unit)),
    })),
  };
}

export default function ApartmentRecordsView({
  data: serverData,
  initialBuildingId = null,
}: {
  data: ApartmentRecordsData;
  initialBuildingId?: string | null;
}) {
  const router = useRouter();
  const { showNotification } = useNotifications();
  const { confirm, dialog } = useAppDialog();
  const [isPendingRoute, startRouteTransition] = useTransition();
  const [records, setRecords] = useState<ApartmentRecordsData>(serverData);
  const [activeBuildingId, setActiveBuildingId] = useState<string | null>(
    initialBuildingId ?? serverData.buildingId ?? null
  );
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, UtilityDraft>>({});
  const [billStatus, setBillStatus] = useState<'pending' | 'paid'>('pending');
  const [saving, setSaving] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importing, setImporting] = useState(false);
  const [periodOpen, setPeriodOpen] = useState(false);
  const [openingPeriod, setOpeningPeriod] = useState(false);
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [savingExpense, setSavingExpense] = useState(false);
  const [deletingExpenseId, setDeletingExpenseId] = useState<string | null>(null);
  const [expenseAmount, setExpenseAmount] = useState('');
  const [expenseDescription, setExpenseDescription] = useState('');
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory>('other');
  const [expenseGroup, setExpenseGroup] = useState<'monthly' | 'other'>('other');
  const [expenseDate, setExpenseDate] = useState(serverData.defaultExpenseDate);
  const [expenseBuildingId, setExpenseBuildingId] = useState(
    initialBuildingId || serverData.buildingId || ''
  );
  const [expenseRoomId, setExpenseRoomId] = useState('');
  const [openRoomId, setOpenRoomId] = useState<string | null>(null);
  const [markingKey, setMarkingKey] = useState<string | null>(null);
  const [paidPrompt, setPaidPrompt] = useState<{
    unit: ApartmentUnitBlock;
    kind: MarkPaidKind;
    partAmount?: number;
  } | null>(null);
  const [paidOn, setPaidOn] = useState('');
  const [occupantDialog, setOccupantDialog] = useState<'set' | 'moveout' | null>(null);

  useEffect(() => {
    setRecords(serverData);
  }, [serverData]);

  // Instant 0ms client-side filter for apartment tabs when all buildings are loaded.
  const data = useMemo<ApartmentRecordsData>(() => {
    if (!activeBuildingId || records.buildingId === activeBuildingId) {
      return records;
    }
    const filteredSheets = records.sheets.filter(
      (sheet) => sheet.buildingId === activeBuildingId
    );
    const sheet = filteredSheets[0];
    const filteredExpenses = sheet
      ? sheet.expenses
      : records.expenses.filter((item) => item.buildingId === activeBuildingId);
    const collection = sheet ? sheet.collection : 0;
    const expensesTotal = sheet
      ? sheet.expenseTotal
      : round2(filteredExpenses.reduce((s, e) => s + e.amount, 0));
    const cashAllowance = sheet?.cashAllowance ?? 0;
    const cheque = sheet?.cheque ?? 0;

    return {
      ...records,
      buildingId: activeBuildingId,
      sheets: filteredSheets,
      expenses: filteredExpenses,
      summary: {
        collection,
        expenses: expensesTotal,
        cashAllowance,
        cheque,
        netIncome: round2(collection - expensesTotal),
        grandTotal: round2(collection - expensesTotal - cashAllowance + cheque),
        electricTotal: sheet ? sheet.electricTotal : 0,
        waterTotal: sheet ? sheet.waterTotal : 0,
        depositCollected: sheet?.depositCollected ?? 0,
        depositBalance: sheet?.depositBalance ?? 0,
        paidUnits: sheet ? sheet.paidUnits : 0,
        unpaidUnits: sheet ? sheet.unpaidUnits : 0,
        vacantUnits: sheet ? sheet.vacantUnits : 0,
        newTenantUnits: sheet ? sheet.newTenantUnits : 0,
        occupiedUnits: sheet ? sheet.occupiedUnits : 0,
        totalUnits: sheet ? sheet.totalUnits : 0,
      },
    };
  }, [records, activeBuildingId]);

  const selectedBuilding = activeBuildingId || 'ALL';

  const buildRecordsUrl = (monthKey: string, bldg: string) => {
    const params = new URLSearchParams();
    if (monthKey) params.set('month', monthKey);
    if (bldg && bldg !== 'ALL') params.set('buildingId', bldg);
    const qs = params.toString();
    return qs ? `/admin/reports/apartment-records?${qs}` : '/admin/reports/apartment-records';
  };

  const setQuery = (next: { month?: string; buildingId?: string }) => {
    const nextBldg = next.buildingId ?? selectedBuilding;
    const nextMonth = next.month ?? data.monthKey;

    // Switching apartments within the same loaded month needs zero server calls.
    if (next.month === undefined || next.month === records.monthKey) {
      const normalized = nextBldg === 'ALL' ? null : nextBldg;
      setActiveBuildingId(normalized);
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', buildRecordsUrl(nextMonth, nextBldg));
      }
      return;
    }

    startRouteTransition(() => {
      router.push(buildRecordsUrl(nextMonth, nextBldg));
    });
  };

  const refreshInBackground = () => {
    startRouteTransition(() => {
      router.refresh();
    });
  };

  const openPaidPrompt = (unit: ApartmentUnitBlock, kind: MarkPaidKind, partAmount?: number) => {
    setPaidOn(defaultPaidOn(data.startDate, data.endDate));
    setPaidPrompt({ unit, kind, partAmount });
  };

  // Settles the open balance (rent) or the existing bill (electric, water) on the date the office picked.
  // The server response drives the row update, so there is no refetch before the panel changes.
  const markLinePaid = async (
    unit: ApartmentUnitBlock,
    kind: MarkPaidKind,
    partAmount: number | undefined,
    paidDate: string
  ): Promise<boolean> => {
    if (markingKey) return false;
    const label = kind === 'rent' ? 'Rent' : kind === 'electric' ? 'Electric' : 'Water';
    setMarkingKey(`${unit.roomId}:${kind}`);
    try {
      const response = await fetch('/api/reports/apartment-records/mark-paid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          roomId: unit.roomId,
          kind,
          startDate: data.startDate,
          endDate: data.endDate,
          paidDate,
          ...(partAmount != null ? { amount: partAmount } : {}),
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(json.error || 'Failed to mark as paid');
      }
      const paid = json.data as {
        amount: number;
        paidDate: string;
        alreadyPaid?: boolean;
        paymentId?: string;
        balance?: number;
      };
      const stillOwed = kind !== 'rent' && (paid.balance ?? 0) > 0.009;
      setRecords((prev) => {
        if (stillOwed) {
          return applyUtilityPartToRecords(prev, unit.roomId, kind, paid.amount, paid.balance ?? 0, paid.paidDate);
        }
        const settled = applyMarkPaidToRecords(prev, unit.roomId, kind, paid.amount, paid.paidDate);
        // Rent already moved Total collection. A utility bill only does when a real payment was made.
        return kind !== 'rent' && paid.paymentId ? shiftCollectionForRoom(settled, unit.roomId, paid.amount) : settled;
      });
      clearCachedJson();
      showNotification({
        type: 'success',
        title: stillOwed ? `${label} part payment recorded` : `${label} marked paid`,
        message: stillOwed
          ? `${formatCurrency(paid.amount)} received on ${paidOnLabel(paid.paidDate)} for ${unit.unit}. ${formatCurrency(paid.balance ?? 0)} is still owed.`
          : kind === 'rent'
            ? `${formatCurrency(paid.amount)} recorded as cash on ${paidOnLabel(paid.paidDate)} for ${unit.unit}. Use Void on the receipt to undo.`
            : `${unit.unit} ${label.toLowerCase()} bill is paid on ${paidOnLabel(paid.paidDate)}.`,
      });
      if (!paid.alreadyPaid) refreshInBackground();
      return true;
    } catch (err) {
      showNotification({
        type: 'error',
        title: `Could not mark ${label.toLowerCase()} paid`,
        message: err instanceof Error ? err.message : 'Try again or use Payments.',
      });
      return false;
    } finally {
      setMarkingKey(null);
    }
  };

  const confirmPaidOn = async () => {
    if (!paidPrompt || !paidOn) return;
    const ok = await markLinePaid(paidPrompt.unit, paidPrompt.kind, paidPrompt.partAmount, paidOn);
    if (ok) setPaidPrompt(null);
  };

  const latestPaidOn = data.endDate < manilaTodayIso() ? data.endDate : manilaTodayIso();
  const paidOnInRange = paidOn >= data.startDate && paidOn <= latestPaidOn;

  const markLineUnpaid = async (unit: ApartmentUnitBlock, kind: MarkPaidKind) => {
    if (markingKey) return;
    const label = kind === 'rent' ? 'Rent' : kind === 'electric' ? 'Electric' : 'Water';
    setMarkingKey(`${unit.roomId}:${kind}:unpaid`);
    try {
      const response = await fetch('/api/reports/apartment-records/mark-unpaid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          roomId: unit.roomId,
          kind,
          startDate: data.startDate,
          endDate: data.endDate,
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(json.error || 'Failed to mark as unpaid');
      }
      const unpaid = json.data as { amount: number; voided?: number };
      setRecords((prev) => {
        const reopened = applyMarkUnpaidToRecords(prev, unit.roomId, kind, unpaid.amount);
        // Utility receipts made from this page are voided, so they leave Total collection too.
        return kind !== 'rent' && unpaid.voided
          ? shiftCollectionForRoom(reopened, unit.roomId, -unpaid.voided)
          : reopened;
      });
      clearCachedJson();
      showNotification({
        type: 'success',
        title: `${label} marked unpaid`,
        message:
          kind === 'rent'
            ? `Unit ${unit.unit} rent payments for this cycle were voided. The invoice is open again.`
            : `Unit ${unit.unit} ${label.toLowerCase()} bill is unpaid.`,
      });
      refreshInBackground();
    } catch (err) {
      showNotification({
        type: 'error',
        title: `Could not mark ${label.toLowerCase()} unpaid`,
        message: err instanceof Error ? err.message : 'Try again.',
      });
    } finally {
      setMarkingKey(null);
    }
  };

  const saveUnitNote = (roomId: string, note: ApartmentUnitBlock['note']) => {
    setRecords((prev) => applyNoteToRecords(prev, roomId, note));
  };

  const orderedSheets = useMemo(() => {
    return [...data.sheets].sort(
      (left, right) =>
        buildingTabOrder(left.shortName || left.name) -
        buildingTabOrder(right.shortName || right.name)
    );
  }, [data.sheets]);

  // All apartments: one jump bar, collapsible sections, and the section in view is highlighted
  const multiApartment = orderedSheets.length > 1;
  const [collapsedSheetIds, setCollapsedSheetIds] = useState<string[]>([]);
  const [activeSheetId, setActiveSheetId] = useState<string | null>(null);

  useEffect(() => {
    if (!multiApartment) {
      setActiveSheetId(null);
      return;
    }
    const root = document.querySelector<HTMLElement>('[data-app-main]');
    const targets = orderedSheets
      .map((sheet) => document.getElementById(sheetAnchorId(sheet.buildingId)))
      .filter((node): node is HTMLElement => node !== null);
    if (targets.length === 0 || typeof IntersectionObserver === 'undefined') return;
    setActiveSheetId((current) => current ?? orderedSheets[0]?.buildingId ?? null);
    const visible = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.getAttribute('data-sheet-id');
          if (!id) continue;
          if (entry.isIntersecting) visible.set(id, entry.boundingClientRect.top);
          else visible.delete(id);
        }
        // The apartment whose top edge is closest to the top of the screen wins.
        let best: string | null = null;
        let bestTop = Number.POSITIVE_INFINITY;
        for (const [id, top] of visible) {
          const distance = Math.abs(top - 120);
          if (distance < bestTop) {
            best = id;
            bestTop = distance;
          }
        }
        if (best) setActiveSheetId(best);
      },
      { root, rootMargin: '-100px 0px -45% 0px', threshold: [0, 0.01] }
    );
    targets.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [multiApartment, orderedSheets]);

  const toggleSheetCollapsed = (buildingId: string) => {
    setCollapsedSheetIds((prev) =>
      prev.includes(buildingId) ? prev.filter((id) => id !== buildingId) : [...prev, buildingId]
    );
  };

  const jumpToSheet = (buildingId: string) => {
    setCollapsedSheetIds((prev) => prev.filter((id) => id !== buildingId));
    setActiveSheetId(buildingId);
    requestAnimationFrame(() => {
      const node = document.getElementById(sheetAnchorId(buildingId));
      if (!node) return;
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      node.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    });
  };

  useEffect(() => {
    setExpenseDate(data.defaultExpenseDate);
    setExpenseBuildingId(data.buildingId || '');
    setExpenseRoomId('');
  }, [data.defaultExpenseDate, data.buildingId]);

  // Units the expense can be tied to: the chosen apartment (or the only one on screen)
  const expenseUnitOptions = useMemo(() => {
    const buildingId = data.buildingId || expenseBuildingId;
    if (!buildingId) return [];
    const sheet = records.sheets.find((item) => item.buildingId === buildingId);
    return sheet ? sheet.units : [];
  }, [data.buildingId, records.sheets, expenseBuildingId]);

  const visibleUnits = useMemo(
    () => orderedSheets.flatMap((sheet) => sheet.units),
    [orderedSheets]
  );
  const visibleIds = useMemo(() => visibleUnits.map((unit) => unit.roomId), [visibleUnits]);
  const openUnitPanel = useMemo(() => {
    if (!openRoomId) return null;
    for (const sheet of orderedSheets) {
      const unit = sheet.units.find((row) => row.roomId === openRoomId);
      if (unit) return { unit, buildingName: sheet.shortName || sheet.name };
    }
    return null;
  }, [openRoomId, orderedSheets]);
  const unitsById = useMemo(
    () => new Map(visibleUnits.map((unit) => [unit.roomId, unit])),
    [visibleUnits]
  );

  // Selected units whose typed readings differ from what is saved
  const dirtyIds = useMemo(
    () =>
      selectedIds.filter((roomId) => {
        const unit = unitsById.get(roomId);
        const draft = drafts[roomId];
        if (!unit || !draft) return false;
        const saved = draftFromUnit(unit);
        return draft.electric !== saved.electric || draft.water !== saved.water;
      }),
    [selectedIds, drafts, unitsById]
  );

  // Status line: how many units are in each state, and rent still owed
  const statusSummary = useMemo(() => {
    const counts = { paid: 0, partial: 0, unpaid: 0, vacant: 0, newTenant: 0 };
    let rentDue = 0;
    for (const unit of visibleUnits) {
      counts[unit.payStatus] += 1;
      if (unit.payStatus === 'unpaid') {
        rentDue += unit.monthlyRate;
      } else if (unit.payStatus === 'partial') {
        const paid = unit.lines.find((line) => line.kind === 'rent')?.amountPaid ?? 0;
        rentDue += Math.max(0, unit.monthlyRate - paid);
      }
    }
    return { counts, rentDue: Math.round(rentDue * 100) / 100 };
  }, [visibleUnits]);

  useEffect(() => {
    setSelectedIds((prev) => {
      const next = prev.filter((id) => visibleIds.includes(id));
      return next.length === prev.length ? prev : next;
    });
  }, [visibleIds]);

  const applySelection = (ids: string[]) => {
    const unique = [...new Set(ids)];
    setSelectedIds(unique);
    setDrafts((prev) => {
      const next: Record<string, UtilityDraft> = {};
      for (const roomId of unique) {
        const unit = unitsById.get(roomId);
        next[roomId] = prev[roomId] || (unit ? draftFromUnit(unit) : { electric: '', water: '' });
      }
      return next;
    });
  };

  // Opening bulk edit selects every unit on screen, so the electric and water fields are
  // editable straight away. Untick a unit to leave it out.
  const enterBulkMode = () => {
    setOpenRoomId(null);
    setBulkMode(true);
    applySelection(visibleIds);
  };

  const toggleUnit = (roomId: string) => {
    applySelection(
      selectedIds.includes(roomId)
        ? selectedIds.filter((id) => id !== roomId)
        : [...selectedIds, roomId]
    );
  };

  const toggleSheet = (units: ApartmentUnitBlock[]) => {
    const ids = units.map((unit) => unit.roomId);
    const allOn = ids.length > 0 && ids.every((id) => selectedIds.includes(id));
    applySelection(
      allOn ? selectedIds.filter((id) => !ids.includes(id)) : [...new Set([...selectedIds, ...ids])]
    );
  };

  const setDraftValue = (roomId: string, field: keyof UtilityDraft, value: string) => {
    setDrafts((prev) => ({
      ...prev,
      [roomId]: {
        electric: prev[roomId]?.electric ?? '',
        water: prev[roomId]?.water ?? '',
        [field]: value,
      },
    }));
  };

  const exitBulkMode = () => {
    setBulkMode(false);
    setSelectedIds([]);
    setDrafts({});
    setBillStatus('pending');
  };

  const leaveBulkMode = async () => {
    if (dirtyIds.length > 0) {
      const discard = await confirm({
        title: 'Discard unsaved readings?',
        message: `${dirtyIds.length} unit${dirtyIds.length === 1 ? ' has' : 's have'} electric or water amounts that are not saved yet. They will be lost if you leave now.`,
        confirmText: 'Discard',
        cancelText: 'Keep editing',
        variant: 'danger',
      });
      if (!discard) return;
    }
    exitBulkMode();
  };

  // Keep unsaved edits across a page reload. Drafts live in localStorage, keyed by billing
  // period, and are dropped as soon as the edit is saved or discarded.
  const bulkDraftKey = `apartment-records:bulk-draft:${data.startDate}:${data.endDate}`;
  const expenseDraftKey = `apartment-records:expense-draft:${data.startDate}:${data.endDate}`;
  const [draftsRestoredFor, setDraftsRestoredFor] = useState<string | null>(null);

  useEffect(() => {
    try {
      const rawBulk = window.localStorage.getItem(bulkDraftKey);
      if (rawBulk) {
        const saved = JSON.parse(rawBulk) as {
          drafts?: Record<string, UtilityDraft>;
          selectedIds?: string[];
          billStatus?: 'pending' | 'paid';
        };
        if (saved.drafts && Object.keys(saved.drafts).length > 0) {
          setBulkMode(true);
          setOpenRoomId(null);
          setDrafts(saved.drafts);
          setSelectedIds(saved.selectedIds ?? Object.keys(saved.drafts));
          setBillStatus(saved.billStatus === 'paid' ? 'paid' : 'pending');
          showNotification({
            type: 'info',
            title: 'Unsaved changes restored',
            message: 'Your electric and water edits were kept. Save them or press Done to discard.',
          });
        }
      }
      const rawExpense = window.localStorage.getItem(expenseDraftKey);
      if (rawExpense) {
        const saved = JSON.parse(rawExpense) as Record<string, string>;
        setExpenseAmount(saved.amount ?? '');
        setExpenseDescription(saved.description ?? '');
        if (saved.category) setExpenseCategory(saved.category as ExpenseCategory);
        setExpenseGroup(saved.group === 'monthly' ? 'monthly' : 'other');
        if (saved.date) setExpenseDate(saved.date);
        if (saved.buildingId) setExpenseBuildingId(saved.buildingId);
        setExpenseRoomId(saved.roomId ?? '');
        setExpenseOpen(true);
      }
    } catch {
      // Corrupt or unavailable storage: start clean.
    }
    setDraftsRestoredFor(bulkDraftKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bulkDraftKey]);

  useEffect(() => {
    if (draftsRestoredFor !== bulkDraftKey) return;
    try {
      if (bulkMode && Object.keys(drafts).length > 0) {
        window.localStorage.setItem(
          bulkDraftKey,
          JSON.stringify({ drafts, selectedIds, billStatus })
        );
      } else {
        window.localStorage.removeItem(bulkDraftKey);
      }
    } catch {
      // Storage full or blocked: editing still works, it just won't survive a reload.
    }
  }, [bulkMode, drafts, selectedIds, billStatus, bulkDraftKey, draftsRestoredFor]);

  useEffect(() => {
    if (draftsRestoredFor !== bulkDraftKey) return;
    try {
      const hasContent = expenseAmount.trim() !== '' || expenseDescription.trim() !== '';
      if (expenseOpen && hasContent) {
        window.localStorage.setItem(
          expenseDraftKey,
          JSON.stringify({
            amount: expenseAmount,
            description: expenseDescription,
            category: expenseCategory,
            group: expenseGroup,
            date: expenseDate,
            buildingId: expenseBuildingId,
            roomId: expenseRoomId,
          })
        );
      } else if (!expenseOpen) {
        window.localStorage.removeItem(expenseDraftKey);
      }
    } catch {
      // See above.
    }
  }, [
    expenseOpen,
    expenseAmount,
    expenseDescription,
    expenseCategory,
    expenseGroup,
    expenseDate,
    expenseBuildingId,
    expenseRoomId,
    expenseDraftKey,
    bulkDraftKey,
    draftsRestoredFor,
  ]);

  const saveBulk = async () => {
    // Only send units and fields that actually changed — avoids rewriting untouched units.
    const updates = dirtyIds
      .map((roomId) => {
        const unit = unitsById.get(roomId);
        const draft = drafts[roomId];
        const saved = unit ? draftFromUnit(unit) : { electric: '', water: '' };
        const electricChanged = (draft?.electric ?? '') !== saved.electric;
        const waterChanged = (draft?.water ?? '') !== saved.water;
        return {
          roomId,
          electric: electricChanged ? parseDraftAmount(draft?.electric ?? '') : null,
          water: waterChanged ? parseDraftAmount(draft?.water ?? '') : null,
        };
      })
      .filter((row) => row.electric != null || row.water != null);

    if (updates.length === 0) {
      showNotification({
        type: 'warning',
        title: 'Amount required',
        message: 'Enter an electric or water amount on at least one selected unit. Type 0 to remove a bill.',
      });
      return;
    }

    const invalid = updates.find(
      (row) =>
        (row.electric != null && row.electric < 0) || (row.water != null && row.water < 0)
    );
    if (invalid) {
      showNotification({
        type: 'warning',
        title: 'Amount required',
        message: 'Electric and water amounts cannot be negative. Type 0 to remove a bill.',
      });
      return;
    }

    const snapshotRecords = records;
    const snapshotSelected = selectedIds;
    const snapshotDrafts = drafts;
    const snapshotStatus = billStatus;

    // Apply optimistic update immediately so numbers & totals reflect in 0ms.
    setRecords((prev) => applyOptimisticUtilitiesToRecords(prev, updates, snapshotStatus));
    exitBulkMode();
    setSaving(true);

    try {
      const response = await fetch('/api/reports/apartment-records/utilities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates,
          startDate: data.startDate,
          endDate: data.endDate,
          billStatus: snapshotStatus,
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(json.error || 'Failed to save utilities');
      }
      showNotification({
        type: 'success',
        title: 'Utilities saved',
        message: json.message || `Updated ${updates.length} units`,
      });
      refreshInBackground();
    } catch (err) {
      setRecords(snapshotRecords);
      setBulkMode(true);
      setSelectedIds(snapshotSelected);
      setDrafts(snapshotDrafts);
      setBillStatus(snapshotStatus);
      showNotification({
        type: 'error',
        title: 'Could not save',
        message: err instanceof Error ? err.message : 'Failed to save utilities',
      });
    } finally {
      setSaving(false);
    }
  };

  const closeImport = () => {
    if (importing) return;
    setImportOpen(false);
    setImportFile(null);
    setImportPreview(null);
  };

  const postImportPreview = async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    form.append('startDate', data.startDate);
    form.append('endDate', data.endDate);
    form.append('dryRun', 'true');
    if (data.buildingId) form.append('buildingId', data.buildingId);
    const response = await fetch('/api/reports/apartment-records/import', {
      method: 'POST',
      body: form,
    });
    const json = await response.json();
    if (!response.ok || !json.success) {
      throw new Error(json.error || 'Failed to import apartment records');
    }
    return json;
  };

  const previewImportFile = async (file: File) => {
    setImportFile(file);
    setImportPreview(null);
    setImporting(true);
    try {
      const json = await postImportPreview(file);
      setImportPreview(json.data as ImportPreview);
    } catch (err) {
      setImportFile(null);
      showNotification({
        type: 'error',
        title: 'Could not read file',
        message: err instanceof Error ? err.message : 'Failed to preview import',
      });
    } finally {
      setImporting(false);
    }
  };

  const commitImport = async () => {
    if (!importPreview) return;
    const previewToCommit = importPreview;
    const optimisticUpdates = previewToCommit.rows
      .filter((row) => row.matched && row.roomId)
      .map((row) => ({
        roomId: String(row.roomId),
        electric: row.electric,
        water: row.water,
        electricStatus: row.electricStatus,
        waterStatus: row.waterStatus,
      }));

    setImporting(true);
    try {
      const response = await fetch('/api/reports/apartment-records/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preview: previewToCommit,
          startDate: data.startDate,
          endDate: data.endDate,
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(json.error || 'Failed to import apartment records');
      }
      if (optimisticUpdates.length > 0) {
        setRecords((prev) =>
          applyOptimisticUtilitiesToRecords(prev, optimisticUpdates, 'pending')
        );
      }
      showNotification({
        type: 'success',
        title: 'Import saved',
        message: json.message || 'Utilities imported',
      });
      setImportOpen(false);
      setImportFile(null);
      setImportPreview(null);
      refreshInBackground();
    } catch (err) {
      showNotification({
        type: 'error',
        title: 'Could not import',
        message: err instanceof Error ? err.message : 'Failed to import apartment records',
      });
    } finally {
      setImporting(false);
    }
  };

  const openNextPeriod = async () => {
    if (!data.nextPeriod) return;
    const targetMonthKey = data.nextPeriod.monthKey;
    const targetLabel = data.nextPeriod.periodShortLabel;
    setOpeningPeriod(true);
    try {
      const response = await fetch('/api/reports/apartment-records/period', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          monthKey: targetMonthKey,
          buildingId: data.buildingId || undefined,
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(json.error || 'Failed to open billing period');
      }
      showNotification({
        type: 'success',
        title: 'Next period opened',
        message: json.message || `Opened ${targetLabel}`,
      });
      setPeriodOpen(false);
      startRouteTransition(() => {
        router.push(buildRecordsUrl(targetMonthKey, selectedBuilding));
      });
    } catch (err) {
      showNotification({
        type: 'error',
        title: 'Could not open period',
        message: err instanceof Error ? err.message : 'Failed to open billing period',
      });
    } finally {
      setOpeningPeriod(false);
    }
  };

  const closeExpense = () => {
    if (savingExpense) return;
    setExpenseOpen(false);
  };

  const saveExpense = async () => {
    const amount = parseDraftAmount(expenseAmount);
    const description = expenseDescription.trim();
    const buildingId = data.buildingId || expenseBuildingId;
    if (amount == null || amount <= 0) {
      showNotification({
        type: 'warning',
        title: 'Amount required',
        message: 'Enter an expense amount greater than zero.',
      });
      return;
    }
    if (!description) {
      showNotification({
        type: 'warning',
        title: 'Description required',
        message: 'Enter a short description for this expense.',
      });
      return;
    }
    if (!buildingId) {
      showNotification({
        type: 'warning',
        title: 'Building required',
        message: 'Choose which apartment this expense belongs to.',
      });
      return;
    }
    if (expenseDate < data.startDate || expenseDate > data.endDate) {
      showNotification({
        type: 'warning',
        title: 'Date outside this period',
        message: `Use a date between ${data.startDate} and ${data.endDate}.`,
      });
      return;
    }

    const chosenCategory = expenseCategory;
    const chosenGroup = expenseGroup;
    const chosenDate = expenseDate;
    const chosenRoomId = expenseRoomId;
    const targetBuilding = records.buildings.find((b) => b.id === buildingId);
    const targetUnit = expenseUnitOptions.find((u) => u.roomId === chosenRoomId);
    const tempId = `optimistic-exp-${Date.now()}`;
    const snapshotRecords = records;

    // Optimistic immediate UI update + close modal right away.
    setRecords((prev) => {
      const nonUnit = prev.expenses.filter((item) => item.source !== 'unit_utility');
      if (isCashAllowanceCategory(chosenCategory)) {
        const cashByBldg = new Map<string, number>();
        for (const sh of prev.sheets) {
          cashByBldg.set(sh.buildingId, sh.cashAllowance ?? 0);
        }
        cashByBldg.set(buildingId, round2((cashByBldg.get(buildingId) || 0) + amount));
        return rebuildRecordsState({
          base: prev,
          sheets: prev.sheets,
          nonUnitExpenses: nonUnit,
          cashAllowance: round2(prev.summary.cashAllowance + amount),
          cashAllowanceByBuilding: cashByBldg,
        });
      }

      const newItem: ApartmentExpenseItem = {
        id: tempId,
        date: formatClientExcelDay(chosenDate),
        description,
        amount,
        category: chosenCategory,
        categoryLabel: formatReportCategoryLabel(chosenCategory),
        buildingId,
        buildingName: targetBuilding?.shortName ?? null,
        unit: targetUnit?.unit ?? null,
        group: expenseGroupFor(
          { category: chosenCategory, description, source: 'expense' },
          chosenGroup === 'monthly'
        ),
        source: 'expense',
      };
      return rebuildRecordsState({
        base: prev,
        sheets: prev.sheets,
        nonUnitExpenses: [...nonUnit, newItem],
        cashAllowance: prev.summary.cashAllowance,
      });
    });

    setExpenseOpen(false);
    setExpenseAmount('');
    setExpenseDescription('');
    setExpenseCategory('other');
    setExpenseGroup('other');
    setExpenseRoomId('');
    setSavingExpense(true);

    try {
      const response = await fetch('/api/expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount,
          description,
          category: chosenCategory,
          isRecurring: chosenGroup === 'monthly',
          expenseDate: chosenDate,
          buildingId,
          ...(chosenRoomId ? { roomId: chosenRoomId } : {}),
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        throw new Error(json.error || 'Failed to add expense');
      }
      const realId = json?.expense?.id ? String(json.expense.id) : null;
      if (realId) {
        setRecords((prev) => ({
          ...prev,
          expenses: prev.expenses.map((item) =>
            item.id === tempId ? { ...item, id: realId } : item
          ),
          sheets: prev.sheets.map((sh) => ({
            ...sh,
            expenses: sh.expenses.map((item) =>
              item.id === tempId ? { ...item, id: realId } : item
            ),
          })),
        }));
      }
      showNotification({
        type: 'success',
        title: 'Expense added',
        message: `${description} saved to ${data.periodShortLabel}`,
      });
      refreshInBackground();
    } catch (err) {
      setRecords(snapshotRecords);
      showNotification({
        type: 'error',
        title: 'Could not add expense',
        message: err instanceof Error ? err.message : 'Failed to add expense',
      });
    } finally {
      setSavingExpense(false);
    }
  };

  const deleteExpenseRow = async (item: ApartmentExpenseItem) => {
    const ok = await confirm({
      title: 'Delete expense?',
      message: `Delete “${item.description}”? This cannot be undone.`,
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (!ok) return;

    const snapshotRecords = records;
    setDeletingExpenseId(item.id);
    setRecords((prev) => {
      const nonUnit = prev.expenses.filter(
        (row) => row.source !== 'unit_utility' && row.id !== item.id
      );
      return rebuildRecordsState({
        base: prev,
        sheets: prev.sheets,
        nonUnitExpenses: nonUnit,
        cashAllowance: prev.summary.cashAllowance,
      });
    });

    try {
      const response = await fetch(`/api/expenses/${item.id}`, { method: 'DELETE' });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || json.success === false) {
        throw new Error(json.error || json.details || 'Failed to delete expense');
      }
      showNotification({
        type: 'success',
        title: 'Expense deleted',
        message: `${item.description} removed from ${data.periodShortLabel}`,
      });
      refreshInBackground();
    } catch (err) {
      setRecords(snapshotRecords);
      showNotification({
        type: 'error',
        title: 'Could not delete expense',
        message: err instanceof Error ? err.message : 'Failed to delete expense',
      });
    } finally {
      setDeletingExpenseId(null);
    }
  };

  // One source of truth for money: the same server totals feed the Expenses card and the summary
  const s = data.summary;
  const charges = useMemo(() => cycleChargeTotals(data.sheets), [data.sheets]);
  const selectedBuildingName = data.buildingId
    ? data.buildings.find((building) => building.id === data.buildingId)?.shortName ?? 'Apartment'
    : 'All apartments';
  const summaryLabel = `${selectedBuildingName} · ${data.periodShortLabel}`;
  const cashForDeposit = round2(s.collection - s.expenses - s.cashAllowance);
  const showGrandTotalSeparately = s.grandTotal !== s.netIncome || s.cashAllowance !== 0 || s.cheque !== 0;
  const periodNeedsRecords =
    data.summary.collection === 0 &&
    data.summary.electricTotal === 0 &&
    data.summary.waterTotal === 0 &&
    data.summary.expenses === 0;

  return (
    <div className="space-y-6 print:space-y-4">
      <PageHeader
        title="Apartment records"
        description="Who paid in each building this cycle. Open the next period, then add electric, water, and expenses."
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Link href="/admin/reports">
              <Button variant="outline" size="sm">
                <ArrowLeft className="mr-2 h-4 w-4" />
                All reports
              </Button>
            </Link>
            <ApartmentRecordsExportMenu
              monthKey={data.monthKey}
              periodLabel={data.periodShortLabel}
              buildingId={selectedBuilding === 'ALL' ? null : selectedBuilding}
            />
            <Button variant="outline" size="sm" onClick={() => window.print()}>
              <Printer className="mr-2 h-4 w-4" />
              Print
            </Button>
          </div>
        }
      />

      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white p-4 shadow-sm print:hidden">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-xs font-medium uppercase tracking-wide text-gray-500">Apartment</div>
            <div
              role="group"
              aria-label="Choose apartment"
              className="mt-2 inline-flex flex-wrap gap-1 rounded-lg bg-gray-100 p-1"
            >
              <BuildingChip
                active={selectedBuilding === 'ALL'}
                onClick={() => setQuery({ buildingId: 'ALL' })}
                label="All apartments"
              />
              {data.buildings
                .slice()
                .sort(
                  (left, right) =>
                    buildingTabOrder(left.shortName) - buildingTabOrder(right.shortName)
                )
                .map((building) => (
                  <BuildingChip
                    key={building.id}
                    active={selectedBuilding === building.id}
                    onClick={() => setQuery({ buildingId: building.id })}
                    label={building.shortName}
                  />
                ))}
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {isPendingRoute ? (
              <span className="self-center text-xs font-medium text-gray-500" aria-live="polite">
                Syncing…
              </span>
            ) : null}
            <label className="text-sm text-gray-600">
              Billing period
              <select
                value={data.monthKey}
                onChange={(event) => setQuery({ month: event.target.value })}
                className="ml-2 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm text-gray-800"
              >
                {(data.availableMonths.length > 0
                  ? data.availableMonths
                  : [{ value: data.monthKey, label: data.periodLabel }]
                ).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            {data.nextPeriod ? (
              <Button
                type="button"
                size="sm"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => setPeriodOpen(true)}
              >
                Add next period
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {visibleUnits.length > 0 ? (
        <StatusLine counts={statusSummary.counts} rentDue={statusSummary.rentDue} />
      ) : null}

      {periodNeedsRecords ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 print:hidden">
          <p className="font-medium">No collection, utilities, or expenses in {data.periodShortLabel} yet.</p>
          <p className="mt-1 text-amber-800">
            Add electric and water with <span className="font-medium">Import CSV</span> or{' '}
            <span className="font-medium">Edit bulk</span>. Add expenses on the right. Rent invoices
            for occupied units are created when you open the next billing period.
          </p>
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(280px,0.9fr)]">
        <div className="space-y-5">
          <TenantListToolbar
            bulkMode={bulkMode}
            billStatus={billStatus}
            saving={saving}
            dirtyCount={dirtyIds.length}
            onBillStatusChange={setBillStatus}
            onToggleBulk={() => (bulkMode ? void leaveBulkMode() : enterBulkMode())}
            onImport={() => setImportOpen(true)}
            onSave={() => void saveBulk()}
          />
          {multiApartment ? (
            <ApartmentJumpBar
              sheets={orderedSheets}
              activeId={activeSheetId}
              onJump={jumpToSheet}
            />
          ) : null}
          {orderedSheets.length === 0 ? (
            <TableCard title="Tenants">
              <p className="px-6 py-8 text-sm text-gray-500">No units in this apartment yet.</p>
            </TableCard>
          ) : (
            orderedSheets.map((sheet) => (
              <BuildingTenantList
                key={sheet.buildingId}
                sheet={sheet}
                showTitle={multiApartment}
                collapsible={multiApartment}
                collapsed={multiApartment && collapsedSheetIds.includes(sheet.buildingId)}
                onToggleCollapsed={() => toggleSheetCollapsed(sheet.buildingId)}
                bulkMode={bulkMode}
                selectedIds={selectedIds}
                openRoomId={openRoomId}
                drafts={drafts}
                onToggleUnit={toggleUnit}
                onToggleSheet={() => toggleSheet(sheet.units)}
                onDraftChange={setDraftValue}
                onOpenUnit={setOpenRoomId}
                markingKey={markingKey}
                onMarkPaid={(unit, kind) => openPaidPrompt(unit, kind)}
                onMarkUnpaid={(unit, kind) => void markLineUnpaid(unit, kind)}
                startDate={data.startDate}
                endDate={data.endDate}
                onNoteSaved={saveUnitNote}
              />
            ))
          )}
        </div>

        <aside className="space-y-5 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
          <ExpensePanel
            periodLabel={data.periodShortLabel}
            items={data.expenses}
            showBuilding={!data.buildingId && data.buildings.length > 1}
            total={data.summary.expenses}
            deletingId={deletingExpenseId}
            onAdd={() => setExpenseOpen(true)}
            onDelete={(item) => void deleteExpenseRow(item)}
          />
          <OccupancyCard sheets={orderedSheets} />
          <TableCard title="Period summary" description={summaryLabel}>
            {orderedSheets.length > 1
              ? orderedSheets.map((sheet) => (
                  <SummaryRow
                    key={sheet.buildingId}
                    label={`Collection · ${sheet.shortName}`}
                    value={sheet.collection}
                  />
                ))
              : null}
            <SummaryRow
              label="Total collection"
              value={s.collection}
              variant={orderedSheets.length > 1 ? 'subtotal' : 'line'}
              title="Cash received this cycle: rent, electric, water, advance and deposits. Cheques are listed separately below."
            />
            <SummaryRow label="Less expenses" value={s.expenses} variant="deduct" />
            {showGrandTotalSeparately ? (
              <>
                <SummaryRow label="Net income" value={s.netIncome} variant="subtotal" />
                {s.cashAllowance !== 0 && (
                  <SummaryRow label="Less cash allowance" value={s.cashAllowance} variant="deduct" />
                )}
                <SummaryRow
                  label="Cash for deposit"
                  value={cashForDeposit}
                  variant="subtotal"
                  title="What is left in cash to take to the bank: collection, less expenses, less cash allowance."
                />
                {s.cheque !== 0 && <SummaryRow label="Plus cheque" value={s.cheque} />}
                <SummaryRow label="Grand total" value={s.grandTotal} variant="total" />
              </>
            ) : (
              <SummaryRow label="Net income" value={s.netIncome} variant="total" />
            )}
            <SummaryHeading>Billed this cycle</SummaryHeading>
            <SummaryRow label="Rent" value={charges.rent} />
            <SummaryRow label="Electric" value={s.electricTotal} />
            <SummaryRow label="Water" value={s.waterTotal} />
            <SummaryRow
              label={
                orderedSheets.length === 1
                  ? `Pending for collection · ${orderedSheets[0].shortName}`
                  : 'Pending for collection'
              }
              value={charges.pending}
              title="Charged this cycle and not yet collected. Net income uses money already received, so this is not deducted."
            />
            {orderedSheets.length > 1
              ? orderedSheets.map((sheet) => (
                  <SummaryRow
                    key={`pending-${sheet.buildingId}`}
                    variant="note"
                    label={sheet.shortName}
                    value={cycleChargeTotals([sheet]).pending}
                    title={`Charged this cycle at ${sheet.shortName} and not yet collected.`}
                  />
                ))
              : null}
            <SummaryHeading>Held for tenants</SummaryHeading>
            <SummaryRow
              label="Deposit collected"
              value={s.depositCollected ?? 0}
              title="Security deposits received during this cycle. They are part of Total collection, as on the office sheet."
            />
            <SummaryRow
              label="Deposit balance"
              value={s.depositBalance ?? 0}
              title="Still held for tenants at the end of this cycle."
            />
          </TableCard>
          <TableCard
            title="History"
            description={`Changes made on this page · ${data.periodShortLabel}`}
            actions={<ApartmentHistoryAllLink />}
            className="print:hidden"
          >
            <ApartmentHistoryList
              startDate={data.startDate}
              endDate={data.endDate}
              buildingId={data.buildingId}
              refreshToken={records}
            />
          </TableCard>
        </aside>
      </div>

      <Dialog
        isOpen={importOpen}
        onClose={closeImport}
        title="Import CSV"
        description={`Electric and water from the APRT. RECORDS spreadsheet will be saved to ${data.periodShortLabel}. Rent and expenses are not imported.`}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={closeImport} disabled={importing}>
              Cancel
            </Button>
            <Button
              onClick={() => void commitImport()}
              isLoading={importing}
              disabled={!importPreview || importPreview.matched === 0}
            >
              Import {importPreview && importPreview.matched > 0 ? `${importPreview.matched} units` : ''}
            </Button>
          </>
        }
      >
        <FileDropzone
          accept=".xlsx,.xlsm,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          label="Drop the apartment records spreadsheet or CSV"
          hint="Same layout as APRT. RECORDS (Balibago left, Villasol right), or building,unit,electric,water CSV."
          disabled={importing}
          onFiles={(files) => {
            const file = files[0];
            if (file) void previewImportFile(file);
          }}
          className="mb-4"
        />
        <p className="mb-3 text-xs text-gray-500">
          Need a simple file?{' '}
          <a
            href="/api/reports/apartment-records/import"
            className="font-medium text-gray-800 underline"
          >
            Download CSV template
          </a>
        </p>
        {importFile ? (
          <p className="mb-2 text-sm text-gray-700">
            {importFile.name}
            {importPreview
              ? ` · ${importPreview.matched} matched, ${importPreview.unmatched} unmatched`
              : importing
                ? ' · Reading…'
                : ''}
          </p>
        ) : null}
        {importPreview && importPreview.unmatched > 0 ? (
          <p className="mb-2 text-sm text-amber-700">
            {importPreview.unmatched} row{importPreview.unmatched === 1 ? '' : 's'} did not match a
            Balibago or Villasol room and will be skipped.
          </p>
        ) : null}
        {importPreview ? (
          <div className="max-h-64 overflow-auto rounded-lg border border-gray-200">
            <table className="min-w-full text-left text-xs">
              <thead className="bg-gray-50 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-3 py-2">Unit</th>
                  <th className="px-3 py-2 text-right">Electric</th>
                  <th className="px-3 py-2 text-right">Water</th>
                  <th className="px-3 py-2">Match</th>
                </tr>
              </thead>
              <tbody>
                {importPreview.rows.map((row, index) => (
                  <tr key={`${row.buildingKey}-${row.unitKey}-${index}`} className="border-t border-gray-100">
                    <td className="px-3 py-1.5 text-gray-800">
                      {row.buildingName || row.buildingKey} {row.unitLabel}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-gray-700">
                      {row.electric != null ? formatCurrency(row.electric) : '—'}
                      {row.electric != null ? (
                        <span className="ml-1 text-gray-400">
                          {row.electricStatus === 'paid' ? 'paid' : 'unpaid'}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-gray-700">
                      {row.water != null ? formatCurrency(row.water) : '—'}
                      {row.water != null ? (
                        <span className="ml-1 text-gray-400">
                          {row.waterStatus === 'paid' ? 'paid' : 'unpaid'}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-1.5">
                      {row.matched ? (
                        <span className="text-emerald-600">Matched</span>
                      ) : (
                        <span className="text-rose-600">No room</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        isOpen={periodOpen}
        onClose={() => {
          if (!openingPeriod) setPeriodOpen(false);
        }}
        title="Add next billing period"
        description={
          data.nextPeriod
            ? `Open ${data.nextPeriod.periodLabel} and create rent invoices for occupied units that do not have this month yet${
                data.buildingId ? '' : ' (all apartments on this page)'
              }.`
            : undefined
        }
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setPeriodOpen(false)}
              disabled={openingPeriod}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void openNextPeriod()}
              isLoading={openingPeriod}
              disabled={!data.nextPeriod}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              Open {data.nextPeriod?.periodShortLabel || 'next period'}
            </Button>
          </>
        }
      >
        {data.nextPeriod ? (
          <div className="space-y-3 text-sm text-gray-700">
            <p>
              Occupied units stay on the ledger. Future-month rent invoices stay draft until the
              issue date. Then add electric, water, and expenses on that period.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-gray-600">
              <li>Rent: one invoice per occupied unit for this month, skipped if it already exists</li>
              <li>Electric and water: Import CSV or Edit bulk after the period opens</li>
              <li>Expenses: Add expense on the right-hand list</li>
              <li>Rent payments: open the unit panel, then Payment, or use Payments</li>
            </ul>
          </div>
        ) : (
          <p className="text-sm text-gray-600">The next billing period is already open.</p>
        )}
      </Dialog>

      <Dialog
        isOpen={expenseOpen}
        onClose={closeExpense}
        title="Add expense"
        description={`Saved to ${data.periodShortLabel}. Use a date inside this 16th–15th cycle.`}
        footer={
          <>
            <Button variant="outline" onClick={closeExpense} disabled={savingExpense}>
              Cancel
            </Button>
            <Button onClick={() => void saveExpense()} isLoading={savingExpense}>
              Save expense
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="Amount" htmlFor="apartment-expense-amount" required>
            <Input
              id="apartment-expense-amount"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={expenseAmount}
              onChange={(event) => setExpenseAmount(event.target.value)}
            />
          </FormField>
          <FormField label="Description" htmlFor="apartment-expense-description" required>
            <Textarea
              id="apartment-expense-description"
              rows={2}
              value={expenseDescription}
              onChange={(event) => setExpenseDescription(event.target.value)}
            />
          </FormField>
          <FormField label="Category" htmlFor="apartment-expense-category">
            <Select
              id="apartment-expense-category"
              value={expenseCategory}
              onChange={(event) => {
                const next = event.target.value as ExpenseCategory;
                setExpenseCategory(next);
                setExpenseGroup(isMonthlyByDefault(next) ? 'monthly' : 'other');
              }}
            >
              {EXPENSE_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {EXPENSE_CATEGORY_LABELS[category]}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            label="Shows under"
            htmlFor="apartment-expense-group"
            hint="Monthly expenses repeat every cycle (cleaning, garbage, diesel, salary, electric and water bills). Other expenses are one-off."
          >
            <Select
              id="apartment-expense-group"
              value={expenseGroup}
              onChange={(event) => setExpenseGroup(event.target.value as 'monthly' | 'other')}
            >
              <option value="monthly">Monthly expenses</option>
              <option value="other">Other expenses</option>
            </Select>
          </FormField>
          <FormField label="Date" htmlFor="apartment-expense-date" required>
            <Input
              id="apartment-expense-date"
              type="date"
              min={data.startDate}
              max={data.endDate}
              value={expenseDate}
              onChange={(event) => setExpenseDate(event.target.value)}
            />
          </FormField>
          {!data.buildingId ? (
            <FormField label="Apartment" htmlFor="apartment-expense-building" required>
              <Select
                id="apartment-expense-building"
                value={expenseBuildingId}
                onChange={(event) => {
                  setExpenseBuildingId(event.target.value);
                  setExpenseRoomId('');
                }}
              >
                <option value="">Choose apartment</option>
                {data.buildings.map((building) => (
                  <option key={building.id} value={building.id}>
                    {building.shortName}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
          <FormField
            label="Unit (optional)"
            htmlFor="apartment-expense-unit"
            hint="Leave blank for a building-wide expense."
          >
            <Select
              id="apartment-expense-unit"
              value={expenseRoomId}
              onChange={(event) => setExpenseRoomId(event.target.value)}
              disabled={expenseUnitOptions.length === 0}
            >
              <option value="">Whole building</option>
              {expenseUnitOptions.map((unit) => (
                <option key={unit.roomId} value={unit.roomId}>
                  Unit {unit.unit}
                  {unit.tenantName ? ` — ${unit.tenantName}` : ''}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
      </Dialog>
      <Dialog
        isOpen={paidPrompt != null}
        onClose={() => {
          if (markingKey) return;
          setPaidPrompt(null);
        }}
        title="When was this paid?"
        description={
          paidPrompt
            ? `${
                paidPrompt.kind === 'rent' ? 'Rent' : paidPrompt.kind === 'electric' ? 'Electric' : 'Water'
              }${
                paidPrompt.partAmount != null
                  ? ` part payment of ${formatCurrency(paidPrompt.partAmount)}`
                  : ''
              } for ${paidPrompt.unit.unit}. Choose a day in ${data.periodShortLabel}.`
            : undefined
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setPaidPrompt(null)} disabled={markingKey != null}>
              Cancel
            </Button>
            <Button
              onClick={() => void confirmPaidOn()}
              isLoading={markingKey != null}
              disabled={!paidOnInRange}
            >
              Mark paid
            </Button>
          </>
        }
      >
        <FormField label="Date paid" htmlFor="apartment-paid-on" required>
          <Input
            id="apartment-paid-on"
            type="date"
            min={data.startDate}
            max={latestPaidOn}
            value={paidOn}
            onChange={(event) => setPaidOn(event.target.value)}
          />
        </FormField>
        {latestPaidOn < data.startDate ? (
          <p className="mt-3 text-sm text-gray-600">This billing period has not started yet.</p>
        ) : null}
      </Dialog>
      {openUnitPanel ? (
        <UnitTenantPanel
          unit={openUnitPanel.unit}
          buildingName={openUnitPanel.buildingName}
          periodLabel={data.periodShortLabel}
          markingKey={markingKey}
          onMarkPaid={(kind, amount) => openPaidPrompt(openUnitPanel.unit, kind, amount)}
          onMarkUnpaid={(kind) => void markLineUnpaid(openUnitPanel.unit, kind)}
          startDate={data.startDate}
          endDate={data.endDate}
          onNoteSaved={(note) => saveUnitNote(openUnitPanel.unit.roomId, note)}
          onSetOccupant={() => setOccupantDialog('set')}
          onMoveOut={() => setOccupantDialog('moveout')}
          onClose={() => setOpenRoomId(null)}
        />
      ) : null}
      {openUnitPanel ? (
        <>
          <SetOccupantDialog
            isOpen={occupantDialog === 'set'}
            onClose={() => setOccupantDialog(null)}
            unit={currentOccupantUnit(openUnitPanel.unit)}
            monthKey={data.monthKey}
            onSaved={() => {
              clearCachedJson();
              refreshInBackground();
            }}
          />
          <MoveOutDialog
            isOpen={occupantDialog === 'moveout'}
            onClose={() => setOccupantDialog(null)}
            unit={currentOccupantUnit(openUnitPanel.unit)}
            onSaved={() => {
              clearCachedJson();
              refreshInBackground();
            }}
          />
        </>
      ) : null}
      {dialog}
    </div>
  );
}

function TenantListToolbar({
  bulkMode,
  billStatus,
  saving,
  dirtyCount,
  onBillStatusChange,
  onToggleBulk,
  onImport,
  onSave,
}: {
  bulkMode: boolean;
  billStatus: 'pending' | 'paid';
  saving: boolean;
  dirtyCount: number;
  onBillStatusChange: (status: 'pending' | 'paid') => void;
  onToggleBulk: () => void;
  onImport: () => void;
  onSave: () => void;
}) {
  const saveLabel =
    dirtyCount > 0 ? `Save ${dirtyCount} unit${dirtyCount === 1 ? '' : 's'}` : 'Save utilities';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
      <p className="min-w-0 flex-1 text-sm text-gray-600">
        {bulkMode
          ? 'Every unit is ready for electric and water. Untick any unit to skip it. Type 0 to remove a bill.'
          : 'Rent, electric and water for each unit this cycle.'}
      </p>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          leftIcon={<Upload className="h-4 w-4" />}
          onClick={onImport}
        >
          Import CSV
        </Button>
        {bulkMode ? (
          <>
            <span className="text-sm text-gray-600">Save as</span>
            <Select
              size="sm"
              value={billStatus}
              onChange={(event) =>
                onBillStatusChange(event.target.value === 'paid' ? 'paid' : 'pending')
              }
              className="w-28"
              aria-label="Bill status for selected units"
            >
              <option value="pending">Unpaid</option>
              <option value="paid">Paid</option>
            </Select>
            <Button
              type="button"
              size="sm"
              leftIcon={<Zap className="h-4 w-4" />}
              onClick={onSave}
              isLoading={saving}
              disabled={dirtyCount === 0}
            >
              {saveLabel}
            </Button>
          </>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          leftIcon={<Pencil className="h-4 w-4" />}
          onClick={onToggleBulk}
        >
          {bulkMode ? (dirtyCount > 0 ? 'Discard changes' : 'Done') : 'Edit bulk'}
        </Button>
      </div>
    </div>
  );
}

/** One line that answers "who still owes me?" before anyone reads the table. */
function StatusLine({
  counts,
  rentDue,
}: {
  counts: Record<ApartmentPayStatus, number>;
  rentDue: number;
}) {
  const items: Array<{ key: string; dot: string; label: string; emphasis: boolean }> = [
    { key: 'unpaid', dot: 'bg-rose-500', label: `${counts.unpaid} unpaid`, emphasis: counts.unpaid > 0 },
    { key: 'partial', dot: 'bg-amber-500', label: `${counts.partial} partial`, emphasis: counts.partial > 0 },
    { key: 'paid', dot: 'bg-emerald-600', label: `${counts.paid} paid`, emphasis: false },
    ...(counts.newTenant > 0
      ? [{ key: 'new', dot: 'bg-sky-500', label: `${counts.newTenant} new`, emphasis: false }]
      : []),
    { key: 'vacant', dot: 'bg-gray-400', label: `${counts.vacant} vacant`, emphasis: false },
  ];

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700 print:hidden">
      {items.map((item) => (
        <span key={item.key} className="flex items-center gap-2">
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${item.dot}`} />
          <span className={item.emphasis ? 'font-semibold text-gray-900' : undefined}>{item.label}</span>
        </span>
      ))}
      {rentDue > 0 ? (
        <span className="ml-auto text-gray-600">
          <span className="font-semibold tabular-nums text-gray-900">{formatCurrency(rentDue)}</span> rent
          still due this cycle
        </span>
      ) : null}
    </div>
  );
}

function BuildingChip({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-1 ${
        active
          ? 'bg-white text-gray-900 shadow-sm'
          : 'text-gray-600 hover:text-gray-900'
      }`}
    >
      {label}
    </button>
  );
}

const RENT_COL = 'w-[8.5rem] shrink-0';
const DATE_COL = 'w-[6.75rem] shrink-0';
const UTILITY_COL = 'w-[7rem] shrink-0';

/** Sticky "jump to" bar for the All apartments view: one tap reaches any apartment's list. */
function ApartmentJumpBar({
  sheets,
  activeId,
  onJump,
}: {
  sheets: ApartmentBuildingSheet[];
  activeId: string | null;
  onJump: (buildingId: string) => void;
}) {
  return (
    <nav
      aria-label="Jump to apartment"
      className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2 shadow-sm print:hidden"
    >
      <span className="mr-1 text-xs font-medium uppercase tracking-wide text-gray-500">Jump to</span>
      {sheets.map((sheet) => {
        const active = sheet.buildingId === activeId;
        const owing = sheet.units.filter(
          (unit) => unit.payStatus === 'unpaid' || unit.payStatus === 'partial'
        ).length;
        const occupied = sheet.units.filter(
          (unit) => unit.payStatus !== 'vacant'
        ).length;
        return (
          <button
            key={sheet.buildingId}
            type="button"
            aria-current={active ? 'true' : undefined}
            onClick={() => onJump(sheet.buildingId)}
            className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-1 ${
              active
                ? 'border-gray-900 bg-gray-900 text-white'
                : 'border-gray-200 bg-white text-gray-800 hover:border-gray-300 hover:bg-gray-50'
            }`}
          >
            <span className="font-medium">{sheet.shortName}</span>
            <span className={`text-xs ${active ? 'text-gray-300' : 'text-gray-500'}`}>
              {sheet.totalUnits} {sheet.totalUnits === 1 ? 'unit' : 'units'}
            </span>
            {owing > 0 ? (
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                  active ? 'bg-white text-rose-600' : 'bg-rose-50 text-rose-600'
                }`}
              >
                {owing} owing
              </span>
            ) : occupied > 0 ? (
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                  active ? 'bg-white text-emerald-700' : 'bg-emerald-50 text-emerald-700'
                }`}
              >
                All paid
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}

function BuildingTenantList({
  sheet,
  showTitle,
  collapsible,
  collapsed,
  onToggleCollapsed,
  bulkMode,
  selectedIds,
  openRoomId,
  drafts,
  onToggleUnit,
  onToggleSheet,
  onDraftChange,
  onOpenUnit,
  markingKey,
  onMarkPaid,
  onMarkUnpaid,
  startDate,
  endDate,
  onNoteSaved,
}: {
  sheet: ApartmentBuildingSheet;
  showTitle: boolean;
  collapsible: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  bulkMode: boolean;
  selectedIds: string[];
  openRoomId: string | null;
  drafts: Record<string, UtilityDraft>;
  onToggleUnit: (roomId: string) => void;
  onToggleSheet: () => void;
  onDraftChange: (roomId: string, field: keyof UtilityDraft, value: string) => void;
  onOpenUnit: (roomId: string) => void;
  markingKey: string | null;
  onMarkPaid: (unit: ApartmentUnitBlock, kind: MarkPaidKind) => void;
  onMarkUnpaid: (unit: ApartmentUnitBlock, kind: MarkPaidKind) => void;
  startDate: string;
  endDate: string;
  onNoteSaved: (roomId: string, note: ApartmentUnitBlock['note']) => void;
}) {
  const sheetIds = sheet.units.map((unit) => unit.roomId);
  const selectedInSheet = sheetIds.filter((id) => selectedIds.includes(id)).length;
  const allSelected = sheetIds.length > 0 && selectedInSheet === sheetIds.length;

  const listId = `apartment-list-${sheet.buildingId}`;

  return (
    <div id={sheetAnchorId(sheet.buildingId)} data-sheet-id={sheet.buildingId} className="scroll-mt-20">
    <TableCard
      title={showTitle ? sheet.shortName : undefined}
      description={
        showTitle ? `${sheet.occupiedUnits} occupied of ${sheet.totalUnits} units` : undefined
      }
      actions={
        collapsible ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={listId}
            onClick={onToggleCollapsed}
            className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-1 print:hidden"
          >
            {collapsed ? 'Show units' : 'Hide units'}
            <ChevronDown
              aria-hidden="true"
              className={`h-4 w-4 transition-transform ${collapsed ? '-rotate-90' : ''}`}
            />
          </button>
        ) : undefined
      }
    >
      {collapsed ? null : sheet.units.length === 0 ? (
        <p id={listId} className="px-6 py-8 text-sm text-gray-500">No units in this apartment yet.</p>
      ) : (
        <div id={listId}>
          <WorkItemHeader
            className="sticky top-0 z-10 bg-slate-50"
            leading={
              bulkMode ? (
                <Checkbox
                  checked={allSelected}
                  onChange={onToggleSheet}
                  aria-label={allSelected ? 'Clear selection' : 'Select all units'}
                />
              ) : null
            }
            id="Unit"
            showTitle={false}
            titleSlot="Note"
            showStatus={false}
            showDate={false}
            showMeta={false}
            showTrailing={false}
            extra={
              <>
                <span className={`${DATE_COL} text-right`}>Due date</span>
                <span className={`${UTILITY_COL} text-right`}>Electric</span>
                <span className={`${UTILITY_COL} text-right`}>Water</span>
                <span className={`${RENT_COL} text-right`}>Rent</span>
              </>
            }
          />
          {sheet.units.map((unit) => (
            <UnitRecordRow
              key={unit.roomId}
              unit={unit}
              bulkMode={bulkMode}
              selected={selectedIds.includes(unit.roomId)}
              active={openRoomId === unit.roomId}
              draft={drafts[unit.roomId]}
              onToggle={() => onToggleUnit(unit.roomId)}
              onDraftChange={onDraftChange}
              onOpen={() => onOpenUnit(unit.roomId)}
              markingKey={markingKey}
              onMarkPaid={(kind) => onMarkPaid(unit, kind)}
              onMarkUnpaid={(kind) => onMarkUnpaid(unit, kind)}
              startDate={startDate}
              endDate={endDate}
              onNoteSaved={onNoteSaved}
            />
          ))}
        </div>
      )}
      <div className="flex items-end justify-between gap-3 border-t-2 border-gray-900 bg-gray-50 px-3 py-3.5">
        <span className="text-sm font-semibold text-gray-900">{sheet.shortName} collection</span>
        <div className="flex items-end gap-2">
          <div className={UTILITY_COL}>
            <LedgerFootNote label="Electric" value={sheet.electricTotal} />
          </div>
          <div className={UTILITY_COL}>
            <LedgerFootNote label="Water" value={sheet.waterTotal} />
          </div>
          <div className={RENT_COL}>
            <LedgerFootNote label="Total" value={sheet.collection} emphasize />
          </div>
        </div>
      </div>
    </TableCard>
    </div>
  );
}

function UnitNoteFields({
  unit,
  startDate,
  endDate,
  layout,
  onSaved,
}: {
  unit: ApartmentUnitBlock;
  startDate: string;
  endDate: string;
  layout: 'row' | 'stack';
  onSaved: (note: string | null) => void;
}) {
  const { showNotification } = useNotifications();
  const [body, setBody] = useState(unit.note ?? '');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const focused = useRef(false);
  const fieldRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);

  useEffect(() => {
    if (focused.current) return;
    setBody(unit.note ?? '');
  }, [unit.roomId, unit.note]);

  useEffect(() => {
    if (!editing) return;
    const frame = requestAnimationFrame(() => fieldRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  const persist = async (nextBody: string) => {
    if (nextBody.trim() === (unit.note ?? '')) return true;
    setSaving(true);
    try {
      const response = await fetch('/api/reports/apartment-records/note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          roomId: unit.roomId,
          startDate,
          endDate,
          body: nextBody,
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        throw new Error(json.error || 'Failed to save the note');
      }
      const saved = typeof json.data?.note === 'string' ? json.data.note : null;
      onSaved(saved);
      return true;
    } catch (err) {
      showNotification({
        type: 'error',
        title: 'Could not save the note',
        message: err instanceof Error ? err.message : 'Try again.',
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  const noteLabel = unit.note ? `Edit note for Unit ${unit.unit}` : `Add note for Unit ${unit.unit}`;

  const closeAfterSave = () => {
    focused.current = false;
    void persist(body).then((saved) => {
      if (saved) setEditing(false);
    });
  };

  return (
    <div
      className={layout === 'row' ? 'flex min-w-0 items-center gap-1' : 'mt-3'}
      // In the list a click on the note area opens the unit like the rest of the row. Only the
      // field being edited keeps its clicks to itself.
      onClick={layout === 'row' && !editing ? undefined : stop}
      onPointerDown={layout === 'row' && !editing ? undefined : stop}
    >
      {editing ? (
        layout === 'stack' ? (
          <Textarea
            ref={fieldRef}
            value={body}
            disabled={saving}
            maxLength={280}
            rows={3}
            placeholder="Note for this cycle"
            aria-label={`Note for Unit ${unit.unit}`}
            onFocus={() => {
              focused.current = true;
            }}
            onBlur={closeAfterSave}
            onChange={(event) => setBody(event.target.value)}
          />
        ) : (
          <Input
            ref={fieldRef}
            size="sm"
            value={body}
            disabled={saving}
            maxLength={280}
            placeholder="Note"
            aria-label={`Note for Unit ${unit.unit}`}
            onFocus={() => {
              focused.current = true;
            }}
            onBlur={closeAfterSave}
            onChange={(event) => setBody(event.target.value)}
          />
        )
      ) : (
        <div className={layout === 'row' ? 'flex min-w-0 items-center gap-1' : 'flex items-start gap-2'}>
          {unit.note ? (
            <p
              className={
                layout === 'row'
                  ? 'min-w-0 truncate text-sm text-gray-700'
                  : 'min-w-0 flex-1 whitespace-pre-wrap text-sm text-gray-800'
              }
              title={unit.note}
            >
              {unit.note}
            </p>
          ) : null}
          <button
            type="button"
            aria-label={noteLabel}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              setEditing(true);
            }}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-900"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

/** A class that lets the open unit panel find the row to keep lit above its dimmed backdrop. */
function unitRowMarker(roomId: string): string {
  return `apt-row-${roomId}`;
}

/** The dialogs treat any tenant on the unit as the current occupant, so a moved-out unit has none. */
function currentOccupantUnit(unit: ApartmentUnitBlock): ApartmentUnitBlock {
  return unit.payStatus === 'vacant' && unit.tenantId
    ? { ...unit, tenantId: null, tenantName: null, phone: null, email: null }
    : unit;
}

function UnitRecordRow({
  unit,
  bulkMode,
  selected,
  active,
  draft,
  onToggle,
  onDraftChange,
  onOpen,
  markingKey,
  onMarkPaid,
  onMarkUnpaid,
  startDate,
  endDate,
  onNoteSaved,
}: {
  unit: ApartmentUnitBlock;
  bulkMode: boolean;
  selected: boolean;
  /** The unit whose panel is open: stays highlighted until the panel closes. */
  active: boolean;
  draft?: UtilityDraft;
  onToggle: () => void;
  onDraftChange: (roomId: string, field: keyof UtilityDraft, value: string) => void;
  onOpen: () => void;
  markingKey: string | null;
  onMarkPaid: (kind: MarkPaidKind) => void;
  onMarkUnpaid: (kind: MarkPaidKind) => void;
  startDate: string;
  endDate: string;
  onNoteSaved: (roomId: string, note: ApartmentUnitBlock['note']) => void;
}) {
  const rent = unitRentAmount(unit);
  const dateInfo = unitDate(unit);
  const rentPaid = unit.payStatus === 'paid';
  const rentLook = feeLook(
    rentPaid,
    rent != null && unit.payStatus !== 'vacant' && unit.payStatus !== 'newTenant',
    unit.dueDate
  );
  const electricPaid = !utilityUnpaid(unit, 'electric');
  const waterPaid = !utilityUnpaid(unit, 'water');
  const electricAmount = unitUtilityAmount(unit, 'electric');
  const waterAmount = unitUtilityAmount(unit, 'water');
  const electricLook = feeLook(electricPaid, electricAmount != null, unit.dueDate);
  const waterLook = feeLook(waterPaid, waterAmount != null, unit.dueDate);
  const dateOverdue = rentLook === 'overdue' || electricLook === 'overdue' || waterLook === 'overdue';
  const rentMarkable =
    Boolean(unit.tenantId) &&
    rent != null &&
    (unit.payStatus === 'unpaid' || unit.payStatus === 'partial');
  const depositRent = rentFromDeposit(unit);
  const rentUnpayable = Boolean(unit.tenantId) && unit.payStatus === 'paid' && !depositRent;
  const electricMarkable =
    utilityUnpaid(unit, 'electric') && unitUtilityAmount(unit, 'electric') != null;
  const waterMarkable = utilityUnpaid(unit, 'water') && unitUtilityAmount(unit, 'water') != null;
  const electricUnpayable =
    !utilityUnpaid(unit, 'electric') && unitUtilityAmount(unit, 'electric') != null;
  const waterUnpayable =
    !utilityUnpaid(unit, 'water') && unitUtilityAmount(unit, 'water') != null;

  return (
    <WorkItemRow
      onClick={bulkMode ? undefined : onOpen}
      leading={
        bulkMode ? (
          <Checkbox
            checked={selected}
            onChange={onToggle}
            onClick={(event) => event.stopPropagation()}
            aria-label={`Select ${unit.unit}`}
          />
        ) : null
      }
      idLabel={unit.unit}
      idLabelClassName="font-sans text-sm font-medium text-gray-900"
      title=""
      showTitle={false}
      titleSlot={
        <UnitNoteFields
          unit={unit}
          startDate={startDate}
          endDate={endDate}
          layout="row"
          onSaved={(note) => onNoteSaved(unit.roomId, note)}
        />
      }
      showBadges={false}
      showDate={false}
      showMeta={false}
      showTrailing={false}
      extra={
        <>
          <div
            className={`${DATE_COL} flex items-center justify-end gap-1 text-xs ${
              dateOverdue ? 'text-rose-600' : 'text-gray-900'
            }`}
          >
            {dateInfo || unit.dueDate ? (
              <>
                <Calendar className={`h-3.5 w-3.5 ${dateOverdue ? 'text-rose-500' : 'text-gray-400'}`} />
                <span
                  className="tabular-nums"
                  title={dateOverdue ? 'Overdue' : dateInfo?.paid ? 'Date paid' : 'Due date from lease'}
                >
                  {dateOverdue ? unit.dueDate : dateInfo?.text || unit.dueDate}
                </span>
              </>
            ) : (
              <span className="text-gray-300">—</span>
            )}
          </div>
          <UtilityAmountCell
            label={`Electric for ${unit.unit}`}
            amount={electricAmount}
            look={electricLook}
            editing={selected}
            value={draft?.electric ?? ''}
            onChange={(value) => onDraftChange(unit.roomId, 'electric', value)}
            markPaid={
              electricMarkable && !selected
                ? {
                    busy: markingKey === `${unit.roomId}:electric`,
                    disabled: markingKey != null,
                    onClick: () => onMarkPaid('electric'),
                  }
                : undefined
            }
            markUnpaid={
              electricUnpayable && !selected
                ? {
                    busy: markingKey === `${unit.roomId}:electric:unpaid`,
                    disabled: markingKey != null,
                    onClick: () => onMarkUnpaid('electric'),
                  }
                : undefined
            }
          />
          <UtilityAmountCell
            label={`Water for ${unit.unit}`}
            amount={waterAmount}
            look={waterLook}
            editing={selected}
            value={draft?.water ?? ''}
            onChange={(value) => onDraftChange(unit.roomId, 'water', value)}
            markPaid={
              waterMarkable && !selected
                ? {
                    busy: markingKey === `${unit.roomId}:water`,
                    disabled: markingKey != null,
                    onClick: () => onMarkPaid('water'),
                  }
                : undefined
            }
            markUnpaid={
              waterUnpayable && !selected
                ? {
                    busy: markingKey === `${unit.roomId}:water:unpaid`,
                    disabled: markingKey != null,
                    onClick: () => onMarkUnpaid('water'),
                  }
                : undefined
            }
          />
          <AmountStatusCell
            className={RENT_COL}
            amount={rent}
            look={
              unit.payStatus === 'vacant' || unit.payStatus === 'newTenant' ? 'empty' : rentLook
            }
            caption={
              unit.payStatus === 'vacant'
                ? movedOutText(unit) ?? 'Vacant'
                : unit.payStatus === 'newTenant'
                  ? 'New tenant'
                  : depositRent
                    ? 'From deposit'
                    : null
            }
            markPaid={
              rentMarkable
                ? {
                    busy: markingKey === `${unit.roomId}:rent`,
                    disabled: markingKey != null,
                    onClick: () => onMarkPaid('rent'),
                  }
                : undefined
            }
            markUnpaid={
              rentUnpayable
                ? {
                    busy: markingKey === `${unit.roomId}:rent:unpaid`,
                    disabled: markingKey != null,
                    onClick: () => onMarkUnpaid('rent'),
                  }
                : undefined
            }
          />
        </>
      }
      dotTone={statusTone(unit.payStatus, dateOverdue)}
      className={`group/row ${unitRowMarker(unit.roomId)} ${
        active
          ? 'bg-white shadow-[inset_3px_0_0_0_theme(colors.gray.900)] hover:bg-white'
          : selected
            ? 'bg-sky-50/70 hover:bg-sky-50/80'
            : ''
      }`}
    />
  );
}

type StatusTone = 'paid' | 'unpaid' | 'partial' | 'new' | 'muted';

function statusPillClass(tone: StatusTone): string {
  switch (tone) {
    case 'unpaid':
      return 'bg-rose-50 text-rose-700 ring-rose-200';
    case 'partial':
      return 'bg-amber-50 text-amber-800 ring-amber-200';
    case 'paid':
      return 'bg-emerald-50 text-emerald-800 ring-emerald-200';
    case 'new':
      return 'bg-sky-50 text-sky-800 ring-sky-200';
    default:
      return 'bg-gray-100 text-gray-600 ring-gray-200';
  }
}

interface MarkPaidAction {
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}


function LedgerMarkPaidButton({
  text,
  action,
  alwaysVisible = false,
}: {
  text: string;
  action: MarkPaidAction;
  alwaysVisible?: boolean;
}) {
  return (
    <div
      className={
        action.busy || alwaysVisible
          ? ''
          : 'invisible h-0 overflow-hidden group-hover/row:visible group-hover/row:h-auto group-focus-within/row:visible group-focus-within/row:h-auto'
      }
    >
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          action.onClick();
        }}
        disabled={action.disabled}
        aria-label={text}
        className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {action.busy ? 'Saving…' : text}
      </button>
    </div>
  );
}

function FeeAmount({ amount, look }: { amount: number | null; look: FeeLook }) {
  return (
    <span className={`inline-flex items-center justify-end gap-1 text-sm tabular-nums ${feeColor(look)}`}>
      <span>{amount == null ? '—' : formatCurrency(amount)}</span>
      {look === 'paid' ? <Check className="h-3.5 w-3.5 shrink-0" aria-label="Paid" /> : null}
      {look === 'overdue' ? <span className="sr-only">Overdue</span> : null}
      {look === 'unpaid' ? <span className="sr-only">Unpaid</span> : null}
    </span>
  );
}

/** Rent amount. Paid is green with a check. Unpaid is black. Overdue is red. */
function AmountStatusCell({
  className,
  amount,
  look,
  caption,
  markPaid,
  markUnpaid,
}: {
  className: string;
  amount: number | null;
  look: FeeLook;
  caption?: string | null;
  markPaid?: MarkPaidAction;
  markUnpaid?: MarkPaidAction;
}) {
  return (
    <div className={`${className} group/fee flex flex-col items-end justify-center gap-1 leading-tight`}>
      <FeeAmount amount={amount} look={look} />
      {caption ? <span className="text-[11px] text-gray-500">{caption}</span> : null}
      {markPaid ? <LedgerMarkPaidButton text="Mark paid" action={markPaid} /> : null}
      {markUnpaid ? <LedgerMarkPaidButton text="Mark unpaid" action={markUnpaid} /> : null}
    </div>
  );
}

function UtilityAmountCell({
  label,
  amount,
  look,
  editing,
  value,
  onChange,
  markPaid,
  markUnpaid,
}: {
  label: string;
  amount: number | null;
  look: FeeLook;
  editing: boolean;
  value: string;
  onChange: (value: string) => void;
  markPaid?: MarkPaidAction;
  markUnpaid?: MarkPaidAction;
}) {
  if (editing) {
    return (
      <div className={UTILITY_COL}>
        <Input
          size="sm"
          type="number"
          min="0"
          step="0.01"
          inputMode="decimal"
          placeholder="0.00"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onClick={(event) => event.stopPropagation()}
          className="px-1.5 py-1 text-right tabular-nums"
          aria-label={label}
        />
      </div>
    );
  }

  return (
    <div className={`${UTILITY_COL} group/fee flex flex-col items-end justify-center leading-tight`}>
      <FeeAmount amount={amount} look={look} />
      {markPaid ? <LedgerMarkPaidButton text="Mark paid" action={markPaid} /> : null}
      {markUnpaid ? <LedgerMarkPaidButton text="Mark unpaid" action={markUnpaid} /> : null}
    </div>
  );
}

function expenseCategoryTone(category: string): WorkItemTone {
  switch (category) {
    case 'repair':
    case 'maintenance':
      return 'warning';
    case 'cleaning':
      return 'info';
    case 'cash_allowance':
    case 'staff_salary':
      return 'purple';
    case 'refund':
      return 'danger';
    default:
      return 'neutral';
  }
}

const EXPENSE_AMOUNT_COL = 'w-[7rem] shrink-0';

function ExpensePanel({
  periodLabel,
  items,
  showBuilding,
  total,
  deletingId,
  onAdd,
  onDelete,
}: {
  periodLabel: string;
  items: ApartmentExpenseItem[];
  showBuilding: boolean;
  total: number;
  deletingId: string | null;
  onAdd: () => void;
  onDelete: (item: ApartmentExpenseItem) => void;
}) {
  const unique = useMemo(() => {
    const seen = new Set<string>();
    return items.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [items]);

  // Same two sections as the office sheet: costs that repeat every month, then one-offs.
  const sections = useMemo(() => {
    const sortKey = (item: ApartmentExpenseItem) => excelDayToIso(item.date) ?? item.date;
    const byDate = (a: ApartmentExpenseItem, b: ApartmentExpenseItem) =>
      sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0;
    const monthly = unique.filter((item) => item.group === 'monthly').sort(byDate);
    const other = unique.filter((item) => item.group !== 'monthly').sort(byDate);
    return [
      { key: 'monthly', title: 'Monthly expenses', items: monthly },
      { key: 'other', title: 'Other expenses', items: other },
    ]
      .filter((section) => section.items.length > 0)
      .map((section) => ({
        ...section,
        total: round2(section.items.reduce((sum, item) => sum + item.amount, 0)),
      }));
  }, [unique]);

  return (
    <TableCard
      title="Expenses"
      description={periodLabel}
      actions={
        <div className="flex items-center gap-3 print:hidden">
          <Button type="button" variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={onAdd}>
            Add expense
          </Button>
          <Link
            href="/admin/financial/expenses"
            className="text-sm font-medium text-gray-700 hover:text-gray-900"
          >
            View all expenses
          </Link>
        </div>
      }
    >
      {unique.length === 0 ? (
        <p className="px-6 py-8 text-sm text-gray-500">
          No expenses this period. Use Add expense to record one.
        </p>
      ) : (
        <div className="max-h-[28rem] overflow-auto">
          <WorkItemHeader
            className="sticky top-0 z-10 bg-slate-50"
            title="Expense"
            showStatus={false}
            showDate={false}
            showMeta={false}
            showActions
            showTrailing={false}
            extra={
              <span className={`${EXPENSE_AMOUNT_COL} text-right`}>Amount</span>
            }
          />
          {sections.map((section) => (
            <div key={section.key} role="rowgroup" aria-label={section.title}>
              <div className="flex items-center justify-between gap-3 border-y border-gray-200 bg-gray-50 px-3 py-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-600">
                  {section.title}
                  <span className="ml-2 font-normal normal-case tracking-normal text-gray-400">
                    {section.items.length} {section.items.length === 1 ? 'item' : 'items'}
                  </span>
                </span>
                <span className="text-xs font-semibold tabular-nums text-gray-900">
                  {formatCurrency(section.total)}
                </span>
              </div>
              {section.items.map((item) => {
            const isOptimisticPending = item.id.startsWith('optimistic-exp-');
            const isReadOnlySource = Boolean(item.source && item.source !== 'expense');
            return (
            <WorkItemRow
              key={item.id}
              href={isReadOnlySource || isOptimisticPending ? undefined : `/admin/financial/expenses/${item.id}`}
              title={item.description}
              showTitle={false}
              titleSlot={
                <div className="min-w-0">
                  <p className="line-clamp-2 text-sm font-medium text-gray-900">{item.description}</p>
                  <p className="mt-0.5 truncate text-xs text-gray-500">
                    {[
                      item.date || null,
                      showBuilding ? item.buildingName : null,
                      item.unit ? `Unit ${item.unit}` : null,
                      item.source === 'expense' ? item.categoryLabel : null,
                      item.source === 'utility_bill' ? 'Utility bill' : null,
                      item.source === 'unit_utility' ? 'From unit readings' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
              }
              showBadges={false}
              showDate={false}
              showMeta={false}
              showTrailing={false}
              extra={
                <span className={`${EXPENSE_AMOUNT_COL} text-right text-sm tabular-nums text-gray-900`}>
                  {formatCurrency(item.amount)}
                </span>
              }
              actions={
                isReadOnlySource ? undefined : (
                  <IconButton
                    label={`Delete ${item.description}`}
                    variant="danger"
                    size="sm"
                    className="print:hidden"
                    isDisabled={deletingId === item.id || isOptimisticPending}
                    isLoading={deletingId === item.id}
                    onClick={() => onDelete(item)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                )
              }
              dotTone={expenseCategoryTone(item.category)}
            />
            );
          })}
            </div>
          ))}
        </div>
      )}
      <div className="flex items-end justify-between gap-3 border-t-2 border-gray-900 bg-gray-50 px-3 py-3.5">
        <span className="text-sm font-semibold text-gray-900">Total expenses</span>
        <div className={`${EXPENSE_AMOUNT_COL} text-right`}>
          <div className="text-[11px] font-medium uppercase tracking-wide text-gray-500">Total</div>
          <div className="text-xl font-semibold tabular-nums text-gray-900">
            {formatCurrency(total)}
          </div>
        </div>
      </div>
    </TableCard>
  );
}

function LedgerFootNote({
  label,
  value,
  emphasize = false,
}: {
  label: string;
  value: number;
  emphasize?: boolean;
}) {
  return (
    <div className="text-right">
      <div className="text-[11px] font-medium uppercase tracking-wide text-gray-500">{label}</div>
      <div
        className={
          emphasize
            ? 'text-xl font-semibold tabular-nums text-gray-900'
            : 'text-sm tabular-nums text-gray-700'
        }
      >
        {formatCurrency(value)}
      </div>
    </div>
  );
}

function SummaryHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-t border-gray-200 bg-gray-50 px-6 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
      {children}
    </div>
  );
}

const STORE_OR_ADMIN = /^(store|admin)$/i;

/** "Occupied 25 units & Store, Vacant 5 units" — the office's count, with Store and Admin kept apart. */
function occupancyOf(sheet: ApartmentBuildingSheet) {
  const regular = sheet.units.filter((unit) => !STORE_OR_ADMIN.test(unit.unit.trim()));
  const store = sheet.units.find((unit) => /^store$/i.test(unit.unit.trim()));
  const occupied = regular.filter((unit) => unit.payStatus !== 'vacant').length;
  return {
    occupied,
    vacant: regular.length - occupied,
    storeOccupied: Boolean(store && store.payStatus !== 'vacant'),
  };
}

function unitsWord(count: number): string {
  return `${count} ${count === 1 ? 'unit' : 'units'}`;
}

function OccupancyCard({ sheets }: { sheets: ApartmentBuildingSheet[] }) {
  if (sheets.length === 0) return null;
  return (
    <TableCard title="Occupancy" description="Units with a tenant and units open to rent this cycle">
      {sheets.map((sheet) => {
        const { occupied, vacant, storeOccupied } = occupancyOf(sheet);
        return (
          <div key={sheet.buildingId} className="border-t border-gray-100 px-6 py-3 first:border-t-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{sheet.shortName}</p>
            <div className="mt-1.5 flex items-center justify-between gap-4 text-sm">
              <span className="text-gray-600">Occupied</span>
              <span className="font-medium tabular-nums text-gray-900">
                {unitsWord(occupied)}
                {storeOccupied ? ' & Store' : ''}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-4 text-sm">
              <span className="text-gray-600">Vacant</span>
              <span className="font-medium tabular-nums text-gray-900">{unitsWord(vacant)}</span>
            </div>
          </div>
        );
      })}
    </TableCard>
  );
}

function SummaryRow({
  label,
  value,
  variant = 'line',
  title,
}: {
  label: string;
  value: number;
  variant?: 'line' | 'note' | 'deduct' | 'subtotal' | 'total';
  title?: string;
}) {
  const display =
    variant === 'deduct' ? `(${formatCurrency(Math.abs(value))})` : formatCurrency(value);

  if (variant === 'total') {
    return (
      <div className="flex items-baseline justify-between gap-4 border-t-2 border-gray-900 bg-gray-50 px-6 py-3.5" title={title}>
        <span className="text-sm font-semibold text-gray-900">{label}</span>
        <span className="text-xl font-semibold tabular-nums text-gray-900">{display}</span>
      </div>
    );
  }

  const rowClass =
    variant === 'subtotal'
      ? 'flex items-center justify-between gap-4 border-t border-gray-300 px-6 py-2.5'
      : variant === 'note'
        ? 'flex items-center justify-between gap-4 px-6 py-1.5 pl-10'
        : 'flex items-center justify-between gap-4 px-6 py-2.5';
  const labelClass =
    variant === 'subtotal'
      ? 'text-sm font-medium text-gray-900'
      : variant === 'note'
        ? 'text-xs text-gray-500'
        : variant === 'deduct'
          ? 'text-sm text-gray-600'
          : 'text-sm text-gray-600';
  const valueClass =
    variant === 'subtotal'
      ? 'text-sm font-medium tabular-nums text-gray-900'
      : variant === 'note'
        ? 'text-xs tabular-nums text-gray-500'
        : variant === 'deduct'
          ? 'text-sm tabular-nums text-rose-700'
          : 'text-sm tabular-nums text-gray-900';

  return (
    <div className={rowClass} title={title}>
      <span className={labelClass}>{label}</span>
      <span className={valueClass}>{display}</span>
    </div>
  );
}

function formatPanelDate(iso: string | null): string {
  if (!iso) return '—';
  const day = iso.slice(0, 10);
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-PH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function panelLineAmount(unit: ApartmentUnitBlock, line: ApartmentLedgerLine): number | null {
  // A part-paid bill still shows the whole bill. The caption says what was received.
  if (line.balance != null) return (line.kind === 'electric' ? line.electric : line.water) ?? null;
  if (line.amountPaid != null) return line.amountPaid;
  if (line.kind === 'electric' && line.electric != null) return line.electric;
  if (line.kind === 'water' && line.water != null) return line.water;
  if (line.kind === 'rent' && line.unpaid && unit.monthlyRate > 0) return unit.monthlyRate;
  return null;
}

/** Records part of an electric or water bill. The rest stays owed and shows on the line. */
function PartPaymentInline({
  balance,
  busy,
  disabled,
  onSubmit,
}: {
  balance: number;
  busy: boolean;
  disabled: boolean;
  onSubmit: (amount: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const amount = Number(value);
  const valid = Number.isFinite(amount) && amount > 0 && amount < balance - 0.009;

  if (!open) {
    return (
      <div className="invisible h-0 overflow-hidden group-hover/fee:visible group-hover/fee:h-auto">
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={disabled}
          className="mt-1 text-[11px] font-medium text-gray-500 hover:text-gray-800 disabled:opacity-50"
        >
          Part payment
        </button>
      </div>
    );
  }
  return (
    <form
      className="mt-1 flex items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        onSubmit(round2(amount));
        setOpen(false);
        setValue('');
      }}
    >
      <label className="sr-only" htmlFor="part-payment-amount">
        Amount received, less than {formatCurrency(balance)}
      </label>
      <input
        id="part-payment-amount"
        type="number"
        inputMode="decimal"
        min="0"
        step="0.01"
        autoFocus
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={`Under ${balance.toLocaleString()}`}
        className="w-24 rounded-md border border-gray-300 px-1.5 py-0.5 text-right text-xs tabular-nums"
      />
      <button
        type="submit"
        disabled={!valid || disabled}
        className="rounded-md border border-gray-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? 'Saving…' : 'Record'}
      </button>
      <button
        type="button"
        onClick={() => {
          setOpen(false);
          setValue('');
        }}
        className="text-[11px] text-gray-500 hover:text-gray-800"
      >
        Cancel
      </button>
    </form>
  );
}

function UnitTenantPanel({
  unit,
  buildingName,
  periodLabel,
  markingKey,
  onMarkPaid,
  onMarkUnpaid,
  startDate,
  endDate,
  onNoteSaved,
  onSetOccupant,
  onMoveOut,
  onClose,
}: {
  unit: ApartmentUnitBlock;
  buildingName: string;
  periodLabel: string;
  markingKey: string | null;
  onMarkPaid: (kind: MarkPaidKind, amount?: number) => void;
  onMarkUnpaid: (kind: MarkPaidKind) => void;
  startDate: string;
  endDate: string;
  onNoteSaved: (note: ApartmentUnitBlock['note']) => void;
  onSetOccupant: () => void;
  onMoveOut: () => void;
  onClose: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [slidIn, setSlidIn] = useState(false);
  // Where the opened unit's row sits, so the dimmed backdrop leaves it lit (like the panel itself).
  const backdropRef = useRef<HTMLDivElement>(null);
  const [lit, setLit] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // A unit moved out this period still carries the last tenant for its history, but it has no one in it.
  const occupied = Boolean(unit.tenantId) && unit.payStatus !== 'vacant';
  const dueOverdue =
    isPastDue(unit.dueDate) &&
    (unit.payStatus === 'unpaid' ||
      unit.payStatus === 'partial' ||
      unit.lines.some(
        (line) => (line.kind === 'electric' || line.kind === 'water') && line.unpaid
      ));
  const name = unit.tenantName || (unit.payStatus === 'vacant' ? 'Vacant' : 'No tenant');
  const moneyLines = unit.lines.filter((line) => line.kind !== 'vacant' && line.kind !== 'newTenant');

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setSlidIn(true));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!mounted) return;
    const measure = () => {
      const row = document.querySelector<HTMLElement>(`.${unitRowMarker(unit.roomId)}`);
      const backdrop = backdropRef.current;
      if (!row || !backdrop) {
        setLit(null);
        return;
      }
      const r = row.getBoundingClientRect();
      const b = backdrop.getBoundingClientRect();
      const top = Math.max(0, r.top - b.top);
      const bottom = Math.min(b.height, r.bottom - b.top);
      const left = Math.max(0, r.left - b.left);
      const right = Math.min(b.width, r.right - b.left);
      setLit(
        bottom > top && right > left
          ? { top, left, width: right - left, height: bottom - top }
          : null
      );
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [mounted, unit.roomId]);

  if (!mounted || typeof document === 'undefined') return null;

  // The backdrop with a window cut out where the unit's row is.
  const backdropClip = lit
    ? `polygon(0 0, 0 100%, ${lit.left}px 100%, ${lit.left}px ${lit.top}px, ${lit.left + lit.width}px ${lit.top}px, ${lit.left + lit.width}px ${lit.top + lit.height}px, ${lit.left}px ${lit.top + lit.height}px, ${lit.left}px 100%, 100% 100%, 100% 0)`
    : undefined;

  return createPortal(
    <div className="fixed inset-0 z-[110] overflow-hidden">
      <div
        ref={backdropRef}
        className={`absolute inset-0 bg-gray-900/50 transition-opacity duration-300 lg:left-64 ${
          slidIn ? 'opacity-100' : 'opacity-0'
        }`}
        style={backdropClip ? { clipPath: backdropClip } : undefined}
        onClick={onClose}
        aria-hidden="true"
      />
      {lit ? (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute transition-opacity duration-300 lg:ml-64 ${
            slidIn ? 'opacity-100' : 'opacity-0'
          }`}
          style={{
            top: lit.top,
            left: lit.left,
            width: lit.width,
            height: lit.height,
            boxShadow: '0 0 0 1px rgba(255,255,255,0.9), 0 6px 20px rgba(0,0,0,0.28)',
          }}
        />
      ) : null}
      <div className="pointer-events-none absolute inset-y-0 left-0 right-0 flex justify-end lg:left-64">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={name}
          className={`pointer-events-auto flex h-full w-full max-w-md flex-col bg-white shadow-2xl transition-transform duration-300 ease-out ${
            slidIn ? 'translate-x-0' : 'translate-x-full'
          }`}
        >
          <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-5 py-4">
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                {/^(unit\b|store$|admin$)/i.test(unit.unit.trim()) ? unit.unit : `Unit ${unit.unit}`} ·{' '}
                {buildingName}
              </p>
              <h2 className="mt-1 truncate text-lg font-semibold text-gray-900">{name}</h2>
              <span
                className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${statusPillClass(rentStatusTone(unit.payStatus))}`}
              >
                {rentStatusWord(unit)}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-gray-400 hover:text-gray-700"
              aria-label="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
            {occupied ? (
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-gray-900">Tenant</h3>
                  <button
                    type="button"
                    onClick={onSetOccupant}
                    className="text-xs font-medium text-gray-600 hover:text-gray-900"
                  >
                    Edit occupant
                  </button>
                </div>
                <div className="space-y-2 text-sm text-gray-700">
                  <p className="flex items-center gap-2">
                    <Phone className="h-4 w-4 text-gray-400" />
                    {unit.phone ? (
                      <a href={`tel:${unit.phone}`} className="hover:text-gray-900">
                        {unit.phone}
                      </a>
                    ) : (
                      <span className="text-gray-400">No phone</span>
                    )}
                  </p>
                  <p className="flex items-center gap-2">
                    <Mail className="h-4 w-4 text-gray-400" />
                    {unit.email ? (
                      <a href={`mailto:${unit.email}`} className="truncate hover:text-gray-900">
                        {unit.email}
                      </a>
                    ) : (
                      <span className="text-gray-400">No email</span>
                    )}
                  </p>
                </div>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-[11px] font-medium uppercase tracking-wide text-gray-500">Lease start</dt>
                    <dd className="mt-1 text-gray-900">{formatPanelDate(unit.leaseStart)}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-medium uppercase tracking-wide text-gray-500">Lease end</dt>
                    <dd className="mt-1 text-gray-900">{formatPanelDate(unit.leaseEnd)}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-medium uppercase tracking-wide text-gray-500">Monthly rent</dt>
                    <dd className="mt-1 tabular-nums text-gray-900">
                      {unit.monthlyRate > 0 ? formatCurrency(unit.monthlyRate) : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] font-medium uppercase tracking-wide text-gray-500">Due date</dt>
                    <dd className={`mt-1 ${dueOverdue ? 'text-rose-600' : 'text-gray-900'}`}>
                      {unit.dueDate || '—'}
                    </dd>
                  </div>
                </dl>
              </section>
            ) : (
              <section className="space-y-3">
                <p className="text-sm text-gray-600">
                  {movedOutText(unit)
                    ? `${movedOutText(unit)}. No tenant is assigned now.`
                    : 'No tenant is assigned to this unit.'}
                </p>
                <Button size="sm" onClick={onSetOccupant}>
                  Set occupant
                </Button>
              </section>
            )}

            <section>
              <h3 className="text-sm font-semibold text-gray-900">Note</h3>
              <p className="mt-0.5 text-xs text-gray-500">For this billing cycle. Click the pen to write it.</p>
              <UnitNoteFields
                unit={unit}
                startDate={startDate}
                endDate={endDate}
                layout="stack"
                onSaved={onNoteSaved}
              />
            </section>

            <section>
              <h3 className="text-sm font-semibold text-gray-900">This period</h3>
              <p className="mt-0.5 text-xs text-gray-500">{periodLabel}</p>
              {moneyLines.length === 0 ? (
                <p className="mt-3 text-sm text-gray-500">Nothing recorded for this unit yet.</p>
              ) : (
                <ul className="mt-3 divide-y divide-gray-100 border-y border-gray-100">
                  {moneyLines.map((line) => {
                    const amount = panelLineAmount(unit, line);
                    const markKind: MarkPaidKind | null =
                      amount == null
                        ? null
                        : line.kind === 'electric' || line.kind === 'water'
                          ? line.unpaid
                            ? line.kind
                            : null
                          : line.kind === 'rent' &&
                              unit.tenantId &&
                              (unit.payStatus === 'unpaid' || unit.payStatus === 'partial')
                            ? 'rent'
                            : null;
                    const unmarkKind: MarkPaidKind | null =
                      line.kind === 'electric' || line.kind === 'water'
                        ? !line.unpaid && (line.electric != null || line.water != null)
                          ? line.kind
                          : null
                        : line.kind === 'rent' &&
                            unit.tenantId &&
                            unit.payStatus === 'paid' &&
                            !line.fromDeposit
                          ? 'rent'
                          : null;
                    const markingPaid = markKind != null && markingKey === `${unit.roomId}:${markKind}`;
                    const markingUnpaid =
                      unmarkKind != null && markingKey === `${unit.roomId}:${unmarkKind}:unpaid`;
                    const paid =
                      line.kind === 'rent' ? unit.payStatus === 'paid' : !line.unpaid;
                    const look = feeLook(paid, amount != null, unit.dueDate);
                    return (
                      <li
                        key={`${line.kind}-${line.label}`}
                        className="group/fee flex items-center justify-between gap-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="text-sm text-gray-900">{line.label}</p>
                          <p className={`text-xs ${look === 'overdue' ? 'text-rose-600' : 'text-gray-500'}`}>
                            {line.balance != null
                              ? `Paid ${formatCurrency(line.amountPaid ?? 0)} · ${formatCurrency(line.balance)} owed`
                              : line.datePaid
                              ? `${line.fromDeposit ? 'Paid from deposit' : 'Paid'} ${line.datePaid}`
                              : look === 'overdue'
                                ? 'Overdue'
                                : look === 'unpaid'
                                  ? 'Unpaid'
                                  : '—'}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end">
                          <FeeAmount amount={amount} look={look} />
                          {markKind ? (
                            <LedgerMarkPaidButton
                              text="Mark paid"
                              alwaysVisible
                              action={{
                                busy: markingPaid,
                                disabled: markingKey != null,
                                onClick: () => onMarkPaid(markKind),
                              }}
                            />
                          ) : null}
                          {markKind === 'electric' || markKind === 'water' ? (
                            <PartPaymentInline
                              balance={
                                line.balance ?? (markKind === 'electric' ? line.electric : line.water) ?? 0
                              }
                              busy={markingPaid}
                              disabled={markingKey != null}
                              onSubmit={(value) => onMarkPaid(markKind, value)}
                            />
                          ) : null}
                          {unmarkKind ? (
                            <LedgerMarkPaidButton
                              text="Mark unpaid"
                              alwaysVisible
                              action={{
                                busy: markingUnpaid,
                                disabled: markingKey != null,
                                onClick: () => onMarkUnpaid(unmarkKind),
                              }}
                            />
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section>
              <h3 className="text-sm font-semibold text-gray-900">History</h3>
              <p className="mt-0.5 text-xs text-gray-500">Changes to this unit in this cycle.</p>
              <div className="mt-2">
                <ApartmentHistoryList
                  startDate={startDate}
                  endDate={endDate}
                  roomId={unit.roomId}
                  refreshToken={unit}
                  limit={10}
                  padded={false}
                  emptyText="No changes recorded for this unit yet."
                />
              </div>
            </section>
          </div>

          {occupied && unit.tenantId ? (
            <div className="flex items-center justify-between gap-3 border-t border-gray-200 px-5 py-4">
              <div className="flex items-center gap-4">
                <Link
                  href={unit.href}
                  className="text-sm font-medium text-gray-600 hover:text-gray-900"
                >
                  Full profile
                </Link>
                <button
                  type="button"
                  onClick={onMoveOut}
                  className="text-sm font-medium text-rose-600 hover:text-rose-700"
                >
                  Move out
                </button>
              </div>
              <Link href={`/admin/financial/payments/new?tenantId=${unit.tenantId}`}>
                <Button size="sm" leftIcon={<Wallet className="h-4 w-4" />}>
                  Payment
                </Button>
              </Link>
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body
  );
}
