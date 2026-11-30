'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog, FileDropzone, FormField, Input, Select } from '@/components/ui';
import { formatCurrency } from '@/lib/utils/formatCurrency';
import { useNotifications } from '@/hooks/useNotifications';
import { useAppDialog } from '@/hooks/useAppDialog';

interface Building {
  id: string;
  name: string;
}

interface SavedBalance {
  buildingId: string;
  buildingName: string;
  asOfDate: string;
  amount: number;
  source: 'sheet' | 'manual';
  sourceLabel: string | null;
}

interface PreviewItem {
  buildingId: string | null;
  buildingName: string | null;
  heading: string;
  amount: number;
  sheetCycle: number | null;
  sheetOverall: number | null;
  sheetAddsUp: boolean | null;
  row: number;
  coveredByOpening: number;
  existing: { amount: number; asOfDate: string } | null;
}

interface DraftRow {
  key: string;
  buildingId: string;
  amount: string;
  source: 'sheet' | 'manual';
  sourceLabel: string | null;
  sheet: PreviewItem | null;
  /** Payments the system holds up to the date, which this amount replaces. */
  covered: number | null;
}

let rowCounter = 0;
const nextKey = () => `row-${(rowCounter += 1)}`;

function formatDay(iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-PH', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * Sets the opening balance of the running collection, per apartment. It reads the sheet's
 * "Previous Total Collection" line or takes a typed amount, shows what it would replace, and
 * saves with its date and source. Nothing is saved until Save is pressed.
 */
export function OpeningBalanceDialog({
  isOpen,
  onClose,
  startDate,
  endDate,
  apartments,
  onSaved,
}: {
  isOpen: boolean;
  onClose: () => void;
  startDate: string;
  endDate: string;
  /** The apartments this page covers, so the list holds no unrelated buildings. */
  apartments: Building[];
  onSaved: () => void;
}) {
  const { showNotification } = useNotifications();
  const { confirm, dialog } = useAppDialog();
  const [loading, setLoading] = useState(false);
  const [balances, setBalances] = useState<SavedBalance[]>([]);
  const [asOfDate, setAsOfDate] = useState('');
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<File | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/reports/apartment-records/opening-balance?startDate=${startDate}`, {
        credentials: 'include',
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error || 'Could not load opening balances');
      setBalances(json.data.balances);
      setAsOfDate((current) => current || json.data.defaultAsOfDate || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load opening balances');
    } finally {
      setLoading(false);
    }
  }, [startDate]);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setRows([]);
    setFile(null);
    fileRef.current = null;
    setAsOfDate('');
    void load();
  }, [isOpen, load]);

  const coverageFor = useCallback(async (buildingId: string, date: string): Promise<number | null> => {
    if (!buildingId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    try {
      const response = await fetch('/api/reports/apartment-records/opening-balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ coverage: { buildingId, asOfDate: date } }),
      });
      const json = await response.json();
      return response.ok && json.success ? Number(json.data.coveredByOpening) : null;
    } catch {
      return null;
    }
  }, []);

  const readSheet = useCallback(
    async (target: File, date: string) => {
      setReading(true);
      setError(null);
      try {
        const form = new FormData();
        form.set('file', target);
        form.set('asOfDate', date);
        const response = await fetch('/api/reports/apartment-records/opening-balance', {
          method: 'POST',
          credentials: 'include',
          body: form,
        });
        const json = await response.json();
        if (!response.ok || !json.success) throw new Error(json.error || 'Could not read the sheet');
        const items = json.data.items as PreviewItem[];
        setRows((prev) => [
          ...prev.filter((row) => row.source !== 'sheet'),
          ...items.map<DraftRow>((item) => ({
            key: nextKey(),
            buildingId: item.buildingId || '',
            amount: String(item.amount),
            source: 'sheet',
            sourceLabel: target.name,
            sheet: item,
            covered: item.coveredByOpening,
          })),
        ]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not read the sheet');
      } finally {
        setReading(false);
      }
    },
    []
  );

  const onDateChange = (date: string) => {
    setAsOfDate(date);
    if (fileRef.current && /^\d{4}-\d{2}-\d{2}$/.test(date)) void readSheet(fileRef.current, date);
    rows
      .filter((row) => row.source === 'manual' && row.buildingId)
      .forEach((row) => {
        void coverageFor(row.buildingId, date).then((covered) =>
          setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, covered } : r)))
        );
      });
  };

  const updateRow = (key: string, patch: Partial<DraftRow>) =>
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const chooseBuilding = (row: DraftRow, buildingId: string) => {
    updateRow(row.key, { buildingId, covered: null });
    void coverageFor(buildingId, asOfDate).then((covered) => updateRow(row.key, { covered }));
  };

  const valid = (row: DraftRow) => {
    const amount = Number(row.amount);
    return Boolean(row.buildingId) && row.amount.trim() !== '' && Number.isFinite(amount) && amount >= 0;
  };
  const buildingIds = rows.map((row) => row.buildingId).filter(Boolean);
  const duplicate = buildingIds.length !== new Set(buildingIds).size;
  const canSave = rows.length > 0 && rows.every(valid) && !duplicate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate);

  const save = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch('/api/reports/apartment-records/opening-balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          startDate,
          endDate,
          items: rows.map((row) => ({
            buildingId: row.buildingId,
            amount: Number(row.amount),
            asOfDate,
            source: row.source,
            sourceLabel: row.sourceLabel,
          })),
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error || 'Could not save the opening balance');
      showNotification({
        type: 'success',
        title: json.message || 'Opening balance saved',
        message: 'Running collection now starts from it.',
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the opening balance');
      showNotification({
        type: 'error',
        title: 'Could not save the opening balance',
        message: err instanceof Error ? err.message : 'Try again.',
      });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (balance: SavedBalance) => {
    const ok = await confirm({
      title: 'Remove opening balance?',
      message: `${balance.buildingName} goes back to counting only the payments recorded in the system. You can import it again.`,
      confirmText: 'Remove',
      variant: 'danger',
    });
    if (!ok) return;
    setRemovingId(balance.buildingId);
    try {
      const response = await fetch(
        `/api/reports/apartment-records/opening-balance?buildingId=${balance.buildingId}&startDate=${startDate}&endDate=${endDate}`,
        { method: 'DELETE', credentials: 'include' }
      );
      const json = await response.json();
      if (!response.ok || !json.success) throw new Error(json.error || 'Could not remove it');
      showNotification({ type: 'success', title: 'Opening balance removed', message: balance.buildingName });
      onSaved();
      await load();
    } catch (err) {
      showNotification({
        type: 'error',
        title: 'Could not remove the opening balance',
        message: err instanceof Error ? err.message : 'Try again.',
      });
    } finally {
      setRemovingId(null);
    }
  };

  const usedIds = new Set(buildingIds);

  return (
    <>
      <Dialog
        isOpen={isOpen}
        onClose={() => {
          if (!saving) onClose();
        }}
        title="Opening balance"
        description="What each apartment collected before the system held payments. Running collection starts from it."
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void save()} isLoading={saving} disabled={!canSave}>
              {rows.length > 1 ? `Save ${rows.length} balances` : 'Save opening balance'}
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          {balances.length > 0 ? (
            <section aria-label="Opening balances already set">
              <h3 className="text-sm font-semibold text-gray-900">Already set</h3>
              <ul className="mt-2 divide-y divide-gray-100 rounded border border-gray-200 text-sm">
                {balances.map((balance) => (
                  <li key={balance.buildingId} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-gray-900">{balance.buildingName}</p>
                      <p className="text-xs text-gray-500">
                        As of {formatDay(balance.asOfDate)}
                        {balance.sourceLabel ? ` · ${balance.sourceLabel}` : balance.source === 'manual' ? ' · typed' : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="tabular-nums text-gray-900">{formatCurrency(balance.amount)}</span>
                      <button
                        type="button"
                        onClick={() => void remove(balance)}
                        disabled={removingId != null}
                        className="text-xs font-medium text-gray-500 hover:text-rose-600 disabled:opacity-50"
                      >
                        {removingId === balance.buildingId ? 'Removing…' : 'Remove'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <FormField
            label="Stands as of"
            htmlFor="opening-as-of"
            required
            hint="The last day before the first cycle the system holds. Payments up to this date are replaced by the opening balance; later ones add to it."
          >
            <Input
              id="opening-as-of"
              type="date"
              value={asOfDate}
              onChange={(event) => onDateChange(event.target.value)}
              disabled={loading}
            />
          </FormField>

          <section aria-label="Import from the sheet">
            <h3 className="text-sm font-semibold text-gray-900">Import from the sheet</h3>
            <p className="mt-0.5 text-xs text-gray-500">
              Reads the “Previous Total Collection” line under each apartment’s collection. Nothing is saved until you
              press Save.
            </p>
            <FileDropzone
              accept=".xlsx,.xlsm,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              label="Drop the apartment records sheet"
              hint=".xlsx or .csv, the same file you keep each cycle"
              disabled={reading || !asOfDate}
              onFiles={(files) => {
                const chosen = files[0];
                if (!chosen) return;
                setFile(chosen);
                fileRef.current = chosen;
                void readSheet(chosen, asOfDate);
              }}
              className="mt-2"
            />
            {reading ? <p className="mt-2 text-sm text-gray-500">Reading {file?.name}…</p> : null}
          </section>

          {rows.length > 0 ? (
            <section aria-label="Opening balances to save" className="space-y-3">
              {rows.map((row) => {
                const sheet = row.sheet;
                const typed = Number(row.amount);
                return (
                  <div key={row.key} className="rounded border border-gray-200 p-3">
                    <div className="grid gap-3 sm:grid-cols-[1fr_11rem_auto] sm:items-end">
                      <FormField label="Apartment" htmlFor={`opening-building-${row.key}`} required>
                        <Select
                          id={`opening-building-${row.key}`}
                          value={row.buildingId}
                          onChange={(event) => chooseBuilding(row, event.target.value)}
                        >
                          <option value="">Choose an apartment</option>
                          {apartments.map((building) => (
                            <option
                              key={building.id}
                              value={building.id}
                              disabled={usedIds.has(building.id) && building.id !== row.buildingId}
                            >
                              {building.name}
                            </option>
                          ))}
                        </Select>
                      </FormField>
                      <FormField label="Previous total" htmlFor={`opening-amount-${row.key}`} required>
                        <Input
                          id={`opening-amount-${row.key}`}
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.01"
                          value={row.amount}
                          onChange={(event) => updateRow(row.key, { amount: event.target.value })}
                        />
                      </FormField>
                      <button
                        type="button"
                        onClick={() => setRows((prev) => prev.filter((r) => r.key !== row.key))}
                        className="pb-2 text-xs font-medium text-gray-500 hover:text-gray-800"
                      >
                        Remove row
                      </button>
                    </div>

                    <div className="mt-2 space-y-1 text-xs text-gray-600">
                      {sheet ? (
                        <p>
                          Found under “{sheet.heading || 'no heading'}” on row {sheet.row} of {row.sourceLabel}.
                          {sheet.sheetCycle != null && sheet.sheetOverall != null
                            ? ` Sheet: ${formatCurrency(sheet.amount)} + ${formatCurrency(sheet.sheetCycle)} = ${formatCurrency(sheet.sheetOverall)}${
                                sheet.sheetAddsUp === false ? ' (does not add up)' : ''
                              }.`
                            : ''}
                        </p>
                      ) : null}
                      {sheet && !sheet.buildingId ? (
                        <p className="text-amber-700">
                          The apartment was not recognised from the heading. Choose it above.
                        </p>
                      ) : null}
                      {row.covered != null && row.covered > 0 ? (
                        <p>
                          The system already holds {formatCurrency(row.covered)} of payments up to{' '}
                          {formatDay(asOfDate)} for this apartment. They are counted inside this figure instead of on
                          top of it.
                        </p>
                      ) : null}
                      {sheet?.existing ? (
                        <p className="text-amber-700">
                          Replaces the balance already set: {formatCurrency(sheet.existing.amount)} as of{' '}
                          {formatDay(sheet.existing.asOfDate)}.
                        </p>
                      ) : null}
                      {row.amount.trim() !== '' && (!Number.isFinite(typed) || typed < 0) ? (
                        <p className="text-rose-600">Enter an amount of zero or more.</p>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {duplicate ? (
                <p className="text-sm text-rose-600">Each apartment can have one opening balance. Remove the extra row.</p>
              ) : null}
            </section>
          ) : null}

          <div>
            <button
              type="button"
              onClick={() => setRows((prev) => [...prev, { key: nextKey(), buildingId: '', amount: '', source: 'manual', sourceLabel: null, sheet: null, covered: null }])}
              className="text-sm font-medium text-purple-700 hover:underline"
            >
              Type an amount instead
            </button>
          </div>

          {error ? (
            <p role="alert" className="text-sm text-rose-600">
              {error}
            </p>
          ) : null}
        </div>
      </Dialog>
      {dialog}
    </>
  );
}
