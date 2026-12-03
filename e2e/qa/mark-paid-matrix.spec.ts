import { expect, test } from '@playwright/test';
import {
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
 * Mark paid / Mark unpaid matrix for Apartment records.
 *
 *   rent / electric / water mark paid and unpaid
 *   part-pay electric
 *   advance leaves utilities unpaid
 *   from-deposit after move-out apply
 *   refusals: pending claim, vacant, already unpaid, double click
 */

test.use({ video: 'off' });
test.describe.configure({ mode: 'default' });

const PHONE_PREFIX = '0917987';
const API_MARK_PAID = '/api/reports/apartment-records/mark-paid';
const API_MARK_UNPAID = '/api/reports/apartment-records/mark-unpaid';
const API_UTILITIES = '/api/reports/apartment-records/utilities';
/** December 2026 half-month cycle (current demo period). */
const START = '2026-11-16';
const END = '2026-12-15';

let roomId = '';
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

async function markPaid(
  page: import('@playwright/test').Page,
  body: { kind: 'rent' | 'electric' | 'water'; amount?: number }
) {
  return page.request.post(API_MARK_PAID, {
    data: { roomId, startDate: START, endDate: END, ...body },
  });
}

async function markUnpaid(
  page: import('@playwright/test').Page,
  kind: 'rent' | 'electric' | 'water'
) {
  return page.request.post(API_MARK_UNPAID, {
    data: { roomId, kind, startDate: START, endDate: END },
  });
}

async function saveUtilities(
  page: import('@playwright/test').Page,
  electric: number,
  water: number
) {
  const res = await page.request.post(API_UTILITIES, {
    data: {
      startDate: START,
      endDate: END,
      billStatus: 'pending',
      updates: [{ roomId, electric, water }],
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

test.describe('Mark-paid matrix', () => {
  test.beforeAll(async () => {
    const unit = await pickVacantUnit();
    test.skip(!unit, 'No vacant Balibago unit to run the matrix on');
    roomId = unit!.id;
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

  test('1. Mark paid rent clears the invoice and raises collection', async ({ page }) => {
    const before = await totals(page);
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark Rent',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const res = await markPaid(page, { kind: 'rent' });
    const json = await res.json();
    expect(res.ok(), JSON.stringify(json)).toBe(true);
    expect(json.data.alreadyPaid).not.toBe(true);

    const snap = await snapshot(tenantId, roomId);
    expect(snap.invoices[snap.invoices.length - 1]).toMatchObject({
      invoice_status: 'paid',
      paid: RENT,
      due: 0,
    });
    const after = await totals(page);
    expect(after.Collection).toBeCloseTo((before.Collection || 0) + RENT, 2);
  });

  test('2. Mark paid electric and water independently', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark Utils',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    await saveUtilities(page, 413, 227);

    const electric = await markPaid(page, { kind: 'electric' });
    expect(electric.ok(), await electric.text()).toBe(true);
    const water = await markPaid(page, { kind: 'water' });
    expect(water.ok(), await water.text()).toBe(true);

    const pool = db();
    const bills = await pool.query(
      `SELECT LOWER(utility_type) AS kind, bill_status, amount::float AS amount
       FROM utility_bills
       WHERE room_id = $1::uuid AND billing_period_start <= $3::date AND billing_period_end >= $2::date
         AND parent_bill_id IS NULL
       ORDER BY utility_type`,
      [roomId, START, END]
    );
    await pool.end();
    const byKind = Object.fromEntries(bills.rows.map((row) => [row.kind, row]));
    expect(byKind.electricity || byKind.electric).toMatchObject({ bill_status: 'paid', amount: 413 });
    expect(byKind.water).toMatchObject({ bill_status: 'paid', amount: 227 });
  });

  test('3. part-pay electric leaves a balance', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark Part',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    await saveUtilities(page, 500, 0);
    const res = await markPaid(page, { kind: 'electric', amount: 200 });
    const json = await res.json();
    expect(res.ok(), JSON.stringify(json)).toBe(true);
    expect(json.data.balance).toBeCloseTo(300, 2);
  });

  test('4. Mark unpaid rent voids the page payment', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark Unpaid',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    expect((await markPaid(page, { kind: 'rent' })).ok()).toBe(true);
    const unpaid = await markUnpaid(page, 'rent');
    expect(unpaid.ok(), await unpaid.text()).toBe(true);

    const snap = await snapshot(tenantId, roomId);
    const rent = snap.invoices[snap.invoices.length - 1];
    expect(rent.due).toBeCloseTo(RENT, 2);
    expect(rent.invoice_status).not.toBe('paid');
  });

  test('5. Mark unpaid utility returns the bill to pending', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark UtilUnpaid',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    await saveUtilities(page, 300, 0);
    expect((await markPaid(page, { kind: 'electric' })).ok()).toBe(true);
    expect((await markUnpaid(page, 'electric')).ok()).toBe(true);

    const pool = db();
    const bill = await pool.query(
      `SELECT bill_status FROM utility_bills
       WHERE room_id = $1::uuid AND LOWER(COALESCE(utility_type,'')) IN ('electric','electricity')
         AND billing_period_start <= $3::date AND billing_period_end >= $2::date
         AND parent_bill_id IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [roomId, START, END]
    );
    await pool.end();
    expect(bill.rows[0]?.bill_status).toBe('pending');
  });

  test('6. rent paid from deposit is not a cash Mark unpaid target', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark FromDeposit',
      phone: phone(),
      deposit: 9600,
      advance: 0,
      utilityDeposit: 0,
    });
    expect(
      (await apiMoveOut(page, roomId, { settlement: { applyToUnpaid: true, refundAmount: 4800 } })).ok()
    ).toBe(true);
    const snap = await snapshot(tenantId, roomId);
    expect(snap.invoices[snap.invoices.length - 1]).toMatchObject({ paid: RENT, due: 0 });
    // Unit is vacant — Mark unpaid rent should fail (no active tenant / already settled).
    const unpaid = await markUnpaid(page, 'rent');
    expect(unpaid.ok()).toBe(false);
  });

  test('7. advance does not mark electric or water paid', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark AdvUtil',
      phone: phone(),
      deposit: 0,
      advance: RENT,
      utilityDeposit: 0,
    });
    await saveUtilities(page, 150, 80);
    const pool = db();
    const bills = await pool.query(
      `SELECT bill_status FROM utility_bills
       WHERE room_id = $1::uuid AND billing_period_start <= $3::date AND billing_period_end >= $2::date
         AND parent_bill_id IS NULL`,
      [roomId, START, END]
    );
    await pool.end();
    expect(bills.rows.every((row) => row.bill_status === 'pending')).toBe(true);
  });

  test('8. pending portal receipt blocks Mark paid rent', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark Pending',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const pool = db();
    await pool.query(
      `INSERT INTO payments (
         tenant_id, room_id, amount, payment_date, due_date, payment_method, payment_type, payment_status, notes
       ) VALUES ($1::uuid, $2::uuid, $3, $4::date, $4::date, 'gcash', 'rent', 'pending', 'ZZ mark-paid pending claim')`,
      [tenantId, roomId, RENT, TODAY]
    );
    await pool.end();

    const res = await markPaid(page, { kind: 'rent' });
    const json = await res.json();
    expect(res.status()).toBe(409);
    expect(json.code).toBe('pending_claim');
  });

  test('9. Mark paid when already paid reports already paid', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark Twice',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    expect((await markPaid(page, { kind: 'rent' })).ok()).toBe(true);
    const again = await markPaid(page, { kind: 'rent' });
    const json = await again.json();
    // Either alreadyPaid flag or a conflict — must not create a second full payment.
    if (again.ok()) {
      expect(json.data.alreadyPaid).toBe(true);
    } else {
      expect(again.status()).toBe(409);
    }
  });

  test('10. Mark paid on a vacant unit is refused', async ({ page }) => {
    const res = await markPaid(page, { kind: 'rent' });
    expect(res.ok()).toBe(false);
  });

  test('11. Mark unpaid when already unpaid is refused', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark AlreadyUnpaid',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const res = await markUnpaid(page, 'rent');
    expect(res.ok()).toBe(false);
  });

  test('12. double-click Mark paid records one payment', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ Mark Double',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const body = { roomId, kind: 'rent', startDate: START, endDate: END };
    const [a, b] = await Promise.all([
      page.request.post(API_MARK_PAID, { data: body }),
      page.request.post(API_MARK_PAID, { data: body }),
    ]);
    expect([a.ok(), b.ok()].filter(Boolean).length).toBeGreaterThanOrEqual(1);

    const pool = db();
    const payments = await pool.query(
      `SELECT COUNT(*)::int AS n FROM payments
       WHERE tenant_id = $1::uuid AND LOWER(COALESCE(payment_type,'')) = 'rent'
         AND LOWER(COALESCE(payment_status,'')) IN ('paid','completed','confirmed')
         AND payment_date BETWEEN $2::date AND $3::date`,
      [tenantId, START, END]
    );
    await pool.end();
    expect(payments.rows[0].n).toBe(1);
  });
});
