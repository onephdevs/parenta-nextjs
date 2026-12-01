'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Download, Printer } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui';
import { formatCurrency } from '@/lib/utils/formatCurrency';
import type { ApartmentRecordsData } from '@/lib/apartment-records-types';
import {
  buildStatusReport,
  type StatusReportGroup,
  type StatusReportUnit,
  type UnitStatusGroup,
} from '@/lib/apartment-records-status';
import { apartmentRecordsExportUrl } from './ApartmentRecordsExportMenu';

const GROUP_STYLE: Record<UnitStatusGroup, { badge: string; amount: string }> = {
  overdue: { badge: 'bg-rose-50 text-rose-700 ring-rose-200', amount: 'text-rose-700' },
  unpaid: { badge: 'bg-amber-50 text-amber-800 ring-amber-200', amount: 'text-gray-900' },
  partial: { badge: 'bg-orange-50 text-orange-800 ring-orange-200', amount: 'text-gray-900' },
  paid: { badge: 'bg-emerald-50 text-emerald-700 ring-emerald-200', amount: 'text-emerald-700' },
  vacant: { badge: 'bg-gray-100 text-gray-700 ring-gray-200', amount: 'text-gray-900' },
};

/** What the group total means, in plain English. */
const TOTAL_CAPTION: Record<UnitStatusGroup, string> = {
  overdue: 'owed',
  unpaid: 'owed',
  partial: 'still owed',
  paid: 'rent received',
  vacant: 'monthly rent not earned',
};

function formatDay(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-PH', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function SummaryCard({
  label,
  value,
  detail,
  tone = 'text-gray-900',
}: {
  label: string;
  value: string;
  detail: string;
  tone?: string;
}) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-gray-500">{label}</div>
      <div className={`mt-1 text-xl font-semibold tabular-nums sm:text-2xl ${tone}`}>{value}</div>
      <div className="mt-0.5 text-sm text-gray-600">{detail}</div>
    </div>
  );
}

function UnitRow({ row }: { row: StatusReportUnit }) {
  const style = GROUP_STYLE[row.group];
  const vacant = row.group === 'vacant';
  return (
    <li className="grid grid-cols-2 gap-x-3 gap-y-1 px-4 py-3 text-sm md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.6fr)] md:items-start">
      <div className="min-w-0">
        <div className="font-medium text-gray-900">{row.unit}</div>
        <div className="text-xs text-gray-500">{row.property}</div>
      </div>

      <div className="min-w-0 text-right md:text-left">
        <div className="truncate text-gray-900">{vacant ? 'No tenant' : row.occupant || 'Name not recorded'}</div>
        {row.partRent ? <div className="text-xs text-gray-500">Part paid</div> : null}
      </div>

      <div className="min-w-0">
        {vacant ? (
          <>
            <div className="text-gray-900">
              {row.vacantSince ? `Since ${formatDay(row.vacantSince)}` : 'Date not recorded'}
            </div>
            {row.daysVacant != null ? (
              <div className="text-xs text-gray-500">{plural(row.daysVacant, 'day')} vacant</div>
            ) : null}
          </>
        ) : (
          <>
            <div className="text-gray-900">{row.dueDate ? `Due ${formatDay(row.dueDate)}` : 'No due date'}</div>
            {row.daysLate > 0 ? (
              <div className="text-xs font-medium text-rose-700">{plural(row.daysLate, 'day')} late</div>
            ) : null}
          </>
        )}
      </div>

      <div className="text-right md:text-left">
        {vacant ? (
          <>
            <div className="font-medium tabular-nums text-gray-900">{formatCurrency(row.potentialRent)}</div>
            <div className="text-xs text-gray-500">monthly rate</div>
          </>
        ) : row.group === 'paid' ? (
          <>
            <div className={`font-medium tabular-nums ${style.amount}`}>{formatCurrency(row.rentPaid)}</div>
            <div className="text-xs text-gray-500">rent paid</div>
          </>
        ) : (
          <>
            <div className={`font-medium tabular-nums ${style.amount}`}>{formatCurrency(row.amountOwed)}</div>
            <div className="text-xs text-gray-500">owed</div>
          </>
        )}
      </div>

      <div className="col-span-2 min-w-0 md:col-span-1">
        {row.note ? (
          <p className="whitespace-pre-line break-words text-gray-700">
            <span className="sr-only">Remarks: </span>
            {row.note}
          </p>
        ) : (
          <p className="text-gray-400">
            <span className="sr-only">No remarks</span>
            <span aria-hidden>No remarks</span>
          </p>
        )}
      </div>
    </li>
  );
}

