/**
 * Clean the app's working data before a fresh import.
 *
 * Keeps: the two real properties (Balibago, Villasol) and their units, staff and admin logins,
 * settings, templates, board layouts, address lists, the opening balances, building photos and
 * feedback. Removes: tenants and their logins, leases, invoices, payments, utilities, expenses,
 * deposits, documents, maintenance, tasks, notifications, activity, test properties and the
 * hidden MO- units.
 *
 * The database is shared with production, so:
 *   - the default is a DRY RUN: everything runs in a transaction that is rolled back, so you see
 *     the real row counts and any constraint that would stop it;
 *   - --commit applies it. Take a backup first (pg_dump) - this cannot be undone.
 *
 *   npx tsx --env-file=.env.local scripts/wipe-app-data.ts            # dry run
 *   npx tsx --env-file=.env.local scripts/wipe-app-data.ts --commit
 */

import { Pool, type PoolClient } from 'pg';

const commit = process.argv.includes('--commit');

const url = (process.env.DIRECT_URL || process.env.DATABASE_URL || '').replace(/[?&]pgbouncer=true/g, '');
if (!url) {
  console.error('DIRECT_URL or DATABASE_URL is required');
  process.exit(1);
}
const pool = new Pool({ connectionString: url, ssl: url.includes('supabase') ? { rejectUnauthorized: false } : undefined });

const KEEP_BUILDING_PATTERNS = ['%apartment-1%', '%aprtment-2%', '%apartment-2%'];

/** Tenant-side and test data. Truncated together so their own links do not block each other. */
const WIPE_TABLES = [
  'activity_log',
  'admin_home_stickies',
  'apartment_period_notes',
  'asset_assignments',
  'asset_billing',
  'assets',
  'audit_logs',
  'background_jobs',
  'collection_lifetime_period_commits',
  'collection_lifetime_totals',
  'communications',
  'cost_allocation_history',
  'dashboard_metrics',
  'deposit_ledger',
  'documents',
  'expenses',
  'history_import_batches',
  'invoice_line_items',
  'invoices',
  'late_fee_applications',
  'lease_agreement_snapshots',
  'lease_expiration_alerts',
  'lease_renewal_requests',
  'lease_signature_events',
  'maintenance_request_attachments',
  'maintenance_request_updates',
  'maintenance_update_reactions',
  'maintenance_requests',
  'moveout_inspection_items',
  'moveout_processing',
  'notification_history',
  'notification_queue',
  'notifications',
  'occupants',
  'payment_allocations',
  'payment_updates',
  'payments',
  'pipeline_card_events',
  'pipeline_cards',
  'reservations',
  'scheduled_reminders',
  'tenant_credits',
  'tenant_room_assignments',
  'tenant_utility_bills',
  'tenants',
  'utility_bill_unit_splits',
  'utility_bills',
  'utility_meter_readings',
];

async function count(client: PoolClient, sql: string, params: unknown[] = []): Promise<number> {
  const res = await client.query<{ n: string }>(sql, params);
  return Number(res.rows[0]?.n ?? 0);
}

async function snapshot(client: PoolClient): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of [...WIPE_TABLES, 'buildings', 'rooms', 'users', 'contacts', 'images', 'entity_notes']) {
    const exists = await count(client, `SELECT COUNT(*)::text AS n FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`, [table]);
    out[table] = exists ? await count(client, `SELECT COUNT(*)::text AS n FROM "${table}"`) : -1;
  }
  out['tenant logins'] = await count(client, `SELECT COUNT(*)::text AS n FROM users WHERE role = 'tenant'`);
  out['MO- units'] = await count(client, `SELECT COUNT(*)::text AS n FROM rooms WHERE room_number LIKE 'MO-%'`);
  return out;
}

async function main() {
  const client = await pool.connect();
  try {
    const before = await snapshot(client);
    await client.query('BEGIN');

    const keep = await client.query<{ id: string; name: string }>(
      `SELECT id::text, name FROM buildings
       WHERE COALESCE(is_active, true) AND lower(trim(name)) LIKE ANY($1::text[])`,
      [KEEP_BUILDING_PATTERNS]
    );
    if (keep.rows.length !== 2) {
      throw new Error(`Expected 2 properties to keep (Balibago, Villasol), found ${keep.rows.length}: ${keep.rows.map((r) => r.name).join(', ')}`);
    }
    const keepIds = keep.rows.map((row) => row.id);
    console.log(`Keeping: ${keep.rows.map((row) => row.name.trim()).join(' | ')}`);

    const existing = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name = ANY($1::text[])`,
      [WIPE_TABLES]
    );
    const present = existing.rows.map((row) => row.table_name);
    const absent = WIPE_TABLES.filter((name) => !present.includes(name));
    if (absent.length) console.log(`(not in this database, skipped: ${absent.join(', ')})`);
    // Tenant contacts go (vendors stay); contacts point at tenants, so this comes first.
    await client.query(
      `DELETE FROM contacts c
       WHERE EXISTS (SELECT 1 FROM contact_roles r WHERE r.contact_id = c.id AND r.role = 'TENANT')
         AND NOT EXISTS (SELECT 1 FROM contact_roles r WHERE r.contact_id = c.id AND r.role <> 'TENANT')`
    );
    await client.query(`UPDATE contacts SET tenant_id = NULL WHERE tenant_id IS NOT NULL`);
    // These tables point at each other in circles (and at the kept vendor contacts), so neither
    // TRUNCATE nor any delete order works. Foreign-key checks are switched off inside this one
    // transaction only; nothing kept points at the removed rows (contacts were cleared above), and
    // the property delete below runs with the checks back on.
    await client.query("SET LOCAL session_replication_role = 'replica'");
    for (const table of present) await client.query(`DELETE FROM "${table}"`);
    await client.query("SET LOCAL session_replication_role = 'origin'");

    await client.query(`DELETE FROM users WHERE role = 'tenant'`);

    // Test properties and the hidden MO- units (their children cascade or are already empty).
    await client.query(`DELETE FROM images WHERE entity_type = 'building' AND entity_id <> ALL($1::uuid[])`, [keepIds]);
    await client.query(`DELETE FROM entity_notes WHERE entity_type = 'building' AND entity_id <> ALL($1::uuid[])`, [keepIds]);
    await client.query(`DELETE FROM buildings WHERE id <> ALL($1::uuid[])`, [keepIds]);
    await client.query(`DELETE FROM rooms WHERE room_number LIKE 'MO-%'`);

    // Every unit starts empty; the import marks the occupied ones. Admin is the owner's unit.
    await client.query(
      `UPDATE rooms SET room_status = 'vacant', updated_at = CURRENT_TIMESTAMP
       WHERE room_status IN ('occupied', 'reserved') AND lower(trim(room_number)) <> 'admin'`
    );

    const after = await snapshot(client);
    console.log('\n table'.padEnd(40) + 'before'.padStart(8) + 'after'.padStart(8));
    for (const key of Object.keys(before)) {
      if (before[key] === after[key] && before[key] <= 0) continue;
      console.log(` ${key}`.padEnd(40) + String(before[key]).padStart(8) + String(after[key]).padStart(8));
    }

    if (commit) {
      await client.query('COMMIT');
      console.log('\nCOMMITTED. The data is clean.');
    } else {
      await client.query('ROLLBACK');
      console.log('\nDRY RUN: rolled back, nothing changed. Re-run with --commit to apply.');
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error('\nFAILED, rolled back:', error instanceof Error ? error.message : error, (error as { detail?: string; hint?: string }).detail ?? '', (error as { hint?: string }).hint ?? '');
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

void main();
