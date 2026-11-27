'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Moon, Plus, Settings2, Sun } from 'lucide-react';
import { useNotifications } from '@/hooks/useNotifications';
import {
  ACTIVITY_CATEGORIES,
  CATEGORY_DEFAULTS,
  type ActivityCategory,
} from '@/lib/services/activity-taxonomy';
import type { AdminHomeSticky } from '@/lib/admin-home-stickies-shared';
import {
  DEFAULT_WIDGETS,
  WIDGETS_STORAGE_KEY,
  formatHomeClock,
  greetingForHour,
  readJson,
  writeJson,
  type HomeWidgetVisibility,
} from './home-utils';
import InquiryStatus from './InquiryStatus';
import HomeRecents from './HomeRecents';
import HomeStickies from './HomeStickies';
import PortfolioLedger from './PortfolioLedger';
import DashboardActionRail from './DashboardActionRail';

interface AdminHomeClientProps {
  firstName: string;
}

export default function AdminHomeClient({ firstName }: AdminHomeClientProps) {
  const { showError } = useNotifications();
  const [now, setNow] = useState(() => new Date());
  const [widgets, setWidgets] = useState<HomeWidgetVisibility>(DEFAULT_WIDGETS);
  const [hydrated, setHydrated] = useState(false);
  const [widgetsOpen, setWidgetsOpen] = useState(false);
  const [stickies, setStickies] = useState<AdminHomeSticky[]>([]);
  const [recentsFilter, setRecentsFilter] = useState<'all' | ActivityCategory>('all');
  const widgetsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setWidgets({ ...DEFAULT_WIDGETS, ...readJson(WIDGETS_STORAGE_KEY, DEFAULT_WIDGETS) });
    setHydrated(true);
  }, []);

  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    writeJson(WIDGETS_STORAGE_KEY, widgets);
  }, [hydrated, widgets]);

  useEffect(() => {
    const onPointer = (e: MouseEvent) => {
      if (!widgetsRef.current?.contains(e.target as Node)) setWidgetsOpen(false);
    };
    if (widgetsOpen) document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [widgetsOpen]);

  const loadStickies = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/home/stickies', { credentials: 'include' });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to load stickies');
      setStickies(json.data || []);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to load stickies');
    }
  }, [showError]);

  useEffect(() => {
    void loadStickies();
  }, [loadStickies]);

  const hour = now.getHours();
  const greeting = `${greetingForHour(hour)}, ${firstName || 'there'}.`;
  const isDay = hour >= 6 && hour < 18;

  const addSticky = async () => {
    try {
      const res = await fetch('/api/admin/home/stickies', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to add sticky');
      setStickies((prev) => [json.data, ...prev]);
      setWidgets((prev) => ({ ...prev, stickies: true }));
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to add sticky');
    }
  };

  const railButton =
    'inline-flex items-center gap-1.5 text-sm font-medium text-gray-500 transition hover:text-gray-900';

  const filterOptions = useMemo(
    () => ACTIVITY_CATEGORIES.map((key) => ({ key, label: CATEGORY_DEFAULTS[key].label })),
    []
  );

  return (
    <div className="min-h-full bg-[#FAFBFC] px-4 py-8 pb-20 sm:px-6 lg:px-10 lg:pb-8 lg:pr-16">
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-x-8 gap-y-2 lg:grid-cols-[minmax(0,1fr)_11.5rem]">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-gray-900 sm:text-3xl">{greeting}</h1>
          <p className="mt-1 flex items-center gap-2 text-sm text-gray-500">
            {isDay ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            {formatHomeClock(now)}
          </p>
        </header>
        <div className="relative mb-6 flex items-start justify-end" ref={widgetsRef}>
          <button type="button" className={railButton} onClick={() => setWidgetsOpen((o) => !o)}>
            <Settings2 className="h-4 w-4" />
            Manage widgets
          </button>
          {widgetsOpen && (
            <div className="absolute right-0 top-8 z-20 w-64 rounded-xl border border-gray-200 bg-white p-3 shadow-lg">
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-400">Visible on Home</p>
              {(
                [
                  ['quickLinks', 'Inquiry status'],
                  ['ledger', 'Portfolio ledger'],
                  ['recents', 'Recents'],
                  ['stickies', 'Your stickies'],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-sm text-gray-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={widgets[key]}
                    onChange={(e) => setWidgets((prev) => ({ ...prev, [key]: e.target.checked }))}
                    className="rounded border-gray-300 text-blue-600"
                  />
                  {label}
                </label>
              ))}
            </div>
          )}
        </div>

        {widgets.quickLinks && (
          <div className="mb-10 lg:col-span-2">
            <InquiryStatus />
          </div>
        )}

        {widgets.ledger && (
          <div className="mb-10 lg:col-span-2">
            <PortfolioLedger />
          </div>
        )}

        {widgets.recents && (
          <>
            <div className="mb-3 flex items-center justify-between gap-3 lg:col-span-2">
              <h2 className="text-lg font-semibold text-gray-900">Recents</h2>
              <select
                value={recentsFilter}
                onChange={(e) =>
                  setRecentsFilter(
                    e.target.value === 'all' ? 'all' : (e.target.value as ActivityCategory)
                  )
                }
                className="rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-600 shadow-sm"
              >
                <option value="all">All activity</option>
                {filterOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="mb-10 lg:col-span-2">
              <HomeRecents filter={recentsFilter} />
            </div>
          </>
        )}

        {widgets.stickies && (
          <>
            <h2 className="mb-3 text-lg font-semibold text-gray-900">Your stickies</h2>
            <div className="mb-3 flex items-start justify-end">
              <button type="button" className={railButton} onClick={() => void addSticky()}>
                <Plus className="h-4 w-4" />
                Add sticky
              </button>
            </div>
            <div className="lg:col-span-2">
              <HomeStickies stickies={stickies} onChange={setStickies} />
            </div>
          </>
        )}
      </div>

      <DashboardActionRail />
    </div>
  );
}
