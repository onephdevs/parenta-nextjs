'use client';

import { useMemo } from 'react';
import { TableCard } from '@/components/ui';
import { formatCurrency } from '@/lib/utils/formatCurrency';
import type { ApartmentBuildingSheet, ApartmentExpenseItem } from '@/lib/apartment-records-types';
import {
  reconcileBuildingUtilities,
  type UtilityReconciliationLine,
} from '@/lib/apartment-utility-reconciliation';

const KIND_LABEL = { electricity: 'Electric', water: 'Water' } as const;

function DifferenceCell({ line }: { line: UtilityReconciliationLine }) {
  if (line.difference == null) {
    return <span className="text-gray-400">—</span>;
  }
  if (Math.abs(line.difference) < 0.005) {
    return <span className="text-gray-700">Matches</span>;
  }
  const over = line.difference > 0;
  return (
    <span className={over ? 'text-emerald-700' : 'text-rose-600'}>
      {over ? '+' : '−'}
      {formatCurrency(Math.abs(line.difference))}
    </span>
  );
}

/**
 * The provider's electric and water bill next to what the units were billed, per apartment. The
 * difference is the surplus (units billed more than the provider charged) or the amount the owner
 * absorbed. It is read straight from the sheet and expenses on screen, so it follows every edit.
 */
export function UtilityReconciliationCard({
  sheets,
  expenses,
}: {
  sheets: ApartmentBuildingSheet[];
  expenses: ApartmentExpenseItem[];
}) {
  const rows = useMemo(
    () =>
      sheets.map((sheet) => ({
        sheet,
        result: reconcileBuildingUtilities({
          buildingId: sheet.buildingId,
          billedElectric: sheet.electricTotal,
          billedWater: sheet.waterTotal,
          expenses,
        }),
      })),
    [sheets, expenses]
  );

  if (rows.length === 0) return null;

  const missingBill = rows.some(
    ({ result }) => result.electricity.providerBill == null || result.water.providerBill == null
  );

  return (
    <TableCard
      title="Utility bills vs billed"
      description="Provider bill against the amounts billed to units"
      className="print:break-inside-avoid"
    >
      <div className="px-6 py-3">
        <div
          className="grid grid-cols-[1fr_auto_auto_auto] items-baseline gap-x-4 gap-y-1.5 text-sm"
          role="table"
          aria-label="Utility bills against amounts billed to units"
        >
          <div role="row" className="contents text-[11px] font-medium uppercase tracking-wide text-gray-500">
            <span role="columnheader" />
            <span role="columnheader" className="text-right">Bill</span>
            <span role="columnheader" className="text-right">Billed</span>
            <span role="columnheader" className="text-right">Difference</span>
          </div>
          {rows.map(({ sheet, result }) => (
            <div key={sheet.buildingId} role="rowgroup" className="contents">
              <p
                role="row"
                className="col-span-4 mt-2 text-xs font-semibold uppercase tracking-wide text-gray-500 first:mt-0"
              >
                {sheet.shortName}
              </p>
              {([result.electricity, result.water] as const).map((line) => (
                <div role="row" key={line.kind} className="contents">
                  <span role="cell" className="text-gray-600">{KIND_LABEL[line.kind]}</span>
                  <span role="cell" className="text-right tabular-nums text-gray-900">
                    {line.providerBill == null ? '—' : formatCurrency(line.providerBill)}
                  </span>
                  <span role="cell" className="text-right tabular-nums text-gray-900">
                    {formatCurrency(line.billed)}
                  </span>
                  <span role="cell" className="text-right tabular-nums">
                    <DifferenceCell line={line} />
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
        {missingBill ? (
          <p className="mt-3 text-xs text-gray-500">
            A dash means no building bill is recorded for that cycle. Add it with Add expense, for
            example “Electric Bill Aprt-1 Balibago – June”, to compare.
          </p>
        ) : null}
      </div>
    </TableCard>
  );
}
