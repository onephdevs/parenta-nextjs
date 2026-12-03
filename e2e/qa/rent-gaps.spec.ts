import { expect, test } from '@playwright/test';
import {
  PAGE,
  RENT,
  apiMoveInOk,
  apiMoveOut,
  cleanUp,
  db,
  pickVacantUnit,
  preview,
  signIn,
  snapshot,
  totals,
} from './move-out-helpers';

/**
 * Mixed rent cases the first matrices left thin or open.
 * One vacant Balibago unit. Nothing here changes the billing-cycle setting.
 */

test.use({ video: 'off' });
test.describe.configure({ mode: 'default' });

const PHONE_PREFIX = '0917985';
const MONTH = '2026-12';
const START = '2026-11-16';
const END = '2026-12-15';
const API_MARK_PAID = '/api/reports/apartment-records/mark-paid';
const API_IMPORT = '/api/reports/apartment-records/import';
const API_UTILITIES = '/api/reports/apartment-records/utilities';
const BEFORE_CYCLE = '2026-10-01';

let roomId = '';
let unitName = '';
let seq = 0;

function phone(): string {
  seq += 1;
  return `${PHONE_PREFIX}${String(seq).padStart(2, '0')}`;
}

function unitNumber(): string {
  const match = unitName.match(/(\d+)\s*$/);
  return match ? match[1] : unitName;
}

async function purge() {
  await cleanUp(PHONE_PREFIX, roomId || null);
  if (!roomId) return;
  const pool = db();
  try {
    await pool.query(
      `DELETE FROM utility_bills WHERE room_id = $1::uuid AND created_at > NOW() - INTERVAL '2 days'`,
      [roomId]
    );
    await pool.query(`DELETE FROM expenses WHERE description LIKE 'ZZ gap %'`);
  } finally {
    await pool.end();
  }
}

async function sheetStatus(page: import('@playwright/test').Page, unit: string) {
  const res = await page.request.get(
    `/api/reports/apartment-records/export?month=${MONTH}&format=csv`
  );
  expect(res.ok()).toBe(true);
  const text = (await res.text()).replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    const cols = line.split(',');
    if (cols[1] === unit) return cols[11] ?? null;
  }
  return null;
}

async function statusLine(page: import('@playwright/test').Page, unit: string) {
  const res = await page.request.get(
    `/api/reports/apartment-records/export?month=${MONTH}&format=status-csv`
  );
  expect(res.ok()).toBe(true);
  const text = (await res.text()).replace(/^\uFEFF/, '');
  return text.split(/\r?\n/).find((line) => line.split(',')[2] === unit) ?? '';
}

