/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * PDF and Excel for one occupant stay. Both take the stay object and do not query again.
 * Amounts in the PDF are "PHP" because Helvetica has no peso sign, matching the records PDF.
 */

import { Document, Page, StyleSheet, Text, View, pdf } from '@react-pdf/renderer';
import ExcelJS from 'exceljs';
import { pdfMoney, pdfSafe } from '@/lib/services/apartment-records-pdf';
import { PROPERTY_NAME } from '@/lib/apartment-records-statement';
import type {
  OccupantStay,
  StayAsset,
  StayChange,
  StayCredit,
  StayCycle,
  StayDocument,
  StayExpenseInput,
  StayDepositInput,
  StayInvoiceInput,
  StayLateFeeInput,
  StayLeaseEvent,
  StayMaintenance,
  StayMoveOut,
  StayNote,
  StayPaymentInput,
  StayPerson,
  StayReading,
  StayStatementLine,
  StayTask,
  StayUtilityInput,
} from '@/lib/services/apartment-occupant-stay';

const styles = StyleSheet.create({
  page: { padding: 28, fontSize: 8.5, fontFamily: 'Helvetica', color: '#111827' },
  title: { fontSize: 16, fontWeight: 'bold' },
  subtitle: { fontSize: 10, color: '#4b5563', marginTop: 3, marginBottom: 8 },
  sectionTitle: {
    fontSize: 11,
    fontWeight: 'bold',
    marginTop: 12,
    marginBottom: 4,
    paddingBottom: 3,
    borderBottom: '1 solid #9ca3af',
  },
  help: { fontSize: 8, color: '#6b7280', marginBottom: 4 },
  headRow: {
    flexDirection: 'row',
    borderBottom: '1.5 solid #111827',
    paddingBottom: 3,
    marginBottom: 2,
  },
  row: { flexDirection: 'row', borderBottom: '0.5 solid #e5e7eb', paddingVertical: 3 },
  headCell: { fontSize: 7.5, fontWeight: 'bold', paddingRight: 4 },
  cell: { paddingRight: 4 },
  right: { textAlign: 'right' },
  footer: {
    position: 'absolute',
    bottom: 12,
    left: 28,
    right: 28,
    fontSize: 7.5,
    color: '#6b7280',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
});

function filePart(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return cleaned.slice(0, 40) || 'stay';
}

export function stayDownloadName(stay: OccupantStay, format: 'pdf' | 'xlsx'): string {
  return `occupant-stay-${filePart(stay.unit)}-${filePart(stay.name)}.${format}`;
}

function covered(stay: OccupantStay): string {
  const end = stay.endDate ?? stay.window.end;
  const present = stay.endDate ? end : `${stay.window.end} (still in the unit)`;
  return `${stay.window.start} to ${present}`;
}

function statementAmount(line: StayStatementLine): string {
  if (line.amount == null) return 'No charge';
  if (line.kind === 'deduct') return `(${pdfMoney(line.amount)})`;
  return pdfMoney(line.amount);
}

function moneyOrBlank(value: number | null): string {
  if (value == null) return '';
  return pdfMoney(value);
}

interface Column {
  header: string;
  width: string;
  align?: 'right';
}

function Table({ columns, rows }: { columns: Column[]; rows: string[][] }) {
  return (
    <View>
      <View style={styles.headRow} fixed>
        {columns.map((column) => (
          <Text
            key={column.header}
            style={[styles.headCell, { width: column.width }, column.align ? styles.right : {}]}
          >
            {column.header}
          </Text>
        ))}
      </View>
      {rows.length === 0 ? <Text style={styles.help}>None</Text> : null}
      {rows.map((row, index) => (
        <View key={index} style={styles.row} wrap={false}>
          {row.map((text, col) => (
            <Text
              key={col}
              style={[styles.cell, { width: columns[col].width }, columns[col].align ? styles.right : {}]}
            >
              {pdfSafe(text)}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

function Section({ title, children }: { title: string; children: string | ReturnType<typeof Table> }) {
  return (
    <View>
      <Text style={styles.sectionTitle}>{title}</Text>
      {typeof children === 'string' ? <Text style={styles.help}>{pdfSafe(children)}</Text> : children}
    </View>
  );
}

function StayDocumentView({ stay }: { stay: OccupantStay }) {
  const unit = /^unit\b|store$|admin$/i.test(stay.unit.trim()) ? stay.unit : `Unit ${stay.unit}`;
  return (
    <Document title={`${stay.name} — ${unit}`} author="Parenta">
      <Page size="A4" orientation="landscape" style={styles.page}>
        <Text style={styles.title}>{pdfSafe(PROPERTY_NAME)}</Text>
        <Text style={styles.subtitle}>
          {pdfSafe(`${stay.name} — ${unit}${stay.buildingName ? `, ${stay.buildingName}` : ''} — ${covered(stay)}`)}
        </Text>
        <Text style={styles.help}>
          {pdfSafe(
            [
              stay.phone,
              stay.email,
              `Agreed rent ${pdfMoney(stay.monthlyRent)}`,
              stay.leaseNote,
            ]
              .filter(Boolean)
              .join(' · ')
          )}
        </Text>

        <Text style={styles.sectionTitle}>Period summary</Text>
        {stay.statement.map((line, index) => (
          <View
            key={`${line.label}-${index}`}
            style={[
              styles.row,
              line.kind === 'total' || line.kind === 'subtotal' ? { borderTop: '1 solid #111827' } : {},
            ]}
            wrap={false}
          >
            <Text style={[styles.cell, { width: '62%', paddingLeft: line.kind === 'note' ? 8 : 0 }]}>
              {pdfSafe(line.label)}
            </Text>
            <Text
              style={[
                styles.cell,
                styles.right,
                { width: '38%' },
                line.kind === 'total' || line.kind === 'subtotal' ? { fontWeight: 'bold' } : {},
              ]}
            >
              {statementAmount(line)}
            </Text>
          </View>
        ))}

        <Text style={styles.sectionTitle}>Billing cycles</Text>
        <Table
          columns={[
            { header: 'Period', width: '34%' },
            { header: 'Due date', width: '16%' },
            { header: 'Electric', width: '16%', align: 'right' },
            { header: 'Water', width: '16%', align: 'right' },
            { header: 'Rent', width: '18%', align: 'right' },
          ]}
          rows={stay.cycles.map((cycle) => [
            cycle.periodLabel,
            cycle.dueDate ?? '',
            moneyOrBlank(cycle.electric),
            moneyOrBlank(cycle.water),
            moneyOrBlank(cycle.rent),
          ])}
        />

        <Section title="Payments">
          <Table
            columns={[
              { header: 'Date', width: '14%' },
              { header: 'Type', width: '16%' },
              { header: 'Method', width: '14%' },
              { header: 'Status', width: '14%' },
              { header: 'Amount', width: '16%', align: 'right' },
              { header: 'Notes', width: '26%' },
            ]}
            rows={stay.payments.map(paymentRow)}
          />
        </Section>

        <Section title="Invoices">
          <Table
            columns={[
              { header: 'Number', width: '16%' },
              { header: 'Due', width: '14%' },
              { header: 'Type', width: '14%' },
              { header: 'Charged', width: '14%', align: 'right' },
              { header: 'Paid', width: '14%', align: 'right' },
              { header: 'Balance', width: '14%', align: 'right' },
              { header: 'Status', width: '14%' },
            ]}
            rows={stay.invoices.map(invoiceRow)}
          />
        </Section>

        <Section title="Late fees">
          <Table
            columns={[
              { header: 'Status', width: '24%' },
              { header: 'Amount', width: '20%', align: 'right' },
              { header: 'Note', width: '56%' },
            ]}
            rows={stay.lateFees.map(lateFeeRow)}
          />
        </Section>

        <Section title="Deposits">
          <Table
            columns={[
              { header: 'Date', width: '18%' },
              { header: 'Type', width: '22%' },
              { header: 'Amount', width: '20%', align: 'right' },
              { header: 'Description', width: '40%' },
            ]}
            rows={stay.deposits.map(depositRow)}
          />
        </Section>

        <Section title="Credits">
          <Table
            columns={[
              { header: 'Date', width: '16%' },
              { header: 'Source', width: '20%' },
              { header: 'Status', width: '16%' },
              { header: 'Amount', width: '16%', align: 'right' },
              { header: 'Description', width: '32%' },
            ]}
            rows={stay.credits.map(creditRow)}
          />
        </Section>

        <Section title="Utility bills">
          <Table
            columns={[
              { header: 'Type', width: '16%' },
              { header: 'Period', width: '18%' },
              { header: 'Status', width: '16%' },
              { header: 'Previous', width: '14%', align: 'right' },
              { header: 'Reading', width: '14%', align: 'right' },
              { header: 'Amount', width: '22%', align: 'right' },
            ]}
            rows={stay.utilities.map(utilityRow)}
          />
        </Section>

        <Section title="Readings">
          <Table
            columns={[
              { header: 'Date', width: '18%' },
              { header: 'Type', width: '18%' },
              { header: 'Previous', width: '18%', align: 'right' },
              { header: 'Reading', width: '18%', align: 'right' },
              { header: 'Usage', width: '28%', align: 'right' },
            ]}
            rows={stay.readings.map(readingRow)}
          />
        </Section>

        <Section title="Expenses">
          <Table
            columns={[
              { header: 'Date', width: '16%' },
              { header: 'Category', width: '22%' },
              { header: 'Description', width: '42%' },
              { header: 'Amount', width: '20%', align: 'right' },
            ]}
            rows={stay.expenses.map(expenseRow)}
          />
        </Section>

        <Section title="Documents">
          <Table
            columns={[
              { header: 'Name', width: '40%' },
              { header: 'Type', width: '20%' },
              { header: 'Date', width: '16%' },
              { header: 'Link', width: '24%' },
            ]}
            rows={stay.documents.map(documentRow)}
          />
        </Section>

        <Section title="Lease events">
          {stay.leaseEvents.length === 0 ? (
            'None'
          ) : (
            <Table
              columns={[
                { header: 'Kind', width: '16%' },
                { header: 'Date', width: '16%' },
                { header: 'Title', width: '28%' },
                { header: 'Detail', width: '40%' },
              ]}
              rows={stay.leaseEvents.map(leaseRow)}
            />
          )}
        </Section>

        <Section title="Move-out">{moveOutText(stay.moveOut)}</Section>

        <Section title="Maintenance">
          <Table
            columns={[
              { header: 'Requested', width: '16%' },
              { header: 'Title', width: '40%' },
              { header: 'Status', width: '22%' },
              { header: 'Priority', width: '22%' },
            ]}
            rows={stay.maintenance.map(maintenanceRow)}
          />
        </Section>

        <Section title="People">
          <Table
            columns={[
              { header: 'Name', width: '34%' },
              { header: 'Relationship', width: '22%' },
              { header: 'Move-in', width: '22%' },
              { header: 'Move-out', width: '22%' },
            ]}
            rows={stay.people.map(personRow)}
          />
        </Section>

        <Section title="Assets">
          <Table
            columns={[
              { header: 'Name', width: '30%' },
              { header: 'Type', width: '18%' },
              { header: 'Assigned', width: '18%' },
              { header: 'Returned', width: '18%' },
              { header: 'Status', width: '16%' },
            ]}
            rows={stay.assets.map(assetRow)}
          />
        </Section>

        <Section title="Tasks">
          <Table
            columns={[
              { header: 'Title', width: '50%' },
              { header: 'Status', width: '25%' },
              { header: 'Due', width: '25%' },
            ]}
            rows={stay.tasks.map(taskRow)}
          />
        </Section>

        <Section title="Notes">
          <Table
            columns={[
              { header: 'Date', width: '16%' },
              { header: 'Title', width: '24%' },
              { header: 'Note', width: '60%' },
            ]}
            rows={stay.notes.map(noteRow)}
          />
        </Section>

        <Section title="Changes">
          <Table
            columns={[
              { header: 'When', width: '20%' },
              { header: 'Who', width: '18%' },
              { header: 'What', width: '32%' },
              { header: 'Detail', width: '30%' },
            ]}
            rows={stay.changes.map(changeRow)}
          />
        </Section>
        {stay.changesTruncated ? (
          <Text style={styles.help}>
            {`The change list was cut at ${stay.changes.length}, newest first.`}
          </Text>
        ) : null}

        <View style={styles.footer} fixed>
          <Text>{pdfSafe(`Parenta — dates covered ${covered(stay)}`)}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

function paymentRow(payment: StayPaymentInput): string[] {
  return [
    payment.paymentDate ?? '',
    payment.paymentType,
    payment.paymentMethod ?? '',
    payment.paymentStatus ?? '',
    pdfMoney(payment.amount),
    [
      payment.notes,
      payment.recordedAmount != null && payment.recordedAmount !== payment.amount
        ? `of ${payment.recordedAmount}`
        : null,
      payment.receiptHref,
    ]
      .filter(Boolean)
      .join(' · '),
  ];
}

function invoiceRow(invoice: StayInvoiceInput): string[] {
  return [
    invoice.invoiceNumber ?? '',
    invoice.dueDate ?? '',
    invoice.itemType || 'rent',
    pdfMoney(invoice.totalAmount),
    pdfMoney(invoice.amountPaid ?? 0),
    invoice.balanceDue == null ? '' : pdfMoney(invoice.balanceDue),
    invoice.status ?? '',
  ];
}

function creditRow(credit: StayCredit): string[] {
  return [
    credit.date ?? '',
    credit.source ?? '',
    credit.status ?? '',
    pdfMoney(credit.amount),
    credit.description ?? '',
  ];
}

function utilityRow(bill: StayUtilityInput): string[] {
  return [
    bill.utilityType,
    bill.billingPeriodStart ?? bill.dueDate ?? '',
    bill.billStatus ?? '',
    bill.previousReading == null ? '' : String(bill.previousReading),
    bill.currentReading == null ? '' : String(bill.currentReading),
    pdfMoney(bill.amount),
  ];
}

function readingRow(reading: StayReading): string[] {
  return [
    reading.date ?? '',
    reading.utilityType,
    reading.previous == null ? '' : String(reading.previous),
    reading.current == null ? '' : String(reading.current),
    reading.usage == null ? '' : String(reading.usage),
  ];
}

function lateFeeRow(fee: StayLateFeeInput): string[] {
  return [fee.status, pdfMoney(fee.feeAmount), fee.waivedReason ?? ''];
}

function depositRow(deposit: StayDepositInput): string[] {
  return [
    deposit.transactionDate ?? '',
    deposit.transactionType,
    pdfMoney(deposit.amount),
    deposit.description ?? '',
  ];
}

function expenseRow(expense: StayExpenseInput): string[] {
  return [expense.expenseDate ?? '', expense.category ?? '', expense.description ?? '', pdfMoney(expense.amount)];
}

function documentRow(document: StayDocument): string[] {
  return [document.name, document.type ?? '', document.date ?? '', document.href];
}

function leaseRow(event: StayLeaseEvent): string[] {
  return [event.kind, event.date ?? '', event.title, event.detail ?? ''];
}

function maintenanceRow(item: StayMaintenance): string[] {
  return [item.requestDate ?? '', item.title, item.status, item.priority ?? ''];
}

function personRow(person: StayPerson): string[] {
  return [person.name, person.relationship ?? '', person.moveIn ?? '', person.moveOut ?? ''];
}

function assetRow(asset: StayAsset): string[] {
  return [asset.name, asset.type ?? '', asset.assignedOn ?? '', asset.returnedOn ?? '', asset.status ?? ''];
}

function taskRow(task: StayTask): string[] {
  return [task.title, task.status, task.dueDate ?? ''];
}

function noteRow(note: StayNote): string[] {
  return [note.date ?? '', note.title, note.body];
}

function changeRow(change: StayChange): string[] {
  return [change.createdAt.slice(0, 16).replace('T', ' '), change.actorName, change.description, change.detail ?? ''];
}

function moveOutText(moveOut: StayMoveOut | null): string {
  if (!moveOut) return 'None';
  const parts = [
    moveOut.lastDay ? `Last day ${moveOut.lastDay}` : null,
    moveOut.inspectionResult ? `Inspection ${moveOut.inspectionResult}` : 'Inspection not recorded',
    moveOut.depositReturned != null ? `Deposit returned ${pdfMoney(moveOut.depositReturned)}` : null,
    moveOut.depositDeducted != null ? `Deposit deducted ${pdfMoney(moveOut.depositDeducted)}` : null,
    moveOut.deductionReason,
  ];
  const items = moveOut.items
    .map((item) => `${item.label}${item.finding ? ` (${item.finding})` : ''}`)
    .join('; ');
  return [parts.filter(Boolean).join('. '), items].filter(Boolean).join('. ');
}

function cycleRow(cycle: StayCycle): Array<string | number | null> {
  return [cycle.periodLabel, cycle.dueDate, cycle.electric, cycle.water, cycle.rent];
}

const MONEY = '#,##0.00';

function addSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>
): ExcelJS.Worksheet {
  const sheet = workbook.addWorksheet(name);
  sheet.addRow(headers);
  sheet.getRow(1).font = { bold: true };
  for (const row of rows) sheet.addRow(row.map((cell) => (cell == null ? '' : cell)));
  sheet.columns.forEach((column) => {
    column.width = 22;
  });
  return sheet;
}

function paintMoney(sheet: ExcelJS.Worksheet, columns: number[]) {
  sheet.eachRow((row, index) => {
    if (index === 1) return;
    for (const column of columns) {
      const cell = row.getCell(column);
      if (typeof cell.value === 'number') cell.numFmt = MONEY;
    }
  });
}

/** Excel extract. Summary is the statement. Cycles is the ledger. Every other sheet keeps its header when empty. */
export async function generateOccupantStayExcel(stay: OccupantStay): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Parenta';
  workbook.created = new Date();

  const summary = addSheet(workbook, 'Summary', ['Line', 'Amount'], []);
  summary.getCell('A1').value = 'Line';
  summary.getCell('B1').value = 'Amount';
  summary.addRow(['Dates covered', covered(stay)]);
  summary.addRow(['Occupant', stay.name]);
  summary.addRow(['Unit', stay.unit]);
  for (const entry of stay.statement) {
    const amount =
      entry.amount == null ? 'No charge' : entry.kind === 'deduct' ? -Math.abs(entry.amount) : entry.amount;
    summary.addRow([entry.label, amount]);
  }
  paintMoney(summary, [2]);

  const cycles = addSheet(
    workbook,
    'Cycles',
    ['Period', 'Due date', 'Electric', 'Water', 'Rent'],
    stay.cycles.map(cycleRow)
  );
  paintMoney(cycles, [3, 4, 5]);

  const readings = addSheet(
    workbook,
    'Readings',
    ['Date', 'Type', 'Previous', 'Reading', 'Usage'],
    stay.readings.map((reading) => [
      reading.date,
      reading.utilityType,
      reading.previous,
      reading.current,
      reading.usage,
    ])
  );
  paintMoney(readings, [3, 4, 5]);

  const utilityBills = addSheet(
    workbook,
    'Utility bills',
    ['Type', 'Period', 'Status', 'Previous', 'Reading', 'Amount'],
    stay.utilities.map((bill) => [
      bill.utilityType,
      bill.billingPeriodStart ?? bill.dueDate,
      bill.billStatus,
      bill.previousReading,
      bill.currentReading,
      bill.amount,
    ])
  );
  paintMoney(utilityBills, [6]);

  const payments = addSheet(
    workbook,
    'Payments',
    ['Date', 'Type', 'Method', 'Status', 'Amount', 'Notes', 'Receipt'],
    stay.payments.map((payment) => [
      payment.paymentDate,
      payment.paymentType,
      payment.paymentMethod,
      payment.paymentStatus,
      payment.amount,
      payment.notes,
      payment.receiptHref,
    ])
  );
  paintMoney(payments, [5]);
  payments.eachRow((row, index) => {
    if (index === 1) return;
    const href = stay.payments[index - 2]?.receiptHref;
    if (!href) return;
    const cell = row.getCell(7);
    cell.value = { text: 'Receipt', hyperlink: href };
  });

  const deposits = addSheet(
    workbook,
    'Deposits',
    ['Date', 'Type', 'Amount', 'Description'],
    [
      ...stay.deposits.map((deposit) => [
        deposit.transactionDate,
        deposit.transactionType,
        deposit.amount,
        deposit.description,
      ]),
      ...stay.credits.map((credit) => [credit.date, credit.source || 'advance', credit.amount, credit.description]),
    ]
  );
  paintMoney(deposits, [3]);

  const invoices = addSheet(
    workbook,
    'Invoices',
    ['Number', 'Due date', 'Type', 'Charged', 'Paid', 'Balance', 'Status'],
    stay.invoices.map((invoice: StayInvoiceInput) => [
      invoice.invoiceNumber,
      invoice.dueDate,
      invoice.itemType || 'rent',
      invoice.totalAmount,
      invoice.amountPaid ?? 0,
      invoice.balanceDue,
      invoice.status,
    ])
  );
  paintMoney(invoices, [4, 5, 6]);

  const lateFees = addSheet(
    workbook,
    'Late fees',
    ['Status', 'Amount', 'Note'],
    stay.lateFees.map((fee) => [fee.status, fee.feeAmount, fee.waivedReason])
  );
  paintMoney(lateFees, [2]);

  const expenses = addSheet(
    workbook,
    'Expenses',
    ['Date', 'Category', 'Description', 'Amount'],
    stay.expenses.map((expense) => [expense.expenseDate, expense.category, expense.description, expense.amount])
  );
  paintMoney(expenses, [4]);

  const documents = addSheet(
    workbook,
    'Documents',
    ['Name', 'Type', 'Date', 'Link'],
    stay.documents.map((document) => [document.name, document.type, document.date, document.href])
  );
  documents.eachRow((row, index) => {
    if (index === 1) return;
    const href = stay.documents[index - 2]?.href;
    if (!href) return;
    const cell = row.getCell(4);
    cell.value = { text: href, hyperlink: href };
  });

  addSheet(
    workbook,
    'Lease events',
    ['Kind', 'Date', 'Title', 'Detail'],
    stay.leaseEvents.map((event) => [event.kind, event.date, event.title, event.detail])
  );

  addSheet(
    workbook,
    'Move-out',
    ['Last day', 'Status', 'Inspection', 'Deposit returned', 'Deposit deducted', 'Reason', 'Item', 'Finding'],
    moveOutRows(stay.moveOut)
  );

  addSheet(
    workbook,
    'Maintenance',
    ['Requested', 'Title', 'Status', 'Priority'],
    stay.maintenance.map((item) => [item.requestDate, item.title, item.status, item.priority])
  );

  addSheet(
    workbook,
    'People',
    ['Name', 'Relationship', 'Move-in', 'Move-out'],
    stay.people.map((person) => [person.name, person.relationship, person.moveIn, person.moveOut])
  );

  addSheet(
    workbook,
    'Assets',
    ['Name', 'Type', 'Assigned', 'Returned', 'Status'],
    stay.assets.map((asset) => [asset.name, asset.type, asset.assignedOn, asset.returnedOn, asset.status])
  );

  addSheet(
    workbook,
    'Tasks',
    ['Title', 'Status', 'Due'],
    stay.tasks.map((task) => [task.title, task.status, task.dueDate])
  );

  addSheet(
    workbook,
    'Notes',
    ['Kind', 'Date', 'Title', 'Note'],
    stay.notes.map((note) => [note.kind, note.date, note.title, note.body])
  );

  const changes = addSheet(
    workbook,
    'Changes',
    ['When', 'Who', 'What', 'Detail'],
    stay.changes.map((change) => [change.createdAt, change.actorName, change.description, change.detail])
  );
  if (stay.changesTruncated) {
    changes.addRow([`Cut at ${stay.changes.length}, newest first`, '', '', '']);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

function moveOutRows(moveOut: StayMoveOut | null): Array<Array<string | number | null>> {
  if (!moveOut) return [];
  const head: Array<string | number | null> = [
    moveOut.lastDay,
    moveOut.status,
    moveOut.inspectionResult,
    moveOut.depositReturned,
    moveOut.depositDeducted,
    moveOut.deductionReason,
    '',
    '',
  ];
  if (moveOut.items.length === 0) return [head];
  return moveOut.items.map((item, index) => {
    const base = index === 0 ? head : ['', '', '', null, null, '', '', ''];
    return [...base.slice(0, 6), item.label, item.finding];
  });
}

export async function generateOccupantStayPdf(stay: OccupantStay): Promise<Buffer> {
  const blob = await pdf(<StayDocumentView stay={stay} />).toBlob();
  return Buffer.from(await blob.arrayBuffer());
}
