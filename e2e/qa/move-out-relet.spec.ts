import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import {
  PAGE,
  RENT,
  TODAY,
  apiMoveIn,
  apiMoveInOk,
  apiMoveOut,
  cleanUp,
  daysAgo,
  expectKinds,
  pickVacantUnit,
  preview,
  signIn,
  snapshot,
  totals,
  unitLeases,
} from './move-out-helpers';

/**
 * After a move-out the unit has to be genuinely free again: vacant everywhere, no owner, no
 * "Move out" button, and ready for the next tenant, whatever happened to the last one.
 *
 *   A  whole journey through the screens: move in, move out, vacant, set a new tenant
 *   B  the last tenant owed rent: the debt stays with them, the new tenant starts clean
 *   C  the last tenant's deposit was left held: the new tenant's deposit is separate
 *   D  a new tenant cannot start before the last one left; the last day itself is fine
 *   E  three tenants in a row, each leaving a different way
 *   F  the unit was reserved for someone: it shows reserved, and can still be let
 *   G  a "Tenant Unit N" stand-in leaves; the unit is vacant and takes a real name
 *   H  the new tenant is charged the unit rent, not the last tenant's agreed rent
 */

test.use({ video: 'off' });

const PHONE_PREFIX = '091799920';
let roomId = '';
let seq = 0;
const phone = () => `${PHONE_PREFIX}${String(++seq).padStart(2, '0')}`;

