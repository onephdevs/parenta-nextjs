/**
 * Read-only pass over real leases. Skipped unless OCCUPANT_STAY_LIVE=1.
 * It does not insert, update, or delete.
 *
 *   OCCUPANT_STAY_LIVE=1 npx vitest run test/unit/lib/services/apartment-occupant-stay-live.test.ts
 */
import { config } from 'dotenv';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

config({ path: path.resolve(process.cwd(), '.env.local') });
config({ path: path.resolve(process.cwd(), '.env') });

const live = process.env.OCCUPANT_STAY_LIVE === '1' && Boolean(process.env.DATABASE_URL);

type Stay = import('@/lib/services/apartment-occupant-stay').OccupantStay;

function amount(stay: Stay, label: string): number {
  const line = stay.statement.find((row) => row.label === label);
  return line?.amount ?? 0;
}

function inWindow(day: string | null, stay: Stay): boolean {
  if (!day) return false;
  return day >= stay.window.start && day <= stay.window.end;
}

function assertStay(stay: Stay) {
  expect(stay.window.start <= stay.window.end).toBe(true);
  expect(['current', 'renewed', 'terminated']).toContain(stay.badge);
  expect(stay.changes.length).toBeLessThanOrEqual(200);
  if (stay.changesTruncated) expect(stay.changes.length).toBe(200);

  for (const payment of stay.payments) {
    expect(inWindow(payment.paymentDate, stay)).toBe(true);
    const sameLease = payment.assignmentId === stay.assignmentId;
    const unlinked =
      !payment.assignmentId && payment.tenantId === stay.tenantId && payment.roomId === stay.roomId;
    expect(sameLease || unlinked).toBe(true);
  }
  for (const expense of stay.expenses) {
    expect(expense.roomId).toBe(stay.roomId);
    expect(inWindow(expense.expenseDate, stay)).toBe(true);
    expect(expense.category === 'cash_allowance' || expense.category === 'owner_draw').toBe(false);
  }
  for (const document of stay.documents) {
    expect(document.href).toContain(document.id);
    expect(inWindow(document.date, stay)).toBe(true);
  }
  for (const person of stay.people) {
    if (person.moveIn && person.moveOut) {
      expect(person.moveIn <= stay.window.end && person.moveOut >= stay.window.start).toBe(true);
    }
  }

  const keys = stay.cycles.map((cycle) => cycle.monthKey);
  expect([...keys].sort()).toEqual(keys);
  expect(new Set(keys).size).toBe(keys.length);

  const labels = ['Collection', 'Less expenses', 'Net', 'Billed', 'Deposit collected', 'Deposit balance'];
  for (const label of labels) {
    expect(stay.statement.filter((row) => row.label === label)).toHaveLength(1);
  }
  expect(amount(stay, 'Net')).toBeCloseTo(amount(stay, 'Collection') - amount(stay, 'Less expenses'), 2);
  const rent = amount(stay, 'Rent charged');
  const electric = amount(stay, 'Electric charged');
  const water = amount(stay, 'Water charged');
  const late = amount(stay, 'Late fee');
  expect(amount(stay, 'Billed')).toBeCloseTo(rent + electric + water + late, 2);
  const deducted = stay.statement.filter((row) => row.label === 'Deposit deducted');
  expect(deducted.length).toBeLessThanOrEqual(1);
  if (deducted[0]) expect(deducted[0].kind).toBe('note');
  expect(stay.statement.filter((row) => row.kind === 'total').map((row) => row.label)).toEqual([
    'Net',
    'Deposit balance',
  ]);
}

