'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { History } from 'lucide-react';
import type { ApartmentHistoryItem } from '@/lib/services/apartment-records-history';

type HistoryEntry = ApartmentHistoryItem;

function whenLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const mins = Math.floor((Date.now() - date.getTime()) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return date.toLocaleString('en-PH', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Who changed what on this billing cycle, newest first. Reads the activity log rows tagged
 * Apartment records, so it matches what the admin sees on the Activity page.
 */
export function ApartmentHistoryList({
  startDate,
  endDate,
  buildingId,
  roomId,
  refreshToken,
  limit = 8,
  padded = true,
  emptyText = 'No changes recorded for this cycle yet.',
}: {
  startDate: string;
  endDate: string;
  buildingId?: string | null;
  roomId?: string | null;
  /** Change this to reload, e.g. after a save. */
  refreshToken?: unknown;
  limit?: number;
  /** Horizontal padding for use inside a card. Turn off inside a panel that pads itself. */
  padded?: boolean;
  emptyText?: string;
}) {
  const [items, setItems] = useState<HistoryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const px = padded ? 'px-6' : 'px-0';

  useEffect(() => {
    let cancelled = false;
    // The log is written just after the response, so wait a moment before reading it back.
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ startDate, endDate, limit: String(limit) });
        if (buildingId) params.set('buildingId', buildingId);
        if (roomId) params.set('roomId', roomId);
        const response = await fetch(`/api/reports/apartment-records/history?${params}`, {
          credentials: 'include',
          cache: 'no-store',
        });
        const json = await response.json();
        if (cancelled) return;
        if (json.success) {
          setItems(json.data.items as HistoryEntry[]);
          setFailed(false);
        } else {
          setFailed(true);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    }, items === null ? 0 : 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // items is intentionally omitted: it only picks the first-load delay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate, buildingId, roomId, limit, refreshToken]);

  if (items === null && !failed) {
    return (
      <div className={`space-y-3 ${px} py-4`} aria-busy="true" aria-label="Loading history">
        {[1, 2, 3].map((n) => (
          <div key={n} className="h-9 animate-pulse rounded bg-gray-100" />
        ))}
      </div>
    );
  }

  if (failed && !items) {
    return <p className={`${px} py-4 text-sm text-gray-500`}>History could not be loaded. Reload the page to try again.</p>;
  }

  if (!items || items.length === 0) {
    return <p className={`${px} py-4 text-sm text-gray-500`}>{emptyText}</p>;
  }

  return (
    <ol className="divide-y divide-gray-100">
      {items.map((item) => (
        <li key={item.id} className={`${px} py-3`}>
          <p className="text-sm text-gray-900">{item.description}</p>
          {item.detail ? (
            <p
              className="mt-0.5 line-clamp-3 break-words text-xs text-gray-600"
              title={item.detail}
            >
              {item.detail}
            </p>
          ) : null}
          <p className="mt-0.5 text-xs text-gray-500">{whenLabel(item.createdAt)}</p>
        </li>
      ))}
    </ol>
  );
}

export function ApartmentHistoryAllLink() {
  return (
    <Link
      href="/admin/activity?source=apartment-records"
      className="inline-flex items-center gap-1.5 text-xs font-medium text-purple-700 hover:underline"
    >
      <History className="h-3.5 w-3.5" aria-hidden="true" />
      All history
    </Link>
  );
}
