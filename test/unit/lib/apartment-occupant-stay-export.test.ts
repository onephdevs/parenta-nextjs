import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import {
  generateOccupantStayExcel,
  generateOccupantStayPdf,
} from '@/lib/apartment-occupant-stay-export';
import type { OccupantStay } from '@/lib/services/apartment-occupant-stay';

function fixtureStay(): OccupantStay {
  return {
    assignmentId: 'a1',
    tenantId: 't1',
    roomId: 'r1',
    unit: '5',
    buildingName: 'Balibago',
    name: 'Maria Cruz',
    phone: '09170000000',
    email: null,
    startDate: '2026-06-01',
    endDate: '2026-07-15',
    window: { start: '2026-06-01', end: '2026-07-15' },
    monthlyRent: 5000,
    leaseNote: 'Quiet tenant',
    noticeDate: null,
    badge: 'terminated',
    statement: [
      { label: 'Collection', amount: 5000, kind: 'line' },
      { label: 'Less expenses', amount: 800, kind: 'deduct' },
      { label: 'Net', amount: 4200, kind: 'total' },
      { label: 'Billed', amount: 5200, kind: 'line' },
      { label: 'Deposit collected', amount: 10000, kind: 'line' },
      { label: 'Deposit balance', amount: 8500, kind: 'total' },
      { label: 'Deposit deducted', amount: 1500, kind: 'note' },
    ],
    cycles: [
      {
        monthKey: '2026-07',
        periodLabel: 'July 2026',
        dueDate: '2026-07-15',
        electric: 100,
        water: 50,
        rent: 5000,
      },
    ],
    payments: [],
    deposits: [],
    credits: [],
    invoices: [],
    lateFees: [{ id: 'fee-1', invoiceId: 'inv-1', feeAmount: 200, status: 'applied' }],
    utilities: [{ id: 'bill-1', utilityType: 'electric', amount: 350, billStatus: 'pending' }],
    readings: [],
    expenses: [],
    documents: [
      {
        id: 'doc-1',
        name: 'Lease agreement',
        type: 'lease',
        date: '2026-06-01',
        href: '/admin/documents/doc-1/edit',
      },
    ],
    leaseEvents: [],
    moveOut: null,
    maintenance: [],
    people: [],
    assets: [],
    tasks: [],
    notes: [],
    changes: [],
    changesTruncated: true,
  };
}

describe('occupant stay export', () => {
  it('builds a PDF and an Excel workbook from the stay object', async () => {
    const stay = fixtureStay();
    const pdf = await generateOccupantStayPdf(stay);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);

    const workbook = new ExcelJS.Workbook();
    const excel = await generateOccupantStayExcel(stay);
    await workbook.xlsx.load(excel as unknown as ArrayBuffer);
    const names = workbook.worksheets.map((sheet) => sheet.name);
    expect(names).toEqual([
      'Summary',
      'Cycles',
      'Readings',
      'Utility bills',
      'Payments',
      'Deposits',
      'Invoices',
      'Late fees',
      'Expenses',
      'Documents',
      'Lease events',
      'Move-out',
      'Maintenance',
      'People',
      'Assets',
      'Tasks',
      'Notes',
      'Changes',
    ]);

    const summary = workbook.getWorksheet('Summary');
    const summaryLabels = summary?.getColumn(1).values ?? [];
    expect(summaryLabels).toContain('Collection');
    expect(summaryLabels).toContain('Less expenses');
    expect(summaryLabels).toContain('Dates covered');

    const cycles = workbook.getWorksheet('Cycles');
    expect(cycles?.getRow(1).values).toEqual(
      expect.arrayContaining(['Period', 'Due date', 'Electric', 'Water', 'Rent'])
    );

    const utilityBills = workbook.getWorksheet('Utility bills');
    expect(utilityBills?.getRow(2).getCell(1).value).toBe('electric');
    expect(utilityBills?.getRow(2).getCell(6).value).toBe(350);

    const lateFees = workbook.getWorksheet('Late fees');
    expect(lateFees?.getRow(2).getCell(1).value).toBe('applied');
    expect(lateFees?.getRow(2).getCell(2).value).toBe(200);

    const maintenance = workbook.getWorksheet('Maintenance');
    expect(maintenance?.getRow(1).getCell(1).value).toBe('Requested');
    expect(maintenance?.rowCount).toBe(1);

    const documents = workbook.getWorksheet('Documents');
    expect(documents?.getRow(1).getCell(4).value).toBe('Link');
    const link = documents?.getRow(2).getCell(4).value as { text?: string; hyperlink?: string } | string;
    const href = typeof link === 'string' ? link : link?.hyperlink;
    expect(href).toBe('/admin/documents/doc-1/edit');

    const changes = workbook.getWorksheet('Changes');
    expect(String(changes?.getRow(2).getCell(1).value)).toContain('Cut at');
  });
});
