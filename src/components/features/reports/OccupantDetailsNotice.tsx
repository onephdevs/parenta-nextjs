'use client';

import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { OccupantGap, OccupantsNeedingDetails } from '@/lib/apartment-occupant-gaps';

export interface OccupantDetailsItem {
  roomId: string;
  /** Unit as the office reads it, e.g. "Unit 5" or "Store". */
  unitLabel: string;
  buildingName: string;
  gaps: OccupantGap[];
}

const GAP_LABEL: Record<OccupantGap, string> = {
  name: 'Name',
  phone: 'Phone',
  email: 'Email',
};

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Occupied units that still have a stand-in name or no contact details. Each unit opens the
 * Set occupant dialog so the office can fill it in. Shown to the admin only, not when printing.
 */
export function OccupantDetailsNotice({
  summary,
  items,
  onSelect,
}: {
  summary: OccupantsNeedingDetails;
  items: OccupantDetailsItem[];
  onSelect: (roomId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();

  if (summary.total <= 0 || items.length === 0) return null;

  const headline =
    summary.missingName > 0
      ? `${plural(summary.missingName, 'unit still has', 'units still have')} a stand-in name`
      : `${plural(summary.total, 'unit needs', 'units need')} a phone or email`;
  const detail =
    summary.missingName > 0 && summary.missingContact > 0
      ? `${plural(summary.missingContact, 'unit is', 'units are')} missing a phone or email.`
      : 'Open a unit to enter the real occupant details.';

  return (
    <section
      aria-label="Occupant details needed"
      className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 print:hidden"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-start justify-between gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 focus-visible:ring-offset-1"
      >
        <span className="min-w-0">
          <span className="block font-medium">Occupant details needed</span>
          <span className="mt-0.5 block text-amber-800">
            {headline}. {detail}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 pt-0.5 text-xs font-medium text-amber-900">
          {open ? 'Hide units' : 'Show units'}
          <ChevronDown
            aria-hidden="true"
            className={`h-4 w-4 transition-transform ${open ? '' : '-rotate-90'}`}
          />
        </span>
      </button>

      {open ? (
        <ul id={listId} className="mt-3 grid gap-1.5 sm:grid-cols-2">
          {items.map((item) => (
            <li key={item.roomId}>
              <button
                type="button"
                onClick={() => onSelect(item.roomId)}
                aria-label={`Set occupant for ${item.unitLabel}, ${item.buildingName}. Needs ${item.gaps
                  .map((gap) => GAP_LABEL[gap].toLowerCase())
                  .join(', ')}.`}
                className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2 text-left text-gray-800 transition-colors hover:bg-amber-100/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 focus-visible:ring-offset-1"
              >
                <span className="min-w-0 truncate font-medium">
                  {item.unitLabel}
                  <span className="font-normal text-gray-500"> · {item.buildingName}</span>
                </span>
                <span className="flex shrink-0 flex-wrap justify-end gap-1">
                  {item.gaps.map((gap) => (
                    <span
                      key={gap}
                      className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${
                        gap === 'name'
                          ? 'bg-amber-100 text-amber-900 ring-amber-300'
                          : 'bg-gray-50 text-gray-600 ring-gray-200'
                      }`}
                    >
                      {GAP_LABEL[gap]}
                    </span>
                  ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
