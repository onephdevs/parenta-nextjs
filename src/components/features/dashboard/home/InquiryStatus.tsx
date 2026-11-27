'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { cachedJson } from '@/lib/client/cached-json';

interface InquiryCounts {
  total: number;
  fresh: number;
  inProgress: number;
  signed: number;
}

const TILES: Array<{ key: keyof InquiryCounts; label: string; hint: string }> = [
  { key: 'total', label: 'Total tickets', hint: 'All onboarding cards' },
  { key: 'fresh', label: 'New inquiry', hint: 'Awaiting a first look' },
  { key: 'inProgress', label: 'In progress', hint: 'Viewing through signature' },
  { key: 'signed', label: 'Lease signed', hint: 'Moved into Tenants' },
];

export default function InquiryStatus() {
  const [counts, setCounts] = useState<InquiryCounts | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const json = await cachedJson<{
          success: boolean;
          data?: { counts?: InquiryCounts };
          error?: string;
        }>('/api/pipeline/cards?board=onboarding&summary=1');
        if (!cancelled) setCounts(json.data?.counts || { total: 0, fresh: 0, inProgress: 0, signed: 0 });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load inquiries');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section aria-label="Inquiry status">
      <h2 className="mb-3 text-lg font-semibold text-gray-900">Inquiry status</h2>
      {error ? (
        <p className="text-sm text-rose-600">{error}</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {TILES.map((tile) => (
            <Link
              key={tile.key}
              href="/admin/tenants/inquiries"
              className="rounded-xl bg-white p-4 ring-1 ring-slate-200 transition hover:ring-slate-300"
            >
              <div className="text-[11px] uppercase tracking-wide text-slate-400">{tile.label}</div>
              <div className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
                {counts ? counts[tile.key] : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">{tile.hint}</div>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