async function openUnit(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(PAGE);
  await expect(page.getByText('Period summary')).toBeVisible({ timeout: 90_000 });
  await expect(async () => {
          if (!(await page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' }).isVisible())) {
            await page.locator(`.apt-row-${roomId}`).click({ position: { x: 60, y: 14 } });
          }
          await expect(page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' })).toBeVisible({ timeout: 3000 });
        }).toPass({ timeout: 30_000 });
  const panel = page.getByRole('dialog').filter({ hasText: 'Changes to this unit in this cycle' });
  await expect(panel).toBeVisible();
  return panel;
}

async function uiMoveIn(
  page: Page,
  options: { name: string; phone: string; deposit?: number; advance?: number; moveInDate?: string; rent?: number }
) {
  const panel = await openUnit(page);
  await panel.getByRole('button', { name: /Set occupant/i }).first().click();
  const dialog = page.getByRole('dialog', { name: /Set occupant/ });
  await dialog.locator('#occupant-name').fill(options.name);
  await dialog.locator('#occupant-phone').fill(options.phone);
  if (options.moveInDate) await dialog.locator('#occupant-move-in').fill(options.moveInDate);
  if (options.rent != null) await dialog.locator('#occupant-rent').fill(String(options.rent));
  if (options.deposit != null) await dialog.getByLabel('Security deposit').fill(String(options.deposit));
  if (options.advance != null) await dialog.getByLabel('Advance rent').fill(String(options.advance));
  return dialog;
}

async function uiMoveOut(page: Page) {
  const panel = await openUnit(page);
  await panel.getByRole('button', { name: 'Move out' }).first().click();
  const dialog = page.getByRole('dialog', { name: /Move out/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('Move-out then re-let', () => {
  test.beforeAll(async () => {
    const unit = await pickVacantUnit();
    test.skip(!unit, 'No vacant Balibago unit to run on');
    roomId = unit!.id;
    await cleanUp(PHONE_PREFIX, roomId);
  });
  test.afterEach(async () => {
    await cleanUp(PHONE_PREFIX, roomId);
  });
  test.afterAll(async () => {
    await cleanUp(PHONE_PREFIX, roomId);
  });
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test('A. through the screens: move in, move out, vacant, set a new tenant', async ({ page }) => {
    test.setTimeout(240_000);
    const before = await totals(page);
    const phoneA = phone();
    const phoneB = phone();

    // Move the first tenant in (the form refuses an empty name).
    const moveInDialog = await uiMoveIn(page, { name: '', phone: phoneA, deposit: 9600 });
    await expect(moveInDialog.getByRole('button', { name: 'Move in' })).toBeDisabled();
    await moveInDialog.locator('#occupant-name').fill('ZZ Relet Alpha');
    await moveInDialog.getByRole('button', { name: 'Move in' }).click();
    await expect(page.getByText(/Moved in/).first()).toBeVisible({ timeout: 30_000 });

    let panel = await openUnit(page);
    await expect(panel).toContainText('ZZ Relet Alpha');
    await expect(panel.getByRole('button', { name: 'Move out' })).toBeVisible();
    await expect(panel.getByRole('button', { name: /Set occupant/i })).toHaveCount(0);
    expect((await totals(page))['Units occupied']).toBe(before['Units occupied'] + 1);

    // Move them out: deposit applied to the rent, the rest refunded.
    const out = await uiMoveOut(page);
    await out.getByRole('button', { name: 'Move out' }).click();
    await expect(page.getByText(/is vacant/).first()).toBeVisible({ timeout: 30_000 });

    // The unit is vacant in the data, the counts, and on screen.
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    const room = await pool.query(`SELECT room_status FROM rooms WHERE id = $1::uuid`, [roomId]);
    await pool.end();
    expect(room.rows[0].room_status).toBe('vacant');
    const after = await totals(page);
    expect(after['Units occupied']).toBe(before['Units occupied']);
    expect(after['Units vacant']).toBe(before['Units vacant']);

    panel = await openUnit(page);
    await page.screenshot({ path: 'recordings/qa/move-out-relet/A-vacant-panel.png' });
    await expect(panel).toContainText('Vacant');
    await expect(panel.getByRole('button', { name: /Set occupant/i }).first()).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Move out' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Name needed. Set the real occupant name' })).toHaveCount(0);
    await expect(page.locator(`.apt-row-${roomId}`)).toContainText(/Moved out|Vacant/);

    // Set the next tenant straight away. Nothing of the last one is carried over.
    await panel.getByRole('button', { name: /Set occupant/i }).first().click();
    const next = page.getByRole('dialog', { name: /Set occupant/ });
    await expect(next.locator('#occupant-name')).toHaveValue('');
    await expect(next.locator('#occupant-phone')).toHaveValue('');
    await expect(next.getByLabel('Security deposit')).toHaveValue('');
    await next.locator('#occupant-name').fill('ZZ Relet Bravo');
    await next.locator('#occupant-phone').fill(phoneB);
    await next.getByLabel('Security deposit').fill('4800');
    await next.getByRole('button', { name: 'Move in' }).click();
    await expect(page.getByText(/Moved in/).first()).toBeVisible({ timeout: 30_000 });

    panel = await openUnit(page);
    await page.screenshot({ path: 'recordings/qa/move-out-relet/A-new-tenant.png' });
    await expect(panel).toContainText('ZZ Relet Bravo');
    await expect(panel).toContainText('New tenant');
    await expect(panel.getByRole('button', { name: 'Move out' })).toBeVisible();
    await expect(panel).not.toContainText('ZZ Relet Alpha');
    expect((await totals(page))['Units occupied']).toBe(before['Units occupied'] + 1);

    const leases = await unitLeases(roomId);
    expect(leases.map((l) => [l.phone, l.status])).toEqual([
      [phoneB, 'active'],
      [phoneA, 'terminated'],
    ]);
  });

  test('B. last tenant owed rent: the debt stays with them, the new tenant starts clean', async ({ page }) => {
    const a = await apiMoveInOk(page, roomId, { name: 'ZZ Relet Owes', phone: phone() });
    expect((await apiMoveOut(page, roomId)).ok()).toBe(true);

    const b = await apiMoveInOk(page, roomId, { name: 'ZZ Relet Clean', phone: phone(), deposit: 4800 });
    const p = await preview(page, roomId);
    expect(p.unpaidTotal).toBe(RENT); // only the new tenant's own rent, not 9,600
    expect(p.unpaidInvoices).toHaveLength(1);

    const oldSnap = await snapshot(a, roomId);
    expect(oldSnap.invoices[oldSnap.invoices.length - 1]).toMatchObject({ paid: 0, due: RENT });
    const newSnap = await snapshot(b, roomId);
    expect(newSnap.invoices).toHaveLength(1);
    expect(newSnap.roomStatus).toBe('occupied');

    // Settling the new tenant never touches the old tenant's invoice.
    expect((await apiMoveOut(page, roomId, { settlement: { applyToUnpaid: true } })).ok()).toBe(true);
    const oldAfter = await snapshot(a, roomId);
    expect(oldAfter.invoices[oldAfter.invoices.length - 1]).toMatchObject({ paid: 0, due: RENT });
    expect((await snapshot(b, roomId)).invoices[0]).toMatchObject({ invoice_status: 'paid', due: 0 });
  });

  test('C. last tenant’s deposit left held: the new tenant’s deposit is separate', async ({ page }) => {
    const a = await apiMoveInOk(page, roomId, { name: 'ZZ Relet Held', phone: phone(), deposit: 9600 });
    expect((await apiMoveOut(page, roomId)).ok()).toBe(true);
    expect((await snapshot(a, roomId)).balance).toBe(9600);

    const b = await apiMoveInOk(page, roomId, { name: 'ZZ Relet Fresh', phone: phone(), deposit: 3000 });
    const p = await preview(page, roomId);
    expect(p.depositBalance).toBe(3000); // not 12,600

    expect((await apiMoveOut(page, roomId, { settlement: { applyToUnpaid: true } })).ok()).toBe(true);
    expect((await snapshot(b, roomId)).balance).toBe(0);
    expect((await snapshot(a, roomId)).balance).toBe(9600); // still the old tenant's to settle
  });

  test('D. a new tenant cannot start before the last one left; the last day itself is fine', async ({ page }) => {
    const a = await apiMoveInOk(page, roomId, { name: 'ZZ Relet Early', phone: phone(), moveInDate: daysAgo(3) });
    expect((await apiMoveOut(page, roomId, { endDate: daysAgo(1) })).ok()).toBe(true);
    expect((await snapshot(a, roomId)).lease.end_date).toBe(daysAgo(1));

    // Through the form: starting two days ago is refused, with the reason shown.
    const dialog = await uiMoveIn(page, { name: 'ZZ Relet Late', phone: phone(), moveInDate: daysAgo(2) });
    // A refresh of the page behind must not wipe what was typed (it used to, on a moved-out unit).
    await page.waitForTimeout(4000);
    await expect(dialog.locator('#occupant-name')).toHaveValue('ZZ Relet Late');
    await dialog.getByRole('button', { name: 'Move in' }).click();
    await expect(dialog.getByRole('alert')).toContainText(/before|last|left|moved out/i, { timeout: 30_000 });
    await page.screenshot({ path: 'recordings/qa/move-out-relet/D-refused.png' });
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    const room = await pool.query(`SELECT room_status FROM rooms WHERE id = $1::uuid`, [roomId]);
    await pool.end();
    expect(room.rows[0].room_status).toBe('vacant');
    expect(await unitLeases(roomId)).toHaveLength(1);

    // The day the last tenant left is allowed.
    const ok = await apiMoveIn(page, roomId, { name: 'ZZ Relet OnTime', phone: phone(), moveInDate: daysAgo(1) });
    expect(ok.ok(), await ok.text()).toBe(true);
    expect((await unitLeases(roomId)).map((l) => l.status)).toEqual(['active', 'terminated']);
  });

  test('E. three tenants in a row, each leaving a different way', async ({ page }) => {
    const phones = [phone(), phone(), phone()];
    const ids: string[] = [];

    ids.push(await apiMoveInOk(page, roomId, { name: 'ZZ Relet One', phone: phones[0], deposit: 9600 }));
    expect((await snapshot(ids[0], roomId)).roomStatus).toBe('occupied');
    expect((await apiMoveOut(page, roomId, { settlement: { applyToUnpaid: true, refundAmount: 4800 } })).ok()).toBe(true);
    expect((await snapshot(ids[0], roomId)).roomStatus).toBe('vacant');

    ids.push(await apiMoveInOk(page, roomId, { name: 'ZZ Relet Two', phone: phones[1], deposit: 2000, advance: RENT }));
    expect((await snapshot(ids[1], roomId)).roomStatus).toBe('occupied');
    expect(
      (await apiMoveOut(page, roomId, { settlement: { forfeitAmount: 500, refundAmount: 1500 } })).ok()
    ).toBe(true);
    expect((await snapshot(ids[1], roomId)).roomStatus).toBe('vacant');

    ids.push(await apiMoveInOk(page, roomId, { name: 'ZZ Relet Three', phone: phones[2] }));
    expect((await snapshot(ids[2], roomId)).roomStatus).toBe('occupied');

    const leases = await unitLeases(roomId);
    expect(leases.map((l) => [l.phone, l.status])).toEqual([
      [phones[2], 'active'],
      [phones[1], 'terminated'],
      [phones[0], 'terminated'],
    ]);

    // Each tenant's money is exactly what happened to them, and nobody else's.
    expectKinds((await snapshot(ids[0], roomId)).ledger, [`applied:${RENT}`, 'refund:4800']);
    expectKinds((await snapshot(ids[1], roomId)).ledger, ['refund:1500', 'adjustment:-500']);
    expect((await snapshot(ids[1], roomId)).balance).toBe(0);
    expect((await snapshot(ids[2], roomId)).ledger).toHaveLength(0);
    expect((await preview(page, roomId)).unpaidTotal).toBe(RENT);
  });

  test('F. a unit held for someone shows reserved after move-out, and can still be let', async ({ page }) => {
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    try {
      const a = await apiMoveInOk(page, roomId, { name: 'ZZ Relet Leaving', phone: phone() });
      const holder = await pool.query(
        `INSERT INTO tenants (first_name, last_name, phone) VALUES ('ZZ Relet', 'Holder', $1) RETURNING id`,
        [phone()]
      );
      await pool.query(
        `INSERT INTO reservations (tenant_id, room_id, reservation_date, expiry_date, monthly_rate, reservation_status, notes)
         VALUES ($1::uuid, $2::uuid, CURRENT_DATE, CURRENT_DATE + 30, $3, 'active', 'ZZ matrix reservation')`,
        [holder.rows[0].id, roomId, RENT]
      );

      const res = await apiMoveOut(page, roomId);
      expect(res.ok()).toBe(true);
      expect((await res.json()).data.roomStatus).toBe('reserved');
      expect((await snapshot(a, roomId)).roomStatus).toBe('reserved');

      // The reservation does not lock the office out: the holder, or someone else, can be set in.
      const b = await apiMoveIn(page, roomId, { name: 'ZZ Relet Holder', phone: phone() });
      expect(b.ok(), await b.text()).toBe(true);
      const room = await pool.query(`SELECT room_status FROM rooms WHERE id = $1::uuid`, [roomId]);
      expect(room.rows[0].room_status).toBe('occupied');
    } finally {
      await pool.end();
    }
  });

  test('G. a stand-in "Tenant Unit N" leaves: vacant, then a real name goes in', async ({ page }) => {
    test.setTimeout(240_000);
    const unit = await pickVacantUnit();
    const label = unit?.name ?? 'Unit 30';
    const standIn = `Tenant ${label}`;
    const phoneA = phone();
    await apiMoveInOk(page, roomId, { name: standIn, phone: phoneA });

    let panel = await openUnit(page);
    await expect(panel.getByRole('button', { name: 'Name needed. Set the real occupant name' })).toBeVisible();
    await panel.getByRole('button', { name: 'Move out' }).first().click();
    const dialog = page.getByRole('dialog', { name: /Move out/ });
    await expect(dialog).toContainText('There is no deposit to apply');
    await dialog.getByRole('button', { name: 'Move out' }).click();
    await expect(page.getByText(/is vacant/).first()).toBeVisible({ timeout: 30_000 });

    panel = await openUnit(page);
    await expect(panel).toContainText('Vacant');
    await expect(panel.getByRole('button', { name: 'Name needed. Set the real occupant name' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Move out' })).toHaveCount(0);
    await panel.getByRole('button', { name: /Set occupant/i }).first().click();
    const next = page.getByRole('dialog', { name: /Set occupant/ });
    await expect(next.locator('#occupant-name')).toHaveValue('');
    await next.locator('#occupant-name').fill('ZZ Relet Real');
    await next.locator('#occupant-phone').fill(phone());
    await next.getByRole('button', { name: 'Move in' }).click();
    await expect(page.getByText(/Moved in/).first()).toBeVisible({ timeout: 30_000 });
    panel = await openUnit(page);
    await expect(panel).toContainText('ZZ Relet Real');
    await expect(panel.getByRole('button', { name: 'Name needed. Set the real occupant name' })).toHaveCount(0);
  });

  test('H. the new tenant pays the unit rent, not the last tenant’s agreed rent', async ({ page }) => {
    const a = await apiMoveInOk(page, roomId, { name: 'ZZ Relet Cheap', phone: phone(), monthlyRate: 3000 });
    expect((await snapshot(a, roomId)).lease.rent).toBe(3000);
    expect((await apiMoveOut(page, roomId)).ok()).toBe(true);

    // The form offers the unit rent, not 3,000.
    const dialog = await uiMoveIn(page, { name: 'ZZ Relet Standard', phone: phone() });
    await expect(dialog.getByText(/Leave empty to use the unit rent/)).toBeVisible();
    await expect(dialog.getByText(/₱3,000/)).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Move in' }).click();
    await expect(page.getByText(/Moved in/).first()).toBeVisible({ timeout: 30_000 });

    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    const lease = await pool.query(
      `SELECT a.monthly_rate::float AS rent, t.id AS tenant_id
       FROM tenant_room_assignments a JOIN tenants t ON t.id = a.tenant_id
       WHERE a.room_id = $1::uuid AND a.assignment_status = 'active'`,
      [roomId]
    );
    await pool.end();
    expect(lease.rows[0].rent).toBeGreaterThan(0);
    expect(lease.rows[0].rent).not.toBe(3000);
    const snap = await snapshot(String(lease.rows[0].tenant_id), roomId);
    expect(snap.invoices[0].total).toBe(lease.rows[0].rent);
    expect(TODAY).toBeTruthy();
  });
});
