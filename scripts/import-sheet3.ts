/**
 * Import the office's Sheet3 (Jun 16 - Jul 15 cash ledger).
 *
 *   npx tsx --env-file=.env.local scripts/import-sheet3.ts [file.csv]            # check only
 *   npx tsx --env-file=.env.local scripts/import-sheet3.ts [file.csv] --commit   # check, import, verify
 *
 * The check reads the sheet, tests it against its own totals and against the app (units exist,
 * no leases yet, not imported before), and prints every problem. Nothing is written unless the
 * check has no errors and --commit is given. After a commit it re-reads what was saved and
 * compares it with the sheet again; any failed check exits with code 1.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseSheet3 } from '../src/lib/sheet3-ledger';
import { importSheet3, preflightSheet3, verifySheet3Import } from '../src/lib/services/sheet3-import-service';

const args = process.argv.slice(2);
const commit = args.includes('--commit');
const allowExistingLeases = args.includes('--allow-existing-leases');
const file = args.find((arg) => !arg.startsWith('--')) ?? path.join('data', 'imports', 'alfonso-apartment-sheet3.csv');

const money = (value: number) => `₱${value.toLocaleString('en-PH')}`;

async function main() {
  const model = parseSheet3(fs.readFileSync(file, 'utf8'));
  console.log(`Sheet: ${file}`);
  console.log(`Period: ${model.periodStart} to ${model.periodEnd} (cycle ${model.monthKey})`);

  const options = { allowExistingLeases };
  const preflight = await preflightSheet3(model, options);
  const t = preflight.totals;
  console.log(`\nWhat the rows add up to`);
  console.log(`  Balibago collection   ${money(t.apt1Collection)}`);
  console.log(`  Villasol collection   ${money(t.apt2Collection)}`);
  console.log(`  Total collection      ${money(t.totalCollection)}`);
  console.log(`  Expenses              ${money(t.totalExpenses)}`);
  console.log(`  Grand total           ${money(t.grandTotal)}  (sheet: ${money(model.declared.grandTotal ?? 0)})`);
  if (model.declared.previousCollection != null) {
    console.log(`  Previous collection   ${money(model.declared.previousCollection)}  (saved as Balibago's opening, the day before this period)`);
  }
  console.log(`  Occupied              Balibago ${t.occupied.apt1Units} units${t.occupied.apt1Store ? ' + Store' : ''}, Villasol ${t.occupied.apt2Units} units`);
  console.log(`  Vacant                Balibago ${t.vacant.apt1Units}, Villasol ${t.vacant.apt2Units}`);

  const p = preflight.plan;
  console.log(`\nWould create: ${p.leases} leases, ${p.payments} payments, ${p.depositLedger} deposit ledger rows, ${p.utilityBills} meter bills, ${p.expenses} expenses.`);

  for (const level of ['error', 'warn', 'info'] as const) {
    const rows = preflight.issues.filter((issue) => issue.level === level);
    if (!rows.length) continue;
    console.log(`\n${level.toUpperCase()} (${rows.length})`);
    for (const row of rows) console.log(`  - ${row.message}`);
  }

  const errors = preflight.issues.filter((issue) => issue.level === 'error');
  if (errors.length) {
    console.log(`\nCHECK FAILED: ${errors.length} errors. Nothing was written.`);
    process.exitCode = 1;
    return;
  }
  console.log('\nCHECK PASSED.');
  if (!commit) {
    console.log('Check only. Add --commit to import.');
    return;
  }

  const result = await importSheet3(model, options);
  console.log(`\nIMPORTED: ${result.leases} leases (${result.standInTenants} stand-in tenants), ${result.payments} payments, ${result.depositLedger} deposit ledger rows, ${result.utilityBills} meter bills, ${result.expenses} expenses, ${result.vacantUnits} vacant units.`);

  const checks = await verifySheet3Import(model);
  console.log('\nVERIFY (what was saved vs the sheet)');
  for (const item of checks) console.log(`  ${item.ok ? 'PASS' : 'FAIL'}  ${item.name} - ${item.detail}`);
  const failed = checks.filter((item) => !item.ok);
  if (failed.length) {
    console.log(`\n${failed.length} checks failed.`);
    process.exitCode = 1;
  } else {
    console.log(`\nAll ${checks.length} checks passed.`);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => setTimeout(() => process.exit(process.exitCode ?? 0), 200));
