'use client';

import Link from 'next/link';
import { TableCard } from '@/components/ui';
import { formatCurrency } from '@/lib/utils/formatCurrency';
import type { ApartmentBuildingSheet, ApartmentRunningTotals } from '@/lib/apartment-records-types';

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function formatDay(iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-PH', { day: 'numeric', month: 'short', year: 'numeric' });
}

function Row({
  label,
  value,
  strong,
  title,
}: {
  label: string;
  value: number;
  strong?: boolean;
  title?: string;
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-4 px-6 py-2 text-sm ${
        strong ? 'border-t border-gray-200 bg-gray-50 font-semibold' : ''
      }`}
      title={title}
    >
      <span className={strong ? 'text-gray-900' : 'text-gray-600'}>{label}</span>
      <span className="tabular-nums text-gray-900">{formatCurrency(value)}</span>
    </div>
  );
}

/**
 * Previous + this cycle = overall, as on the office sheet, counted from the first payment the
 * system holds. Every earlier cycle is listed and links to its own page, so the figure can be
 * checked rather than trusted. Money from before the system started was never entered here.
 */
export function RunningCollectionCard({
  sheets,
  runningTotals,
  scopedToBuilding,
  collection,
  currentMonthKey,
  onSetOpening,
}: {
  sheets: ApartmentBuildingSheet[];
  runningTotals: ApartmentRunningTotals;
  /** True when one apartment is selected, so the total is the sum of its sheet only. */
  scopedToBuilding: boolean;
  /** Total collection for the cycle on screen, which follows edits made on the page. */
  collection: number;
  currentMonthKey: string;
  /** Opens the opening balance dialog. */
  onSetOpening?: () => void;
}) {
  if (sheets.length === 0) return null;

  const previousFor = (list: ApartmentBuildingSheet[]) =>
    round2(list.reduce((sum, sheet) => sum + (runningTotals.previousByBuilding[sheet.buildingId] || 0), 0));

  const previous = scopedToBuilding ? previousFor(sheets) : runningTotals.previous;
  const overall = round2(previous + collection);
  const cycles = runningTotals.cycles;
  const since = runningTotals.since;
  const openings = scopedToBuilding
    ? runningTotals.openings.filter((opening) => sheets.some((sheet) => sheet.buildingId === opening.buildingId))
    : runningTotals.openings;
  const openingTotal = round2(openings.reduce((sum, opening) => sum + opening.amount, 0));

  return (
    <TableCard
      title="Running collection"
      description={
        openings.length > 0
          ? `Opening balance as of ${formatDay(openings[0].asOfDate)}, plus payments since`
          : since
            ? `Counted from ${since.periodLabel}`
            : 'No earlier cycles recorded'
      }
      actions={
        onSetOpening ? (
          <button
            type="button"
            onClick={onSetOpening}
            className="text-xs font-medium text-purple-700 hover:underline print:hidden"
          >
            {runningTotals.openings.length > 0 ? 'Opening balance' : 'Set opening balance'}
          </button>
        ) : undefined
      }
      className="print:break-inside-avoid"
    >
      <Row
        label="Previous collection"
        value={previous}
        title="Opening balance plus cash received in every cycle before this one, from the payments recorded in the system."
      />
      <Row label="This cycle" value={collection} title="Total collection for the cycle on screen." />
      <Row label="Overall collection" value={overall} strong />

      {sheets.length > 1 ? (
        <div className="border-t border-gray-100 py-1">
          {sheets.map((sheet) => (
            <Row
              key={sheet.buildingId}
              label={`Overall · ${sheet.shortName}`}
              value={round2((runningTotals.previousByBuilding[sheet.buildingId] || 0) + sheet.collection)}
            />
          ))}
        </div>
      ) : null}

      <details className="group border-t border-gray-100 px-6 py-3 print:hidden">
        <summary className="cursor-pointer text-xs font-medium text-purple-700 hover:underline">
          How this is counted
        </summary>
        <div className="mt-2 space-y-2 text-xs text-gray-600">
          {openings.length > 0 ? (
            <>
              <p>
                The office sheet carries a typed-in previous total. It was imported as an opening balance, and
                payments recorded after its date are added on top.
              </p>
              <ul className="divide-y divide-gray-100 rounded border border-gray-100">
                {openings.map((opening) => (
                  <li key={opening.buildingId} className="flex items-baseline justify-between gap-3 px-3 py-1.5">
                    <span className="text-gray-700">
                      Opening · {opening.buildingName}
                      <span className="block text-[11px] text-gray-500">
                        As of {formatDay(opening.asOfDate)}
                        {opening.sourceLabel ? ` · ${opening.sourceLabel}` : opening.source === 'manual' ? ' · typed' : ''}
                      </span>
                    </span>
                    <span className="tabular-nums text-gray-900">{formatCurrency(opening.amount)}</span>
                  </li>
                ))}
                {openings.length > 1 ? (
                  <li className="flex items-baseline justify-between gap-3 px-3 py-1.5 font-medium">
                    <span className="text-gray-700">Opening total</span>
                    <span className="tabular-nums text-gray-900">{formatCurrency(openingTotal)}</span>
                  </li>
                ) : null}
              </ul>
            </>
          ) : (
            <p>
              The office sheet carries a typed-in previous total. The system has no payments from before{' '}
              {since ? since.periodLabel : 'its first cycle'}, so earlier money is not included
              {onSetOpening ? '. Use Set opening balance to import it from the sheet' : ''}. Open a cycle to check
              its collection.
            </p>
          )}
          {cycles.length === 0 ? (
            <p>No earlier cycle has a payment yet.</p>
          ) : (
            <ul className="divide-y divide-gray-100 rounded border border-gray-100">
              {cycles.map((cycle) => (
                <li key={cycle.monthKey} className="flex items-baseline justify-between gap-3 px-3 py-1.5">
                  <Link
                    href={`/admin/reports/apartment-records?month=${cycle.monthKey}`}
                    className="text-gray-700 hover:text-gray-900 hover:underline"
                    aria-current={cycle.monthKey === currentMonthKey ? 'page' : undefined}
                  >
                    {cycle.periodLabel}
                  </Link>
                  <span className="tabular-nums text-gray-900">{formatCurrency(cycle.cash)}</span>
                </li>
              ))}
            </ul>
          )}
          <p>
            Cheques (the hardware rental) are not in these totals, as on the sheet. To change what
            counts as collection, see Payments.
          </p>
        </div>
      </details>
    </TableCard>
  );
}
