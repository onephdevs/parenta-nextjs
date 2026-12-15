'use client';

import { useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from 'react';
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
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { StatusBadge } from '@/components/ui/StatusBadge';
import type {
  OccupantStay,
  StayStatementLine,
  UnitOccupantSummary,
} from '@/lib/services/apartment-occupant-stay';
import { Button } from '@/components/ui/Button';
import { ApartmentHistoryAllLink, ApartmentHistoryList } from './ApartmentHistory';
import { SheetToolsMenu } from './ApartmentRecordsExportMenu';
import { ApartmentRecordsPrintSheet } from './ApartmentRecordsPrintSheet';
import { UtilityConfigButton } from './UtilityRatesButton';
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
import {
  displayUtilityAmount,
  resolvePeriodRateMap,
  type UtilityKindRates,
  type UtilityRateBook,
} from '@/lib/apartment-utility-rates';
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
  unitUtilityRollupDescription,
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

/** Rent settled from a deposit or a previous advance. No cash this cycle, so there is no payment to undo. */
function rentFromDeposit(unit: ApartmentUnitBlock): boolean {
  return unit.lines.some((line) => line.kind === 'rent' && (line.fromDeposit || line.fromAdvance));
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

type FeeLook = 'paid' | 'unpaid' | 'overdue' | 'partial' | 'empty';

function feeLook(
  paid: boolean,
  hasAmount: boolean,
  dueLabel: string | null,
  partial = false
): FeeLook {
  if (!hasAmount) return 'empty';
  if (partial) return 'partial';
  if (paid) return 'paid';
  return isPastDue(dueLabel) ? 'overdue' : 'unpaid';
}

function feeColor(look: FeeLook): string {
  if (look === 'paid') return 'text-emerald-600';
  if (look === 'overdue') return 'text-rose-600';
  if (look === 'partial') return 'text-amber-600';
  if (look === 'empty') return 'text-gray-400';
  return 'text-gray-900';
}

function draftFromUnit(unit: ApartmentUnitBlock, rate?: UtilityKindRates | null): UtilityDraft {
  const vacant = unit.payStatus === 'vacant';
  const electric = displayUtilityAmount(unitUtilityAmount(unit, 'electric'), rate?.electric ?? null, vacant);
  const water = displayUtilityAmount(unitUtilityAmount(unit, 'water'), rate?.water ?? null, vacant);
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
        description: unitUtilityRollupDescription('electricity', sheet.shortName),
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
        description: unitUtilityRollupDescription('water', sheet.shortName),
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

/** Show a part-paid rent line and mark the unit partial. */
function applyRentPartToRecords(
  prev: ApartmentRecordsData,
  roomId: string,
  received: number,
  paidDate: string
): ApartmentRecordsData {
  const paidLabel = formatClientExcelDay(paidDate);
  const nextSheets = prev.sheets.map((sheet) => {
    if (!sheet.units.some((unit) => unit.roomId === roomId)) return sheet;
    const units = sheet.units.map((unit) => {
      if (unit.roomId !== roomId) return unit;
      return {
        ...unit,
        payStatus: 'partial' as const,
        lines: unit.lines.map((line) =>
          line.kind === 'rent'
            ? {
                ...line,
                amountPaid: round2((line.amountPaid ?? 0) + received),
                datePaid: paidLabel,
                unpaid: true,
              }
            : line
        ),
      };
    });
    return {
      ...sheet,
      units,
      collection: round2(sheet.collection + received),
      paidUnits: units.filter((u) => u.payStatus === 'paid' || u.payStatus === 'partial').length,
      unpaidUnits: units.filter((u) => u.payStatus === 'unpaid').length,
    };
  });
  const collection = round2(prev.summary.collection + received);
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

type MarkPaidKind = 'rent' | 'electric' | 'water';

function amountAlreadyPaidForMarkPaid(unit: ApartmentUnitBlock, kind: MarkPaidKind): number {
  if (kind === 'rent') {
    return round2(unit.lines.find((line) => line.kind === 'rent')?.amountPaid ?? 0);
  }
  const line = unit.lines.find((row) => row.kind === kind);
  return round2(line?.amountPaid ?? 0);
}

function chargeTotalForMarkPaid(unit: ApartmentUnitBlock, kind: MarkPaidKind): number {
  if (kind === 'rent') return round2(cycleRentCharge(unit));
  const line = unit.lines.find((row) => row.kind === kind);
  const billed = kind === 'electric' ? line?.electric : line?.water;
  if (billed != null) return round2(billed);
  return round2((line?.amountPaid ?? 0) + (line?.balance ?? 0));
}

function amountOwedForMarkPaid(unit: ApartmentUnitBlock, kind: MarkPaidKind): number {
  if (kind === 'rent') {
    const paid = amountAlreadyPaidForMarkPaid(unit, kind);
    return round2(Math.max(0, cycleRentCharge(unit) - paid));
  }
  const line = unit.lines.find((row) => row.kind === kind);
  if (!line) return 0;
  if (line.balance != null) return round2(Math.max(0, line.balance));
  const billed = kind === 'electric' ? line.electric : line.water;
  return round2(Math.max(0, (billed ?? 0) - (line.amountPaid ?? 0)));
}

function markPaidKindLabel(kind: MarkPaidKind): string {
  return kind === 'rent' ? 'Rent' : kind === 'electric' ? 'Electric' : 'Water';
}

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
  utilityRateBook,
}: {
  data: ApartmentRecordsData;
  initialBuildingId?: string | null;
  utilityRateBook: UtilityRateBook;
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
    balance: number;
    alreadyPaid: number;
    charge: number;
    continuing: boolean;
    buildingName: string;
  } | null>(null);
  const [paidOn, setPaidOn] = useState('');
  const [paidPartial, setPaidPartial] = useState(false);
  const [paidAmount, setPaidAmount] = useState('');
  const [paidNote, setPaidNote] = useState('');
  const [occupantDialog, setOccupantDialog] = useState<'set' | 'moveout' | null>(null);
  const [periodRates, setPeriodRates] = useState<Record<string, UtilityKindRates>>(() =>
    resolvePeriodRateMap(serverData.buildings, utilityRateBook, serverData.monthKey)
  );

  useEffect(() => {
    setRecords(serverData);
    setPeriodRates(resolvePeriodRateMap(serverData.buildings, utilityRateBook, serverData.monthKey));
  }, [serverData, utilityRateBook]);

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

  const openPaidPrompt = (unit: ApartmentUnitBlock, kind: MarkPaidKind) => {
    const balance = amountOwedForMarkPaid(unit, kind);
    const alreadyPaid = amountAlreadyPaidForMarkPaid(unit, kind);
    const charge = chargeTotalForMarkPaid(unit, kind);
    const continuing = alreadyPaid > 0.009 && balance > 0.009;
    const buildingName =
      data.sheets.find((sheet) => sheet.units.some((row) => row.roomId === unit.roomId))?.shortName ||
      '';
    setPaidOn(defaultPaidOn(data.startDate, data.endDate));
    setPaidPartial(false);
    setPaidAmount('');
    setPaidNote('');
    setPaidPrompt({ unit, kind, balance, alreadyPaid, charge, continuing, buildingName });
  };

  // Settles the open balance (rent) or the existing bill (electric, water) on the date the office picked.
  // The server response drives the row update, so there is no refetch before the panel changes.
  const markLinePaid = async (
    unit: ApartmentUnitBlock,
    kind: MarkPaidKind,
    partAmount: number | undefined,
    paidDate: string,
    notes?: string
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
          ...(notes ? { notes } : {}),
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
      const stillOwed = (paid.balance ?? 0) > 0.009;
      setRecords((prev) => {
        if (stillOwed && kind === 'rent') {
          return applyRentPartToRecords(prev, unit.roomId, paid.amount, paid.paidDate);
        }
        if (stillOwed && (kind === 'electric' || kind === 'water')) {
          return applyUtilityPartToRecords(
            prev,
            unit.roomId,
            kind,
            paid.amount,
            paid.balance ?? 0,
            paid.paidDate
          );
        }
        const settled = applyMarkPaidToRecords(prev, unit.roomId, kind, paid.amount, paid.paidDate);
        // Rent already moved Total collection. A utility bill only does when a real payment was made.
        return kind !== 'rent' && paid.paymentId
          ? shiftCollectionForRoom(settled, unit.roomId, paid.amount)
          : settled;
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
    if (!paidPrompt || !paidOn || !canConfirmPaid || markingKey) return;
    const balance = paidPrompt.balance;
    const label = markPaidKindLabel(paidPrompt.kind);
    let partAmount: number | undefined;
    let notes: string | undefined;
    if (paidPartial) {
      const amount = Number(paidAmount);
      if (!Number.isFinite(amount) || amount <= 0 || amount >= balance - 0.009) {
        showNotification({
          type: 'error',
          title: 'Enter a part payment',
          message: `Amount must be greater than 0 and less than ${formatCurrency(balance)}.`,
        });
        return;
      }
      const note = paidNote.trim();
      if (!note) {
        showNotification({
          type: 'error',
          title: 'Add a note',
          message: 'A note is required when recording a part payment.',
        });
        return;
      }
      partAmount = round2(amount);
      notes = note;
    }

    const thisPayment = partAmount ?? balance;
    const remainingAfter = partAmount != null ? round2(balance - partAmount) : 0;
    const where = `${paidPrompt.unit.unit}${
      paidPrompt.buildingName ? ` · ${paidPrompt.buildingName}` : ''
    }`;
    const confirmed = await confirm({
      title: paidPartial ? `Record ${label.toLowerCase()} part payment?` : `Mark ${label.toLowerCase()} paid?`,
      message: paidPartial
        ? `${formatCurrency(thisPayment)} for ${where} on ${paidOnLabel(paidOn)}. ${formatCurrency(
            remainingAfter
          )} will still be owed.${notes ? ` Note: ${notes}` : ''}`
        : `${formatCurrency(thisPayment)} for ${where} on ${paidOnLabel(paidOn)}. This settles the open ${label.toLowerCase()} balance.`,
      confirmText: paidPartial ? 'Record part payment' : 'Mark paid',
      cancelText: 'Back',
      variant: paidPartial ? 'warning' : 'info',
    });
    if (!confirmed) return;

    const ok = await markLinePaid(paidPrompt.unit, paidPrompt.kind, partAmount, paidOn, notes);
    if (!ok) return;
    if (notes) {
      try {
        const response = await fetch('/api/reports/apartment-records/note', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            roomId: paidPrompt.unit.roomId,
            startDate: data.startDate,
            endDate: data.endDate,
            body: notes,
          }),
        });
        const json = await response.json().catch(() => ({}));
        if (response.ok && json.success !== false) {
          saveUnitNote(
            paidPrompt.unit.roomId,
            typeof json.data?.note === 'string' ? json.data.note : notes
          );
        }
      } catch {
        // Payment already saved; the office can still edit the unit note from the row.
      }
    }
    setPaidPrompt(null);
    setPaidPartial(false);
    setPaidAmount('');
    setPaidNote('');
  };

  const latestPaidOn = data.endDate < manilaTodayIso() ? data.endDate : manilaTodayIso();
  const paidOnInRange = paidOn >= data.startDate && paidOn <= latestPaidOn;
  const paidPartialAmount = Number(paidAmount);
  const paidPartialValid =
    !paidPartial ||
    (Number.isFinite(paidPartialAmount) &&
      paidPartialAmount > 0 &&
      paidPrompt != null &&
      paidPartialAmount < paidPrompt.balance - 0.009 &&
      paidNote.trim() !== '');
  const canConfirmPaid = paidOnInRange && paidPartialValid;

  const markLineUnpaid = async (unit: ApartmentUnitBlock, kind: MarkPaidKind) => {
    if (markingKey) return;
    const label = kind === 'rent' ? 'Rent' : kind === 'electric' ? 'Electric' : 'Water';
    const amount = kind === 'rent' ? unitRentAmount(unit) : unitUtilityAmount(unit, kind);
    const where = `${unit.unit}${unit.tenantName ? ` · ${unit.tenantName}` : ''}`;
    const confirmed = await confirm({
      title: `Mark ${label.toLowerCase()} unpaid?`,
      message:
        amount != null
          ? `${formatCurrency(amount)} for ${where} will be voided for this cycle. The ${label.toLowerCase()} line opens again.`
          : `${where} ${label.toLowerCase()} for this cycle will be voided, and the line opens again.`,
      confirmText: 'Mark unpaid',
      cancelText: 'Back',
      variant: 'danger',
    });
    if (!confirmed) return;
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

  const multiApartment = orderedSheets.length > 1;
  const [collapsedSheetIds, setCollapsedSheetIds] = useState<string[]>([]);
  const recordsCardRef = useRef<HTMLDivElement>(null);
  const recordsBarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bar = recordsBarRef.current;
    const card = recordsCardRef.current;
    if (!bar || !card) return;
    const apply = () => {
      card.style.setProperty('--apartment-bar', `${bar.offsetHeight}px`);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  const toggleSheetCollapsed = (buildingId: string) => {
    setCollapsedSheetIds((prev) =>
      prev.includes(buildingId) ? prev.filter((id) => id !== buildingId) : [...prev, buildingId]
    );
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
      if (unit) {
        return {
          unit,
          buildingName: sheet.shortName || sheet.name,
          buildingId: sheet.buildingId,
        };
      }
    }
    return null;
  }, [openRoomId, orderedSheets]);
  const unitsById = useMemo(
    () => new Map(visibleUnits.map((unit) => [unit.roomId, unit])),
    [visibleUnits]
  );
  const rateByRoom = useMemo(() => {
    const map = new Map<string, UtilityKindRates>();
    for (const sheet of records.sheets) {
      const rate = periodRates[sheet.buildingId];
      if (!rate) continue;
      for (const unit of sheet.units) map.set(unit.roomId, rate);
    }
    return map;
  }, [records.sheets, periodRates]);

  // Selected units whose typed readings differ from what is saved
  const dirtyIds = useMemo(
    () =>
      selectedIds.filter((roomId) => {
        const unit = unitsById.get(roomId);
        const draft = drafts[roomId];
        if (!unit || !draft) return false;
        const saved = draftFromUnit(unit, rateByRoom.get(roomId));
        return draft.electric !== saved.electric || draft.water !== saved.water;
      }),
    [selectedIds, drafts, unitsById, rateByRoom]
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
        next[roomId] =
          prev[roomId] || (unit ? draftFromUnit(unit, rateByRoom.get(roomId)) : { electric: '', water: '' });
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
        const saved = unit ? draftFromUnit(unit, rateByRoom.get(roomId)) : { electric: '', water: '' };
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
  const apartmentTabs = useMemo(
    () =>
      data.buildings
        .slice()
        .sort(
          (left, right) => buildingTabOrder(left.shortName) - buildingTabOrder(right.shortName)
        ),
    [data.buildings]
  );
  const onApartmentTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    event.preventDefault();
    const ids = ['ALL', ...apartmentTabs.map((building) => building.id)];
    const index = Math.max(0, ids.indexOf(selectedBuilding));
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? ids.length - 1
          : event.key === 'ArrowRight'
            ? (index + 1) % ids.length
            : (index - 1 + ids.length) % ids.length;
    const next = ids[nextIndex];
    setQuery({ buildingId: next });
    requestAnimationFrame(() => {
      document.getElementById(`apartment-tab-${next}`)?.focus();
    });
  };
  const summaryLabel = `${selectedBuildingName} · ${data.periodShortLabel}`;
  const cashForDeposit = round2(s.collection - s.expenses - s.cashAllowance);
  const showGrandTotalSeparately = s.grandTotal !== s.netIncome || s.cashAllowance !== 0 || s.cheque !== 0;
  const utilityShown = useMemo(() => {
    let electric = 0;
    let water = 0;
    for (const sheet of orderedSheets) {
      const rate = periodRates[sheet.buildingId];
      for (const unit of sheet.units) {
        const vacant = unit.payStatus === 'vacant';
        electric += displayUtilityAmount(unitUtilityAmount(unit, 'electric'), rate?.electric ?? null, vacant) ?? 0;
        water += displayUtilityAmount(unitUtilityAmount(unit, 'water'), rate?.water ?? null, vacant) ?? 0;
      }
    }
    return {
      electric: Math.round(electric * 100) / 100,
      water: Math.round(water * 100) / 100,
    };
  }, [orderedSheets, periodRates]);
  const periodNeedsRecords =
    data.summary.collection === 0 &&
    utilityShown.electric === 0 &&
    utilityShown.water === 0 &&
    data.summary.expenses === 0;

  return (
    <>
    <ApartmentRecordsPrintSheet data={data} />
    <div className="space-y-6 print:hidden">
      <PageHeader
        title="Apartment records"
        description="Who paid in each building this cycle. Open the next period, then add electric, water, and expenses."
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <SheetToolsMenu
              monthKey={data.monthKey}
              periodLabel={data.periodShortLabel}
              buildingId={selectedBuilding === 'ALL' ? null : selectedBuilding}
              onImport={() => setImportOpen(true)}
              rates={
                <UtilityConfigButton
                  appearance="item"
                  buildings={data.buildings}
                  monthKey={data.monthKey}
                  periodLabel={data.periodShortLabel}
                  rates={periodRates}
                  onRates={setPeriodRates}
                />
              }
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.print()}
              title="Prints the same rows as the Records export"
            >
              <Printer className="mr-2 h-4 w-4" />
              Print
            </Button>
          </div>
        }
      />

      <div
        ref={recordsCardRef}
        data-apartment-records
        className="rounded-xl border border-gray-200 bg-white shadow-sm print:rounded-none print:border-0 print:bg-transparent print:shadow-none"
      >
        <div
          ref={recordsBarRef}
          className="sticky top-0 z-20 rounded-t-xl border-b border-gray-200 bg-white print:hidden"
        >
          <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2 rounded-t-xl border-b border-gray-200 bg-gray-50 px-3 pt-2">
            <div
              role="tablist"
              aria-label="Choose apartment"
              onKeyDown={onApartmentTabKey}
              className="flex min-w-0 flex-wrap items-end gap-1"
            >
              <ApartmentTab
                id="apartment-tab-ALL"
                active={selectedBuilding === 'ALL'}
                onClick={() => setQuery({ buildingId: 'ALL' })}
                label="All apartments"
              />
              {apartmentTabs.map((building) => (
                <ApartmentTab
                  key={building.id}
                  id={`apartment-tab-${building.id}`}
                  active={selectedBuilding === building.id}
                  onClick={() => setQuery({ buildingId: building.id })}
                  label={building.shortName}
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pb-2">
              {isPendingRoute ? (
                <span className="text-xs font-medium text-gray-500" aria-live="polite">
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
          {visibleUnits.length > 0 ? (
            <div className="px-4 py-2">
              <StatusLine counts={statusSummary.counts} rentDue={statusSummary.rentDue} />
            </div>
          ) : null}
        </div>
        <div
          role="tabpanel"
          id="apartment-records-panel"
          aria-labelledby={`apartment-tab-${selectedBuilding}`}
          className="space-y-5 p-4 print:space-y-4 print:p-0"
        >

      {periodNeedsRecords ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 print:hidden">
          <p className="font-medium">No collection, utilities, or expenses in {data.periodShortLabel} yet.</p>
          <p className="mt-1 text-amber-800">
            Add electric and water from <span className="font-medium">Sheet</span>, then Import CSV, or{' '}
            <span className="font-medium">Edit bulk</span>. Add expenses on the right. Rent invoices
            for occupied units are created when you open the next billing period.
          </p>
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(280px,0.9fr)]">
        <div className="min-w-0 space-y-5">
          <TenantListToolbar
            bulkMode={bulkMode}
            billStatus={billStatus}
            saving={saving}
            dirtyCount={dirtyIds.length}
            onBillStatusChange={setBillStatus}
            onToggleBulk={() => (bulkMode ? void leaveBulkMode() : enterBulkMode())}
            onSave={() => void saveBulk()}
          />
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
                utilityRate={periodRates[sheet.buildingId] ?? null}
              />
            ))
          )}
        </div>

        <aside className="min-w-0 space-y-5 lg:sticky lg:top-[var(--apartment-bar)] lg:z-10 lg:max-h-[calc(100vh-var(--apartment-bar)-2rem)] lg:overflow-y-auto">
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
            <SummaryRow label="Electric" value={utilityShown.electric} />
            <SummaryRow label="Water" value={utilityShown.water} />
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
        </div>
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
              <li>Electric and water: Sheet → Import CSV, or Edit bulk, after the period opens</li>
              <li>Expenses: Add expense on the right-hand list</li>
              <li>Collection: Mark paid on the unit line. A part payment uses Payment on the unit panel.</li>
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
          setPaidPartial(false);
          setPaidAmount('');
          setPaidNote('');
        }}
        title={
          paidPrompt?.continuing
            ? `Continue ${markPaidKindLabel(paidPrompt.kind).toLowerCase()} payment`
            : 'When was this paid?'
        }
        description={
          paidPrompt
            ? paidPrompt.continuing
              ? `${paidPrompt.unit.unit}${
                  paidPrompt.buildingName ? ` · ${paidPrompt.buildingName}` : ''
                } · ${data.periodShortLabel}`
              : `${markPaidKindLabel(paidPrompt.kind)} for ${paidPrompt.unit.unit}. ${formatCurrency(
                  paidPrompt.balance
                )} still owed in ${data.periodShortLabel}.`
            : undefined
        }
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => {
                setPaidPrompt(null);
                setPaidPartial(false);
                setPaidAmount('');
                setPaidNote('');
              }}
              disabled={markingKey != null}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void confirmPaidOn()}
              isLoading={markingKey != null}
              disabled={!canConfirmPaid}
            >
              {paidPartial ? 'Record part payment' : 'Mark paid'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {paidPrompt?.continuing ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm">
              <div className="flex items-baseline justify-between gap-3 text-gray-700">
                <span>
                  {paidPrompt.kind === 'rent' ? 'Monthly rent' : markPaidKindLabel(paidPrompt.kind)}
                </span>
                <span className="font-mono tabular-nums text-gray-900">
                  {formatCurrency(paidPrompt.charge)}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-3 text-amber-800">
                <span>Already paid</span>
                <span className="font-mono tabular-nums">{formatCurrency(paidPrompt.alreadyPaid)}</span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-3 border-t border-amber-200 pt-1.5 font-medium text-gray-900">
                <span>Still owed</span>
                <span className="font-mono tabular-nums">{formatCurrency(paidPrompt.balance)}</span>
              </div>
              {paidPrompt.unit.dueDate ? (
                <p
                  className={`mt-2 text-xs ${
                    isPastDue(paidPrompt.unit.dueDate) ? 'text-rose-600' : 'text-gray-500'
                  }`}
                >
                  Due {paidPrompt.unit.dueDate}
                  {isPastDue(paidPrompt.unit.dueDate) ? ' · Overdue' : ''}
                </p>
              ) : null}
            </div>
          ) : null}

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

          {paidPrompt ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-gray-700">How much this time</legend>
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-gray-200 px-3 py-2.5 has-[:checked]:border-gray-900 has-[:checked]:bg-gray-50">
                <input
                  type="radio"
                  name="paid-amount-mode"
                  className="mt-1"
                  checked={!paidPartial}
                  onChange={() => {
                    setPaidPartial(false);
                    setPaidAmount('');
                    setPaidNote('');
                  }}
                />
                <span className="min-w-0 text-sm text-gray-900">
                  {paidPrompt.continuing
                    ? `Pay remaining ${formatCurrency(paidPrompt.balance)}`
                    : `Pay in full ${formatCurrency(paidPrompt.balance)}`}
                  <span className="mt-0.5 block text-xs font-normal text-gray-500">
                    {paidPrompt.continuing
                      ? 'Settles this line and marks it paid.'
                      : 'Records the full amount still owed.'}
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-gray-200 px-3 py-2.5 has-[:checked]:border-gray-900 has-[:checked]:bg-gray-50">
                <input
                  type="radio"
                  name="paid-amount-mode"
                  className="mt-1"
                  checked={paidPartial}
                  onChange={() => setPaidPartial(true)}
                />
                <span className="min-w-0 text-sm text-gray-900">
                  {paidPrompt.continuing ? 'Another partial payment' : 'Partial payment'}
                  <span className="mt-0.5 block text-xs font-normal text-gray-500">
                    Less than {formatCurrency(paidPrompt.balance)}. A note is required.
                  </span>
                </span>
              </label>
            </fieldset>
          ) : null}

          {paidPartial ? (
            <>
              <FormField
                label="Amount received"
                htmlFor="apartment-paid-amount"
                required
                error={
                  paidAmount.trim() !== '' &&
                  (!Number.isFinite(paidPartialAmount) ||
                    paidPartialAmount <= 0 ||
                    (paidPrompt != null && paidPartialAmount >= paidPrompt.balance - 0.009))
                    ? `Enter an amount under ${formatCurrency(paidPrompt?.balance ?? 0)}`
                    : undefined
                }
              >
                <Input
                  id="apartment-paid-amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  inputMode="decimal"
                  value={paidAmount}
                  onChange={(event) => setPaidAmount(event.target.value)}
                  placeholder={
                    paidPrompt ? `Under ${paidPrompt.balance.toLocaleString()}` : undefined
                  }
                />
              </FormField>
              <FormField
                label="Note"
                htmlFor="apartment-paid-note"
                required
                hint="Required for a part payment. Saved on this unit for the billing period."
              >
                <Textarea
                  id="apartment-paid-note"
                  rows={3}
                  value={paidNote}
                  onChange={(event) => setPaidNote(event.target.value)}
                  placeholder="e.g. Paid ₱2,000 today, balance next week"
                />
              </FormField>
            </>
          ) : null}
          {latestPaidOn < data.startDate ? (
            <p className="text-sm text-gray-600">This billing period has not started yet.</p>
          ) : null}
        </div>
      </Dialog>
      {openUnitPanel ? (
        <UnitTenantPanel
          key={openUnitPanel.unit.roomId}
          unit={openUnitPanel.unit}
          buildingName={openUnitPanel.buildingName}
          periodLabel={data.periodShortLabel}
          markingKey={markingKey}
          onMarkPaid={(kind) => openPaidPrompt(openUnitPanel.unit, kind)}
          onMarkUnpaid={(kind) => void markLineUnpaid(openUnitPanel.unit, kind)}
          startDate={data.startDate}
          endDate={data.endDate}
          onNoteSaved={(note) => saveUnitNote(openUnitPanel.unit.roomId, note)}
          utilityRate={periodRates[openUnitPanel.buildingId] ?? null}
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
            depositDefaults={periodRates[openUnitPanel.buildingId] ?? null}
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
    </>
  );
}