function GroupSection({ group }: { group: StatusReportGroup }) {
  const style = GROUP_STYLE[group.group];
  return (
    <details
      open={group.count > 0 && group.group !== 'paid'}
      className="group overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm print:break-inside-avoid"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-900 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${style.badge}`}
          >
            {group.label}
          </span>
          <span className="text-sm text-gray-600">{plural(group.count, 'unit')}</span>
        </span>
        <span className="text-sm text-gray-700">
          <span className={`font-semibold tabular-nums ${style.amount}`}>{formatCurrency(group.total)}</span>{' '}
          {TOTAL_CAPTION[group.group]}
        </span>
      </summary>
      <div className="border-t border-gray-100">
        <p className="px-4 pt-3 text-sm text-gray-600">{group.help}</p>
        {group.count === 0 ? (
          <p className="px-4 pb-4 pt-2 text-sm text-gray-500">No units in this group.</p>
        ) : (
          <>
            <div
              className="mt-3 hidden gap-x-3 border-y border-gray-100 bg-gray-50 px-4 py-2 text-xs font-medium uppercase tracking-wide text-gray-500 md:grid md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.6fr)]"
              aria-hidden
            >
              <span>Unit</span>
              <span>Occupant</span>
              <span>{group.group === 'vacant' ? 'Vacant' : 'Due date'}</span>
              <span>{group.group === 'vacant' ? 'Rent' : group.group === 'paid' ? 'Paid' : 'Amount'}</span>
              <span>Remarks</span>
            </div>
            <ul className="mt-2 divide-y divide-gray-100 md:mt-0">
              {group.units.map((row) => (
                <UnitRow key={row.roomId} row={row} />
              ))}
            </ul>
          </>
        )}
      </div>
    </details>
  );
}

export default function ApartmentStatusReportView({
  data,
  initialBuildingId,
}: {
  data: ApartmentRecordsData;
  initialBuildingId: string | null;
}) {
  const router = useRouter();
  const [buildingId, setBuildingId] = useState<string | null>(
    initialBuildingId && data.buildings.some((b) => b.id === initialBuildingId) ? initialBuildingId : null
  );

  const report = useMemo(() => buildStatusReport(data, { buildingId }), [data, buildingId]);
  const overdue = report.groups.find((g) => g.group === 'overdue');

  const chooseBuilding = (next: string | null) => {
    setBuildingId(next);
    const params = new URLSearchParams({ month: data.monthKey });
    if (next) params.set('buildingId', next);
    window.history.replaceState(null, '', `?${params.toString()}`);
  };

  const recordsHref = `/admin/reports/apartment-records?month=${encodeURIComponent(data.monthKey)}${
    buildingId ? `&buildingId=${buildingId}` : ''
  }`;

  return (
    <div className="space-y-6 print:space-y-4">
      <PageHeader
        title="Status report"
        description={`Every unit by status for ${data.periodLabel}, with what is owed and what is vacant. Overdue is counted to ${formatDay(report.asOf)}.`}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Link href={recordsHref}>
              <Button variant="outline" size="sm" leftIcon={<ArrowLeft className="h-4 w-4" />}>
                Apartment records
              </Button>
            </Link>
            <a href={apartmentRecordsExportUrl('status-csv', data.monthKey, buildingId)} download>
              <Button variant="outline" size="sm" leftIcon={<Download className="h-4 w-4" />}>
                CSV
              </Button>
            </a>
            <a href={apartmentRecordsExportUrl('status-pdf', data.monthKey, buildingId)} download>
              <Button variant="outline" size="sm" leftIcon={<Download className="h-4 w-4" />}>
                PDF
              </Button>
            </a>
            <Button
              variant="outline"
              size="sm"
              leftIcon={<Printer className="h-4 w-4" />}
              onClick={() => window.print()}
            >
              Print
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-end gap-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm print:hidden">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-gray-500">Property</div>
          <div
            role="group"
            aria-label="Choose property"
            className="mt-2 inline-flex flex-wrap gap-1 rounded-lg bg-gray-100 p-1"
          >
            {[{ id: null as string | null, label: 'All apartments' }, ...data.buildings.map((b) => ({ id: b.id, label: b.shortName }))].map(
              (option) => {
                const active = buildingId === option.id;
                return (
                  <button
                    key={option.id ?? 'all'}
                    type="button"
                    aria-pressed={active}
                    onClick={() => chooseBuilding(option.id)}
                    className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 ${
                      active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              }
            )}
          </div>
        </div>
        <div className="min-w-[12rem]">
          <label htmlFor="status-report-period" className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Billing period
          </label>
          <Select
            id="status-report-period"
            size="sm"
            className="mt-2"
            value={data.monthKey}
            onChange={(event) => {
              const params = new URLSearchParams({ month: event.target.value });
              if (buildingId) params.set('buildingId', buildingId);
              router.push(`?${params.toString()}`);
            }}
          >
            {data.availableMonths.map((month) => (
              <option key={month.value} value={month.value}>
                {month.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Summary">
        <SummaryCard
          label="Outstanding payments"
          value={formatCurrency(report.outstandingTotal)}
          detail={`${plural(report.outstandingUnits, 'unit')} owing`}
          tone={report.outstandingTotal > 0 ? 'text-rose-700' : 'text-gray-900'}
        />
        <SummaryCard
          label="Overdue"
          value={formatCurrency(overdue?.total ?? 0)}
          detail={`${plural(overdue?.count ?? 0, 'unit')} past due date`}
        />
        <SummaryCard
          label="Vacant units"
          value={String(report.vacantUnits)}
          detail={`of ${plural(report.totalUnits, 'unit')}`}
        />
        <SummaryCard
          label="Rent not earned"
          value={formatCurrency(report.lostRentTotal)}
          detail="per month from vacant units"
        />
      </div>

      {report.totalUnits === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-white px-4 py-8 text-center text-sm text-gray-600">
          No units found for this period.
        </div>
      ) : (
        <div className="space-y-4">
          {report.groups.map((group) => (
            <GroupSection key={group.group} group={group} />
          ))}
        </div>
      )}
    </div>
  );
}
