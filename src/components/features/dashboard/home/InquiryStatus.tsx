'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { PipelineCard } from '@/types/database';

interface InquiryCounts {
  total: number;
  fresh: number;
  inProgress: number;
  signed: number;
}

function countCards(cards: PipelineCard[]): InquiryCounts {
  let fresh = 0;
  let inProgress = 0;
  let signed = 0;
  for (const card of cards) {
    if (card.stageIsWon || card.stageSlug === 'lease_signed') {
      signed += 1;
    } else if (card.stageSlug === 'new_inquiry') {
      fresh += 1;
    } else if (card.cardStatus === 'open' && card.stageSlug !== 'lost') {
      inProgress += 1;
    }
  }
  return { total: cards.length, fresh, inProgress, signed };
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
        const res = await fetch('/api/pipeline/cards?board=onboarding', { credentials: 'include' });
        const json = await res.json();
        if (!res.ok || !json.success) throw new Error(json.error || 'Failed to load inquiries');
        if (!cancelled) setCounts(countCards(json.data?.cards || []));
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
