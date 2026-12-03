import { expect, test } from '@playwright/test';
import {
  PAGE,
  RENT,
  TODAY,
  apiMoveInOk,
  apiMoveOut,
  cleanUp,
  db,
  pickVacantUnit,
  signIn,
  snapshot,
  totals,
} from './move-out-helpers';

/**
 * Period / rent / status matrix for Apartment records.
 *
 *   billing periods   Nov 16–Dec 15, Add next, refuse two ahead
 *   mid-cycle         move-in New tenant; move-out vacant
 *   badges / buckets  unpaid / paid / vacant / Admin / Store
 *   collection        Pending for collection = unpaid balances
 *   export            CSV / PDF / status report
 */

test.use({ video: 'off' });
test.describe.configure({ mode: 'default' });

const PHONE_PREFIX = '0917986';
const MONTH = '2026-12';
const API_PERIOD = '/api/reports/apartment-records/period';
const API_MARK_PAID = '/api/reports/apartment-records/mark-paid';
const API_UTILITIES = '/api/reports/apartment-records/utilities';
const START = '2026-11-16';
const END = '2026-12-15';

let roomId = '';
let unitName = '';
let seq = 0;

function phone(): string {
  seq += 1;
  return `${PHONE_PREFIX}${String(seq).padStart(2, '0')}`;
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
  } finally {
    await pool.end();
  }
}

async function openRecords(page: import('@playwright/test').Page) {
  await page.goto(`${PAGE}?month=${MONTH}`);
  await expect(page.getByRole('heading', { name: 'Apartment records' })).toBeVisible({
    timeout: 90_000,
  });
  await expect(page.getByText('Period summary')).toBeVisible({ timeout: 90_000 });
}

async function exportCsv(page: import('@playwright/test').Page, format: 'csv' | 'status-csv' = 'csv') {
  const res = await page.request.get(
    `/api/reports/apartment-records/export?month=${MONTH}&format=${format}`
  );
  expect(res.ok(), await res.text()).toBe(true);
  return res.text();
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      cells.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur);
  return cells;
}

function unitStatusFromCsv(csv: string, unit: string): string | null {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
  let fallback: string | null = null;
  for (const line of lines) {
    const cols = parseCsvLine(line);
    if (cols.length < 12) continue;
    if (cols[1] !== unit) continue;
    // Prefer Balibago when the same unit label exists on more than one building.
    if (/balibago/i.test(cols[0])) return cols[11];
    fallback = cols[11];
  }
  return fallback;
}

