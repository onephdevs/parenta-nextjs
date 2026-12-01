import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { adminCredentials } from '../training-recordings/helpers';

/**
 * Move-out matrix. Every row is one real move-in followed by a real move-out against the database
 * the app points at, then the invoices, deposit ledger, lease and unit are read back.
 *
 *  deposit vs unpaid     more / less / equal / none / advance-paid
 *  what the office does  apply+refund / apply only / forfeit / leave deposit / nothing at all
 *  invoices              older unpaid first / unissued future invoice cancelled
 *  refusals              over-refund, future day, day before lease, bad payloads, double click
 *  after                 unit vacant, unit can be let again, note stored
 *
 * It uses one vacant Balibago unit, and removes the tenants (and everything they own) after each
 * case. Nothing else in the database is touched.
 */

test.use({ video: 'off' });
test.describe.configure({ mode: 'default' });

const PAGE = '/admin/reports/apartment-records';
const API_OCCUPANT = '/api/reports/apartment-records/occupant';
const API_MOVE_OUT = '/api/reports/apartment-records/move-out';
const PHONE_PREFIX = '091799910';
const RENT = 4800;

function manilaToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
const TODAY = manilaToday();

function db() {
  return new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
}

async function signIn(page: Page) {
  const { email, password } = adminCredentials();
  await page.goto('/auth/signin');
  await page.getByRole('textbox', { name: 'Email or username' }).fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/auth/'), { timeout: 60_000 });
}