function TenantListToolbar({
  bulkMode,
  billStatus,
  saving,
  dirtyCount,
  onBillStatusChange,
  onToggleBulk,
  onSave,
}: {
  bulkMode: boolean;
  billStatus: 'pending' | 'paid';
  saving: boolean;
  dirtyCount: number;
  onBillStatusChange: (status: 'pending' | 'paid') => void;
  onToggleBulk: () => void;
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
  const items = [
    { key: 'unpaid', count: counts.unpaid, dot: 'bg-rose-500', label: `${counts.unpaid} unpaid`, emphasis: true },
    { key: 'partial', count: counts.partial, dot: 'bg-amber-500', label: `${counts.partial} partial`, emphasis: true },
    { key: 'paid', count: counts.paid, dot: 'bg-emerald-600', label: `${counts.paid} paid`, emphasis: false },
    { key: 'new', count: counts.newTenant, dot: 'bg-sky-500', label: `${counts.newTenant} new`, emphasis: false },
    { key: 'vacant', count: counts.vacant, dot: 'bg-gray-400', label: `${counts.vacant} vacant`, emphasis: false },
  ].filter((item) => item.count > 0);

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-gray-700">
      {items.map((item) => (
        <span key={item.key} className="flex items-center gap-2">
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${item.dot}`} />
          <span className={item.emphasis ? 'font-semibold text-gray-900' : undefined}>{item.label}</span>
        </span>
      ))}
      {rentDue > 0 ? (
        <span className="text-gray-600">
          <span className="font-semibold tabular-nums text-gray-900">{formatCurrency(rentDue)}</span> rent
          still due
        </span>
      ) : null}
    </div>
  );
}

function ApartmentTab({
  id,
  active,
  onClick,
  label,
}: {
  id: string;
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      id={id}
      aria-selected={active}
      aria-controls="apartment-records-panel"
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      className={`rounded-t-lg border px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-2 ${
        active
          ? 'relative z-10 -mb-px border-gray-200 border-b-0 bg-white text-gray-900'
          : 'border-transparent text-gray-600 hover:text-gray-900'
      }`}
    >
      {label}
    </button>
  );
}

const RENT_COL = 'w-[8.5rem] shrink-0';
const DATE_COL = 'w-[6.75rem] shrink-0';
const UTILITY_COL = 'w-[7rem] shrink-0';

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
  utilityRate,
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
  utilityRate: UtilityKindRates | null;
}) {
  const sheetIds = sheet.units.map((unit) => unit.roomId);
  const selectedInSheet = sheetIds.filter((id) => selectedIds.includes(id)).length;
  const allSelected = sheetIds.length > 0 && selectedInSheet === sheetIds.length;
  const shownElectric = round2(
    sheet.units.reduce(
      (sum, unit) =>
        sum +
        (displayUtilityAmount(
          unitUtilityAmount(unit, 'electric'),
          utilityRate?.electric ?? null,
          unit.payStatus === 'vacant'
        ) ?? 0),
      0
    )
  );
  const shownWater = round2(
    sheet.units.reduce(
      (sum, unit) =>
        sum +
        (displayUtilityAmount(
          unitUtilityAmount(unit, 'water'),
          utilityRate?.water ?? null,
          unit.payStatus === 'vacant'
        ) ?? 0),
      0
    )
  );

  const listId = `apartment-list-${sheet.buildingId}`;

  return (
    <div id={sheetAnchorId(sheet.buildingId)} data-sheet-id={sheet.buildingId} className="scroll-mt-[var(--apartment-bar,5rem)]">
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
            className="bg-slate-50"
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
              utilityRate={utilityRate}
            />
          ))}
        </div>
      )}
      <div className="flex items-end justify-between gap-3 border-t-2 border-gray-900 bg-gray-50 px-3 py-3.5">
        <span className="text-sm font-semibold text-gray-900">{sheet.shortName} collection</span>
        <div className="flex items-end gap-2">
          <div className={UTILITY_COL}>
            <LedgerFootNote label="Electric" value={shownElectric} />
          </div>
          <div className={UTILITY_COL}>
            <LedgerFootNote label="Water" value={shownWater} />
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
    ? {
        ...unit,
        tenantId: null,
        tenantName: null,
        phone: null,
        email: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        emergencyContactRelationship: null,
      }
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
  utilityRate,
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
  utilityRate: UtilityKindRates | null;
}) {
  const vacantUnit = unit.payStatus === 'vacant';
  const newTenantUnit = unit.payStatus === 'newTenant';
  const recordedRent = unitRentAmount(unit);
  const rentDefault =
    !vacantUnit &&
    !newTenantUnit &&
    (recordedRent == null || recordedRent === 0) &&
    (utilityRate?.rent ?? 0) > 0;
  const rent = displayUtilityAmount(
    recordedRent,
    utilityRate?.rent ?? null,
    vacantUnit || newTenantUnit
  );
  const dateInfo = unitDate(unit);
  const rentPaid = unit.payStatus === 'paid';
  const rentPartial = unit.payStatus === 'partial';
  const rentLook = rentDefault
    ? 'unpaid'
    : feeLook(rentPaid, rent != null && !vacantUnit && !newTenantUnit, unit.dueDate, rentPartial);
  const recordedElectric = unitUtilityAmount(unit, 'electric');
  const recordedWater = unitUtilityAmount(unit, 'water');
  const electricDefault =
    !vacantUnit && (recordedElectric == null || recordedElectric === 0) && (utilityRate?.electric ?? 0) > 0;
  const waterDefault =
    !vacantUnit && (recordedWater == null || recordedWater === 0) && (utilityRate?.water ?? 0) > 0;
  const electricLine = unit.lines.find((line) => line.kind === 'electric');
  const waterLine = unit.lines.find((line) => line.kind === 'water');
  const electricPartial =
    !electricDefault &&
    Boolean(electricLine?.unpaid && electricLine.balance != null && electricLine.balance > 0);
  const waterPartial =
    !waterDefault && Boolean(waterLine?.unpaid && waterLine.balance != null && waterLine.balance > 0);
  const electricPaid = !electricDefault && !utilityUnpaid(unit, 'electric');
  const waterPaid = !waterDefault && !utilityUnpaid(unit, 'water');
  const electricAmount = displayUtilityAmount(recordedElectric, utilityRate?.electric ?? null, vacantUnit);
  const waterAmount = displayUtilityAmount(recordedWater, utilityRate?.water ?? null, vacantUnit);
  const electricLook = electricDefault
    ? 'unpaid'
    : feeLook(electricPaid, electricAmount != null, unit.dueDate, electricPartial);
  const waterLook = waterDefault
    ? 'unpaid'
    : feeLook(waterPaid, waterAmount != null, unit.dueDate, waterPartial);
  const dateOverdue = rentLook === 'overdue' || electricLook === 'overdue' || waterLook === 'overdue';
  const rentMarkable =
    !rentDefault &&
    Boolean(unit.tenantId) &&
    recordedRent != null &&
    (unit.payStatus === 'unpaid' || unit.payStatus === 'partial');
  const depositRent = rentFromDeposit(unit);
  const rentUnpayable =
    !rentDefault && Boolean(unit.tenantId) && unit.payStatus === 'paid' && !depositRent;
  const electricMarkable =
    !electricDefault && utilityUnpaid(unit, 'electric') && recordedElectric != null;
  const waterMarkable = !waterDefault && utilityUnpaid(unit, 'water') && recordedWater != null;
  const electricUnpayable = !electricDefault && !utilityUnpaid(unit, 'electric') && recordedElectric != null;
  const waterUnpayable = !waterDefault && !utilityUnpaid(unit, 'water') && recordedWater != null;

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
            markAlwaysVisible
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
            markAlwaysVisible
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
            look={vacantUnit || newTenantUnit ? 'empty' : rentLook}
            caption={
              vacantUnit
                ? movedOutText(unit) ?? 'Vacant'
                : newTenantUnit
                  ? 'New tenant'
                  : rentDefault
                    ? 'Default for this period'
                    : depositRent
                      ? 'From deposit'
                      : rentPartial
                        ? 'Partial'
                        : null
            }
            markAlwaysVisible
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
  markAlwaysVisible = false,
}: {
  className: string;
  amount: number | null;
  look: FeeLook;
  caption?: string | null;
  markPaid?: MarkPaidAction;
  markUnpaid?: MarkPaidAction;
  markAlwaysVisible?: boolean;
}) {
  return (
    <div className={`${className} group/fee flex flex-col items-end justify-center gap-1 leading-tight`}>
      <FeeAmount amount={amount} look={look} />
      {caption ? <span className="text-[11px] text-gray-500">{caption}</span> : null}
      {markPaid ? (
        <LedgerMarkPaidButton text="Mark paid" action={markPaid} alwaysVisible={markAlwaysVisible} />
      ) : null}
      {markUnpaid ? (
        <LedgerMarkPaidButton text="Mark unpaid" action={markUnpaid} alwaysVisible={markAlwaysVisible} />
      ) : null}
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
  markAlwaysVisible = false,
}: {
  label: string;
  amount: number | null;
  look: FeeLook;
  editing: boolean;
  value: string;
  onChange: (value: string) => void;
  markPaid?: MarkPaidAction;
  markUnpaid?: MarkPaidAction;
  markAlwaysVisible?: boolean;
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
      {markPaid ? (
        <LedgerMarkPaidButton text="Mark paid" action={markPaid} alwaysVisible={markAlwaysVisible} />
      ) : null}
      {markUnpaid ? (
        <LedgerMarkPaidButton text="Mark unpaid" action={markUnpaid} alwaysVisible={markAlwaysVisible} />
      ) : null}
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
        <div className="print:hidden">
          <Button type="button" variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={onAdd}>
            Add expense
          </Button>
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
                      showBuilding &&
                      !(
                        item.source === 'unit_utility' &&
                        item.buildingName &&
                        item.description.includes(item.buildingName)
                      )
                        ? item.buildingName
                        : null,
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

function stayRange(start: string | null, end: string | null, current: boolean): string {
  const from = formatPanelDate(start);
  if (end) return `${from} – ${formatPanelDate(end)}`;
  return `${from} – ${current ? 'Present' : '—'}`;
}

function stayMoney(value: number | null): string {
  if (value == null) return '—';
  return formatCurrency(value);
}

function StayStatementRows({ lines }: { lines: StayStatementLine[] }) {
  return (
    <div className="-mx-5 border-y border-gray-100">
      {lines.map((line, index) => {
        if (line.kind === 'note' && line.amount == null) {
          return (
            <div
              key={`${line.label}-${index}`}
              className="flex items-center justify-between gap-4 py-1.5 pl-8 pr-5"
            >
              <span className="text-xs text-gray-500">{line.label}</span>
              <span className="text-xs text-gray-400">No charge</span>
            </div>
          );
        }
        const display =
          line.kind === 'deduct'
            ? `(${formatCurrency(Math.abs(line.amount ?? 0))})`
            : formatCurrency(line.amount ?? 0);
        const total = line.kind === 'total';
        const subtotal = line.kind === 'subtotal';
        const note = line.kind === 'note';
        return (
          <div
            key={`${line.label}-${index}`}
            className={
              total
                ? 'flex items-baseline justify-between gap-4 border-t-2 border-gray-900 bg-gray-50 px-5 py-3'
                : subtotal
                  ? 'flex items-center justify-between gap-4 border-t border-gray-300 px-5 py-2.5'
                  : note
                    ? 'flex items-center justify-between gap-4 py-1.5 pl-8 pr-5'
                    : 'flex items-center justify-between gap-4 px-5 py-2'
            }
          >
            <span
              className={
                total || subtotal
                  ? 'text-sm font-semibold text-gray-900'
                  : note
                    ? 'text-xs text-gray-500'
                    : 'text-sm text-gray-600'
              }
            >
              {line.label}
            </span>
            <span
              className={
                total
                  ? 'text-lg font-semibold tabular-nums text-gray-900'
                  : subtotal
                    ? 'text-sm font-semibold tabular-nums text-gray-900'
                  : line.kind === 'deduct'
                    ? 'text-sm tabular-nums text-rose-700'
                    : note
                      ? 'text-xs tabular-nums text-gray-500'
                      : 'text-sm tabular-nums text-gray-900'
              }
            >
              {display}
            </span>
          </div>
        );
      })}
    </div>
  );
}

const STAY_CYCLE_GRID =
  'grid grid-cols-[minmax(0,1.4fr)_5.5rem_4.75rem_4.75rem_5.5rem] items-center gap-x-3';

function StayCycles({ stay }: { stay: OccupantStay }) {
  return (
    <section>
      <h3 className="text-sm font-semibold text-gray-900">Billing cycles</h3>
      <p className="mt-0.5 text-xs text-gray-500">
        {formatPanelDate(stay.window.start)} – {formatPanelDate(stay.endDate ?? stay.window.end)}
        {stay.endDate ? '' : stay.noticeDate ? '' : ' · through today'}
      </p>
      {stay.noticeDate ? (
        <p className="text-xs text-gray-500">Notice given {formatPanelDate(stay.noticeDate)}</p>
      ) : null}
      <div className="mt-2">
        <div className={`${STAY_CYCLE_GRID} border-b border-gray-200 py-2 text-xs font-medium text-gray-500`}>
          <span>Period</span>
          <span className="text-right">Due date</span>
          <span className="text-right">Electric</span>
          <span className="text-right">Water</span>
          <span className="text-right">Rent</span>
        </div>
        {stay.cycles.length === 0 ? (
          <p className="py-3 text-sm text-gray-500">None</p>
        ) : (
          stay.cycles.map((cycle) => (
            <div
              key={cycle.monthKey}
              className={`${STAY_CYCLE_GRID} border-b border-gray-100 py-2 text-sm`}
            >
              <span className="truncate text-gray-700">{cycle.periodLabel}</span>
              <span className="text-right tabular-nums text-gray-900">
                {cycle.dueDate ? formatPanelDate(cycle.dueDate) : '—'}
              </span>
              <span className="text-right tabular-nums text-gray-900">{stayMoney(cycle.electric)}</span>
              <span className="text-right tabular-nums text-gray-900">{stayMoney(cycle.water)}</span>
              <span className="text-right tabular-nums text-gray-900">{stayMoney(cycle.rent)}</span>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

function StayBlock({ title, empty, children }: { title: string; empty: boolean; children?: ReactNode }) {
  return (
    <section>
      <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
      {empty ? <p className="mt-1 text-sm text-gray-500">None</p> : <div className="mt-2 space-y-2 text-sm text-gray-700">{children}</div>}
    </section>
  );
}

function OccupantList({
  occupants,
  error,
  onOpen,
}: {
  occupants: UnitOccupantSummary[] | null;
  error: string | null;
  onOpen: (assignmentId: string) => void;
}) {
  return (
    <section>
      <h3 className="text-sm font-semibold text-gray-900">Occupants</h3>
      <p className="mt-0.5 text-xs text-gray-500">Everyone who has lived in this unit, newest first.</p>
      {occupants == null ? (
        <p className="mt-3 text-sm text-gray-500">Loading occupants…</p>
      ) : error ? (
        <p className="mt-3 text-sm text-rose-600">{error}</p>
      ) : occupants.length === 0 ? (
        <p className="mt-3 text-sm text-gray-500">None</p>
      ) : (
        <ul className="mt-3 divide-y divide-gray-100 border-y border-gray-100">
          {occupants.map((person) => {
            const current = person.badge === 'current';
            return (
              <li key={person.assignmentId}>
                <button
                  type="button"
                  onClick={() => onOpen(person.assignmentId)}
                  className="flex w-full items-start justify-between gap-3 py-2.5 text-left hover:bg-gray-50"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-gray-900">{person.name}</span>
                    <span className="mt-0.5 block text-xs text-gray-500">
                      {stayRange(person.startDate, person.endDate, current)}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <StatusBadge
                      status={current ? 'active' : person.badge === 'renewed' ? 'renewed' : 'terminated'}
                    />
                    <span className="text-xs tabular-nums text-gray-900">
                      {person.monthlyRent > 0 ? formatCurrency(person.monthlyRent) : '—'}
                      <span className="font-normal text-gray-500"> /mo</span>
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function OccupantStayBody({ stay }: { stay: OccupantStay }) {
  const renewals = stay.leaseEvents.filter((event) => event.kind === 'renewal');
  const reservations = stay.leaseEvents.filter((event) => event.kind === 'reservation');
  const signatures = stay.leaseEvents.filter((event) => event.kind === 'signature');
  const moveOut = stay.moveOut;
  return (
    <div className="space-y-6">
      <section>
        <h3 className="text-sm font-semibold text-gray-900">Period summary</h3>
        <div className="mt-2">
          <StayStatementRows lines={stay.statement} />
        </div>
      </section>
      <StayCycles stay={stay} />
      <StayBlock title="Payments" empty={stay.payments.length === 0}>
        {stay.payments.map((payment) => (
          <p key={payment.id} className="flex items-baseline justify-between gap-3">
            <span>
              {payment.paymentType || 'Payment'}
              <span className="text-gray-500">
                {' '}
                · {formatPanelDate(payment.paymentDate)}
                {payment.paymentMethod ? ` · ${payment.paymentMethod}` : ''}
                {payment.paymentStatus ? ` · ${payment.paymentStatus}` : ''}
                {payment.recordedAmount != null && payment.recordedAmount !== payment.amount
                  ? ` · ${formatCurrency(payment.amount)} of ${formatCurrency(payment.recordedAmount)}`
                  : ''}
              </span>
              {payment.receiptHref ? (
                <a href={payment.receiptHref} className="block text-xs text-gray-900 underline">
                  Receipt
                </a>
              ) : null}
            </span>
            <span className="shrink-0 tabular-nums text-gray-900">{formatCurrency(payment.amount)}</span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Invoices" empty={stay.invoices.length === 0}>
        {stay.invoices.map((invoice) => (
          <p key={invoice.id} className="flex items-baseline justify-between gap-3">
            <span>
              <a
                href={`/admin/financial/invoices/${invoice.id}`}
                className="font-medium text-gray-900 hover:underline"
              >
                {invoice.invoiceNumber || 'Invoice'}
              </a>
              <span className="text-gray-500">
                {' '}
                · {invoice.itemType || 'rent'}
                {invoice.dueDate ? ` · due ${formatPanelDate(invoice.dueDate)}` : ''}
                {invoice.status ? ` · ${invoice.status}` : ''}
              </span>
            </span>
            <span className="shrink-0 text-right tabular-nums text-gray-900">
              {formatCurrency(invoice.totalAmount)}
              {invoice.balanceDue != null && invoice.balanceDue > 0 ? (
                <span className="block text-xs font-normal text-gray-500">
                  {formatCurrency(invoice.balanceDue)} still due
                </span>
              ) : null}
            </span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Late fees" empty={stay.lateFees.length === 0}>
        {stay.lateFees.map((fee) => (
          <p key={fee.id} className="flex items-baseline justify-between gap-3">
            <span>
              {fee.status || 'Open'}
              {fee.waivedReason ? <span className="block text-xs text-gray-500">{fee.waivedReason}</span> : null}
            </span>
            <span className="shrink-0 tabular-nums text-gray-900">{formatCurrency(fee.feeAmount)}</span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Credits" empty={stay.credits.length === 0}>
        {stay.credits.map((credit) => (
          <p key={credit.id} className="flex items-baseline justify-between gap-3">
            <span>
              {credit.source || 'Credit'}
              <span className="text-gray-500">
                {credit.date ? ` · ${formatPanelDate(credit.date)}` : ''}
                {credit.status ? ` · ${credit.status}` : ''}
              </span>
              {credit.description ? <span className="block text-xs text-gray-500">{credit.description}</span> : null}
            </span>
            <span className="shrink-0 tabular-nums text-gray-900">{formatCurrency(credit.amount)}</span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Deposits" empty={stay.deposits.length === 0}>
        {stay.deposits.map((deposit) => (
          <p key={deposit.id} className="flex items-baseline justify-between gap-3">
            <span>
              {deposit.transactionType || 'Deposit'}
              <span className="text-gray-500">
                {deposit.transactionDate ? ` · ${formatPanelDate(deposit.transactionDate)}` : ''}
              </span>
              {deposit.description ? <span className="block text-xs text-gray-500">{deposit.description}</span> : null}
            </span>
            <span className="shrink-0 tabular-nums text-gray-900">{formatCurrency(deposit.amount)}</span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Utility bills" empty={stay.utilities.length === 0}>
        {stay.utilities.map((bill) => (
          <p key={bill.id} className="flex items-baseline justify-between gap-3">
            <span>
              {bill.utilityType || 'Utility'}
              <span className="text-gray-500">
                {bill.billingPeriodStart ? ` · ${formatPanelDate(bill.billingPeriodStart)}` : ''}
                {bill.billStatus ? ` · ${bill.billStatus}` : ''}
                {bill.currentReading != null
                  ? ` · reading ${bill.previousReading ?? '—'} → ${bill.currentReading}`
                  : ''}
              </span>
            </span>
            <span className="shrink-0 tabular-nums text-gray-900">{formatCurrency(bill.amount)}</span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Expenses" empty={stay.expenses.length === 0}>
        {stay.expenses.map((expense) => (
          <p key={expense.id} className="flex items-baseline justify-between gap-3">
            <span>
              <a href={`/admin/financial/expenses/${expense.id}`} className="font-medium text-gray-900 hover:underline">
                {expense.description || expense.category || 'Expense'}
              </a>
              <span className="text-gray-500">
                {expense.expenseDate ? ` · ${formatPanelDate(expense.expenseDate)}` : ''}
                {expense.category ? ` · ${expense.category}` : ''}
              </span>
            </span>
            <span className="shrink-0 tabular-nums text-gray-900">{formatCurrency(expense.amount)}</span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Readings" empty={stay.readings.length === 0}>
        {stay.readings.map((reading) => (
          <p key={reading.id}>
            {reading.utilityType || 'Meter'}
            <span className="text-gray-500">
              {reading.date ? ` · ${formatPanelDate(reading.date)}` : ''}
              {reading.previous != null && reading.current != null
                ? ` · ${reading.previous} → ${reading.current}`
                : reading.current != null
                  ? ` · ${reading.current}`
                  : ''}
              {reading.usage != null ? ` · used ${reading.usage}` : ''}
            </span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Documents" empty={stay.documents.length === 0 && signatures.length === 0}>
        {stay.documents.map((document) => (
          <p key={document.id}>
            <a href={document.href} className="font-medium text-gray-900 hover:underline">
              {document.name}
            </a>
            <span className="text-gray-500">
              {' '}
              · {document.type || 'File'} · {formatPanelDate(document.date)}
            </span>
          </p>
        ))}
        {signatures.map((event) => (
          <p key={event.id} className="text-xs text-gray-500">
            {event.title}
            {event.date ? ` · ${formatPanelDate(event.date)}` : ''}
            {event.detail ? ` · ${event.detail}` : ''}
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Renewal" empty={renewals.length === 0}>
        {renewals.map((event) => (
          <p key={event.id}>
            {event.title}
            {event.date ? ` · ${formatPanelDate(event.date)}` : ''}
            {event.detail ? <span className="block text-xs text-gray-500">{event.detail}</span> : null}
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Reservation" empty={reservations.length === 0}>
        {reservations.map((event) => (
          <p key={event.id}>
            {event.title}
            {event.date ? ` · ${formatPanelDate(event.date)}` : ''}
            {event.detail ? <span className="block text-xs text-gray-500">{event.detail}</span> : null}
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Move-out" empty={!moveOut}>
        {moveOut ? (
          <div>
            <p>
              {moveOut.lastDay ? `Last day ${formatPanelDate(moveOut.lastDay)}. ` : ''}
              {moveOut.inspectionResult
                ? `Inspection ${moveOut.inspectionResult}.`
                : 'Inspection not recorded.'}
            </p>
            {moveOut.depositReturned != null ? (
              <p className="text-xs text-gray-500">Deposit returned {formatCurrency(moveOut.depositReturned)}</p>
            ) : null}
            {moveOut.depositDeducted != null ? (
              <p className="text-xs text-gray-500">
                Deposit deducted {formatCurrency(moveOut.depositDeducted)}
                {moveOut.deductionReason ? ` · ${moveOut.deductionReason}` : ''}
              </p>
            ) : null}
            {moveOut.items.length > 0 ? (
              <ul className="mt-1 space-y-1 text-xs text-gray-500">
                {moveOut.items.map((item) => (
                  <li key={item.id}>
                    {item.label}
                    {item.finding ? ` · ${item.finding}` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </StayBlock>
      <StayBlock title="Maintenance" empty={stay.maintenance.length === 0}>
        {stay.maintenance.map((item) => (
          <p key={item.id}>
            {item.title}
            <span className="text-gray-500">
              {' '}
              · {item.status}
              {item.requestDate ? ` · ${formatPanelDate(item.requestDate)}` : ''}
            </span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="People" empty={stay.people.length === 0}>
        {stay.people.map((person) => (
          <p key={person.id}>
            {person.name}
            <span className="text-gray-500">
              {person.relationship ? ` · ${person.relationship}` : ''}
              {person.moveIn ? ` · ${formatPanelDate(person.moveIn)}` : ''}
              {person.moveOut ? ` – ${formatPanelDate(person.moveOut)}` : ''}
            </span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Assets" empty={stay.assets.length === 0}>
        {stay.assets.map((asset) => (
          <p key={asset.id}>
            {asset.name}
            <span className="text-gray-500">
              {asset.type ? ` · ${asset.type}` : ''}
              {asset.status ? ` · ${asset.status}` : ''}
            </span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Tasks" empty={stay.tasks.length === 0}>
        {stay.tasks.map((task) => (
          <p key={task.id}>
            {task.title}
            <span className="text-gray-500">
              {' '}
              · {task.status}
              {task.dueDate ? ` · ${formatPanelDate(task.dueDate)}` : ''}
            </span>
          </p>
        ))}
      </StayBlock>
      <StayBlock title="Notes" empty={stay.notes.length === 0}>
        {stay.notes.map((note) => (
          <div key={note.id}>
            <p className="text-xs text-gray-500">
              {note.title}
              {note.date ? ` · ${formatPanelDate(note.date)}` : ''}
            </p>
            <p>{note.body}</p>
          </div>
        ))}
      </StayBlock>
      <StayBlock title="Changes" empty={stay.changes.length === 0 && !stay.changesTruncated}>
        {stay.changes.map((change) => (
          <div key={change.id}>
            <p className="text-sm text-gray-900">{change.title}</p>
            <p className="text-xs text-gray-500">
              {change.actorName} · {formatPanelDate(change.createdAt)}
            </p>
            <p className="text-xs text-gray-600">{change.description}</p>
            {change.detail ? <p className="text-xs text-gray-500">{change.detail}</p> : null}
          </div>
        ))}
        {stay.changesTruncated ? (
          <p className="text-xs text-gray-500">
            Showing the {stay.changes.length} most recent changes.
          </p>
        ) : null}
      </StayBlock>
    </div>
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
  utilityRate,
  onSetOccupant,
  onMoveOut,
  onClose,
}: {
  unit: ApartmentUnitBlock;
  buildingName: string;
  periodLabel: string;
  markingKey: string | null;
  onMarkPaid: (kind: MarkPaidKind) => void;
  onMarkUnpaid: (kind: MarkPaidKind) => void;
  startDate: string;
  endDate: string;
  onNoteSaved: (note: ApartmentUnitBlock['note']) => void;
  utilityRate: UtilityKindRates | null;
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
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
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

  const [occupants, setOccupants] = useState<UnitOccupantSummary[] | null>(null);
  const [occupantsError, setOccupantsError] = useState<string | null>(null);
  const [stayId, setStayId] = useState<string | null>(null);
  const [stays, setStays] = useState<Record<string, OccupantStay>>({});
  const [stayLoadingId, setStayLoadingId] = useState<string | null>(null);
  const [stayError, setStayError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setOccupants(null);
    setOccupantsError(null);
    void fetch(`/api/reports/apartment-records/occupants?roomId=${encodeURIComponent(unit.roomId)}`)
      .then(async (response) => {
        const body = (await response.json()) as {
          success?: boolean;
          error?: string;
          data?: { occupants?: UnitOccupantSummary[] };
        };
        if (cancelled) return;
        if (!response.ok || !body.success || !body.data?.occupants) {
          setOccupants([]);
          setOccupantsError(body.error || 'Could not load occupants');
          return;
        }
        setOccupants(body.data.occupants);
      })
      .catch(() => {
        if (cancelled) return;
        setOccupants([]);
        setOccupantsError('Could not load occupants');
      });
    return () => {
      cancelled = true;
    };
  }, [unit.roomId]);

  function openStay(assignmentId: string) {
    setStayId(assignmentId);
    setStayError(null);
    if (stays[assignmentId]) return;
    setStayLoadingId(assignmentId);
    void fetch(`/api/reports/apartment-records/occupants/${assignmentId}`)
      .then(async (response) => {
        const body = (await response.json()) as {
          success?: boolean;
          error?: string;
          data?: { stay?: OccupantStay };
        };
        if (!response.ok || !body.success || !body.data?.stay) {
          setStayError(body.error || 'Could not open this stay');
          return;
        }
        const loaded = body.data.stay;
        setStays((current) => ({ ...current, [assignmentId]: loaded }));
      })
      .catch(() => setStayError('Could not open this stay'))
      .finally(() => setStayLoadingId((current) => (current === assignmentId ? null : current)));
  }

  if (!mounted || typeof document === 'undefined') return null;

  const openStayRecord = stayId ? (stays[stayId] ?? null) : null;
  const stayLoading = Boolean(stayId && stayLoadingId === stayId && !openStayRecord);
  const unitLabel = /^(unit\b|store$|admin$)/i.test(unit.unit.trim()) ? unit.unit : `Unit ${unit.unit}`;

  // The backdrop with a window cut out where the unit's row is.
  const backdropClip = lit
    ? `polygon(0 0, 0 100%, ${lit.left}px 100%, ${lit.left}px ${lit.top}px, ${lit.left + lit.width}px ${lit.top}px, ${lit.left + lit.width}px ${lit.top + lit.height}px, ${lit.left}px ${lit.top + lit.height}px, ${lit.left}px 100%, 100% 100%, 100% 0)`
    : undefined;

  return createPortal(
    <div className="fixed inset-0 z-[110] overflow-hidden print:hidden">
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
          className={`pointer-events-auto flex h-full w-full flex-col bg-white shadow-2xl transition-transform duration-300 ease-out ${
            stayId ? 'max-w-3xl' : 'max-w-md'
          } ${slidIn ? 'translate-x-0' : 'translate-x-full'}`}
        >
          <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-5 py-4">
            <div className="min-w-0">
              {stayId ? (
                <>
                  <button
                    type="button"
                    onClick={() => setStayId(null)}
                    className="flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {unitLabel}
                  </button>
                  {openStayRecord ? (
                    <>
                      <h2 className="mt-1 truncate text-lg font-semibold text-gray-900">{openStayRecord.name}</h2>
                      <p className="mt-1 text-sm text-gray-600">
                        {stayRange(
                          openStayRecord.startDate,
                          openStayRecord.endDate,
                          openStayRecord.badge === 'current'
                        )}
                        {openStayRecord.phone ? ` · ${openStayRecord.phone}` : ''}
                      </p>
                      <p className="mt-1 text-sm tabular-nums text-gray-900">
                        Agreed rent{' '}
                        {openStayRecord.monthlyRent > 0 ? formatCurrency(openStayRecord.monthlyRent) : '—'}
                      </p>
                      {openStayRecord.email ? (
                        <p className="mt-1 truncate text-sm text-gray-600">{openStayRecord.email}</p>
                      ) : null}
                      {openStayRecord.leaseNote ? (
                        <p className="mt-1 text-sm text-gray-600">{openStayRecord.leaseNote}</p>
                      ) : null}
                      <div className="mt-3 flex items-center gap-2">
                        <a
                          href={`/api/reports/apartment-records/occupants/${openStayRecord.assignmentId}?format=pdf`}
                          className="rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        >
                          Export
                        </a>
                        <a
                          href={`/api/reports/apartment-records/occupants/${openStayRecord.assignmentId}?format=xlsx`}
                          className="rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        >
                          Extract
                        </a>
                      </div>
                    </>
                  ) : (
                    <h2 className="mt-1 text-lg font-semibold text-gray-900">Stay</h2>
                  )}
                </>
              ) : (
                <>
                  <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                    {unitLabel} · {buildingName}
                  </p>
                  <h2 className="mt-1 truncate text-lg font-semibold text-gray-900">{name}</h2>
                  <span
                    className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${statusPillClass(rentStatusTone(unit.payStatus))}`}
                  >
                    {rentStatusWord(unit)}
                  </span>
                </>
              )}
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
            {stayId ? (
              stayLoading ? (
                <p className="text-sm text-gray-500">Opening this stay…</p>
              ) : openStayRecord ? (
                <OccupantStayBody stay={openStayRecord} />
              ) : (
                <p className="text-sm text-rose-600">{stayError || 'Could not open this stay'}</p>
              )
            ) : (
            <>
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

            <OccupantList occupants={occupants} error={occupantsError} onOpen={openStay} />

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
              {moneyLines.length === 0 && unit.payStatus === 'vacant' ? (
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
                            !line.fromDeposit &&
                            !line.fromAdvance
                          ? 'rent'
                          : null;
                    const markingPaid = markKind != null && markingKey === `${unit.roomId}:${markKind}`;
                    const markingUnpaid =
                      unmarkKind != null && markingKey === `${unit.roomId}:${unmarkKind}:unpaid`;
                    const paid =
                      line.kind === 'rent' ? unit.payStatus === 'paid' : !line.unpaid;
                    const partial =
                      line.kind === 'rent'
                        ? unit.payStatus === 'partial'
                        : Boolean(line.unpaid && line.balance != null && line.balance > 0);
                    const look = feeLook(paid, amount != null, unit.dueDate, partial);
                    return (
                      <li
                        key={`${line.kind}-${line.label}`}
                        className="group/fee flex items-center justify-between gap-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="text-sm text-gray-900">{line.label}</p>
                          <p
                            className={`text-xs ${
                              look === 'overdue'
                                ? 'text-rose-600'
                                : look === 'partial'
                                  ? 'text-amber-700'
                                  : 'text-gray-500'
                            }`}
                          >
                            {line.balance != null
                              ? `Paid ${formatCurrency(line.amountPaid ?? 0)} · ${formatCurrency(line.balance)} owed`
                              : line.kind === 'rent' && unit.payStatus === 'partial'
                                ? `Paid ${formatCurrency(line.amountPaid ?? 0)} · balance still due`
                              : line.datePaid
                              ? `${line.fromDeposit ? 'Paid from deposit' : line.fromAdvance ? 'Paid from advance' : 'Paid'} ${line.datePaid}`
                              : look === 'overdue'
                                ? 'Overdue'
                                : look === 'partial'
                                  ? 'Partial'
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
                  {unit.payStatus !== 'vacant' &&
                  unit.payStatus !== 'newTenant' &&
                  !unit.lines.some((line) => line.kind === 'rent') &&
                  (unit.monthlyRate == null || unit.monthlyRate === 0) &&
                  (utilityRate?.rent ?? 0) > 0 ? (
                    <li className="flex items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <p className="text-sm text-gray-900">Rent</p>
                        <p className="text-xs text-gray-500">Default for this period</p>
                      </div>
                      <FeeAmount amount={utilityRate?.rent ?? null} look="unpaid" />
                    </li>
                  ) : null}
                  {(['electric', 'water'] as const).map((kind) => {
                    if (unit.payStatus === 'vacant') return null;
                    if (unit.lines.some((line) => line.kind === kind)) return null;
                    const amount = kind === 'electric' ? utilityRate?.electric : utilityRate?.water;
                    if (amount == null || amount === 0) return null;
                    return (
                      <li key={`default-${kind}`} className="flex items-center justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <p className="text-sm text-gray-900">{kind === 'electric' ? 'Electric' : 'Water'}</p>
                          <p className="text-xs text-gray-500">Default for this period</p>
                        </div>
                        <FeeAmount amount={amount} look="unpaid" />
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
            </>
            )}
          </div>

          {occupied && unit.tenantId && !stayId ? (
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
