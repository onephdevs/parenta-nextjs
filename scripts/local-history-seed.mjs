/**
 * Fixture for occupant-stay history tests. Connects only to 127.0.0.1:5433.
 * Re-running replaces the fixture rows. It does not read .env.local.
 */
import bcrypt from 'bcryptjs';
import pg from 'pg';

const url = 'postgresql://127.0.0.1:5433/parenta_history';
const host = new URL(url).hostname;
if (host !== '127.0.0.1' && host !== 'localhost') {
  console.error(`Refusing to seed ${host}.`);
  process.exit(1);
}

const id = (n) => `a1111111-1111-4111-8111-${String(n).padStart(12, '0')}`;

const ids = {
  admin: id(1),
  balibago: id(2),
  villasol: id(3),
  unit1: id(4),
  unit2: id(5),
  unit3: id(6),
  villasolUnit: id(7),
  store: id(8),
  sameDayRoom: id(9),
  emptyRoom: id(10),
  ana: id(11),
  cara: id(12),
  dana: id(13),
  evan: id(14),
  anaBalibago: id(21),
  caraStay: id(22),
  anaEarlier: id(23),
  anaLater: id(24),
  danaStay: id(25),
  evanStay: id(26),
  sameDay: id(27),
  noPerson: id(28),
  storeStay: id(29),
  payCash: id(31),
  payPartial: id(32),
  payCheque: id(33),
  payPending: id(34),
  expenseRepair: id(35),
  expenseAllowance: id(36),
  billCross: id(37),
  invoiceBalibago: id(38),
  docRoom: id(39),
  docBlankEarly: id(40),
  depositLinked: id(41),
  depositLoose: id(42),
  creditLinked: id(43),
  creditLoose: id(44),
  moveOut: id(45),
  maintenance: id(46),
  invoiceEarly: id(47),
  invoiceLate: id(48),
  docJune: id(49),
  docJuly: id(50),
  billJune: id(51),
  billJuly: id(52),
  noteDana: id(53),
  noteEvan: id(54),
  activityMeter: id(55),
  activityAssign: id(56),
  nia: id(15),
  unit4: id(16),
  niaStay: id(60),
  niaInvoiceIn: id(61),
  niaInvoiceOut: id(62),
  niaParentBill: id(63),
  niaChildBill: id(64),
  niaCredit: id(65),
  niaSplit: id(66),
  niaRepair: id(67),
  niaReading: id(68),
  niaReservation: id(69),
  niaHold: id(70),
  niaDeposit: id(71),
  niaActivity: id(72),
  niaLaterActivity: id(73),
};

const client = new pg.Client({ connectionString: url });
await client.connect();

const passwordHash = bcrypt.hashSync('local-history-only', 10);

