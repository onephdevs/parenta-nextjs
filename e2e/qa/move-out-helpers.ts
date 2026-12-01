import { expect, type APIResponse, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { adminCredentials } from '../training-recordings/helpers';

/** Shared by the move-out specs. Everything created here uses the phone prefix, so cleanUp finds it. */

export const PAGE = '/admin/reports/apartment-records';
export const API_OCCUPANT = '/api/reports/apartment-records/occupant';
export const API_MOVE_OUT = '/api/reports/apartment-records/move-out';
export const RENT = 4800;

export function manilaToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
export const TODAY = manilaToday();

export function daysAgo(days: number): string {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export function db() {
  return new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
}

export async function signIn(page: Page) {
  const { email, password } = adminCredentials();
  await page.goto('/auth/signin');
  await page.getByRole('textbox', { name: 'Email or username' }).fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/auth/'), { timeout: 60_000 });
}

export async function pickVacantUnit(): Promise<{ id: string; name: string } | null> {
  const pool = db();
  try {
    const vacant = await pool.query(
      `SELECT r.id, r.room_number FROM rooms r JOIN buildings b ON b.id = r.building_id
       WHERE b.name ILIKE '%BALIBAGO%' AND r.room_status = 'vacant' AND COALESCE(r.is_active, true)
         AND r.room_number ~* '^unit \\d+$'
         AND NOT EXISTS (SELECT 1 FROM tenant_room_assignments a WHERE a.room_id = r.id AND a.assignment_status = 'active')
       ORDER BY r.room_number DESC LIMIT 1`
    );
    return vacant.rows[0] ? { id: String(vacant.rows[0].id), name: String(vacant.rows[0].room_number) } : null;
  } finally {
    await pool.end();
  }
}

export async function cleanUp(phonePrefix: string, roomId: string | null) {
  const pool = db();
  try {
    const tenants = await pool.query(`SELECT id FROM tenants WHERE phone LIKE $1`, [`${phonePrefix}%`]);
    const ids = tenants.rows.map((row) => String(row.id));
    if (ids.length > 0) {
      execFileSync(
        'node',
        [path.join(process.cwd(), 'scripts/purge-tenants.mjs'), ...ids, '--allow-apartment-ledger', '--confirm'],
        { stdio: 'ignore' }
      );
    }
    if (roomId) {
      // A leftover test reservation would keep the unit reserved.
      await pool.query(`DELETE FROM reservations WHERE room_id = $1::uuid AND notes LIKE 'ZZ matrix%'`, [roomId]);
      await pool.query(
        `UPDATE rooms r SET room_status = 'vacant'
         WHERE r.id = $1::uuid
           AND NOT EXISTS (SELECT 1 FROM tenant_room_assignments a WHERE a.room_id = r.id AND a.assignment_status = 'active')`,
        [roomId]
      );
    }
  } finally {
    await pool.end();
  }
}

export interface MoveInOptions {
  name: string;
  phone: string;
  deposit?: number;
  advance?: number;
  utilityDeposit?: number;
  moveInDate?: string;
  /** Pass null to use the unit rent. Default is RENT. */
  monthlyRate?: number | null;
}

export async function apiMoveIn(page: Page, roomId: string, options: MoveInOptions) {
  const res = await page.request.post(API_OCCUPANT, {
    data: {
      roomId,
      name: options.name,
      phone: options.phone,
      moveInDate: options.moveInDate ?? TODAY,
      monthlyRate: options.monthlyRate === undefined ? RENT : options.monthlyRate,
      deposit: options.deposit,
      advance: options.advance,
      utilityDeposit: options.utilityDeposit,
    },
  });
  return res;
}

export async function apiMoveInOk(page: Page, roomId: string, options: MoveInOptions): Promise<string> {
  const res = await apiMoveIn(page, roomId, options);
  const json = await res.json();
  expect(res.ok(), JSON.stringify(json)).toBe(true);
  return String(json.data.tenantId);
}

export function apiMoveOut(page: Page, roomId: string, body: Record<string, unknown> = {}): Promise<APIResponse> {
  return page.request.post(API_MOVE_OUT, { data: { roomId, ...body } });
}

export async function preview(page: Page, roomId: string, endDate = TODAY) {
  const res = await page.request.get(`${API_MOVE_OUT}?roomId=${roomId}&endDate=${endDate}`);
  expect(res.ok()).toBe(true);
  return (await res.json()).data as {
    depositBalance: number;
    unpaidTotal: number;
    suggestedApply: number;
    suggestedRefund: number;
    unpaidInvoices: { invoiceNumber: string; balanceDue: number }[];
  };
}

export async function snapshot(tenantId: string, roomId: string) {
  const pool = db();
  try {
    const [invoices, ledger, balance, leases, room] = await Promise.all([
      pool.query(
        `SELECT invoice_number, invoice_status, total_amount::float AS total, amount_paid::float AS paid,
                balance_due::float AS due, issue_date::text AS issue_date
         FROM invoices WHERE tenant_id = $1::uuid ORDER BY due_date, created_at`,
        [tenantId]
      ),
      pool.query(
        `SELECT transaction_type AS type, amount::float AS amount, description
         FROM deposit_ledger WHERE tenant_id = $1::uuid ORDER BY created_at, transaction_type`,
        [tenantId]
      ),
      pool.query(`SELECT get_tenant_deposit_balance($1) AS balance`, [tenantId]),
      pool.query(
        `SELECT assignment_status, start_date::text AS start_date, end_date::text AS end_date,
                monthly_rate::float AS rent, notes
         FROM tenant_room_assignments WHERE tenant_id = $1::uuid ORDER BY created_at DESC`,
        [tenantId]
      ),
      pool.query(`SELECT room_status FROM rooms WHERE id = $1::uuid`, [roomId]),
    ]);
    return {
      invoices: invoices.rows as {
        invoice_number: string;
        invoice_status: string;
        total: number;
        paid: number;
        due: number;
        issue_date: string;
      }[],
      ledger: ledger.rows as { type: string; amount: number; description: string }[],
      balance: Number(balance.rows[0]?.balance ?? 0),
      lease: leases.rows[0] as {
        assignment_status: string;
        start_date: string;
        end_date: string | null;
        rent: number;
        notes: string | null;
      },
      roomStatus: String(room.rows[0]?.room_status),
    };
  } finally {
    await pool.end();
  }
}

/** Every lease the unit has had, newest first. */
export async function unitLeases(roomId: string) {
  const pool = db();
  try {
    const res = await pool.query(
      `SELECT a.assignment_status AS status, t.phone, a.end_date::text AS end_date
       FROM tenant_room_assignments a JOIN tenants t ON t.id = a.tenant_id
       WHERE a.room_id = $1::uuid AND t.phone LIKE '091799%'
       ORDER BY a.created_at DESC`,
      [roomId]
    );
    return res.rows as { status: string; phone: string; end_date: string | null }[];
  } finally {
    await pool.end();
  }
}

export const kinds = (rows: { type: string; amount: number }[]) =>
  rows
    .filter((row) => row.type !== 'deposit')
    .map((row) => `${row.type}:${row.amount}`)
    .sort();

export const expectKinds = (rows: { type: string; amount: number }[], expected: string[]) =>
  expect(kinds(rows)).toEqual([...expected].sort());

export async function totals(page: Page, month = '2026-12'): Promise<Record<string, number>> {
  const res = await page.request.get(`/api/reports/apartment-records/export?month=${month}&format=csv`);
  const out: Record<string, number> = {};
  for (const line of (await res.text()).split(/\r?\n/)) {
    const m = /^TOTAL,([^,]+),(-?[\d.]+)$/.exec(line);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}
