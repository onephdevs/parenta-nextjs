/**
 * Disbursement / cash-flow waterfall report (apartment records).
 *
 * Total Collection (cash, incl. deposits; excl. cheques)
 * − Expenses (operating)
 * − Cash allowance (e.g. Ima)
 * = Cash for deposit
 * + Cheque payments (e.g. hardware)
 * = Grand Total
 */

import pool from '@/lib/db';
import { PAYMENT_IS_REVENUE_UNIT } from '@/lib/sql/revenue-unit-filter';
import {
  previewLifetimeCollection,
  type LifetimePreview,
} from '@/lib/services/collection-lifetime';
import {
  cashAllowanceExpenseSql,
  expenseLiveSql,
  operatingExpenseSql,
} from '@/lib/services/period-money-rules';

export interface DisbursementWaterfall {
  totalCollection: number;
  expenses: number;
  /** Collection − expenses (before Ima / owner draw) */
  afterExpenses: number;
  /** Owner draw such as Ima Cash Allowance */
  imaCashAllowance: number;
  /** Collection − expenses − Ima (= Excel “CASH For Deposit”) */
  cashForDeposit: number;
  chequePayments: number;
  grandTotal: number;
}

export interface DisbursementReportData {
  startDate: string;
  endDate: string;
  buildingId: string | null;
  waterfall: DisbursementWaterfall;
  lifetime: LifetimePreview;
  breakdown: {
    collectionByMethod: Array<{ method: string; amount: number; count: number }>;
    expensesByCategory: Array<{ category: string; amount: number; count: number }>;
    depositCash: Array<{ id: string; date: string; amount: number; tenantName: string }>;
    cheques: Array<{ id: string; date: string; amount: number; tenantName: string }>;
  };
  generatedAt: string;
}

function num(v: unknown): number {
  return Math.round((Number(v) || 0) * 100) / 100;
}

const PAID_STATUS = `p.payment_status IN ('paid', 'completed', 'confirmed')`;
const IS_CHEQUE = `LOWER(COALESCE(p.payment_method, '')) IN ('cheque', 'check')`;
const EXPENSE_LIVE = expenseLiveSql('e');
const OPERATING_EXPENSE = operatingExpenseSql('e');
const CASH_ALLOWANCE_EXPENSE = cashAllowanceExpenseSql('e');

