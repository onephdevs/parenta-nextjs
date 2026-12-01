'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ClipboardList, Download } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { ApartmentRecordsExportFormat } from '@/lib/apartment-records-export';

export function apartmentRecordsExportUrl(
  format: ApartmentRecordsExportFormat,
  monthKey: string,
  buildingId: string | null
): string {
  const params = new URLSearchParams({ month: monthKey, format });
  if (buildingId) params.set('buildingId', buildingId);
  return `/api/reports/apartment-records/export?${params.toString()}`;
}

export function apartmentStatusReportUrl(monthKey: string, buildingId: string | null): string {
  const params = new URLSearchParams({ month: monthKey });
  if (buildingId) params.set('buildingId', buildingId);
  return `/admin/reports/apartment-records/status?${params.toString()}`;
}

interface ExportOption {
  format: ApartmentRecordsExportFormat;
  label: string;
  hint: string;
}

const RECORD_OPTIONS: ExportOption[] = [
  { format: 'csv', label: 'Records (CSV)', hint: 'Opens in Excel or Google Sheets' },
  { format: 'pdf', label: 'Records (PDF)', hint: 'A printable copy to keep as a backup' },
];

const STATUS_OPTIONS: ExportOption[] = [
  { format: 'status-csv', label: 'Status report (CSV)', hint: 'Units grouped by status' },
  { format: 'status-pdf', label: 'Status report (PDF)', hint: 'For corporate review' },
];

/**
 * "Export" menu and "Status report" link for the Apartment records header.
 * Downloads come from /api/reports/apartment-records/export for the period and apartment on screen.
 */
export function ApartmentRecordsExportMenu({
  monthKey,
  periodLabel,
  buildingId,
}: {
  monthKey: string;
  periodLabel: string;
  /** The apartment chosen on the page. Null means all apartments. */
  buildingId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        wrapRef.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const renderOptions = (options: ExportOption[]) =>
    options.map((option) => (
      <a
        key={option.format}
        href={apartmentRecordsExportUrl(option.format, monthKey, buildingId)}
        download
        role="menuitem"
        onClick={() => setOpen(false)}
        className="block rounded-md px-3 py-2 text-sm text-gray-900 hover:bg-gray-50 focus-visible:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900"
      >
        <span className="block font-medium">{option.label}</span>
        <span className="block text-xs text-gray-500">{option.hint}</span>
      </a>
    ));

  return (
    <>
      <Link href={apartmentStatusReportUrl(monthKey, buildingId)}>
        <Button variant="outline" size="sm" leftIcon={<ClipboardList className="h-4 w-4" />}>
          Status report
        </Button>
      </Link>
      <div ref={wrapRef} className="relative">
        <Button
          type="button"
          variant="outline"
          size="sm"
          leftIcon={<Download className="h-4 w-4" />}
          rightIcon={<ChevronDown className="h-4 w-4" />}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => setOpen((value) => !value)}
        >
          Export
        </Button>
        {open ? (
          <div
            id={menuId}
            role="menu"
            aria-label={`Export ${periodLabel}`}
            className="absolute right-0 z-30 mt-1 w-64 rounded-lg border border-gray-200 bg-white p-1 shadow-lg"
          >
            <p className="px-3 pb-1 pt-2 text-xs font-medium uppercase tracking-wide text-gray-500">
              {periodLabel}
            </p>
            {renderOptions(RECORD_OPTIONS)}
            <div className="my-1 border-t border-gray-100" role="separator" />
            {renderOptions(STATUS_OPTIONS)}
          </div>
        ) : null}
      </div>
    </>
  );
}
