import { expect, test } from '@playwright/test';
import {
  API_OCCUPANT,
  RENT,
  TODAY,
  cleanUp,
  db,
  daysAgo,
  pickVacantUnit,
  signIn,
  snapshot,
  totals,
  apiMoveIn,
  apiMoveInOk,
  apiMoveOut,
} from './move-out-helpers';

/**
 * Move-in / occupant matrix for Apartment records.
 * One vacant Balibago unit; purge after each case.
 *
 *   name          blank stand-in / real name + draft lease
 *   money         deposit / advance / utility / all / none
 *   agreed rent   above unit rent
 *   edit          rename stand-in; money ignored when already occupied
 *   refusals      bad amounts, overlap, bad roomId, double submit
 */

test.use({ video: 'off' });
test.describe.configure({ mode: 'default' });

const PHONE_PREFIX = '0917988';

let roomId = '';
let unitName = '';
let seq = 0;

function phone(): string {
  seq += 1;
  return `${PHONE_PREFIX}${String(seq).padStart(2, '0')}`;
}

async function purge() {
  await cleanUp(PHONE_PREFIX, roomId || null);
}

test.describe('Move-in matrix', () => {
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

  test('1. blank name uses stand-in Tenant Unit N and skips the draft lease', async ({ page }) => {
    const res = await apiMoveIn(page, roomId, {
      name: '   ',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const json = await res.json();
    expect(res.ok(), JSON.stringify(json)).toBe(true);
    expect(json.data.placeholder).toBe(true);
    expect(json.data.leaseDocumentId).toBeNull();
    expect(json.data.created).toBe(true);

    const pool = db();
    const tenant = await pool.query(
      `SELECT first_name, last_name FROM tenants WHERE id = $1::uuid`,
      [json.data.tenantId]
    );
    const room = await pool.query(`SELECT room_status FROM rooms WHERE id = $1::uuid`, [roomId]);
    await pool.end();
    expect(tenant.rows[0].first_name).toBe('Tenant');
    expect(String(tenant.rows[0].last_name)).toBe(unitName);
    expect(room.rows[0].room_status).toBe('occupied');
  });

  test('2. real name prepares a draft lease', async ({ page }) => {
    const res = await apiMoveIn(page, roomId, {
      name: 'ZZ MoveIn Real',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const json = await res.json();
    expect(res.ok(), JSON.stringify(json)).toBe(true);
    expect(json.data.placeholder).toBe(false);
    expect(json.data.leaseDocumentId).toBeTruthy();
  });

  test('3. deposit only is collected and held', async ({ page }) => {
    const before = await totals(page);
    const p = phone();
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ MoveIn Deposit',
      phone: p,
      deposit: 9600,
      advance: 0,
      utilityDeposit: 0,
    });
    const snap = await snapshot(tenantId, roomId);
    expect(snap.ledger.some((row) => row.type === 'deposit' && row.amount === 9600)).toBe(true);
    expect(snap.balance).toBe(9600);
    const after = await totals(page);
    expect(after['Deposits collected']).toBeCloseTo((before['Deposits collected'] || 0) + 9600, 2);
  });

  test('4. advance only pays the opened rent invoice', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ MoveIn Advance',
      phone: phone(),
      deposit: 0,
      advance: RENT,
      utilityDeposit: 0,
    });
    const snap = await snapshot(tenantId, roomId);
    const rent = snap.invoices[snap.invoices.length - 1];
    expect(rent).toMatchObject({ paid: RENT, due: 0 });
    expect(['paid', 'completed', 'confirmed']).toContain(
      String(rent.invoice_status).toLowerCase() === 'paid' ? 'paid' : rent.invoice_status
    );
    expect(rent.invoice_status).toBe('paid');
  });

  test('5. utility deposit only is on the ledger', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ MoveIn Utility',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 1000,
    });
    const snap = await snapshot(tenantId, roomId);
    expect(snap.ledger.some((row) => row.type === 'deposit' && row.amount === 1000)).toBe(true);
    expect(snap.balance).toBe(1000);
  });

  test('6. deposit + advance + utility all record', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ MoveIn All',
      phone: phone(),
      deposit: 9600,
      advance: RENT,
      utilityDeposit: 1000,
    });
    const snap = await snapshot(tenantId, roomId);
    const deposits = snap.ledger.filter((row) => row.type === 'deposit').map((row) => row.amount).sort((a, b) => a - b);
    expect(deposits).toEqual([1000, 9600]);
    expect(snap.balance).toBe(10600);
    expect(snap.invoices[snap.invoices.length - 1]).toMatchObject({ paid: RENT, due: 0 });
  });

  test('7. all zero still creates the lease', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ MoveIn Zero',
      phone: phone(),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const snap = await snapshot(tenantId, roomId);
    expect(snap.ledger).toHaveLength(0);
    expect(snap.lease.assignment_status).toBe('active');
    expect(snap.roomStatus).toBe('occupied');
  });

  test('8. agreed rent above the unit rate is kept on the lease', async ({ page }) => {
    const tenantId = await apiMoveInOk(page, roomId, {
      name: 'ZZ MoveIn Agreed',
      phone: phone(),
      monthlyRate: 5500,
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const snap = await snapshot(tenantId, roomId);
    expect(snap.lease.rent).toBe(5500);
    expect(snap.invoices[snap.invoices.length - 1].total).toBe(5500);
  });

  test('9. renaming a stand-in to a real name makes the draft lease', async ({ page }) => {
    const p = phone();
    const first = await apiMoveIn(page, roomId, {
      name: '',
      phone: p,
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const firstJson = await first.json();
    expect(first.ok()).toBe(true);
    expect(firstJson.data.placeholder).toBe(true);

    const second = await page.request.post(API_OCCUPANT, {
      data: { roomId, name: 'ZZ MoveIn Renamed', phone: p },
    });
    const secondJson = await second.json();
    expect(second.ok(), JSON.stringify(secondJson)).toBe(true);
    expect(secondJson.data.updated).toBe(true);
    expect(secondJson.data.leaseDocumentId).toBeTruthy();

    const pool = db();
    const tenant = await pool.query(`SELECT first_name, last_name FROM tenants WHERE id = $1::uuid`, [
      firstJson.data.tenantId,
    ]);
    await pool.end();
    expect(tenant.rows[0].first_name).toBe('ZZ MoveIn');
    expect(tenant.rows[0].last_name).toBe('Renamed');
  });

  test('10. move-in money is ignored when the unit already has a tenant', async ({ page }) => {
    const p = phone();
    await apiMoveInOk(page, roomId, {
      name: 'ZZ MoveIn First',
      phone: p,
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const again = await page.request.post(API_OCCUPANT, {
      data: {
        roomId,
        name: 'ZZ MoveIn First',
        phone: p,
        deposit: 9600,
        advance: RENT,
        utilityDeposit: 1000,
      },
    });
    const json = await again.json();
    expect(again.ok(), JSON.stringify(json)).toBe(true);
    expect(json.data.updated).toBe(true);
    expect(json.data.moveInPayments).toMatchObject({ deposit: 0, advance: 0, utilityDeposit: 0 });
  });

  test('11. negative and non-numeric move-in amounts are refused', async ({ page }) => {
    const bad = [
      { deposit: -1 },
      { advance: 'lots' },
      { utilityDeposit: 10_000_001 },
    ];
    for (const amounts of bad) {
      const res = await page.request.post(API_OCCUPANT, {
        data: {
          roomId,
          name: 'ZZ MoveIn Bad',
          phone: phone(),
          moveInDate: TODAY,
          monthlyRate: RENT,
          ...amounts,
        },
      });
      expect(res.ok()).toBe(false);
      const json = await res.json();
      expect(json.code || json.error).toBeTruthy();
    }
    const pool = db();
    const active = await pool.query(
      `SELECT COUNT(*)::int AS n FROM tenant_room_assignments WHERE room_id = $1::uuid AND assignment_status = 'active'`,
      [roomId]
    );
    await pool.end();
    expect(active.rows[0].n).toBe(0);
  });

  test('12. move-in before the previous tenant left is refused', async ({ page }) => {
    await apiMoveInOk(page, roomId, {
      name: 'ZZ MoveIn Prev',
      phone: phone(),
      moveInDate: daysAgo(5),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    expect((await apiMoveOut(page, roomId, { endDate: daysAgo(1) })).ok()).toBe(true);

    const res = await apiMoveIn(page, roomId, {
      name: 'ZZ MoveIn Early',
      phone: phone(),
      moveInDate: daysAgo(3),
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    });
    const json = await res.json();
    expect(res.ok()).toBe(false);
    expect(String(json.code || '')).toBe('overlaps_previous_tenant');
  });

  test('13. invalid roomId is refused', async ({ page }) => {
    const res = await page.request.post(API_OCCUPANT, {
      data: {
        roomId: 'not-a-uuid',
        name: 'ZZ MoveIn BadRoom',
        phone: phone(),
        monthlyRate: RENT,
      },
    });
    expect(res.status()).toBe(400);
  });

  test('14. double-submit move-in creates one lease only', async ({ page }) => {
    const p = phone();
    const body = {
      roomId,
      name: 'ZZ MoveIn Double',
      phone: p,
      moveInDate: TODAY,
      monthlyRate: RENT,
      deposit: 0,
      advance: 0,
      utilityDeposit: 0,
    };
    const [a, b] = await Promise.all([
      page.request.post(API_OCCUPANT, { data: body }),
      page.request.post(API_OCCUPANT, { data: body }),
    ]);
    const oks = [a.ok(), b.ok()].filter(Boolean).length;
    expect(oks).toBeGreaterThanOrEqual(1);

    const pool = db();
    const leases = await pool.query(
      `SELECT COUNT(*)::int AS n FROM tenant_room_assignments a
       JOIN tenants t ON t.id = a.tenant_id
       WHERE a.room_id = $1::uuid AND t.phone = $2 AND a.assignment_status = 'active'`,
      [roomId, p]
    );
    await pool.end();
    expect(leases.rows[0].n).toBe(1);
  });
});
