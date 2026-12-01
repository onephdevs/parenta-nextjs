/** @jsxRuntime automatic */
/** @jsxImportSource react */
/**
 * PDF documents for the Apartment records export and the Status report.
 * Uses @react-pdf/renderer, like the other report PDFs. The built-in Helvetica font has no peso
 * sign, so amounts print as "PHP 1,234.00".
 */

import { Document, Page, StyleSheet, Text, View, pdf } from '@react-pdf/renderer';
import type { ReactNode } from 'react';
import type { ApartmentRecordsData, ApartmentUnitBlock } from '@/lib/apartment-records-types';
import {
  ledgerDayToIso,
  round2,
  unitPaidDate,
  unitRentCharge,
  unitRentPaid,
  unitUtilityBilled,
} from '@/lib/apartment-records-figures';
import { totalsRows } from '@/lib/apartment-records-export';
import { buildStatusReport, type StatusReport } from '@/lib/apartment-records-status';

const styles = StyleSheet.create({
  page: { padding: 28, fontSize: 8.5, fontFamily: 'Helvetica', color: '#111827' },
  title: { fontSize: 18, fontWeight: 'bold' },
  subtitle: { fontSize: 10, color: '#4b5563', marginTop: 3, marginBottom: 10 },
  sectionTitle: {
    fontSize: 11,
    fontWeight: 'bold',
    marginTop: 12,
    marginBottom: 4,
    paddingBottom: 3,
    borderBottom: '1 solid #9ca3af',
  },
  help: { fontSize: 8, color: '#6b7280', marginBottom: 4 },
  cards: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 4 },
  card: {
    width: '19%',
    marginRight: '1%',
    marginBottom: 6,
    padding: 6,
    backgroundColor: '#f3f4f6',
    borderRadius: 3,
  },
  cardLabel: { fontSize: 7.5, color: '#4b5563', marginBottom: 2 },
  cardValue: { fontSize: 11, fontWeight: 'bold' },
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

/** Standard PDF fonts cover Latin text only. Keep what they can draw and mark the rest. */
export function pdfSafe(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/\u20B1/g, 'PHP ').replace(/[^\u0009\u000A\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022]/gu, '?');
}

