'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Wallet,
  Zap,
  Droplet,
  CheckCircle2,
  Receipt,
  PiggyBank,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Search,
  Download,
  type LucideIcon,
} from 'lucide-react';
import type {
  DashboardMoney,
  DashboardMoneyBreakdown,
  LedgerBuilding,
  MoneyBreakdownLine,
  PortfolioLedgerData,
  PropertyCardData,
  RentRollRow,
  RentRollStatus,
} from '@/lib/portfolio-ledger-types';
import { scopePortfolioLedger } from '@/lib/portfolio-ledger-scope';
import { cachedJson } from '@/lib/client/cached-json';

const NAVY = '#252A45';
const TEAL = '#39CCCC';

const peso = (n: number) =>
  `${n < 0 ? '-₱' : '₱'}${Math.abs(n).toLocaleString('en-PH', { maximumFractionDigits: 0 })}`;

function csvCell(value: string | number) {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function exportPeriodCsv(row: { property: string; period: string; money: DashboardMoney }) {
  const m = row.money;
  const lines = [
    [
      'Property',
      'Billing period',
      'Total collection',
      'Electricity expense',
      'Water expense',
      'Other expenses',
      'Total expenses',
      'Net income',
      'Deposit collected',
      'Deposit balance',
      'Cash allowance',
      'Cheque',
      'Grand total',
    ],
    [
      row.property,
      row.period,
      m.collection,
      m.electricityExpense,
      m.waterExpense,
      m.otherExpense,
      m.totalExpenses,
      m.netIncome,
      m.depositCollected,
      m.depositBalance,
      m.cashAllowance,
      m.cheque,
      m.grandTotal,
    ],
  ];
  const csv = lines.map((line) => line.map(csvCell).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `portfolio-${row.period.replace(/[^\w]+/g, '-').toLowerCase()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

const STATUS_STYLE: Record<
  RentRollStatus,
  { label: string; bg: string; text: string; ring: string }
> = {
  onTime: { label: 'On-time', bg: 'bg-emerald-50', text: 'text-emerald-700', ring: 'ring-emerald-200' },
  late: { label: 'Late', bg: 'bg-rose-50', text: 'text-rose-700', ring: 'ring-rose-200' },
  vacant: { label: 'Vacant', bg: 'bg-slate-100', text: 'text-slate-500', ring: 'ring-slate-200' },
  newTenant: { label: 'New tenant', bg: 'bg-amber-50', text: 'text-amber-700', ring: 'ring-amber-200' },
  atRisk: { label: 'At risk', bg: 'bg-rose-100', text: 'text-rose-800', ring: 'ring-rose-300' },
  moveOut: { label: 'Moved out', bg: 'bg-slate-100', text: 'text-slate-500', ring: 'ring-slate-200' },
};

export default function PortfolioLedger() {
  const [scope, setScope] = useState('ALL');
  const [month, setMonth] = useState('');
  const [data, setData] = useState<PortfolioLedgerData | null>(null);
  const [buildings, setBuildings] = useState<LedgerBuilding[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const hasLoadedRef = useRef(false);

  const load = useCallback(async (monthKey: string, silent = false) => {
    const requestId = ++requestIdRef.current;
    try {
      if (!silent) {
        setIsLoading(true);
        setError(null);
      }
      const params = new URLSearchParams();
      if (monthKey) params.set('month', monthKey);
      const json = await cachedJson<{ success: boolean; data: PortfolioLedgerData; error?: string }>(
        `/api/admin/dashboard/portfolio-ledger?${params.toString()}`
      );
      if (requestId !== requestIdRef.current) return;
      setData(json.data);
      if (Array.isArray(json.data?.buildings) && json.data.buildings.length > 0) {
        setBuildings(json.data.buildings);
      }
      if (!monthKey && json.data?.monthKey) setMonth(json.data.monthKey);
      hasLoadedRef.current = true;
      setError(null);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Failed to load ledger');
        setData(null);
      }
    } finally {
      if (!silent && requestId === requestIdRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(month, hasLoadedRef.current);
    const interval = setInterval(() => void load(month, true), 60_000);
    return () => clearInterval(interval);
  }, [load, month]);

  const view = useMemo(
    () => (data ? scopePortfolioLedger(data, scope === 'ALL' ? null : scope) : null),
    [data, scope]
  );

  if (isLoading && !view) {
    return (
      <div className="space-y-4">
        <div className="h-16 animate-pulse rounded-xl bg-white ring-1 ring-slate-200" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-white ring-1 ring-slate-200" />
          ))}
        </div>
      </div>
    );
  }

  if (error && !view) {
    return <p className="text-sm text-rose-600">{error}</p>;
  }

  if (!view) return null;

  const money = view.money;
  const propertyName =
    scope === 'ALL'
      ? 'All properties'
      : (buildings.length > 0 ? buildings : view.buildings).find((b) => b.id === scope)?.shortName ||
        'Property';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h2 className="text-2xl font-semibold tracking-tight text-slate-900">Portfolio overview</h2>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-500" htmlFor="ledger-property">
              Property
            </label>
            <select
              id="ledger-property"
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              className="min-w-[10.5rem] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-800 shadow-sm"
            >
              <option value="ALL">All properties</option>
              {(buildings.length > 0 ? buildings : view.buildings).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.shortName}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-500" htmlFor="ledger-month">
              Billing period
            </label>
            <select
              id="ledger-month"
              value={month || view.monthKey}
              onChange={(e) => setMonth(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-800 shadow-sm"
            >
              {(view.availableMonths.length > 0
                ? view.availableMonths
                : [{ value: view.monthKey, label: view.periodLabel }]
              ).map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={() =>
              exportPeriodCsv({
                property: propertyName,
                period: view.periodLabel,
                money,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-sm hover:bg-slate-50"
          >
            <Download className="h-4 w-4" />
            Export
          </button>
          <Link
            href="/admin/reports/apartment-records"
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-sm hover:bg-slate-50"
          >
            Apartment records
          </Link>
          <Link
            href="/admin/financial/payments/new"
            className="rounded-lg px-4 py-2 text-sm font-medium text-white shadow-sm"
            style={{ background: NAVY }}
          >
            Record Payment
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi
          icon={Wallet}
          label="Total collection"
          value={peso(money.collection)}
          sub="Rent, utilities, advance, deposits"
          tone="ink"
        />
        <Kpi
          icon={Zap}
          label="Electricity"
          value={peso(money.electricityExpense)}
          sub="Expense this period"
          tone="rose"
        />
        <Kpi
          icon={Droplet}
          label="Water"
          value={peso(money.waterExpense)}
          sub="Expense this period"
          tone="rose"
        />
        <Kpi
          icon={Receipt}
          label="Other expenses"
          value={peso(money.otherExpense)}
          sub="Everything except electric and water"
          tone="rose"
        />
        <Kpi
          icon={CheckCircle2}
          label="Net income"
          value={peso(money.netIncome)}
          sub="Collections − expenses"
          tone="emerald"
        />
        <Kpi
          icon={PiggyBank}
          label="Deposit collected"
          value={peso(money.depositCollected)}
          sub="Held for tenants this cycle"
          tone="amber"
        />
      </div>

      <MoneySummary
        money={money}
        periodLabel={view.periodLabel}
        breakdown={view.moneyBreakdown}
      />

      {view.properties.length > 0 && (
        <PropertyComparison properties={view.properties} selectedId={scope} />
      )}

      <RentRollTable rows={view.rentRoll} />
    </div>
  );
}

function breakdownLabel(lines: MoneyBreakdownLine[], line: MoneyBreakdownLine) {
  const apartments = new Set(lines.map((row) => row.buildingId).filter(Boolean));
  if (apartments.size > 1 && line.note && line.note !== line.label) return `${line.label} · ${line.note}`;
  return line.label;
}

function MoneyRow({
  label,
  value,
  sign,
  indent,
  strong,
  hint,
  lines,
  tone = 'light',
}: {
  label: string;
  value: number;
  sign?: '+' | '-';
  indent?: boolean;
  strong?: boolean;
  hint?: string;
  lines?: MoneyBreakdownLine[];
  tone?: 'light' | 'dark';
}) {
  const [open, setOpen] = useState(false);
  const parts = (lines || []).filter((row) => row.amount !== 0);
  const canOpen = parts.length > 0;
  const dark = tone === 'dark';
  const amount = (
    <span
      className={`shrink-0 font-mono text-sm tabular-nums ${
        dark
          ? 'text-slate-100'
          : strong
            ? 'font-semibold text-slate-900'
            : sign === '-'
              ? 'text-rose-600'
              : 'text-slate-800'
      }`}
    >
      {sign === '-' && value > 0 ? '−' : ''}
      {peso(value)}
    </span>
  );
  const text = (
    <span className="min-w-0 text-left">
      <span
        className={`block text-sm ${
          dark
            ? strong
              ? 'font-semibold text-white'
              : 'text-slate-200'
            : strong
              ? 'font-semibold text-slate-900'
              : 'text-slate-600'
        }`}
      >
        {label}
      </span>
      {hint ? (
        <span className={`block text-[11px] ${dark ? 'text-slate-400' : 'text-slate-400'}`}>{hint}</span>
      ) : null}
    </span>
  );

  return (
    <div className={strong && !dark ? 'border-t border-slate-200 pt-2.5' : undefined}>
      <div className={`flex items-baseline justify-between gap-3 py-1.5 ${indent ? 'pl-4' : ''}`}>
        {canOpen ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((current) => !current)}
            className="flex min-w-0 items-start gap-1.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            <ChevronDown
              aria-hidden
              className={`mt-0.5 h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''} ${
                dark ? 'text-slate-300' : 'text-slate-400'
              }`}
            />
            {text}
          </button>
        ) : (
          text
        )}
        {amount}
      </div>
      {open && canOpen ? (
        <ul className={`space-y-1 pb-1.5 ${indent ? 'pl-9' : 'pl-5'}`}>
          {parts.map((row, index) => (
            <li
              key={`${row.buildingId || 'all'}-${row.label}-${index}`}
              className={`flex items-baseline justify-between gap-3 text-xs ${
                dark ? 'text-slate-300' : 'text-slate-500'
              }`}
            >
              <span className="min-w-0">{breakdownLabel(parts, row)}</span>
              <span className={`shrink-0 font-mono tabular-nums ${sign === '-' && !dark ? 'text-rose-600' : ''}`}>
                {sign === '-' && row.amount > 0 ? '−' : ''}
                {peso(row.amount)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MoneySummary({
  money,
  periodLabel,
  breakdown,
}: {
  money: DashboardMoney;
  periodLabel: string;
  breakdown?: DashboardMoneyBreakdown;
}) {
  return (
    <div className="rounded-xl bg-white p-5 ring-1 ring-slate-200">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-lg font-semibold text-slate-900">Money summary</div>
          <div className="text-xs text-slate-500">
            Net income = collections − expenses. Same numbers as Apartment records for this period.
          </div>
        </div>
        <span className="rounded bg-slate-50 px-2 py-1 font-mono text-xs text-slate-500 ring-1 ring-slate-200">
          {periodLabel}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-lg bg-slate-50/60 px-4 py-2 ring-1 ring-slate-200">
          <MoneyRow
            label="Total collection"
            value={money.collection}
            hint="Rent, electric, water, advance and deposits"
            lines={breakdown?.collection}
          />
          <MoneyRow
            label="Electricity expense"
            value={money.electricityExpense}
            sign="-"
            indent
            lines={breakdown?.electricity}
          />
          <MoneyRow
            label="Water expense"
            value={money.waterExpense}
            sign="-"
            indent
            lines={breakdown?.water}
          />
          <MoneyRow
            label="Other expenses"
            value={money.otherExpense}
            sign="-"
            indent
            lines={breakdown?.other}
          />
          <MoneyRow label="Total expenses" value={money.totalExpenses} sign="-" />
          <MoneyRow
            label="Net income"
            value={money.netIncome}
            strong
            hint="Collections − expenses"
          />
          <MoneyRow
            label="Deposit collected"
            value={money.depositCollected}
            hint="Already inside Total collection"
            lines={breakdown?.depositCollected}
          />
          <MoneyRow
            label="Deposit balance"
            value={money.depositBalance}
            hint="Still held for tenants at cycle end"
            lines={breakdown?.depositBalance}
          />
        </div>
        <div className="rounded-lg p-4 text-white" style={{ background: NAVY }}>
          <div className="mb-1 text-xs text-slate-300">Grand total</div>
          <div className="font-mono text-2xl" style={{ color: TEAL }}>
            {peso(money.grandTotal)}
          </div>
          <div className="mt-1 text-[11px] leading-snug text-slate-300">
            Net income{money.cashAllowance !== 0 ? ' − cash allowance' : ''}
            {money.cheque !== 0 ? ' + cheque' : ''} (same as the sheet&apos;s Grand Total)
          </div>
          {(money.cashAllowance !== 0 || money.cheque !== 0) && (
            <dl className="mt-3 space-y-1 border-t border-white/10 pt-3 font-mono text-xs text-slate-200">
              <div className="flex justify-between gap-3">
                <dt>Net income</dt>
                <dd>{peso(money.netIncome)}</dd>
              </div>
              {money.cashAllowance !== 0 && (
                <div className="flex justify-between gap-3">
                  <dt>Less cash allowance</dt>
                  <dd>−{peso(money.cashAllowance)}</dd>
                </div>
              )}
              {money.cheque !== 0 && (
                <div className="flex justify-between gap-3">
                  <dt>Plus cheque</dt>
                  <dd>{peso(money.cheque)}</dd>
                </div>
              )}
            </dl>
          )}
          <div className="mt-3 border-t border-white/10 pt-2">
            <MoneyRow
              tone="dark"
              label="Previous collection"
              value={money.previousCollection}
              lines={breakdown?.previousCollection}
            />
            <MoneyRow
              tone="dark"
              label="This period"
              value={money.collection}
              lines={breakdown?.thisPeriod}
            />
            <MoneyRow
              tone="dark"
              label="Overall collection"
              value={money.overallCollection}
              strong
              lines={breakdown?.overallCollection}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
  sub,
  tone,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  sub: string;
  tone: 'ink' | 'emerald' | 'rose' | 'amber';
}) {
  const toneMap = { ink: NAVY, emerald: '#0F766E', rose: '#BE123C', amber: '#8A6A1F' };
  return (
    <div className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] uppercase tracking-wide text-slate-400">{label}</span>
        <Icon size={14} style={{ color: toneMap[tone] }} />
      </div>
      <div className="text-xl font-semibold text-slate-900">{value}</div>
      <div className="mt-0.5 text-[11px] text-slate-400">{sub}</div>
    </div>
  );
}

type PropertySortKey = 'name' | 'occupancy' | 'collection' | 'late';

function occupancyPct(property: PropertyCardData) {
  return property.totalUnits > 0 ? Math.round((property.occupied / property.totalUnits) * 100) : 0;
}

function PropertyComparison({
  properties,
  selectedId,
}: {
  properties: PropertyCardData[];
  selectedId: string;
}) {
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<PropertySortKey>('occupancy');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const showSearch = properties.length >= 5;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = q
      ? properties.filter(
          (p) => p.name.toLowerCase().includes(q) || p.shortName.toLowerCase().includes(q)
        )
      : [...properties];
    const dir = sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortKey === 'occupancy') cmp = occupancyPct(a) - occupancyPct(b);
      else if (sortKey === 'collection') cmp = a.collection - b.collection;
      else cmp = a.lateRate - b.lateRate || a.avgDaysLate - b.avgDaysLate;
      if (cmp === 0) cmp = a.name.localeCompare(b.name);
      return cmp * dir;
    });
    return rows;
  }, [properties, query, sortKey, sortDir]);

  const toggleSort = (key: PropertySortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(key);
    setSortDir(key === 'name' ? 'asc' : 'desc');
  };

  return (
    <div className="overflow-hidden rounded-xl bg-white ring-1 ring-slate-200">
      <div className="flex flex-wrap items-end justify-between gap-3 px-5 pb-3 pt-4">
        <div>
          <div className="text-lg font-semibold text-slate-900">By property</div>
          <p className="text-xs text-slate-500">
            This billing period · filter with the Property dropdown above
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-500 ring-1 ring-slate-200">
            {properties.length} {properties.length === 1 ? 'property' : 'properties'}
          </span>
          {showSearch && (
            <label className="relative">
              <span className="sr-only">Search properties</span>
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search"
                className="w-40 rounded-lg border border-slate-200 bg-white py-1.5 pl-7 pr-2.5 text-sm text-slate-800 placeholder:text-slate-400"
              />
            </label>
          )}
        </div>
      </div>

      <div className="max-h-[22rem] overflow-auto md:hidden">
        {filtered.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-slate-400">
            No properties match “{query.trim()}”
          </p>
        ) : (
          <ul className="divide-y divide-slate-50">
            {filtered.map((property) => {
              const pct = occupancyPct(property);
              const selected = selectedId === property.buildingId;
              const empty = property.totalUnits === 0;
              return (
                <li
                  key={property.buildingId}
                  className={`flex flex-col gap-1.5 px-5 py-3 ${
                    selected ? 'bg-slate-50' : ''
                  } ${empty ? 'opacity-60' : ''}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <span>
                      <span className="block text-sm font-medium text-slate-800">{property.name}</span>
                      <span className="block text-[11px] text-slate-400">
                        {property.totalUnits} {property.totalUnits === 1 ? 'unit' : 'units'}
                        {selected ? ' · filtered' : ''}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-xs text-slate-600">{pct}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${pct}%`,
                        background: pct >= 80 ? '#0F766E' : pct >= 50 ? NAVY : '#BE123C',
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-3 font-mono text-[11px] text-slate-500">
                    <span>
                      <span className="text-emerald-700">{property.occupied}</span> occ
                    </span>
                    <span>
                      <span className="text-rose-500">{property.vacant}</span> vac
                    </span>
                    <span>{peso(property.collection)}</span>
                    <span className={property.lateRate > 0 ? 'text-amber-700' : ''}>
                      {property.avgDaysLate}d · {property.lateRate}% late
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="hidden max-h-[22rem] overflow-auto md:block">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-white">
            <tr className="border-y border-slate-100 text-left text-[11px] uppercase tracking-wide text-slate-400">
              <SortHead
                label="Property"
                active={sortKey === 'name'}
                dir={sortDir}
                onClick={() => toggleSort('name')}
                className="px-5"
              />
              <SortHead
                label="Occupancy"
                active={sortKey === 'occupancy'}
                dir={sortDir}
                onClick={() => toggleSort('occupancy')}
              />
              <th className="px-2 py-2 font-medium">Occ / Vac</th>
              <SortHead
                label="Collected"
                active={sortKey === 'collection'}
                dir={sortDir}
                onClick={() => toggleSort('collection')}
                align="right"
              />
              <SortHead
                label="Late"
                active={sortKey === 'late'}
                dir={sortDir}
                onClick={() => toggleSort('late')}
                align="right"
                className="px-5"
              />
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-5 py-8 text-center text-sm text-slate-400">
                  No properties match “{query.trim()}”
                </td>
              </tr>
            ) : (
              filtered.map((property) => {
                const pct = occupancyPct(property);
                const selected = selectedId === property.buildingId;
                const empty = property.totalUnits === 0;
                return (
                  <tr
                    key={property.buildingId}
                    className={`border-b border-slate-50 last:border-0 ${
                      selected ? 'bg-slate-50' : ''
                    } ${empty ? 'opacity-60' : ''}`}
                  >
                    <td className="px-5 py-2.5">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-8 w-0.5 shrink-0 rounded-full ${selected ? 'bg-[#252A45]' : 'bg-transparent'}`}
                          aria-hidden
                        />
                        <span>
                          <span className="block font-medium text-slate-800">{property.name}</span>
                          <span className="block text-[11px] text-slate-400">
                            {property.totalUnits} {property.totalUnits === 1 ? 'unit' : 'units'}
                            {selected ? ' · filtered' : ''}
                          </span>
                        </span>
                      </div>
                    </td>
                    <td className="px-2 py-2.5">
                      <div className="flex min-w-[7.5rem] items-center gap-2">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${pct}%`,
                              background: pct >= 80 ? '#0F766E' : pct >= 50 ? NAVY : '#BE123C',
                            }}
                          />
                        </div>
                        <span className="w-8 shrink-0 font-mono text-xs text-slate-600">{pct}%</span>
                      </div>
                    </td>
                    <td className="px-2 py-2.5 font-mono text-xs">
                      <span className="text-emerald-700">{property.occupied}</span>
                      <span className="text-slate-300"> / </span>
                      <span className="text-rose-500">{property.vacant}</span>
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono text-xs text-slate-700">
                      {peso(property.collection)}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono text-xs">
                      <span className={property.lateRate > 0 ? 'text-amber-700' : 'text-slate-400'}>
                        {property.avgDaysLate}d · {property.lateRate}%
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SortHead({
  label,
  active,
  dir,
  onClick,
  align = 'left',
  className = 'px-2',
}: {
  label: string;
  active: boolean;
  dir: 'asc' | 'desc';
  onClick: () => void;
  align?: 'left' | 'right';
  className?: string;
}) {
  const Icon = !active ? null : dir === 'asc' ? ChevronUp : ChevronDown;
  return (
    <th className={`${className} py-2 font-medium`}>
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex items-center gap-0.5 uppercase tracking-wide hover:text-slate-700 ${
          align === 'right' ? 'w-full justify-end' : ''
        } ${active ? 'text-slate-700' : ''}`}
      >
        {label}
        {Icon ? <Icon size={12} /> : null}
      </button>
    </th>
  );
}

function StatusFilter({
  options,
  selected,
  onChange,
}: {
  options: RentRollStatus[];
  selected: RentRollStatus[];
  onChange: (next: RentRollStatus[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const active = selected.filter((key) => options.includes(key));

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-1.5 text-sm shadow-sm ${
          open || active.length > 0
            ? 'border-slate-900 text-slate-900'
            : 'border-slate-200 text-slate-700 hover:bg-slate-50'
        }`}
      >
        <span className={`h-2 w-2 rounded-full ${active.length > 0 ? 'bg-slate-900' : 'bg-slate-300'}`} />
        Status
        {active.length > 0 ? <span className="text-slate-500">{active.length}</span> : null}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Status"
          className="absolute right-0 z-30 mt-2 w-72 rounded-xl bg-white p-3 shadow-lg ring-1 ring-slate-200"
        >
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="text-sm font-semibold text-slate-900">Status</div>
            <button
              type="button"
              onClick={() => onChange([])}
              disabled={active.length === 0}
              className="text-xs font-medium text-slate-700 hover:text-slate-900 disabled:text-slate-300"
            >
              Clear
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {options.map((key) => {
              const style = STATUS_STYLE[key];
              const on = active.includes(key);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    onChange(on ? active.filter((item) => item !== key) : [...active, key])
                  }
                  className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${style.bg} ${style.text} ${
                    on ? 'ring-2 ring-slate-900' : style.ring
                  }`}
                >
                  {style.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function RentRollTable({ rows }: { rows: RentRollRow[] }) {
  const [query, setQuery] = useState('');
  const [selectedStatuses, setSelectedStatuses] = useState<RentRollStatus[]>([]);

  const statusOptions = useMemo(
    () => (Object.keys(STATUS_STYLE) as RentRollStatus[]).filter((key) => rows.some((row) => row.status === key)),
    [rows]
  );
  const activeStatuses = useMemo(
    () => selectedStatuses.filter((key) => statusOptions.includes(key)),
    [selectedStatuses, statusOptions]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (activeStatuses.length > 0 && !activeStatuses.includes(row.status)) return false;
      if (!q) return true;
      return (
        row.unit.toLowerCase().includes(q) ||
        row.shortName.toLowerCase().includes(q) ||
        row.buildingName.toLowerCase().includes(q)
      );
    });
  }, [activeStatuses, query, rows]);

  const needsScroll = filtered.length > 12;
  const filteredCount =
    filtered.length === rows.length
      ? `${rows.length} ${rows.length === 1 ? 'unit' : 'units'}`
      : `${filtered.length} of ${rows.length} units`;

  return (
    <div className="relative h-fit w-full self-start rounded-xl bg-white pb-4 ring-1 ring-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-4">
        <div>
          <div className="text-lg font-semibold text-slate-900">By unit</div>
          <p className="text-xs text-slate-500">{filteredCount}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Search units</span>
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search unit"
              className="w-40 rounded-lg border border-slate-200 bg-white py-1.5 pl-7 pr-2.5 text-sm text-slate-800 shadow-sm placeholder:text-slate-400"
            />
          </label>
          <StatusFilter options={statusOptions} selected={activeStatuses} onChange={setSelectedStatuses} />
          <Link
            href="/admin/properties"
            className="flex items-center gap-0.5 text-xs text-slate-400 hover:text-slate-700"
          >
            View all units <ChevronRight size={13} />
          </Link>
        </div>
      </div>
      <div className={needsScroll ? 'max-h-[32rem] overflow-auto' : undefined}>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-y border-slate-100 text-left text-[11px] uppercase tracking-wide text-slate-400">
              <th className="px-5 py-2 font-medium">Unit</th>
              <th className="px-2 py-2 font-medium">Status</th>
              <th className="px-2 py-2 font-medium">Due</th>
              <th className="px-2 py-2 font-medium">Paid</th>
              <th className="px-2 py-2 font-medium text-right">Amount</th>
              <th className="px-5 py-2 font-medium text-right">Utilities</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-5 py-8 text-center text-sm text-slate-400">
                  {rows.length === 0 ? 'No units in this view' : 'No units match this filter'}
                </td>
              </tr>
            ) : (
              filtered.map((r) => {
                const s = STATUS_STYLE[r.status];
                return (
                  <tr key={r.roomId} className="border-b border-slate-50 last:border-0 hover:bg-slate-50/60">
                    <td className="px-5 py-2.5">
                      <Link href={r.href} className="font-medium text-slate-800 hover:underline">
                        {r.unit}
                      </Link>
                      <div className="text-[11px] text-slate-400">{r.shortName}</div>
                    </td>
                    <td className="px-2 py-2.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${s.bg} ${s.text} ${s.ring}`}
                      >
                        {s.label}
                        {r.daysLate != null && r.daysLate > 0 ? ` · ${r.daysLate}d` : ''}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 font-mono text-xs text-slate-500">{r.due || '—'}</td>
                    <td className="px-2 py-2.5 font-mono text-xs text-slate-500">{r.paidDate || '—'}</td>
                    <td className="px-2 py-2.5 text-right font-mono text-xs text-slate-700">
                      {r.amount !== 0 ? peso(r.amount) : '—'}
                    </td>
                    <td className="px-5 py-2.5 text-right text-[11px] text-slate-400">
                      {r.elec != null || r.water != null ? (
                        <span className="inline-flex items-center justify-end gap-1 font-mono">
                          {r.elec != null && (
                            <>
                              <Zap size={10} />
                              {Math.round(r.elec)}
                            </>
                          )}
                          {r.elec != null && r.water != null ? ' · ' : ''}
                          {r.water != null && (
                            <>
                              <Droplet size={10} />
                              {Math.round(r.water)}
                            </>
                          )}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
