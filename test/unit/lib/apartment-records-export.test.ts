import { describe, expect, it } from 'vitest';
import {
  CSV_BOM,
  buildApartmentRecordsCsv,
  buildStatusReportCsv,
  csvCell,
  csvLine,
  exportFileName,
  isExportFormat,
  totalsRows,
} from '@/lib/apartment-records-export';
import { parseApartmentRecordsUpload } from '@/lib/services/apartment-records-import';
import { makeRecordsFixture } from './apartment-records-fixture';

describe('csvCell', () => {
  it('quotes commas, quotes and new lines', () => {
    expect(csvCell('Cruz, Maria')).toBe('"Cruz, Maria"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('a\nb')).toBe('"a\nb"');
  });

  it('prefixes formula starters with a quote', () => {
    expect(csvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(csvCell('+63917')).toBe("'+63917");
    expect(csvCell('-5')).toBe("'-5");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('\tTab')).toBe("'\tTab");
  });

  it('guards a formula that also needs quoting', () => {
    expect(csvCell('=1,2')).toBe('"\'=1,2"');
  });

  it('writes numbers as-is and blanks null', () => {
    expect(csvCell(1234.5)).toBe('1234.5');
    expect(csvCell(-20)).toBe('-20');
    expect(csvCell(0)).toBe('0');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(Number.NaN)).toBe('');
  });

  it('keeps peso signs and accents untouched', () => {
    expect(csvCell('₱ María')).toBe('₱ María');
    expect(csvLine(['a', 1, null, 'b,c'])).toBe('a,1,,"b,c"');
  });
});

describe('buildApartmentRecordsCsv', () => {
  const data = makeRecordsFixture();
  const csv = buildApartmentRecordsCsv(data);
  const lines = csv.split('\r\n');

  it('starts with a UTF-8 byte order mark and ends with a new line', () => {
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('uses the import columns first', () => {
    const header = lines[0].replace(CSV_BOM, '').split(',');
    expect(header.slice(0, 2)).toEqual(['building', 'unit']);
    expect(header).toEqual(
      expect.arrayContaining(['electric', 'water', 'electric_status', 'water_status', 'rent', 'rent_paid'])
    );
  });

  it('writes one row per unit with rent, dates and status', () => {
    const rows = lines.filter((l) => l.startsWith('Balibago,') || l.startsWith('Villasol,'));
    expect(rows).toHaveLength(5);
    expect(rows[0]).toBe(
      "Balibago,1,Maria Santos,2026-12-05,8000,8000,2026-12-04,2734,194,paid,paid,paid,"
    );
    // Unpaid unit: electric still pending, occupant name guarded against a formula.
    expect(rows[1]).toBe("Balibago,2,'=Evil Tenant,2026-12-10,9000,0,,1500,300,pending,paid,unpaid,Promised Friday");
    // Vacant unit has no occupant, due date or rent.
    expect(rows[2]).toBe('Balibago,3,,,,,,,,,,vacant,');
  });

  it('lists totals that match the summary', () => {
    const totals = new Map(
      lines.filter((l) => l.startsWith('TOTAL,')).map((l) => {
        const [, label, amount] = l.split(',');
        return [label, Number(amount)] as const;
      })
    );
    expect(totals.get('Collection')).toBe(data.summary.collection);
    expect(totals.get('Expenses')).toBe(data.summary.expenses);
    expect(totals.get('Net income')).toBe(data.summary.netIncome);
    expect(totals.get('Grand total')).toBe(data.summary.grandTotal);
    expect(totals.get('Electric billed')).toBe(data.summary.electricTotal);
    expect(totals.get('Water billed')).toBe(data.summary.waterTotal);
    expect(totals.get('Units total')).toBe(data.summary.totalUnits);
    expect(totalsRows(data).length).toBeGreaterThanOrEqual(16);
  });

  it('lists every expense and a total that equals the summary', () => {
    const expenseLines = lines.filter((l) => l.startsWith('EXPENSE,'));
    expect(expenseLines).toHaveLength(data.expenses.length);
    const total = lines.find((l) => l.startsWith('EXPENSE TOTAL,'))!;
    expect(Number(total.split(',')[6])).toBe(data.summary.expenses);
    expect(expenseLines[0]).toContain('Cleaning');
  });

  it('can be read back by the Import CSV parser', async () => {
    const rows = await parseApartmentRecordsUpload(Buffer.from(csv, 'utf8'), 'apartment-records-2026-12.csv');
    expect(rows.map((r) => [r.buildingKey, r.unitKey, r.electric, r.water, r.electricStatus, r.waterStatus])).toEqual([
      ['balibago', '1', 2734, 194, 'paid', 'paid'],
      ['balibago', '2', 1500, 300, 'pending', 'paid'],
      ['villasol', '1', 6009, 683, 'paid', 'paid'],
    ]);
  });
});

describe('buildStatusReportCsv', () => {
  it('groups units and totals outstanding and vacant rent', () => {
    const csv = buildStatusReportCsv(makeRecordsFixture(), { today: '2026-12-20' });
    const lines = csv.split('\r\n');
    expect(lines[0].replace(CSV_BOM, '').split(',')[0]).toBe('status');
    expect(lines.some((l) => l.startsWith('Overdue,Balibago,2,'))).toBe(true);
    expect(lines).toContain('TOTAL,Outstanding payments,1,10500');
    expect(lines).toContain('TOTAL,Vacant units and monthly rent not earned,2,15000');
  });
});

describe('export file names and formats', () => {
  it('names files by period and apartment', () => {
    expect(exportFileName('csv', '2026-12')).toBe('apartment-records-2026-12.csv');
    expect(exportFileName('pdf', '2026-12', 'Balibago')).toBe('apartment-records-2026-12-balibago.pdf');
    expect(exportFileName('status-csv', '2026-12')).toBe('apartment-status-report-2026-12.csv');
    expect(exportFileName('status-pdf', '2026-12', 'Villa Sol')).toBe(
      'apartment-status-report-2026-12-villa-sol.pdf'
    );
  });

  it('accepts only the four formats', () => {
    expect(isExportFormat('csv')).toBe(true);
    expect(isExportFormat('status-pdf')).toBe(true);
    expect(isExportFormat('xlsx')).toBe(false);
    expect(isExportFormat(null)).toBe(false);
  });
});