export function pdfMoney(value: number | null | undefined): string {
  if (value == null) return '';
  return `PHP ${round2(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function isoText(label: string | null | undefined): string {
  if (!label) return '';
  return ledgerDayToIso(label) ?? label;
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
      {rows.map((row, index) => (
        <View key={index} style={styles.row} wrap={false}>
          {row.map((text, col) => (
            <Text
              key={col}
              style={[
                styles.cell,
                { width: columns[col].width },
                columns[col].align ? styles.right : {},
              ]}
            >
              {pdfSafe(text)}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

function Cards({ items }: { items: Array<[string, string]> }) {
  return (
    <View style={styles.cards}>
      {items.map(([label, value]) => (
        <View key={label} style={styles.card} wrap={false}>
          <Text style={styles.cardLabel}>{label}</Text>
          <Text style={styles.cardValue}>{pdfSafe(value)}</Text>
        </View>
      ))}
    </View>
  );
}

function Shell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <Document title={title} author="Parenta">
      <Page size="A4" orientation="landscape" style={styles.page}>
        <Text style={styles.title}>{pdfSafe(title)}</Text>
        <Text style={styles.subtitle}>{pdfSafe(subtitle)}</Text>
        {children}
        <View style={styles.footer} fixed>
          <Text>Parenta - generated {new Date().toISOString().slice(0, 10)}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

const UNIT_COLUMNS: Column[] = [
  { header: 'Unit', width: '7%' },
  { header: 'Occupant', width: '21%' },
  { header: 'Due date', width: '10%' },
  { header: 'Rent', width: '11%', align: 'right' },
  { header: 'Rent paid', width: '11%', align: 'right' },
  { header: 'Paid on', width: '10%' },
  { header: 'Electric', width: '10%', align: 'right' },
  { header: 'Water', width: '10%', align: 'right' },
  { header: 'Status', width: '10%' },
];

const STATUS_WORD: Record<ApartmentUnitBlock['payStatus'], string> = {
  paid: 'Paid',
  partial: 'Part paid',
  unpaid: 'Unpaid',
  vacant: 'Vacant',
  newTenant: 'New tenant',
};

function unitRow(unit: ApartmentUnitBlock): string[] {
  const vacant = unit.payStatus === 'vacant';
  const electric = unitUtilityBilled(unit, 'electric');
  const water = unitUtilityBilled(unit, 'water');
  return [
    unit.unit,
    vacant ? 'VACANT' : unit.tenantName ?? '',
    vacant ? '' : isoText(unit.dueDate),
    vacant ? '' : pdfMoney(unitRentCharge(unit)),
    vacant ? '' : pdfMoney(unitRentPaid(unit)),
    vacant ? '' : isoText(unitPaidDate(unit)),
    electric == null ? '' : pdfMoney(electric),
    water == null ? '' : pdfMoney(water),
    STATUS_WORD[unit.payStatus],
  ];
}

function RecordsDocument({ data }: { data: ApartmentRecordsData }) {
  const scope = data.buildingId
    ? data.buildings.find((b) => b.id === data.buildingId)?.shortName ?? 'Apartment'
    : 'All apartments';
  const s = data.summary;
  return (
    <Shell title="Apartment records" subtitle={`${scope} - ${data.periodLabel}`}>
      <Cards
        items={[
          ['Collection', pdfMoney(s.collection)],
          ['Expenses', pdfMoney(s.expenses)],
          ['Net income', pdfMoney(s.netIncome)],
          ['Grand total', pdfMoney(s.grandTotal)],
          ['Units paid / unpaid / vacant', `${s.paidUnits} / ${s.unpaidUnits} / ${s.vacantUnits}`],
        ]}
      />
      {data.sheets.map((sheet) => (
        <View key={sheet.buildingId}>
          <Text style={styles.sectionTitle}>
            {pdfSafe(sheet.name)} - collection {pdfMoney(sheet.collection)}
          </Text>
          <Table columns={UNIT_COLUMNS} rows={sheet.units.map(unitRow)} />
        </View>
      ))}

      <Text style={styles.sectionTitle}>Expenses</Text>
      {data.expenses.length === 0 ? (
        <Text style={styles.help}>No expenses recorded for this period.</Text>
      ) : (
        <Table
          columns={[
            { header: 'Date', width: '10%' },
            { header: 'Description', width: '34%' },
            { header: 'Category', width: '22%' },
            { header: 'Building', width: '12%' },
            { header: 'Unit', width: '8%' },
            { header: 'Amount', width: '14%', align: 'right' },
          ]}
          rows={data.expenses.map((item) => [
            isoText(item.date),
            item.description,
            item.categoryLabel,
            item.buildingName ?? '',
            item.unit ?? '',
            pdfMoney(item.amount),
          ])}
        />
      )}

      <Text style={styles.sectionTitle}>Totals</Text>
      <Table
        columns={[
          { header: 'Item', width: '40%' },
          { header: 'Amount or count', width: '20%', align: 'right' },
        ]}
        rows={totalsRows(data).map(([label, value]) => [
          label,
          /^Units /.test(label) ? String(value) : pdfMoney(value),
        ])}
      />
    </Shell>
  );
}

function StatusDocument({ report }: { report: StatusReport }) {
  return (
    <Shell
      title="Status report"
      subtitle={`${report.buildingName} - ${report.periodLabel} - as of ${report.asOf}`}
    >
      <Cards
        items={[
          ['Outstanding payments', pdfMoney(report.outstandingTotal)],
          ['Units owing', String(report.outstandingUnits)],
          ['Vacant units', String(report.vacantUnits)],
          ['Monthly rent not earned', pdfMoney(report.lostRentTotal)],
          ['Units in report', String(report.totalUnits)],
        ]}
      />
      {report.groups
        .filter((group) => group.count > 0)
        .map((group) => (
          <View key={group.group}>
            <Text style={styles.sectionTitle}>
              {group.label} - {group.count} unit{group.count === 1 ? '' : 's'} - {pdfMoney(group.total)}
            </Text>
            <Text style={styles.help}>{group.help}</Text>
            {group.group === 'vacant' ? (
              <Table
                columns={[
                  { header: 'Property', width: '12%' },
                  { header: 'Unit', width: '8%' },
                  { header: 'Vacant since', width: '14%' },
                  { header: 'Days vacant', width: '10%', align: 'right' },
                  { header: 'Monthly rate', width: '14%', align: 'right' },
                  { header: 'Remarks', width: '42%' },
                ]}
                rows={group.units.map((row) => [
                  row.property,
                  row.unit,
                  row.vacantSince ?? 'Not recorded',
                  row.daysVacant == null ? '' : String(row.daysVacant),
                  pdfMoney(row.potentialRent),
                  row.note ?? '',
                ])}
              />
            ) : (
              <Table
                columns={[
                  { header: 'Property', width: '10%' },
                  { header: 'Unit', width: '7%' },
                  { header: 'Occupant', width: '17%' },
                  { header: 'Due date', width: '10%' },
                  { header: 'Days late', width: '7%', align: 'right' },
                  { header: 'Rent', width: '11%', align: 'right' },
                  { header: 'Owed', width: '11%', align: 'right' },
                  { header: 'Remarks', width: '27%' },
                ]}
                rows={group.units.map((row) => [
                  row.property,
                  row.unit,
                  row.occupant ?? '',
                  row.dueDate ?? '',
                  row.daysLate > 0 ? String(row.daysLate) : '',
                  pdfMoney(row.rent),
                  group.group === 'paid' ? '' : pdfMoney(row.amountOwed),
                  row.note ?? '',
                ])}
              />
            )}
          </View>
        ))}
    </Shell>
  );
}

async function toBuffer(doc: ReturnType<typeof RecordsDocument>): Promise<Buffer> {
  const blob = await pdf(doc).toBlob();
  return Buffer.from(await blob.arrayBuffer());
}

export async function generateApartmentRecordsPdf(data: ApartmentRecordsData): Promise<Buffer> {
  return toBuffer(<RecordsDocument data={data} />);
}

export async function generateApartmentStatusReportPdf(
  data: ApartmentRecordsData,
  options: { today?: string } = {}
): Promise<Buffer> {
  const report = buildStatusReport(data, { buildingId: data.buildingId, today: options.today });
  return toBuffer(<StatusDocument report={report} />);
}
