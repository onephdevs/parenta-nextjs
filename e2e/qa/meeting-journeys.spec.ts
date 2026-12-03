import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';
import { adminCredentials } from '../training-recordings/helpers';

/**
 * The scenarios from the "Alfonso properties Demo" meeting (Dec 1, 2026), run end to end:
 *   1. Move someone into a vacant unit with an agreed rent, security deposit and utility deposit.
 *   2. Enter electric and water for that unit; saving one unit versus the bulk edit.
 *   3. Add a building expense (whole-building painting) and see the period summary change.
 *   4. Net income = collections − expenses, the same on Apartment records, the dashboard and the export.
 *   5. Billing periods: Nov 16 – Dec 15 now, Dec 16 – Jan 15 next.
 *   6. Export the period (CSV, PDF) and the status report.
 *   7. Move out: deposit applied to unpaid rent, the rest refunded, with a move-out note.
 *
 * It runs against the database the app is pointed at, so it only uses one vacant unit, leaves
 * everything else alone, and removes what it created (tenant, lease, payments, invoices, expense).
 */

test.use({ video: 'off' });

const TENANT = 'ZZ Journey Tenant';
const PHONE = '09179990000';
const RENT = 4800;
const DEPOSIT = 9600; // two months
const UTILITY_DEPOSIT = 1000;
// Odd amounts on purpose: they cannot match a reading already on the unit, and cleanUp finds them.
const ELECTRIC = 413;
const WATER = 227;
const EXPENSE = 5000;
const EXPENSE_NOTE = `Whole building painting ${Date.now().toString().slice(-5)}`;
const PAGE = '/admin/reports/apartment-records';

function peso(value: number): RegExp {
  return new RegExp(`₱\\s?${value.toLocaleString('en-US')}(\\.00)?`);
}

/** Same formatting as PortfolioLedger `peso()` (en-PH, no decimals). */
function pesoDashboard(value: number): string {
  const n = Math.round(value);
  return `${n < 0 ? '-₱' : '₱'}${Math.abs(n).toLocaleString('en-PH', { maximumFractionDigits: 0 })}`;
}

async function openAdminMoneySummary(page: Page, monthKey: string) {
  await page.goto('/admin');
  await expect(page.getByText('Portfolio overview')).toBeVisible({ timeout: 60_000 });
  const periodSelect = page.locator('#ledger-month');
  await expect(periodSelect).toBeVisible({ timeout: 30_000 });
  if ((await periodSelect.inputValue()) !== monthKey) {
    const refreshed = page.waitForResponse(
      (res) => res.url().includes('/api/admin/dashboard/portfolio-ledger') && res.ok(),
      { timeout: 90_000 }
    );
    await periodSelect.selectOption(monthKey);
    await refreshed;
  }
  await expect(page.getByText('Money summary')).toBeVisible({ timeout: 60_000 });
}

async function expectMoneySummaryRow(page: Page, label: string, amount: number) {
  const panel = page.locator('div.rounded-xl.bg-white').filter({ has: page.getByText('Money summary') });
  const row = panel.locator('div.flex.items-baseline.justify-between').filter({
    has: page.getByText(label, { exact: true }),
  });
  await expect(row.first()).toContainText(pesoDashboard(amount));
}

async function signIn(page: Page) {
  const { email, password } = adminCredentials();
  await page.goto('/auth/signin');
  await page.getByRole('textbox', { name: 'Email or username' }).fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/auth/'), { timeout: 60_000 });
}

async function openRecords(page: Page) {
  // Clear before the page mounts so a leftover bulk draft cannot restore a half-selected Edit bulk.
  await page.addInitScript(() => {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('apartment-records:bulk-draft:')) localStorage.removeItem(key);
      }
    } catch {
      // Private mode / blocked storage: editing still works.
    }
  });
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { name: 'Apartment records' })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText('Period summary')).toBeVisible();
}