describe.skipIf(!live)('live occupant stays', () => {
  it(
    'holds together for current, former, renewed, vacant-history, and odd leases',
    async () => {
      const { default: pool } = await import('@/lib/db');
      const { getOccupantStay, listUnitOccupants } = await import(
        '@/lib/services/apartment-occupant-stay'
      );
      const { generateOccupantStayExcel, generateOccupantStayPdf } = await import(
        '@/lib/apartment-occupant-stay-export'
      );

      const apt = `
        SELECT r.id
        FROM rooms r
        JOIN buildings b ON b.id = r.building_id
        WHERE b.name ILIKE '%balibago%' OR b.name ILIKE '%villasol%'
      `;
      const queries: Array<{ kind: string; sql: string }> = [
        {
          kind: 'current',
          sql: `SELECT tra.id::text AS id FROM tenant_room_assignments tra
            WHERE tra.room_id IN (${apt}) AND tra.assignment_status = 'active' AND tra.tenant_id IS NOT NULL
            ORDER BY tra.start_date DESC NULLS LAST LIMIT 2`,
        },
        {
          kind: 'moved-out',
          sql: `SELECT tra.id::text AS id FROM tenant_room_assignments tra
            WHERE tra.room_id IN (${apt}) AND tra.assignment_status = 'terminated' AND tra.end_date IS NOT NULL
            ORDER BY tra.end_date DESC NULLS LAST LIMIT 2`,
        },
        {
          kind: 'renewed-later',
          sql: `SELECT later.id::text AS id
            FROM tenant_room_assignments later
            JOIN tenant_room_assignments earlier
              ON earlier.room_id = later.room_id AND earlier.id <> later.id
             AND earlier.tenant_id = later.tenant_id AND earlier.start_date < later.start_date
            WHERE later.room_id IN (${apt})
            LIMIT 1`,
        },
        {
          kind: 'renewed-earlier',
          sql: `SELECT earlier.id::text AS id
            FROM tenant_room_assignments later
            JOIN tenant_room_assignments earlier
              ON earlier.room_id = later.room_id AND earlier.id <> later.id
             AND earlier.tenant_id = later.tenant_id AND earlier.start_date < later.start_date
            WHERE earlier.room_id IN (${apt})
            LIMIT 1`,
        },
        {
          kind: 'no-person',
          sql: `SELECT tra.id::text AS id FROM tenant_room_assignments tra
            WHERE tra.room_id IN (${apt}) AND tra.tenant_id IS NULL LIMIT 1`,
        },
        {
          kind: 'store-or-admin',
          sql: `SELECT tra.id::text AS id FROM tenant_room_assignments tra
            JOIN rooms r ON r.id = tra.room_id
            WHERE tra.room_id IN (${apt}) AND r.room_number ~* '^(store|admin)' LIMIT 1`,
        },
        {
          kind: 'same-day',
          sql: `SELECT tra.id::text AS id FROM tenant_room_assignments tra
            WHERE tra.room_id IN (${apt}) AND tra.end_date IS NOT NULL AND tra.end_date = tra.start_date LIMIT 1`,
        },
        {
          kind: 'with-documents',
          sql: `SELECT tra.id::text AS id FROM tenant_room_assignments tra
            WHERE tra.room_id IN (${apt}) AND EXISTS (
              SELECT 1 FROM documents d
              WHERE d.tenant_id = tra.tenant_id AND (d.room_id = tra.room_id OR d.room_id IS NULL)
            ) LIMIT 1`,
        },
        {
          kind: 'with-maintenance',
          sql: `SELECT tra.id::text AS id FROM tenant_room_assignments tra
            WHERE tra.room_id IN (${apt}) AND EXISTS (
              SELECT 1 FROM maintenance_requests m
              WHERE m.tenant_id = tra.tenant_id AND m.room_id = tra.room_id
            ) LIMIT 1`,
        },
        {
          kind: 'move-out',
          sql: `SELECT mp.room_assignment_id::text AS id FROM moveout_processing mp
            JOIN tenant_room_assignments tra ON tra.id = mp.room_assignment_id
            WHERE tra.room_id IN (${apt}) LIMIT 1`,
        },
        {
          kind: 'busy-room',
          sql: `SELECT tra.id::text AS id FROM tenant_room_assignments tra
            WHERE tra.room_id = (
              SELECT room_id FROM tenant_room_assignments
              WHERE room_id IN (${apt})
              GROUP BY room_id ORDER BY COUNT(*) DESC LIMIT 1
            )
            ORDER BY tra.start_date DESC NULLS LAST LIMIT 3`,
        },
      ];
      const picked: Array<{ id: string; kind: string }> = [];
      for (const query of queries) {
        try {
          const result = await pool.query<{ id: string }>(query.sql);
          for (const row of result.rows) {
            if (row.id) picked.push({ id: row.id, kind: query.kind });
          }
        } catch (error) {
          picked.push({ id: '', kind: `${query.kind} query failed: ${(error as Error).message}` });
        }
      }

      const queryFailures = picked.filter((row) => !row.id).map((row) => row.kind);
      expect(queryFailures, queryFailures.join('\n')).toEqual([]);
      expect(picked.length).toBeGreaterThan(0);
      const seen = new Set<string>();
      const failures: string[] = [];
      let richest: Stay | null = null;

      for (const row of picked) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        let stay: Stay | null = null;
        try {
          stay = await getOccupantStay(row.id);
        } catch (error) {
          failures.push(`${row.kind} ${row.id}: ${(error as Error).message}`);
          continue;
        }
        if (!stay) {
          failures.push(`${row.kind} ${row.id}: missing`);
          continue;
        }
        try {
          assertStay(stay);
          const occupants = await listUnitOccupants(stay.roomId);
          expect(occupants.some((person) => person.assignmentId === stay!.assignmentId)).toBe(true);
          const starts = occupants.map((person) => person.startDate || '');
          expect([...starts].sort().reverse()).toEqual(starts);
          if (row.kind === 'current') expect(stay.badge).toBe('current');
          if (row.kind === 'renewed-later') {
            expect(['current', 'renewed']).toContain(stay.badge);
          }
          if (row.kind === 'move-out') expect(stay.moveOut).not.toBeNull();
          const weight =
            stay.payments.length +
            stay.invoices.length +
            stay.utilities.length +
            stay.documents.length +
            stay.expenses.length;
          if (!richest || weight > richest.payments.length + richest.invoices.length) {
            richest = stay;
          }
        } catch (error) {
          failures.push(`${row.kind} ${stay.unit} ${stay.name}: ${(error as Error).message}`);
        }
      }

      expect(failures, failures.join('\n')).toEqual([]);
      expect(richest).not.toBeNull();
      const pdf = await generateOccupantStayPdf(richest!);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      const excel = await generateOccupantStayExcel(richest!);
      expect(excel.length).toBeGreaterThan(1000);
    },
    120_000
  );
});