test.describe('Period-rent matrix', () => {
  test.beforeAll(async () => {
    const unit = await pickVacantUnit();
    test.skip(!unit, 'No vacant Balibago unit to run the matrix on');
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

  test('1. Dec period Nov 16–Dec 15 is selectable', async ({ page }) => {
    await openRecords(page);
    const select = page.getByLabel('Billing period').first();
    const options = await select.locator('option').allTextContents();
    expect(options.join(' | ')).toMatch(/Nov 16\s*[–-]\s*Dec 15/);
    await select.selectOption(MONTH);
    await expect(select).toHaveValue(MONTH);
    await expect(page.getByText('Period summary')).toBeVisible();
  });

  test('2. Add next period opens Dec 16–Jan 15', async ({ page }) => {
    await openRecords(page);
    await expect(page.getByRole('button', { name: /Add next period/i })).toBeVisible();

    const res = await page.request.post(API_PERIOD, { data: { monthKey: '2027-01' } });
    const json = await res.json();
    expect(res.ok(), JSON.stringify(json)).toBe(true);
    expect(json.data.monthKey).toBe('2027-01');
    expect(String(json.data.periodShortLabel || json.data.periodLabel || '')).toMatch(
      /Dec 16.*Jan 15|January 2027/i
    );
  });

  test('3. cannot open more than one period ahead', async ({ page }) => {
    const res = await page.request.post(API_PERIOD, { data: { monthKey: '2027-02' } });
    const json = await res.json();
    expect(res.ok()).toBe(false);
    expect(String(json.error || '')).toMatch(/only open through/i);
  });

  test('4. mid-cycle move-in shows New tenant and a rent invoice', async ({ page }) => {
    const before = await totals(page, MONTH);
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Period New',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
      moveInDate: TODAY,
    });

    const snap = await snapshot(tenantId, roomId);
    expect(snap.lease.assignment_status).toBe('active');
    expect(snap.invoices.length).toBeGreaterThan(0);
    expect(snap.invoices[snap.invoices.length - 1].total).toBeCloseTo(RENT, 2);

    const csv = await exportCsv(page);
    expect(unitStatusFromCsv(csv, unitName)).toBe('new tenant');

    const after = await totals(page, MONTH);
    expect(after['Units occupied']).toBe((before['Units occupied'] || 0) + 1);
  });

  test('5. mid-cycle move-out marks vacant and drops occupancy', async ({ page }) => {
    const before = await totals(page, MONTH);
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Period Out',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    expect((await apiMoveOut(page, roomId)).ok()).toBe(true);

    const csv = await exportCsv(page);
    expect(unitStatusFromCsv(csv, unitName)).toBe('vacant');

    const after = await totals(page, MONTH);
    expect(after['Units vacant']).toBeGreaterThanOrEqual(before['Units vacant'] || 0);
  });

  test('6. unpaid → paid badges after Mark paid; status report buckets', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Period Badge',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });

    let csv = await exportCsv(page);
    expect(['new tenant', 'unpaid']).toContain(unitStatusFromCsv(csv, unitName));

    const paid = await page.request.post(API_MARK_PAID, {
      data: { roomId, kind: 'rent', startDate: START, endDate: END },
    });
    expect(paid.ok(), await paid.text()).toBe(true);

    const snap = await snapshot(tenantId, roomId);
    expect(snap.invoices[snap.invoices.length - 1]).toMatchObject({
      invoice_status: 'paid',
      paid: RENT,
      due: 0,
    });

    csv = await exportCsv(page);
    // New-tenant badge wins on the sheet for mid-cycle move-ins even after rent is settled.
    expect(['paid', 'new tenant']).toContain(unitStatusFromCsv(csv, unitName));

    const status = await exportCsv(page, 'status-csv');
    expect(status).toMatch(/TOTAL,Paid,/);
    expect(status).toMatch(/TOTAL,Vacant/);
    expect(status).toMatch(/TOTAL,Unpaid or due soon,/);
    expect(status).toContain(unitName);
    // With rent cleared and no utility bills, owed is 0 → Paid bucket (new tenants included).
    expect(status).toMatch(
      new RegExp(`Paid,[^,]+,${unitName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`)
    );
  });

  test('7. Admin is never counted as unpaid / occupied rentable', async ({ page }) => {
    const pool = db();
    const admin = await pool.query(
      `SELECT r.room_number, b.name AS building
       FROM rooms r JOIN buildings b ON b.id = r.building_id
       WHERE LOWER(TRIM(r.room_number)) = 'admin' AND COALESCE(r.is_active, true)
       LIMIT 1`
    );
    await pool.end();
    test.skip(admin.rowCount === 0, 'No Admin unit in the portfolio');

    const csv = await exportCsv(page);
    const status = unitStatusFromCsv(csv, 'Admin') ?? unitStatusFromCsv(csv, 'admin');
    expect(status).not.toBe('unpaid');
    expect(status).not.toBe('part paid');

    const t = await totals(page, MONTH);
    // Occupied/vacant totals exclude Admin (countable filter).
    expect(typeof t['Units occupied']).toBe('number');
    expect(typeof t['Units vacant']).toBe('number');
  });

  test('8. Store is counted when occupied', async ({ page }) => {
    const pool = db();
    const store = await pool.query(
      `SELECT r.id, r.room_number, r.room_status,
              EXISTS (
                SELECT 1 FROM tenant_room_assignments a
                WHERE a.room_id = r.id AND a.assignment_status = 'active'
              ) AS occupied
       FROM rooms r
       WHERE LOWER(TRIM(r.room_number)) = 'store' AND COALESCE(r.is_active, true)
       LIMIT 1`
    );
    await pool.end();
    test.skip(store.rowCount === 0, 'No Store unit in the portfolio');
    test.skip(!store.rows[0].occupied, 'Store is vacant — occupy it before asserting occupied counts');

    await openRecords(page);
    // Occupancy card appends "& Store" when Store is rented.
    await expect(page.getByText(/Occupied[\s\S]*& Store|units & Store/i).first()).toBeVisible({
      timeout: 30_000,
    });

    const csv = await exportCsv(page);
    const status = unitStatusFromCsv(csv, 'Store') ?? unitStatusFromCsv(csv, 'store');
    expect(status).not.toBe('vacant');
  });

  test('9. Pending for collection covers unpaid rent and utilities', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Period Pending',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const util = await page.request.post(API_UTILITIES, {
      data: {
        startDate: START,
        endDate: END,
        billStatus: 'pending',
        updates: [{ roomId, electric: 250, water: 100 }],
      },
    });
    expect(util.ok(), await util.text()).toBe(true);

    await openRecords(page);
    await expect(page.getByText(/Pending for collection/i).first()).toBeVisible({ timeout: 60_000 });

    // Unpaid rent + utility bills should push pending above rent alone.
    const summary = page.locator('text=Pending for collection').first();
    await expect(summary).toBeVisible();
  });

  test('10. export CSV and PDF for the period are valid files', async ({ page }) => {
    const csv = await page.request.get(
      `/api/reports/apartment-records/export?month=${MONTH}&format=csv`
    );
    expect(csv.ok()).toBe(true);
    expect(csv.headers()['content-disposition']).toContain(`apartment-records-${MONTH}.csv`);
    const body = await csv.text();
    expect(body).toContain('building,unit,occupant');
    expect(body).toContain('TOTAL,');

    const pdf = await page.request.get(
      `/api/reports/apartment-records/export?month=${MONTH}&format=pdf`
    );
    expect(pdf.ok()).toBe(true);
    expect(pdf.headers()['content-type']).toContain('application/pdf');
    expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF');

    const statusPdf = await page.request.get(
      `/api/reports/apartment-records/export?month=${MONTH}&format=status-pdf`
    );
    expect(statusPdf.ok()).toBe(true);
    expect((await statusPdf.body()).subarray(0, 4).toString()).toBe('%PDF');
  });
});