try {
  await client.query('BEGIN');

  await client.query(`DELETE FROM payment_allocations WHERE payment_id = ANY($1::uuid[])`, [
    [ids.niaSplit],
  ]);
  await client.query(`DELETE FROM reservations WHERE id = $1::uuid`, [ids.niaReservation]);
  await client.query(`DELETE FROM utility_meter_readings WHERE id = $1::uuid`, [ids.niaReading]);

  await client.query(
    `INSERT INTO users (id, email, username, password_hash, role, first_name, last_name, is_active, email_verified, profile_completed)
     VALUES ($1, 'local-history@parenta.test', 'local-history', $2, 'admin', 'Local', 'History', true, true, true)
     ON CONFLICT (id) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin', email = EXCLUDED.email, username = EXCLUDED.username`,
    [ids.admin, passwordHash]
  );

  await client.query(
    `DELETE FROM activity_log WHERE id = ANY($1::uuid[])`,
    [[ids.activityMeter, ids.activityAssign, ids.niaActivity, ids.niaLaterActivity]]
  );
  await client.query(`DELETE FROM apartment_period_notes WHERE id = ANY($1::uuid[])`, [[ids.noteDana, ids.noteEvan]]);
  await client.query(`DELETE FROM moveout_processing WHERE id = $1::uuid`, [ids.moveOut]);
  await client.query(`DELETE FROM maintenance_requests WHERE id = ANY($1::uuid[])`, [
    [ids.maintenance, ids.niaRepair],
  ]);
  await client.query(`DELETE FROM documents WHERE id = ANY($1::uuid[])`, [
    [ids.docRoom, ids.docBlankEarly, ids.docJune, ids.docJuly],
  ]);
  await client.query(`DELETE FROM tenant_credits WHERE id = ANY($1::uuid[])`, [
    [ids.creditLinked, ids.creditLoose, ids.niaCredit],
  ]);
  await client.query(`DELETE FROM deposit_ledger WHERE id = ANY($1::uuid[])`, [
    [ids.depositLinked, ids.depositLoose, ids.niaDeposit],
  ]);
  await client.query(`DELETE FROM invoice_line_items WHERE invoice_id = ANY($1::uuid[])`, [
    [ids.invoiceBalibago, ids.invoiceEarly, ids.invoiceLate, ids.niaInvoiceIn, ids.niaInvoiceOut],
  ]);
  await client.query(`DELETE FROM invoices WHERE id = ANY($1::uuid[])`, [
    [ids.invoiceBalibago, ids.invoiceEarly, ids.invoiceLate, ids.niaInvoiceIn, ids.niaInvoiceOut],
  ]);
  await client.query(`DELETE FROM expenses WHERE id = ANY($1::uuid[])`, [[ids.expenseRepair, ids.expenseAllowance]]);
  await client.query(`DELETE FROM utility_bills WHERE id = ANY($1::uuid[])`, [
    [ids.billCross, ids.billJune, ids.billJuly, ids.niaChildBill, ids.niaParentBill],
  ]);
  await client.query(`DELETE FROM payments WHERE id = ANY($1::uuid[])`, [
    [ids.payCash, ids.payPartial, ids.payCheque, ids.payPending, ids.niaSplit, ids.niaHold],
  ]);
  await client.query(`DELETE FROM tenant_room_assignments WHERE id = ANY($1::uuid[])`, [
    [
      ids.anaBalibago,
      ids.caraStay,
      ids.anaEarlier,
      ids.anaLater,
      ids.danaStay,
      ids.evanStay,
      ids.sameDay,
      ids.noPerson,
      ids.storeStay,
      ids.niaStay,
    ],
  ]);
  await client.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [
    [ids.ana, ids.cara, ids.dana, ids.evan, ids.nia],
  ]);
  await client.query(`DELETE FROM rooms WHERE id = ANY($1::uuid[])`, [
    [ids.unit1, ids.unit2, ids.unit3, ids.villasolUnit, ids.store, ids.sameDayRoom, ids.emptyRoom, ids.unit4],
  ]);
  await client.query(`DELETE FROM buildings WHERE id = ANY($1::uuid[])`, [[ids.balibago, ids.villasol]]);

  await client.query(
    `INSERT INTO buildings (id, name, city, state, country, is_active) VALUES
      ($1, 'APARTMENT-1 BALIBAGO', 'Angeles', 'Pampanga', 'Philippines', true),
      ($2, 'APRTMENT-2 VILLASOL', 'Angeles', 'Pampanga', 'Philippines', true)`,
    [ids.balibago, ids.villasol]
  );

  await client.query(
    `INSERT INTO rooms (id, building_id, room_number, monthly_rate, room_status, is_active, is_revenue_unit) VALUES
      ($1, $7, 'Unit 1', 4800, 'vacant', true, true),
      ($2, $7, 'Unit 2', 4800, 'occupied', true, true),
      ($3, $7, 'Unit 3', 4800, 'vacant', true, true),
      ($4, $8, 'Unit 1', 5000, 'vacant', true, true),
      ($5, $7, 'Store', 0, 'occupied', true, false),
      ($6, $7, 'Unit 9', 4800, 'vacant', true, true),
      ($9, $7, 'Unit 4', 4800, 'occupied', true, true)`,
    [ids.unit1, ids.unit2, ids.unit3, ids.villasolUnit, ids.store, ids.sameDayRoom, ids.balibago, ids.villasol, ids.unit4]
  );

  await client.query(
    `INSERT INTO tenants (id, first_name, last_name, email, phone, tenant_status, is_active, is_tenant) VALUES
      ($1, 'History', 'Ana', 'history-ana@local.test', '09170000001', 'terminated', true, false),
      ($2, 'History', 'Cara', 'history-cara@local.test', '09170000002', 'active', true, true),
      ($3, 'History', 'Dana', 'history-dana@local.test', '09170000003', 'terminated', true, false),
      ($4, 'History', 'Evan', 'history-evan@local.test', '09170000004', 'terminated', true, false),
      ($5, 'History', 'Nia', 'history-nia@local.test', '09170000005', 'active', true, true)`,
    [ids.ana, ids.cara, ids.dana, ids.evan, ids.nia]
  );

  await client.query(
    `INSERT INTO tenant_room_assignments (
       id, tenant_id, room_id, start_date, end_date, monthly_rate, assignment_status, tenant_name_snapshot
     ) VALUES
      ($1, $2, $3, '2026-05-15', '2026-12-01', 4800, 'terminated', 'History Ana'),
      ($4, $5, $6, '2026-06-01', NULL, 4800, 'active', 'History Cara'),
      ($7, $2, $8, '2026-06-01', '2026-07-15', 5000, 'terminated', 'History Ana'),
      ($9, $2, $8, '2026-07-01', '2026-08-15', 5000, 'terminated', 'History Ana'),
      ($10, $11, $12, '2026-06-01', '2026-07-15', 4800, 'terminated', 'History Dana'),
      ($13, $14, $12, '2026-07-01', '2026-08-15', 4800, 'terminated', 'History Evan'),
      ($15, $5, $16, '2026-04-01', '2026-04-01', 4800, 'terminated', 'History Cara'),
      ($17, NULL, $16, '2026-01-01', '2026-01-02', 4800, 'terminated', NULL),
      ($18, $2, $19, '2026-03-01', '2026-03-31', 0, 'terminated', 'History Ana')`,
    [
      ids.anaBalibago,
      ids.ana,
      ids.unit1,
      ids.caraStay,
      ids.cara,
      ids.unit2,
      ids.anaEarlier,
      ids.villasolUnit,
      ids.anaLater,
      ids.danaStay,
      ids.dana,
      ids.unit3,
      ids.evanStay,
      ids.evan,
      ids.sameDay,
      ids.sameDayRoom,
      ids.noPerson,
      ids.storeStay,
      ids.store,
    ]
  );

  await client.query(
    `INSERT INTO payments (
       id, tenant_id, room_id, assignment_id, amount, payment_type, payment_method, payment_date, due_date, payment_status, notes
     ) VALUES
      ($1, $5, $6, $7, 4800, 'rent', 'cash', '2026-06-20', '2026-06-20', 'paid', 'June rent'),
      ($2, $5, $6, $7, 2000, 'rent', 'cash', '2026-07-20', '2026-07-20', 'partial', 'Part of July'),
      ($3, $5, $6, $7, 4800, 'rent', 'check', '2026-08-20', '2026-08-20', 'paid', 'August cheque'),
      ($4, $5, $6, $7, 4800, 'rent', 'cash', '2026-09-20', '2026-09-20', 'pending', 'Not received')`,
    [ids.payCash, ids.payPartial, ids.payCheque, ids.payPending, ids.ana, ids.unit1, ids.anaBalibago]
  );

  await client.query(
    `INSERT INTO expenses (id, building_id, room_id, category, description, amount, expense_date, expense_status) VALUES
      ($1, $2, $3, 'repairs', 'Lock', 800, '2026-06-20', 'paid'),
      ($4, $2, $3, 'cash_allowance', 'Allowance', 500, '2026-06-21', 'paid')`,
    [ids.expenseRepair, ids.balibago, ids.unit1, ids.expenseAllowance]
  );

  await client.query(
    `INSERT INTO utility_bills (
       id, building_id, room_id, utility_type, provider_name, billing_period_start, billing_period_end, due_date, amount, bill_status
     ) VALUES
      ($1, $2, $3, 'electricity', 'Local', '2026-11-16', '2026-12-15', '2026-12-15', 400, 'pending'),
      ($4, $5, $6, 'electricity', 'Local', '2026-06-20', '2026-07-20', '2026-07-20', 300, 'pending'),
      ($7, $5, $6, 'electricity', 'Local', '2026-07-10', '2026-07-20', '2026-07-20', 50, 'pending')`,
    [ids.billCross, ids.balibago, ids.unit1, ids.billJune, ids.villasol, ids.villasolUnit, ids.billJuly]
  );

  await client.query(
    `INSERT INTO invoices (
       id, tenant_id, invoice_number, issue_date, due_date, billing_period_start, billing_period_end,
       subtotal, total_amount, amount_paid, invoice_status
     ) VALUES
      ($1, $2, 'HIST-BAL-1', '2026-11-16', '2026-12-15', '2026-11-16', '2026-12-15', 4800, 4800, 0, 'sent'),
      ($3, $2, 'HIST-EARLY', '2026-06-20', '2026-07-15', '2026-06-20', '2026-07-15', 1000, 1000, 0, 'sent'),
      ($4, $2, 'HIST-LATE', '2026-07-10', '2026-08-15', '2026-07-10', '2026-08-15', 2000, 2000, 0, 'sent')`,
    [ids.invoiceBalibago, ids.ana, ids.invoiceEarly, ids.invoiceLate]
  );
  await client.query(
    `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price, item_type)
     SELECT id, 'Rent', 1, total_amount, 'rent' FROM invoices WHERE id = ANY($1::uuid[])`,
    [[ids.invoiceBalibago, ids.invoiceEarly, ids.invoiceLate]]
  );

  await client.query(
    `INSERT INTO documents (
       id, tenant_id, room_id, document_name, file_name, file_path, document_type, created_at
     ) VALUES
      ($1, $2, $3, 'Unit lease', 'unit-lease.pdf', 'local/unit-lease.pdf', 'lease', '2026-11-20'),
      ($4, $2, NULL, 'Blank early', 'blank-early.pdf', 'local/blank-early.pdf', 'lease', '2026-11-20'),
      ($5, $2, NULL, 'June file', 'june.pdf', 'local/june.pdf', 'lease', '2026-06-20'),
      ($6, $2, NULL, 'July file', 'july.pdf', 'local/july.pdf', 'lease', '2026-07-10')`,
    [ids.docRoom, ids.ana, ids.unit1, ids.docBlankEarly, ids.docJune, ids.docJuly]
  );

  await client.query(
    `INSERT INTO deposit_ledger (id, tenant_id, amount, transaction_type, payment_id, description, transaction_date) VALUES
      ($1, $2, 10000, 'deposit', $3, 'Security deposit', '2026-06-20'),
      ($4, $2, 1500, 'applied', NULL, 'Loose settlement', '2026-11-20')`,
    [ids.depositLinked, ids.ana, ids.payCash, ids.depositLoose]
  );

  await client.query(
    `INSERT INTO tenant_credits (id, tenant_id, amount, source, payment_id, description, status, created_at) VALUES
      ($1, $2, 100, 'excess_payment', $3, 'Change from June', 'available', '2026-06-20'),
      ($4, $2, 75, 'manual', NULL, 'Loose credit', 'available', '2026-11-20')`,
    [ids.creditLinked, ids.ana, ids.payCash, ids.creditLoose]
  );

  await client.query(
    `INSERT INTO moveout_processing (
       id, tenant_id, room_assignment_id, moveout_date, actual_moveout_date, status, inspection_passed,
       deposit_return_amount, deposit_deduction_amount, deduction_reason
     ) VALUES ($1, $2, $3, '2026-12-01', '2026-12-01', 'completed', true, 0, 500, 'Cleaning')`,
    [ids.moveOut, ids.ana, ids.anaBalibago]
  );

  await client.query(
    `INSERT INTO maintenance_requests (id, tenant_id, room_id, building_id, title, description, category, status, request_date)
     VALUES ($1, $2, $3, $4, 'Door lock', 'The lock sticks.', 'repairs', 'completed', '2026-06-20')`,
    [ids.maintenance, ids.ana, ids.unit1, ids.balibago]
  );

  await client.query(
    `INSERT INTO apartment_period_notes (id, room_id, period_start, period_end, body) VALUES
      ($1, $2, '2026-06-20', '2026-07-15', 'Dana cycle'),
      ($3, $2, '2026-07-10', '2026-08-15', 'Evan cycle')`,
    [ids.noteDana, ids.unit3, ids.noteEvan]
  );

  await client.query(
    `INSERT INTO activity_log (id, actor_user_id, actor_role, action_type, category, entity_type, entity_id, entity_label, metadata, created_at)
     VALUES
      ($1, $2, 'admin', 'utility.updated', 'apartment', 'room', $3, 'Unit 3 meter', $4::jsonb, '2026-07-10T04:00:00Z'),
      ($5, $2, 'admin', 'tenant.assigned', 'lease', 'lease', $6, 'History Dana', '{}'::jsonb, '2026-06-01T04:00:00Z')`,
    [
      ids.activityMeter,
      ids.admin,
      ids.unit3,
      JSON.stringify({ roomId: ids.unit3 }),
      ids.activityAssign,
      ids.danaStay,
    ]
  );

  await client.query(
    `INSERT INTO tenant_room_assignments (
       id, tenant_id, room_id, start_date, end_date, planned_move_out_date, monthly_rate,
       assignment_status, tenant_name_snapshot
     ) VALUES ($1, $2, $3, '2026-06-01', NULL, '2026-06-30', 4800, 'active', 'History Nia')`,
    [ids.niaStay, ids.nia, ids.unit4]
  );

  await client.query(
    `INSERT INTO payments (
       id, tenant_id, room_id, assignment_id, amount, payment_type, payment_method,
       payment_date, due_date, payment_status, notes, receipt_file_path
     ) VALUES
      ($1, $2, $3, $4, 3000, 'rent', 'cash', '2026-06-15', '2026-06-15', 'paid', 'Split receipt', 'local/nia-gcash.png'),
      ($5, $2, $3, NULL, 2000, 'deposit', 'cash', '2026-05-20', '2026-05-20', 'paid', 'Hold before move-in', NULL)`,
    [ids.niaSplit, ids.nia, ids.unit4, ids.niaStay, ids.niaHold]
  );

  await client.query(
    `INSERT INTO invoices (
       id, tenant_id, invoice_number, issue_date, due_date, billing_period_start, billing_period_end,
       subtotal, total_amount, amount_paid, invoice_status
     ) VALUES
      ($1, $2, 'HIST-NIA-IN', '2026-06-10', '2026-06-15', '2026-06-10', '2026-06-15', 1000, 1000, 0, 'sent'),
      ($3, $2, 'HIST-NIA-OUT', '2026-07-10', '2026-07-15', '2026-07-10', '2026-07-15', 2000, 2000, 0, 'sent')`,
    [ids.niaInvoiceIn, ids.nia, ids.niaInvoiceOut]
  );
  await client.query(
    `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price, item_type)
     SELECT id, 'Rent', 1, total_amount, 'rent' FROM invoices WHERE id = ANY($1::uuid[])`,
    [[ids.niaInvoiceIn, ids.niaInvoiceOut]]
  );
  await client.query(
    `INSERT INTO payment_allocations (payment_id, invoice_id, allocated_amount) VALUES
      ($1, $2, 1000),
      ($1, $3, 2000)`,
    [ids.niaSplit, ids.niaInvoiceIn, ids.niaInvoiceOut]
  );

  await client.query(
    `INSERT INTO utility_bills (
       id, building_id, room_id, utility_type, provider_name, billing_period_start, billing_period_end,
       due_date, amount, bill_status
     ) VALUES (
       $1, $2, NULL, 'electricity', 'Local', '2026-06-01', '2026-06-30', '2026-06-30', 500, 'pending'
     )`,
    [ids.niaParentBill, ids.balibago]
  );
  await client.query(
    `INSERT INTO utility_bills (
       id, building_id, room_id, utility_type, provider_name, billing_period_start, billing_period_end,
       due_date, amount, bill_status, parent_bill_id, meter_reading_previous, meter_reading_current
     ) VALUES (
       $1, $2, $3, 'electricity', 'Local', '2026-06-12', '2026-06-30', '2026-06-30', 80, 'pending',
       $4, 100, 140
     )`,
    [ids.niaChildBill, ids.balibago, ids.unit4, ids.niaParentBill]
  );

  await client.query(
    `INSERT INTO tenant_credits (id, tenant_id, amount, source, description, status, created_at)
     VALUES ($1, $2, 40, 'manual', 'Nia credit', 'available', '2026-06-12')`,
    [ids.niaCredit, ids.nia]
  );
  await client.query(
    `INSERT INTO deposit_ledger (id, tenant_id, amount, transaction_type, payment_id, description, transaction_date)
     VALUES ($1, $2, 2000, 'deposit', $3, 'Reservation deposit', '2026-05-20')`,
    [ids.niaDeposit, ids.nia, ids.niaHold]
  );
  await client.query(
    `INSERT INTO reservations (
       id, tenant_id, room_id, reservation_date, expiry_date, monthly_rate, reservation_deposit,
       deposit_payment_id, reservation_status, converted_to_assignment_id
     ) VALUES ($1, $2, $3, '2026-05-20', '2026-06-01', 4800, 2000, $4, 'converted', $5)`,
    [ids.niaReservation, ids.nia, ids.unit4, ids.niaHold, ids.niaStay]
  );
  await client.query(
    `INSERT INTO maintenance_requests (
       id, tenant_id, room_id, building_id, title, description, category, status, request_date
     ) VALUES ($1, NULL, $2, $3, 'Hall light', 'Bulb out.', 'repairs', 'open', '2026-06-12')`,
    [ids.niaRepair, ids.unit4, ids.balibago]
  );
  await client.query(
    `INSERT INTO utility_meter_readings (
       id, building_id, room_id, utility_type, reading_date, reading_value, previous_reading
     ) VALUES ($1, $2, $3, 'electricity', '2026-06-18', 18, 10)`,
    [ids.niaReading, ids.balibago, ids.unit4]
  );
  await client.query(
    `INSERT INTO activity_log (
       id, actor_user_id, actor_role, action_type, category, entity_type, entity_id, entity_label, metadata, created_at
     ) VALUES
      ($1, $2, 'admin', 'payment.recorded', 'apartment', 'room', $3, 'Nia mark paid', $4::jsonb, '2026-08-01T04:00:00Z'),
      ($5, $2, 'admin', 'payment.recorded', 'apartment', 'room', $3, 'Nia later', $6::jsonb, '2026-08-02T04:00:00Z')`,
    [
      ids.niaActivity,
      ids.admin,
      ids.unit4,
      JSON.stringify({
        source: 'apartment-records',
        periodStart: '2026-06-16',
        periodEnd: '2026-07-15',
        roomId: ids.unit4,
        summary: 'Nia mark paid',
      }),
      ids.niaLaterActivity,
      JSON.stringify({
        source: 'apartment-records',
        periodStart: '2026-07-16',
        periodEnd: '2026-08-15',
        roomId: ids.unit4,
        summary: 'Nia later',
      }),
    ]
  );

  await client.query(
    `INSERT INTO app_settings (key, value, description)
     VALUES ('apartment_billing_cycle', 'cycle_16_15', 'Local history fixture')
     ON CONFLICT (key) DO UPDATE SET value = 'cycle_16_15'`
  );

  await client.query('COMMIT');
  console.log('Seeded the local history fixture.');
  console.log(JSON.stringify(ids, null, 2));
} catch (error) {
  await client.query('ROLLBACK');
  console.error(error);
  process.exit(1);
} finally {
  await client.end();
}