async function fillUnitUtilities(page: Page, roomId: string, unitName: string, electric: number, water: number) {
  const row = page.locator(`.apt-row-${roomId}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.scrollIntoViewIfNeeded();

  const editBulk = page.getByRole('button', { name: 'Edit bulk' });
  if (await editBulk.isVisible().catch(() => false)) {
    await editBulk.click();
  } else {
    // Already in bulk from a restore — leave and re-enter so every unit is selected.
    const leave = page.getByRole('button', { name: /^(Done|Discard changes)$/ });
    if (await leave.isVisible().catch(() => false)) {
      await leave.click();
      const discard = page.getByRole('button', { name: 'Discard', exact: true });
      if (await discard.isVisible().catch(() => false)) await discard.click();
    }
    await page.getByRole('button', { name: 'Edit bulk' }).click();
  }

  const electricInput = page.getByRole('spinbutton', { name: `Electric for ${unitName}` });
  await expect(electricInput).toBeVisible({ timeout: 30_000 });
  await expect(electricInput).toBeEditable();
  await electricInput.scrollIntoViewIfNeeded();
  await electricInput.fill(String(electric));
  await page.getByRole('spinbutton', { name: `Water for ${unitName}` }).fill(String(water));
}

async function totals(page: Page, month: string): Promise<Record<string, number>> {
  const res = await page.request.get(`/api/reports/apartment-records/export?month=${month}&format=csv`);
  expect(res.ok()).toBe(true);
  const out: Record<string, number> = {};
  for (const line of (await res.text()).split(/\r?\n/)) {
    const match = /^TOTAL,([^,]+),(-?[\d.]+)$/.exec(line);
    if (match) out[match[1]] = Number(match[2]);
  }
  return out;
}

async function cleanUp(tenantName: string, roomId: string | null) {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  try {
    const tenants = await pool.query(
      `SELECT id FROM tenants WHERE first_name || ' ' || COALESCE(last_name, '') = $1 OR phone = $2`,
      [tenantName, PHONE]
    );
    const ids = tenants.rows.map((row) => String(row.id));
    if (ids.length > 0) {
      execFileSync(
        'node',
        [path.join(process.cwd(), 'scripts/purge-tenants.mjs'), ...ids, '--allow-apartment-ledger', '--confirm'],
        { stdio: 'ignore' }
      );
    }
    await pool.query(`DELETE FROM expenses WHERE description = $1 OR notes = $1`, [EXPENSE_NOTE]).catch(() => undefined);
    await pool.query(`DELETE FROM expenses WHERE description LIKE 'Whole building painting %' AND created_at > NOW() - INTERVAL '1 day'`).catch(() => undefined);
    if (roomId) {
      // The meter readings the journey saved for the unit stay behind when the tenant is purged.
      await pool.query(
        `DELETE FROM utility_bills WHERE room_id = $1::uuid AND amount IN ($2, $3) AND created_at > NOW() - INTERVAL '1 day'`,
        [roomId, ELECTRIC, WATER]
      );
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

test.describe('Meeting journeys (Dec 1 demo)', () => {
  test('move-in, utilities, expense, summary, periods, export, status report, move-out', async ({ page }) => {
    test.setTimeout(8 * 60 * 1000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page);

    // Pick a vacant Balibago unit to play with.
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    const vacant = await pool.query(
      `SELECT r.id, r.room_number FROM rooms r JOIN buildings b ON b.id = r.building_id
       WHERE b.name ILIKE '%BALIBAGO%' AND r.room_status = 'vacant' AND COALESCE(r.is_active, true)
         AND r.room_number ~* '^unit \\d+$'
         AND NOT EXISTS (SELECT 1 FROM tenant_room_assignments a WHERE a.room_id = r.id AND a.assignment_status = 'active')
       ORDER BY r.room_number DESC LIMIT 1`
    );
    await pool.end();
    test.skip(vacant.rowCount === 0, 'No vacant Balibago unit to run the journey on');
    const roomId = String(vacant.rows[0].id);
    const unitName = String(vacant.rows[0].room_number);
    await cleanUp(TENANT, roomId);

    try {
      await test.step('Period: Nov 16 – Dec 15 now, Dec 16 – Jan 15 next', async () => {
        await openRecords(page);
        const select = page.getByLabel('Billing period').first();
        const options = await select.locator('option').allTextContents();
        expect(options.join(' | ')).toMatch(/Nov 16\s*[–-]\s*Dec 15/);
        // The next period can be opened from the page.
        await expect(page.getByRole('button', { name: /Add next period/i })).toBeVisible();
      });

      const before = await totals(page, '2026-12');

      await test.step('Move in with agreed rent, 2-month deposit and utility deposit', async () => {
        await openRecords(page);
        await expect(async () => {
          if (!(await page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' }).isVisible())) {
            await page.locator(`.apt-row-${roomId}`).click({ position: { x: 60, y: 14 } });
          }
          await expect(page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' })).toBeVisible({ timeout: 3000 });
        }).toPass({ timeout: 30_000 });
        await page.getByRole('button', { name: /Set occupant/i }).first().click();
        const dialog = page.getByRole('dialog', { name: /Set occupant/ });
        await dialog.locator('#occupant-name').fill(TENANT);
        await dialog.locator('#occupant-phone').fill(PHONE);
        await dialog.locator('#occupant-rent').fill(String(RENT));
        await dialog.getByLabel('Security deposit').fill(String(DEPOSIT));
        await dialog.getByLabel('Utility deposit').fill(String(UTILITY_DEPOSIT));
        await dialog.getByRole('button', { name: 'Move in' }).click();
        await expect(page.getByText(/Moved in/).first()).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText(/draft lease agreement was prepared/i)).toBeVisible();
        await expect(page.getByRole('dialog', { name: TENANT })).toContainText('New tenant');
        await page.screenshot({ path: 'recordings/qa/meeting-journeys/1-moved-in.png' });
      });

      await test.step('Unit shows occupied, deposits are collected, notice counts it', async () => {
        await page.keyboard.press('Escape');
        await openRecords(page);
        const after = await totals(page, '2026-12');
        expect(after['Units occupied']).toBe(before['Units occupied'] + 1);
        expect(after['Units vacant']).toBe(before['Units vacant'] - 1);
        expect(after['Deposits collected']).toBeCloseTo(before['Deposits collected'] + DEPOSIT + UTILITY_DEPOSIT, 2);
      });

      await test.step('Dashboard Money summary: deposit collected and balance match Apartment records', async () => {
        const sheet = await totals(page, '2026-12');
        expect(sheet['Deposits collected']).toBeCloseTo(
          before['Deposits collected'] + DEPOSIT + UTILITY_DEPOSIT,
          2
        );
        await openAdminMoneySummary(page, '2026-12');
        await expectMoneySummaryRow(page, 'Deposit collected', sheet['Deposits collected']);
        await expect(page.getByText('Deposit balance', { exact: true }).first()).toBeVisible();
        await expectMoneySummaryRow(page, 'Deposit balance', sheet['Deposits held']);
        await expect(page.getByText(pesoDashboard(sheet['Deposits collected'])).first()).toBeVisible();
        await openRecords(page);
      });

      await test.step('Enter electric and water for the unit (single unit save)', async () => {
        await fillUnitUtilities(page, roomId, unitName, ELECTRIC, WATER);
        const posted = page.waitForResponse(
          (res) => res.url().includes('/api/reports/apartment-records/utilities') && res.request().method() === 'POST',
          { timeout: 90_000 }
        );
        await page.getByRole('button', { name: 'Save 1 unit' }).click();
        expect((await posted).ok()).toBe(true);
        await expect(page.getByText('Electricity — all units').first()).toBeVisible();
      });

      let netBeforeExpense = 0;
      await test.step('Add a building expense: whole-building painting', async () => {
        netBeforeExpense = (await totals(page, '2026-12'))['Net income'];
        await page.getByRole('button', { name: 'Add expense' }).first().click();
        const dialog = page.getByRole('dialog');
        await dialog.locator('#apartment-expense-amount').fill(String(EXPENSE));
        await dialog.locator('#apartment-expense-description').fill(EXPENSE_NOTE);
        const building = dialog.locator('#apartment-expense-building');
        if (await building.isVisible().catch(() => false)) await building.selectOption({ index: 1 });
        const created = page.waitForResponse(
          (res) => res.url().endsWith('/api/expenses') && res.request().method() === 'POST'
        );
        await dialog.getByRole('button', { name: 'Save expense' }).click();
        expect((await created).ok()).toBe(true);
        await expect(page.getByText(EXPENSE_NOTE, { exact: true })).toBeVisible();
      });

      await test.step('Net income = collections − expenses everywhere', async () => {
        const t = await totals(page, '2026-12');
        expect(t['Net income']).toBeCloseTo(netBeforeExpense - EXPENSE, 2);
        expect(t['Net income']).toBeCloseTo(t['Collection'] - t['Expenses'], 2);
        await page.goto('/admin');
        await expect(page.getByText('Money summary')).toBeVisible({ timeout: 60_000 });
        const card = page.locator('text=Net income').first();
        await expect(card).toBeVisible();
        await expect(page.getByText(new RegExp(`₱\\s?${Math.round(t['Net income']).toLocaleString('en-US')}`)).first()).toBeVisible();
      });

      await test.step('Export: CSV, PDF, status report', async () => {
        const csv = await page.request.get('/api/reports/apartment-records/export?month=2026-12&format=csv');
        expect(csv.headers()['content-disposition']).toContain('apartment-records-2026-12.csv');
        expect(await csv.text()).toContain(TENANT);
        const pdf = await page.request.get('/api/reports/apartment-records/export?month=2026-12&format=pdf');
        expect(pdf.headers()['content-type']).toContain('application/pdf');
        expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');
        await page.goto('/admin/reports/apartment-records/status?month=2026-12');
        await expect(page.getByRole('heading', { name: 'Status report' })).toBeVisible({ timeout: 60_000 });
        await expect(page.getByText(unitName, { exact: true }).first()).toBeVisible();
        await page.screenshot({ path: 'recordings/qa/meeting-journeys/2-status-report.png', fullPage: true });
      });

      await test.step('Move out: deposit applied to unpaid rent, rest refunded, with a note', async () => {
        await openRecords(page);
        await expect(async () => {
          if (!(await page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' }).isVisible())) {
            await page.locator(`.apt-row-${roomId}`).click({ position: { x: 60, y: 14 } });
          }
          await expect(page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' })).toBeVisible({ timeout: 3000 });
        }).toPass({ timeout: 30_000 });
        await page.getByRole('button', { name: 'Move out' }).first().click();
        const dialog = page.getByRole('dialog', { name: /Move out/ });
        await expect(dialog).toContainText(`Deposit held ${'₱10,600.00'}`);
        await expect(dialog).toContainText(`Unpaid ${'₱4,800.00'}`);
        const note = dialog.getByLabel(/note/i).first();
        await expect(note).toHaveValue(/Security deposit/);
        await dialog.getByRole('button', { name: 'Move out' }).click();
        await expect(page.getByText(/is vacant/).first()).toBeVisible({ timeout: 30_000 });
        await page.screenshot({ path: 'recordings/qa/meeting-journeys/3-moved-out.png' });
      });

      await test.step('Unit is vacant and available again; occupancy is back', async () => {
        await openRecords(page);
        const after = await totals(page, '2026-12');
        expect(after['Units occupied']).toBe(before['Units occupied']);
        const check = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
        const room = await check.query(`SELECT room_status FROM rooms WHERE id = $1::uuid`, [roomId]);
        const ledger = await check.query(
          `SELECT transaction_type, amount FROM deposit_ledger dl JOIN tenants t ON t.id = dl.tenant_id WHERE t.phone = $1 ORDER BY dl.created_at`,
          [PHONE]
        );
        await check.end();
        expect(room.rows[0].room_status).toBe('vacant');
        const kinds = ledger.rows.map((row) => `${row.transaction_type}:${Number(row.amount)}`);
        expect(kinds).toContain(`applied:${RENT}`);
        expect(kinds).toContain(`refund:${DEPOSIT + UTILITY_DEPOSIT - RENT}`);
      });
    } finally {
      await cleanUp(TENANT, roomId);
    }
  });
});