export async function generateDisbursementReport(params: {
  startDate: string;
  endDate: string;
  buildingId?: string | null;
}): Promise<DisbursementReportData> {
  const { startDate, endDate, buildingId = null } = params;

  const buildingFilterPayments = buildingId
    ? `AND EXISTS (
         SELECT 1 FROM tenant_room_assignments tra
         JOIN rooms r ON r.id = tra.room_id
         WHERE tra.tenant_id = p.tenant_id
           AND r.building_id = $3
       )`
    : '';
  const buildingFilterExpenses = buildingId ? `AND e.building_id = $3` : '';
  const values: unknown[] = buildingId ? [startDate, endDate, buildingId] : [startDate, endDate];

  // Every read here is independent, so they run together on the pool instead of queueing one
  // round trip after another on a single connection.
  const [
    collectionResult,
    expensesResult,
    cashAllowanceResult,
    chequeResult,
    byMethod,
    byCategory,
    depositRows,
    chequeRows,
    lifetime,
  ] = await Promise.all([
    // Total Collection: all paid non-cheque payments (rent, advance, utility, deposit)
    pool.query(
      `
      SELECT COALESCE(SUM(p.amount), 0) AS total
      FROM payments p
      WHERE p.payment_date BETWEEN $1 AND $2
        AND ${PAID_STATUS}
        AND LOWER(COALESCE(p.payment_method, 'cash')) NOT IN ('cheque', 'check')
        AND ${PAYMENT_IS_REVENUE_UNIT}
        ${buildingFilterPayments}
      `,
      values
    ),
    pool.query(
      `
      SELECT COALESCE(SUM(e.amount), 0) AS total
      FROM expenses e
      WHERE e.expense_date BETWEEN $1 AND $2
        AND ${EXPENSE_LIVE}
        AND ${OPERATING_EXPENSE}
        ${buildingFilterExpenses}
      `,
      values
    ),
    pool.query(
      `
      SELECT COALESCE(SUM(e.amount), 0) AS total
      FROM expenses e
      WHERE e.expense_date BETWEEN $1 AND $2
        AND ${EXPENSE_LIVE}
        AND ${CASH_ALLOWANCE_EXPENSE}
        ${buildingFilterExpenses}
      `,
      values
    ),
    pool.query(
      `
      SELECT COALESCE(SUM(p.amount), 0) AS total
      FROM payments p
      WHERE p.payment_date BETWEEN $1 AND $2
        AND ${PAID_STATUS}
        AND ${IS_CHEQUE}
        AND ${PAYMENT_IS_REVENUE_UNIT}
        ${buildingFilterPayments}
      `,
      values
    ),
    pool.query(
      `
      SELECT
        LOWER(COALESCE(p.payment_method, 'other')) AS method,
        COALESCE(SUM(p.amount), 0) AS amount,
        COUNT(*)::int AS count
      FROM payments p
      WHERE p.payment_date BETWEEN $1 AND $2
        AND ${PAID_STATUS}
        AND ${PAYMENT_IS_REVENUE_UNIT}
        ${buildingFilterPayments}
      GROUP BY 1
      ORDER BY amount DESC
      `,
      values
    ),
    pool.query(
      `
      SELECT
        COALESCE(e.category, 'other') AS category,
        COALESCE(SUM(e.amount), 0) AS amount,
        COUNT(*)::int AS count
      FROM expenses e
      WHERE e.expense_date BETWEEN $1 AND $2
        AND ${EXPENSE_LIVE}
        ${buildingFilterExpenses}
      GROUP BY 1
      ORDER BY amount DESC
      `,
      values
    ),
    pool.query(
      `
      SELECT
        p.id,
        p.payment_date::text AS date,
        p.amount,
        COALESCE(t.first_name || ' ' || t.last_name, 'Unknown') AS tenant_name
      FROM payments p
      LEFT JOIN tenants t ON t.id = p.tenant_id
      WHERE p.payment_date BETWEEN $1 AND $2
        AND ${PAID_STATUS}
        AND p.payment_type = 'deposit'
        AND LOWER(COALESCE(p.payment_method, 'cash')) = 'cash'
        ${buildingFilterPayments}
      ORDER BY p.payment_date DESC
      LIMIT 100
      `,
      values
    ),
    pool.query(
      `
      SELECT
        p.id,
        p.payment_date::text AS date,
        p.amount,
        COALESCE(t.first_name || ' ' || t.last_name, 'Unknown') AS tenant_name
      FROM payments p
      LEFT JOIN tenants t ON t.id = p.tenant_id
      WHERE p.payment_date BETWEEN $1 AND $2
        AND ${PAID_STATUS}
        AND ${IS_CHEQUE}
        ${buildingFilterPayments}
      ORDER BY p.payment_date DESC
      LIMIT 100
      `,
      values
    ),
    previewLifetimeCollection({ startDate, endDate, buildingId }),
  ]);

  const totalCollection = num(collectionResult.rows[0]?.total);
  const expenses = num(expensesResult.rows[0]?.total);
  const imaCashAllowance = num(cashAllowanceResult.rows[0]?.total);
  const afterExpenses = num(totalCollection - expenses);
  const cashForDeposit = num(afterExpenses - imaCashAllowance);
  const chequePayments = num(chequeResult.rows[0]?.total);
  const grandTotal = num(cashForDeposit + chequePayments);

  return {
    startDate,
    endDate,
    buildingId,
    waterfall: {
      totalCollection,
      expenses,
      afterExpenses,
      imaCashAllowance,
      cashForDeposit,
      chequePayments,
      grandTotal,
    },
    lifetime,
    breakdown: {
      collectionByMethod: byMethod.rows.map((r) => ({
        method: String(r.method),
        amount: num(r.amount),
        count: Number(r.count) || 0,
      })),
      expensesByCategory: byCategory.rows.map((r) => ({
        category: String(r.category),
        amount: num(r.amount),
        count: Number(r.count) || 0,
      })),
      depositCash: depositRows.rows.map((r) => ({
        id: String(r.id),
        date: String(r.date).slice(0, 10),
        amount: num(r.amount),
        tenantName: String(r.tenant_name),
      })),
      cheques: chequeRows.rows.map((r) => ({
        id: String(r.id),
        date: String(r.date).slice(0, 10),
        amount: num(r.amount),
        tenantName: String(r.tenant_name),
      })),
    },
    generatedAt: new Date().toISOString(),
  };
}