async function cleanUp(roomId: string | null) {
  const pool = db();
  try {
    const tenants = await pool.query(`SELECT id FROM tenants WHERE phone LIKE $1`, [`${PHONE_PREFIX}%`]);
    const ids = tenants.rows.map((row) => String(row.id));
    if (ids.length > 0) {
      execFileSync(
        'node',
        [path.join(process.cwd(), 'scripts/purge-tenants.mjs'), ...ids, '--allow-apartment-ledger', '--confirm'],
        { stdio: 'ignore' }
      );
    }
    if (roomId) {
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

interface MoveIn {
  name: string;
  deposit?: number;
  advance?: number;
  utilityDeposit?: number;
  moveInDate?: string;
  monthlyRate?: number;
}

let seq = 0;
let roomId = '';
let unitLabelText = '';

async function moveIn(page: Page, options: MoveIn): Promise<{ tenantId: string; phone: string }> {
  seq += 1;
  const phone = `${PHONE_PREFIX}${String(seq).padStart(2, '0')}`;
  const res = await page.request.post(API_OCCUPANT, {
    data: {
      roomId,
      name: `ZZ Matrix ${options.name}`,
      phone,
      moveInDate: options.moveInDate ?? TODAY,
      monthlyRate: options.monthlyRate ?? RENT,
      deposit: options.deposit,
      advance: options.advance,
      utilityDeposit: options.utilityDeposit,
    },
  });
  const json = await res.json();
  expect(res.ok(), JSON.stringify(json)).toBe(true);
  return { tenantId: String(json.data.tenantId), phone };
}

async function moveOut(page: Page, body: Record<string, unknown>): Promise<APIResponse> {
  return page.request.post(API_MOVE_OUT, { data: { roomId, ...body } });
}

async function preview(page: Page, endDate = TODAY) {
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

async function snapshot(tenantId: string) {
  const pool = db();
  try {
    const [invoices, ledger, balance, lease, room] = await Promise.all([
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
        `SELECT assignment_status, end_date::text AS end_date, notes
         FROM tenant_room_assignments WHERE tenant_id = $1::uuid ORDER BY created_at DESC LIMIT 1`,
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
      lease: lease.rows[0] as { assignment_status: string; end_date: string | null; notes: string | null },
      roomStatus: String(room.rows[0]?.room_status),
    };
  } finally {
    await pool.end();
  }
}

/** "applied:4800,refund:4800" style, in ledger order, for exact comparison. */
const kinds = (rows: { type: string; amount: number }[]) =>
  rows
    .filter((row) => row.type !== 'deposit')
    .map((row) => `${row.type}:${row.amount}`)
    .sort();
/** Rows written in one transaction share a timestamp, so compare without relying on their order. */
const expectKinds = (rows: { type: string; amount: number }[], expected: string[]) =>
  expect(kinds(rows)).toEqual([...expected].sort());

/** The rent invoice a move-in opens for today's period. */
const rentInvoice = (snap: Awaited<ReturnType<typeof snapshot>>) => snap.invoices[snap.invoices.length - 1];

test.describe('Move-out matrix', () => {
  test.beforeAll(async () => {
    const pool = db();
    const vacant = await pool.query(
      `SELECT r.id, r.room_number FROM rooms r JOIN buildings b ON b.id = r.building_id
       WHERE b.name ILIKE '%BALIBAGO%' AND r.room_status = 'vacant' AND COALESCE(r.is_active, true)
         AND r.room_number ~* '^unit \\d+$'
         AND NOT EXISTS (SELECT 1 FROM tenant_room_assignments a WHERE a.room_id = r.id AND a.assignment_status = 'active')
       ORDER BY r.room_number DESC LIMIT 1`
    );
    await pool.end();
    test.skip(vacant.rowCount === 0, 'No vacant Balibago unit to run the matrix on');
    roomId = String(vacant.rows[0].id);
    unitLabelText = String(vacant.rows[0].room_number);
    await cleanUp(roomId);
  });

  test.afterEach(async () => {
    await cleanUp(roomId);
  });

  test.afterAll(async () => {
    await cleanUp(roomId);
  });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  // ---- deposit versus what is owed -------------------------------------------------------------

  test('1. deposit more than unpaid: apply the rent, refund the rest', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'More', deposit: 9600 });
    const p = await preview(page);
    expect(p).toMatchObject({ depositBalance: 9600, unpaidTotal: RENT, suggestedApply: RENT, suggestedRefund: 4800 });

    const res = await moveOut(page, { settlement: { applyToUnpaid: true, refundAmount: 4800 } });
    expect(res.ok()).toBe(true);
    const out = (await res.json()).data;
    expect(out.roomStatus).toBe('vacant');
    expect(out.settlement).toMatchObject({ appliedTotal: RENT, refundAmount: 4800, remainingBalance: 0 });

    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, [`applied:${RENT}`, 'refund:4800']);
    expect(snap.balance).toBe(0);
    expect(rentInvoice(snap)).toMatchObject({ invoice_status: 'paid', paid: RENT, due: 0 });
    expect(snap.lease).toMatchObject({ assignment_status: 'terminated', end_date: TODAY });
    expect(snap.roomStatus).toBe('vacant');
  });

  test('2. deposit less than unpaid: all of it applied, the invoice stays part-paid', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Less', deposit: 2000 });
    const p = await preview(page);
    expect(p).toMatchObject({ depositBalance: 2000, unpaidTotal: RENT, suggestedApply: 2000, suggestedRefund: 0 });

    const res = await moveOut(page, { settlement: { applyToUnpaid: true } });
    expect(res.ok()).toBe(true);

    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, ['applied:2000']);
    expect(snap.balance).toBe(0);
    expect(rentInvoice(snap)).toMatchObject({ paid: 2000, due: 2800 });
    expect(rentInvoice(snap).invoice_status).not.toBe('paid');
    expect(snap.roomStatus).toBe('vacant');
  });

  test('3. deposit equal to unpaid: nothing left over', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Equal', deposit: RENT });
    const p = await preview(page);
    expect(p).toMatchObject({ depositBalance: RENT, unpaidTotal: RENT, suggestedApply: RENT, suggestedRefund: 0 });

    const res = await moveOut(page, { settlement: { applyToUnpaid: true } });
    expect(res.ok()).toBe(true);

    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, [`applied:${RENT}`]);
    expect(snap.balance).toBe(0);
    expect(rentInvoice(snap)).toMatchObject({ invoice_status: 'paid', due: 0 });
  });

  test('4. no deposit and rent unpaid: moves out, the rent stays owed', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'NoDeposit' });
    const p = await preview(page);
    expect(p).toMatchObject({ depositBalance: 0, unpaidTotal: RENT, suggestedApply: 0, suggestedRefund: 0 });

    const res = await moveOut(page, {});
    expect(res.ok()).toBe(true);

    const snap = await snapshot(tenantId);
    expect(snap.ledger).toHaveLength(0);
    expect(rentInvoice(snap)).toMatchObject({ paid: 0, due: RENT });
    expect(rentInvoice(snap).invoice_status).not.toBe('cancelled');
    expect(snap.lease.assignment_status).toBe('terminated');
    expect(snap.roomStatus).toBe('vacant');
  });

  test('5. no deposit but "apply" is on: succeeds and changes nothing', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'NoDepositApply' });
    const res = await moveOut(page, { settlement: { applyToUnpaid: true } });
    expect(res.ok()).toBe(true);
    const snap = await snapshot(tenantId);
    expect(snap.ledger).toHaveLength(0);
    expect(rentInvoice(snap)).toMatchObject({ paid: 0, due: RENT });
  });

  test('6. advance already paid the rent: nothing unpaid, whole deposit refunded', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Advance', deposit: 9600, advance: RENT });
    const p = await preview(page);
    expect(p).toMatchObject({ depositBalance: 9600, unpaidTotal: 0, suggestedApply: 0, suggestedRefund: 9600 });

    const res = await moveOut(page, { settlement: { refundAmount: 9600 } });
    expect(res.ok()).toBe(true);

    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, ['refund:9600']);
    expect(snap.balance).toBe(0);
    expect(rentInvoice(snap)).toMatchObject({ invoice_status: 'paid', due: 0 });
  });

  test('7. apply, forfeit and refund together, with a note', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Forfeit', deposit: 9600 });
    const note = 'Wall repair; rest refunded.';
    const res = await moveOut(page, {
      note,
      settlement: { applyToUnpaid: true, forfeitAmount: 2000, refundAmount: 2800 },
    });
    expect(res.ok()).toBe(true);
    expect((await res.json()).data.settlement).toMatchObject({
      appliedTotal: RENT,
      forfeitAmount: 2000,
      refundAmount: 2800,
      remainingBalance: 0,
    });

    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, [`applied:${RENT}`, 'refund:2800', 'adjustment:-2000']);
    expect(snap.balance).toBe(0);
    for (const row of snap.ledger.filter((entry) => entry.type !== 'deposit')) {
      expect(row.description).toContain(note);
    }
    expect(snap.lease.notes).toContain(note);
  });

  test('8. no settlement: the deposit stays held on the ledger', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Held', deposit: 9600 });
    const res = await moveOut(page, {});
    expect(res.ok()).toBe(true);
    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, []);
    expect(snap.balance).toBe(9600);
    expect(rentInvoice(snap)).toMatchObject({ paid: 0, due: RENT });
    expect(snap.roomStatus).toBe('vacant');
  });

  test('9. refund only part, the rest stays held', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Partial', deposit: 9600, advance: RENT });
    const res = await moveOut(page, { settlement: { refundAmount: 5000 } });
    expect(res.ok()).toBe(true);
    expect((await res.json()).data.settlement.remainingBalance).toBe(4600);
    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, ['refund:5000']);
    expect(snap.balance).toBe(4600);
  });

  // ---- invoices ---------------------------------------------------------------------------------

  test('10. an older unpaid invoice is paid before the current one', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Oldest', deposit: 4000 });
    const pool = db();
    try {
      await pool.query(
        `INSERT INTO invoices (tenant_id, invoice_number, issue_date, due_date, subtotal, total_amount, amount_paid, invoice_status)
         VALUES ($1::uuid, $2, '2026-09-01', '2026-09-10', 2000, 2000, 0, 'overdue')`,
        [tenantId, `ZZMATRIX-OLD-${Date.now()}`]
      );
    } finally {
      await pool.end();
    }
    const p = await preview(page);
    expect(p.unpaidTotal).toBe(2000 + RENT);
    expect(p.unpaidInvoices[0].invoiceNumber).toMatch(/^ZZMATRIX-OLD-/);

    const res = await moveOut(page, { settlement: { applyToUnpaid: true } });
    expect(res.ok()).toBe(true);
    const snap = await snapshot(tenantId);
    const old = snap.invoices.find((row) => row.invoice_number.startsWith('ZZMATRIX-OLD-'))!;
    expect(old).toMatchObject({ invoice_status: 'paid', paid: 2000, due: 0 });
    const current = snap.invoices.find((row) => !row.invoice_number.startsWith('ZZMATRIX-OLD-'))!;
    expect(current).toMatchObject({ paid: 2000, due: 2800 });
    expect(snap.balance).toBe(0);
  });

  test('11. an unissued invoice after the last day is cancelled, not owed', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Future', deposit: 9600 });
    const pool = db();
    const number = `ZZMATRIX-FUT-${Date.now()}`;
    try {
      await pool.query(
        `INSERT INTO invoices (tenant_id, invoice_number, issue_date, due_date, subtotal, total_amount, amount_paid, invoice_status)
         VALUES ($1::uuid, $2, '2099-01-01', '2099-01-10', 4800, 4800, 0, 'draft')`,
        [tenantId, number]
      );
    } finally {
      await pool.end();
    }
    const p = await preview(page);
    expect(p.unpaidTotal).toBe(RENT); // the future one is not counted

    const res = await moveOut(page, { settlement: { applyToUnpaid: true, refundAmount: 4800 } });
    expect(res.ok()).toBe(true);
    expect((await res.json()).data.cancelledInvoices).toBeGreaterThanOrEqual(1);
    const snap = await snapshot(tenantId);
    expect(snap.invoices.find((row) => row.invoice_number === number)?.invoice_status).toBe('cancelled');
    expect(snap.balance).toBe(0);
  });

  test('12. an invoice already part-paid is kept and only its balance is applied', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'PartPaid', deposit: 9600 });
    const pool = db();
    try {
      await pool.query(
        `UPDATE invoices SET amount_paid = 1800, invoice_status = 'partial' WHERE tenant_id = $1::uuid`,
        [tenantId]
      );
    } finally {
      await pool.end();
    }
    const p = await preview(page);
    expect(p).toMatchObject({ unpaidTotal: 3000, suggestedApply: 3000, suggestedRefund: 6600 });
    const res = await moveOut(page, { settlement: { applyToUnpaid: true, refundAmount: 6600 } });
    expect(res.ok()).toBe(true);
    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, ['applied:3000', 'refund:6600']);
    expect(rentInvoice(snap)).toMatchObject({ invoice_status: 'paid', paid: RENT, due: 0 });
  });

  // ---- refusals leave everything as it was ------------------------------------------------------

  test('13. refund above the deposit is refused and nothing changes', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'OverRefund', deposit: 9600 });
    const before = await snapshot(tenantId);
    for (const settlement of [
      { applyToUnpaid: true, refundAmount: 9999 },
      { applyToUnpaid: true, refundAmount: 4800, forfeitAmount: 1 },
      { forfeitAmount: 9601 },
    ]) {
      const res = await moveOut(page, { settlement });
      expect(res.status(), JSON.stringify(settlement)).toBe(400);
      expect((await res.json()).code).toBe('invalid_settlement');
    }
    const after = await snapshot(tenantId);
    expect(after.lease.assignment_status).toBe('active');
    expect(after.roomStatus).toBe('occupied');
    expect(after.ledger).toEqual(before.ledger);
    expect(after.invoices).toEqual(before.invoices);
  });

  test('14. a last day in the future, before the lease, or malformed is refused', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Dates', deposit: 9600 });
    const future = await moveOut(page, { endDate: '2099-01-01' });
    expect(future.status()).toBe(400);
    expect((await future.json()).code).toBe('future_move_out');

    const early = await moveOut(page, { endDate: '2020-01-01' });
    expect(early.status()).toBe(400);
    expect((await early.json()).code).toBe('before_lease_start');

    const junk = await moveOut(page, { endDate: 'tomorrow' });
    expect(junk.status()).toBe(400);

    const snap = await snapshot(tenantId);
    expect(snap.lease.assignment_status).toBe('active');
    expect(snap.roomStatus).toBe('occupied');
  });

  test('15. bad payloads are refused', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Payload', deposit: 9600 });
    const cases: Record<string, unknown>[] = [
      { settlement: { refundAmount: -5 } },
      { settlement: { refundAmount: '100' } },
      { settlement: { applyToUnpaid: 'yes' } },
      { settlement: ['apply'] },
      { note: 'x'.repeat(2000) },
      { note: 42 },
    ];
    for (const body of cases) {
      const res = await moveOut(page, body);
      expect(res.status(), JSON.stringify(body)).toBe(400);
    }
    const noRoom = await page.request.post(API_MOVE_OUT, { data: { roomId: 'not-a-uuid' } });
    expect(noRoom.status()).toBe(400);
    const snap = await snapshot(tenantId);
    expect(snap.lease.assignment_status).toBe('active');
    expect(snap.ledger.filter((row) => row.type !== 'deposit')).toHaveLength(0);
  });

  test('16. a double click moves out once and settles the deposit once', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'Double', deposit: 9600 });
    const body = { settlement: { applyToUnpaid: true, refundAmount: 4800 } };
    const [a, b] = await Promise.all([moveOut(page, body), moveOut(page, body)]);
    const statuses = [a.status(), b.status()].sort();
    expect(statuses).toEqual([200, 409]);
    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, [`applied:${RENT}`, 'refund:4800']);
    expect(snap.balance).toBe(0);
  });

  test('17. a unit with nobody in it cannot be moved out', async ({ page }) => {
    const res = await moveOut(page, {});
    expect(res.status()).toBe(409);
    expect((await res.json()).code).toBe('no_active_lease');
    const p = await page.request.get(`${API_MOVE_OUT}?roomId=${roomId}&endDate=${TODAY}`);
    expect(p.status()).toBe(409);
  });

  // ---- dates ------------------------------------------------------------------------------------

  test('18. an earlier last day (inside the lease) is honoured', async ({ page }) => {
    const earlier = (() => {
      const d = new Date(`${TODAY}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 3);
      return d.toISOString().slice(0, 10);
    })();
    const { tenantId } = await moveIn(page, { name: 'Earlier', moveInDate: earlier, deposit: 9600 });
    const p = await preview(page, earlier);
    expect(p.depositBalance).toBe(9600);
    const res = await moveOut(page, { endDate: earlier, settlement: { applyToUnpaid: true, refundAmount: 4800 } });
    expect(res.ok()).toBe(true);
    const snap = await snapshot(tenantId);
    expect(snap.lease).toMatchObject({ assignment_status: 'terminated', end_date: earlier });
    expect(snap.roomStatus).toBe('vacant');
  });

  test('19. moving out on the day they moved in works', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'SameDay' });
    const res = await moveOut(page, { endDate: TODAY });
    expect(res.ok()).toBe(true);
    expect((await snapshot(tenantId)).lease.end_date).toBe(TODAY);
  });

  // ---- after ------------------------------------------------------------------------------------

  test('20. the unit can be let again straight away, history is kept', async ({ page }) => {
    const first = await moveIn(page, { name: 'First', deposit: 9600 });
    const out = await moveOut(page, { settlement: { applyToUnpaid: true, refundAmount: 4800 } });
    expect(out.ok()).toBe(true);

    const second = await moveIn(page, { name: 'Second', deposit: 4800 });
    expect(second.tenantId).not.toBe(first.tenantId);
    const p = await preview(page);
    expect(p).toMatchObject({ depositBalance: 4800, unpaidTotal: RENT });

    // The earlier tenant's lease and ledger are untouched by the new one.
    const old = await snapshot(first.tenantId);
    expect(old.lease.assignment_status).toBe('terminated');
    expectKinds(old.ledger, [`applied:${RENT}`, 'refund:4800']);

    const out2 = await moveOut(page, { settlement: { applyToUnpaid: true } });
    expect(out2.ok()).toBe(true);
    const again = await snapshot(second.tenantId);
    expectKinds(again.ledger, [`applied:${RENT}`]);
  });

  test('21. the dashboard counts follow: occupied goes down by one, vacant up by one', async ({ page }) => {
    const totals = async () => {
      const res = await page.request.get('/api/reports/apartment-records/export?month=2026-12&format=csv');
      const out: Record<string, number> = {};
      for (const line of (await res.text()).split(/\r?\n/)) {
        const m = /^TOTAL,([^,]+),(-?[\d.]+)$/.exec(line);
        if (m) out[m[1]] = Number(m[2]);
      }
      return out;
    };
    const before = await totals();
    await moveIn(page, { name: 'Counts', deposit: 4800 });
    const during = await totals();
    expect(during['Units occupied']).toBe(before['Units occupied'] + 1);
    expect(during['Units vacant']).toBe(before['Units vacant'] - 1);
    await moveOut(page, { settlement: { applyToUnpaid: true } });
    const after = await totals();
    expect(after['Units occupied']).toBe(before['Units occupied']);
    expect(after['Units vacant']).toBe(before['Units vacant']);
  });

  // ---- the dialog -------------------------------------------------------------------------------

  async function openMoveOutDialog(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(PAGE);
    await expect(page.getByText('Period summary')).toBeVisible({ timeout: 90_000 });
    await expect(async () => {
          if (!(await page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' }).isVisible())) {
            await page.locator(`.apt-row-${roomId}`).click({ position: { x: 60, y: 14 } });
          }
          await expect(page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' })).toBeVisible({ timeout: 3000 });
        }).toPass({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Move out' }).first().click();
    const dialog = page.getByRole('dialog', { name: /Move out/ });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test('22. dialog, deposit smaller than rent: apply is on, no refund, button works', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'UiLess', deposit: 2000 });
    const dialog = await openMoveOutDialog(page);
    await expect(dialog).toContainText('Deposit held ₱2,000.00');
    await expect(dialog).toContainText('Unpaid ₱4,800.00');
    await expect(dialog.getByLabel(/Apply to unpaid invoices/)).toBeChecked();
    await expect(dialog.locator('#move-out-refund')).toHaveValue('');
    await expect(dialog).toContainText('The deposit is fully settled.');
    await page.screenshot({ path: 'recordings/qa/move-out-matrix/22-less.png' });
    await dialog.getByRole('button', { name: 'Move out' }).click();
    await expect(page.getByText(/is vacant/).first()).toBeVisible({ timeout: 30_000 });
    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, ['applied:2000']);
  });

  test('23. dialog, forfeit and own note: totals update live, over-deposit blocks the button', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'UiForfeit', deposit: 9600 });
    const dialog = await openMoveOutDialog(page);
    await expect(dialog.locator('#move-out-refund')).toHaveValue('4800');
    await dialog.locator('#move-out-forfeit').fill('1000');
    await expect(dialog).toContainText(/more than the deposit has left/);
    await expect(dialog.getByRole('button', { name: 'Move out' })).toBeDisabled();
    await page.screenshot({ path: 'recordings/qa/move-out-matrix/23-over.png' });

    await dialog.locator('#move-out-refund').fill('3800');
    await expect(dialog).toContainText('The deposit is fully settled.');
    await expect(dialog.getByRole('button', { name: 'Move out' })).toBeEnabled();
    await dialog.locator('#move-out-note').fill('Broken window, kept ₱1,000.');
    await dialog.getByRole('button', { name: 'Move out' }).click();
    await expect(page.getByText(/is vacant/).first()).toBeVisible({ timeout: 30_000 });

    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, [`applied:${RENT}`, 'refund:3800', 'adjustment:-1000']);
    expect(snap.lease.notes).toContain('Broken window');
  });

  test('24. dialog, unticking apply leaves the rent owed and the deposit held', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'UiNoApply', deposit: 9600 });
    const dialog = await openMoveOutDialog(page);
    await dialog.getByLabel(/Apply to unpaid invoices/).uncheck();
    await dialog.locator('#move-out-refund').fill('');
    await expect(dialog).toContainText('₱9,600.00 of the deposit stays on the ledger.');
    await dialog.getByRole('button', { name: 'Move out' }).click();
    await expect(page.getByText(/is vacant/).first()).toBeVisible({ timeout: 30_000 });
    const snap = await snapshot(tenantId);
    expectKinds(snap.ledger, []);
    expect(snap.balance).toBe(9600);
    expect(rentInvoice(snap)).toMatchObject({ paid: 0, due: RENT });
  });

  test('25. dialog, no deposit: says so, still moves out', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'UiNone' });
    const dialog = await openMoveOutDialog(page);
    await expect(dialog).toContainText('There is no deposit to apply');
    await expect(dialog.locator('#move-out-refund')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Move out' }).click();
    await expect(page.getByText(/is vacant/).first()).toBeVisible({ timeout: 30_000 });
    expect((await snapshot(tenantId)).lease.assignment_status).toBe('terminated');
  });

  test('26. dialog, a last day in the future is refused in the form', async ({ page }) => {
    await moveIn(page, { name: 'UiFuture', deposit: 4800 });
    const dialog = await openMoveOutDialog(page);
    await dialog.locator('#move-out-date').fill('2099-01-01');
    await expect(dialog).toContainText(/cannot be in the future/);
    await expect(dialog.getByRole('button', { name: 'Move out' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog', { name: /Move out/ })).toHaveCount(0);
    expect(unitLabelText).toBeTruthy();
  });

  test('27. dialog, cancel changes nothing', async ({ page }) => {
    const { tenantId } = await moveIn(page, { name: 'UiCancel', deposit: 9600 });
    const dialog = await openMoveOutDialog(page);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    const snap = await snapshot(tenantId);
    expect(snap.lease.assignment_status).toBe('active');
    expect(snap.roomStatus).toBe('occupied');
    expect(snap.balance).toBe(9600);
  });
});
