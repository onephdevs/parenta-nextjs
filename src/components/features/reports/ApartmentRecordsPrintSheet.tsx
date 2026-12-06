'use client';

import { Fragment } from 'react';
import { formatCurrency } from '@/lib/utils/formatCurrency';
import type { ApartmentRecordsData } from '@/lib/apartment-records-types';
import { round2 } from '@/lib/apartment-records-figures';
import { unitCsvRow, type CsvCell } from '@/lib/apartment-records-export';
import {
  billedLines,
  expenseSections,
  occupancyText,
  orderedSheets,
  statementLines,
  countLines,
  type StatementLine,
} from '@/lib/apartment-records-statement';

/**
 * Printed apartment records for the office. The figures are the Records export.
 * The layout follows the period summary on screen: one amount column, deductions
 * in parentheses, then the units and expenses that make up those totals.
 * Shown only while printing.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const STATUS_LABEL: Record<string, string> = {
  paid: 'Paid',
  'part paid': 'Partial',
  unpaid: 'Unpaid',
  vacant: 'Vacant',
  'new tenant': 'New tenant',
};

function money(value: CsvCell): string {
  if (typeof value !== 'number') return '';
  return formatCurrency(value);
}

function ledgerDate(value: CsvCell): string {
  if (typeof value !== 'string' || !value) return '';
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return value;
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return value;
  return `${match[3]}-${month}-${match[1].slice(2)}`;
}

function scopeName(data: ApartmentRecordsData): string {
  if (!data.buildingId) return 'All apartments';
  return data.buildings.find((building) => building.id === data.buildingId)?.shortName ?? 'Apartment';
}

function showAmount(line: StatementLine): string {
  if (line.kind === 'deduct') return `(${formatCurrency(Math.abs(line.amount))})`;
  return formatCurrency(line.amount);
}

function UtilityCell({ amount, status }: { amount: CsvCell; status: CsvCell }) {
  const figure = money(amount);
  const pending = status === 'pending';
  if (!figure && !pending) return null;
  return (
    <>
      {figure ? <span className="figure">{figure}</span> : null}
      {pending ? <span className="flag">Pending</span> : null}
    </>
  );
}

export function ApartmentRecordsPrintSheet({ data }: { data: ApartmentRecordsData }) {
  const sheets = orderedSheets(data);
  const sections = expenseSections(data.expenses);
  const counts = countLines(data);
  const expenseTotal = round2(data.expenses.reduce((sum, item) => sum + item.amount, 0));

  return (
    <section className="apartment-records-print hidden print:block" aria-label="Apartment records export">
      <header className="print-mast">
        <h1>Apartment records</h1>
        <p>
          {scopeName(data)} · {data.periodLabel}
        </p>
      </header>

      <div className="print-top">
        <div>
          <h2>Period summary</h2>
          <table className="statement">
            <tbody>
              {statementLines(data).map((line) => (
                <tr key={line.label} className={line.kind}>
                  <td>{line.label}</td>
                  <td className="num">{showAmount(line)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="print-side">
          <h2>Billed and held</h2>
          <table className="statement">
            <tbody>
              {billedLines(data).map((line) => (
                <tr key={line.label} className={line.kind === 'line' ? undefined : line.kind}>
                  <td>{line.label}</td>
                  <td className="num">{showAmount(line)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2>Occupancy</h2>
          <table className="statement">
            <tbody>
              {sheets.map((sheet) => (
                <tr key={sheet.buildingId}>
                  <td>{sheet.shortName}</td>
                  <td className="num">{occupancyText(sheet)}</td>
                </tr>
              ))}
              <tr className="subtotal">
                <td>Paid / unpaid / vacant / new</td>
                <td className="num">
                  {counts
                    .slice(0, 4)
                    .map(([, value]) => value)
                    .join(' / ')}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {sheets.map((sheet) => (
        <div key={sheet.buildingId} className="building-block">
          <div className="building-head">
            <h2>{sheet.shortName}</h2>
            <p>
              Collection <span className="num">{formatCurrency(sheet.collection)}</span>
            </p>
          </div>
          <table className="units">
            <colgroup>
              <col className="c-unit" />
              <col className="c-name" />
              <col className="c-date" />
              <col className="c-money" />
              <col className="c-money" />
              <col className="c-date" />
              <col className="c-money" />
              <col className="c-money" />
              <col className="c-status" />
              <col className="c-note" />
            </colgroup>
            <thead>
              <tr>
                <th>Unit</th>
                <th>Occupant</th>
                <th>Due</th>
                <th className="num">Rent</th>
                <th className="num">Received</th>
                <th>Paid on</th>
                <th className="num">Electric</th>
                <th className="num">Water</th>
                <th>Status</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {sheet.units.map((unit) => {
                const row = unitCsvRow(unit, sheet.shortName);
                const status = String(row[11] ?? '');
                return (
                  <tr key={unit.roomId}>
                    <td>{unit.unit}</td>
                    <td>{row[2] ? String(row[2]) : ''}</td>
                    <td>{ledgerDate(row[3])}</td>
                    <td className="num">{money(row[4])}</td>
                    <td className="num">{money(row[5])}</td>
                    <td>{ledgerDate(row[6])}</td>
                    <td className="num">
                      <UtilityCell amount={row[7]} status={row[9]} />
                    </td>
                    <td className="num">
                      <UtilityCell amount={row[8]} status={row[10]} />
                    </td>
                    <td>{STATUS_LABEL[status] ?? status}</td>
                    <td>{row[12] ? String(row[12]) : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}

      <h2>Expenses</h2>
      {sections.length === 0 ? (
        <p className="empty">No expenses recorded for this period.</p>
      ) : (
        <table className="expenses">
          <colgroup>
            <col className="c-date" />
            <col />
            <col className="c-cat" />
            <col className="c-bldg" />
            <col className="c-unit" />
            <col className="c-money" />
          </colgroup>
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th>Category</th>
              <th>Building</th>
              <th>Unit</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {sections.map((section) => (
              <Fragment key={section.key}>
                <tr className="group-head">
                  <td colSpan={5}>
                    {section.title}
                    <span className="count">
                      {' '}
                      · {section.items.length} {section.items.length === 1 ? 'item' : 'items'}
                    </span>
                  </td>
                  <td className="num">{formatCurrency(section.total)}</td>
                </tr>
                {section.items.map((item) => (
                  <tr key={item.id}>
                    <td>{ledgerDate(item.date)}</td>
                    <td>{item.description}</td>
                    <td>{item.categoryLabel}</td>
                    <td>{item.buildingName ?? ''}</td>
                    <td>{item.unit ?? ''}</td>
                    <td className="num">{formatCurrency(item.amount)}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
            <tr className="total">
              <td colSpan={5}>Total expenses</td>
              <td className="num">{formatCurrency(expenseTotal)}</td>
            </tr>
          </tbody>
        </table>
      )}
    </section>
  );
}