test.describe('Rent gap cases', () => {
  test.beforeAll(async () => {
    const unit = await pickVacantUnit();
    test.skip(!unit, 'No vacant Balibago unit');
    roomId = unit!.id;
    unitName = unit!.name;
    await purge();
  });

  test.afterEach(async () => {
    await purge();
  });

  test.afterAll(async () => {
    await purge();
  });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test('viewing the period sheet is one screen and comes up quickly', async ({ page }) => {
    const started = Date.now();
    await page.goto(`${PAGE}?month=${MONTH}`);
    await expect(page.getByRole('heading', { name: 'Apartment records' })).toBeVisible();
    await expect(page.getByText('Period summary')).toBeVisible();
    await expect(page.getByLabel('Billing period').first()).toBeVisible();
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  test('agreed rent equal to and below the unit rate is what gets invoiced', async ({ page }) => {
    const equalId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Gap Equal',
      phone: phone(),
      monthlyRate: RENT,
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    expect((await snapshot(equalId, roomId)).invoices.at(-1)?.total).toBe(RENT);
    await purge();

    const belowId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Gap Below',
      phone: phone(),
      monthlyRate: 3500,
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const below = await snapshot(belowId, roomId);
    expect(below.lease.rent).toBe(3500);
    expect(below.invoices.at(-1)?.total).toBe(3500);
  });

  test('a part payment then Mark paid collects only the remainder', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Gap Remainder',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
      moveInDate: BEFORE_CYCLE,
    });
    const pool = db();
    await pool.query(
      `INSERT INTO payments (
         tenant_id, room_id, assignment_id, amount, payment_type, payment_method,
         payment_date, due_date, payment_status, notes
       )
       SELECT tenant_id, room_id, id, 1800, 'rent', 'cash', '2026-12-01', '2026-12-01', 'paid', 'ZZ gap partial'
       FROM tenant_room_assignments
       WHERE tenant_id = $1::uuid AND assignment_status = 'active'`,
      [tenantId]
    );
    await pool.query(
      `UPDATE invoices SET amount_paid = 1800, invoice_status = 'partial' WHERE tenant_id = $1::uuid`,
      [tenantId]
    );
    await pool.end();

    expect(await sheetStatus(page, unitName)).toBe('part paid');

    const before = await totals(page, MONTH);
    const res = await page.request.post(API_MARK_PAID, {
      data: { roomId, kind: 'rent', startDate: START, endDate: END },
    });
    const json = await res.json();
    expect(res.ok(), JSON.stringify(json)).toBe(true);
    expect(json.data.amount).toBeCloseTo(RENT - 1800, 2);

    const after = await totals(page, MONTH);
    expect(after.Collection - before.Collection).toBeCloseTo(RENT - 1800, 2);
    expect((await snapshot(tenantId, roomId)).invoices.at(-1)).toMatchObject({
      paid: RENT,
      due: 0,
    });
  });

  test('rent paid from the deposit is not added to collection again', async ({ page }) => {
    const before = await totals(page, MONTH);
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Gap FromDeposit',
      phone: phone(),
      deposit: 9600,
      advance: 0,
      utilityDeposit: 0,
    });
    const movedIn = await totals(page, MONTH);
    expect(movedIn.Collection - before.Collection).toBeCloseTo(9600, 2);

    const out = await apiMoveOut(page, roomId, {
      settlement: { applyToUnpaid: true, refundAmount: 9600 - RENT },
    });
    expect(out.ok(), await out.text()).toBe(true);

    const settled = await totals(page, MONTH);
    expect(settled.Collection - before.Collection).toBeCloseTo(9600, 2);
    expect((await snapshot(tenantId, roomId)).invoices.at(-1)).toMatchObject({ paid: RENT, due: 0 });
  });

  test('unpaid rent from an earlier move-in is overdue on the status report', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Gap Overdue',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
      moveInDate: BEFORE_CYCLE,
    });
    const line = await statusLine(page, unitName);
    expect(line.startsWith('Overdue,')).toBe(true);
    expect(Number(line.split(',')[5])).toBeGreaterThan(0);
  });

  test('pending collection for the unit is unpaid rent plus unpaid utilities', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Gap Pending',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
      moveInDate: BEFORE_CYCLE,
    });
    const saved = await page.request.post(API_UTILITIES, {
      data: {
        startDate: START,
        endDate: END,
        billStatus: 'pending',
        updates: [{ roomId, electric: 250, water: 100 }],
      },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const cols = (await statusLine(page, unitName)).split(',');
    expect(Number(cols[8])).toBeCloseTo(RENT + 250 + 100, 2);
  });

  test('a new tenant stays New tenant on the sheet and Paid on the status report once rent is clear', async ({
    page,
  }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Gap NewPaid',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    expect((await page.request.post(API_MARK_PAID, {
      data: { roomId, kind: 'rent', startDate: START, endDate: END },
    })).ok()).toBe(true);
    expect(await sheetStatus(page, unitName)).toBe('new tenant');
    expect((await statusLine(page, unitName)).startsWith('Paid,')).toBe(true);
  });

  test('import keeps the matched unit utilities and skips an unknown unit', async ({ page }) => {
    const csv = [
      'building,unit,electric,water,rent',
      `Balibago,${unitNumber()},111,222,9999`,
      'Balibago,9999,50,60,100',
    ].join('\n');
    const res = await page.request.post(API_IMPORT, {
      multipart: {
        file: { name: 'zz-gap.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) },
        startDate: START,
        endDate: END,
        dryRun: 'true',
      },
    });
    const json = await res.json();
    expect(res.ok(), JSON.stringify(json)).toBe(true);
    expect(json.data.matched).toBe(1);
    expect(json.data.unmatched).toBe(1);
    const matched = json.data.rows.find((row: { matched: boolean }) => row.matched);
    expect(matched).toMatchObject({ electric: 111, water: 222, roomId });
    expect(matched.rent).toBeUndefined();
  });

  test('unpaid electric does not increase what move-out can take from the deposit', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Gap UtilSettle',
      phone: phone(),
      deposit: 9600,
      advance: 0,
      utilityDeposit: 0,
    });
    expect(
      (
        await page.request.post(API_UTILITIES, {
          data: {
            startDate: START,
            endDate: END,
            billStatus: 'pending',
            updates: [{ roomId, electric: 350, water: 0 }],
          },
        })
      ).ok()
    ).toBe(true);
    const look = await preview(page, roomId);
    expect(look.unpaidTotal).toBeCloseTo(RENT, 2);
    expect(look.suggestedApply).toBeCloseTo(RENT, 2);
  });

  test('an expense dated outside the cycle is refused on the sheet', async ({ page }) => {
    await page.goto(`${PAGE}?month=${MONTH}`);
    await expect(page.getByText('Period summary')).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Add expense' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('#apartment-expense-amount').fill('500');
    await dialog.locator('#apartment-expense-description').fill('ZZ gap outside cycle');
    await dialog.locator('#apartment-expense-date').fill('2026-01-01');
    await dialog.locator('#apartment-expense-date').blur();
    const building = dialog.locator('#apartment-expense-building');
    if (await building.isVisible().catch(() => false)) await building.selectOption({ index: 1 });
    await dialog.getByRole('button', { name: 'Save expense' }).click();
    await expect(page.getByText('Date outside this period')).toBeVisible();
    const pool = db();
    const saved = await pool.query(
      `SELECT COUNT(*)::int AS n FROM expenses WHERE description = 'ZZ gap outside cycle'`
    );
    await pool.end();
    expect(saved.rows[0].n).toBe(0);
  });
});
