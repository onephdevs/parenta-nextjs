'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Pencil, SlidersHorizontal, X } from 'lucide-react';
import { sheetMenuItemClass } from './ApartmentRecordsExportMenu';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui';
import { useNotifications } from '@/hooks/useNotifications';
import {
  defaultUtilityRates,
  parseUtilityRate,
  parseUtilityRateBook,
  ratesForBuildings,
  resolvePeriodRateMap,
  type UtilityKindRates,
  type UtilityRateBuilding,
} from '@/lib/apartment-utility-rates';

type RateFieldKey =
  | 'rent'
  | 'water'
  | 'electric'
  | 'securityDeposit'
  | 'advanceDeposit'
  | 'utilityDeposit';

interface DraftRow {
  id: string;
  shortName: string;
  name?: string;
  rent: string;
  water: string;
  electric: string;
  securityDeposit: string;
  advanceDeposit: string;
  utilityDeposit: string;
}

function amountText(value: number, fallback: number): string {
  return String(value > 0 ? value : fallback);
}

function toDraft(buildings: UtilityRateBuilding[], rates: Record<string, UtilityKindRates>): DraftRow[] {
  return ratesForBuildings(buildings, rates).map((row) => {
    const named = defaultUtilityRates(`${row.shortName} ${row.name ?? ''}`);
    return {
      id: row.id,
      shortName: row.shortName,
      name: row.name,
      rent: amountText(row.rent, named.rent),
      water: amountText(row.water, named.water),
      electric: amountText(row.electric, named.electric),
      securityDeposit: amountText(row.securityDeposit, named.securityDeposit),
      advanceDeposit: amountText(row.advanceDeposit, named.advanceDeposit),
      utilityDeposit: amountText(row.utilityDeposit, named.utilityDeposit),
    };
  });
}

function isMissingAmount(value: string): boolean {
  const amount = parseUtilityRate(value);
  return amount == null || amount === 0;
}

/**
 * Config beside Print. Opens a side panel whose Rates section lists each apartment
 * with rent, utilities, and move-in deposits for the billing period on screen.
 */
export function UtilityConfigButton({
  buildings,
  monthKey,
  periodLabel,
  rates,
  onRates,
  appearance = 'button',
}: {
  buildings: UtilityRateBuilding[];
  monthKey: string;
  periodLabel: string;
  rates: Record<string, UtilityKindRates>;
  onRates: (rates: Record<string, UtilityKindRates>) => void;
  /** `item` sits inside the Sheet menu. `button` is the standalone header control. */
  appearance?: 'button' | 'item';
}) {
  const { showNotification } = useNotifications();
  const [open, setOpen] = useState(false);
  const [slidIn, setSlidIn] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [rows, setRows] = useState<DraftRow[]>([]);
  const savingRef = useRef(false);
  const confirmOpenRef = useRef(false);
  const editingIdRef = useRef<string | null>(null);
  savingRef.current = saving;
  confirmOpenRef.current = confirmOpen;
  editingIdRef.current = editingId;

  const editingRow = editingId ? rows.find((row) => row.id === editingId) ?? null : null;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) {
      setSlidIn(false);
      return;
    }
    const frame = requestAnimationFrame(() => setSlidIn(true));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || savingRef.current) return;
      if (confirmOpenRef.current) {
        setConfirmOpen(false);
        return;
      }
      if (editingIdRef.current) {
        setRows(toDraft(buildings, rates));
        setFieldError(null);
        setEditingId(null);
        return;
      }
      setOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, buildings, rates]);

  const close = useCallback(() => {
    if (savingRef.current) return;
    if (confirmOpenRef.current) {
      setConfirmOpen(false);
      return;
    }
    setOpen(false);
  }, []);

  const openPanel = () => {
    setRows(toDraft(buildings, rates));
    setFieldError(null);
    setEditingId(null);
    setCollapsedIds([]);
    setConfirmOpen(false);
    setOpen(true);
  };

  const startEditing = (id: string) => {
    setFieldError(null);
    setCollapsedIds((current) => current.filter((rowId) => rowId !== id));
    setEditingId(id);
  };

  const cancelEditing = () => {
    if (savingRef.current) return;
    setRows(toDraft(buildings, rates));
    setFieldError(null);
    setConfirmOpen(false);
    setEditingId(null);
  };

  const toggleCollapsed = (id: string) => {
    if (editingId === id) return;
    setCollapsedIds((current) =>
      current.includes(id) ? current.filter((rowId) => rowId !== id) : [...current, id]
    );
  };

  const applyDefaults = () => {
    if (!editingId) return;
    setFieldError(null);
    setRows((current) =>
      current.map((row) => {
        if (row.id !== editingId) return row;
        const defaults = defaultUtilityRates(`${row.shortName} ${row.name ?? ''}`);
        return {
          ...row,
          rent: String(defaults.rent || row.rent),
          water: String(defaults.water || row.water),
          electric: String(defaults.electric || row.electric),
          securityDeposit: String(defaults.securityDeposit || row.securityDeposit),
          advanceDeposit: String(defaults.advanceDeposit || row.advanceDeposit),
          utilityDeposit: String(defaults.utilityDeposit || row.utilityDeposit),
        };
      })
    );
  };

  const updateRow = (id: string, field: RateFieldKey, value: string) => {
    if (editingId !== id) return;
    setFieldError(null);
    setRows((current) => current.map((row) => (row.id === id ? { ...row, [field]: value } : row)));
  };

  const buildApartmentPayload = (
    row: DraftRow
  ): (UtilityKindRates & { buildingId: string }) | null => {
    const rent = parseUtilityRate(row.rent);
    const water = parseUtilityRate(row.water);
    const electric = parseUtilityRate(row.electric);
    const securityDeposit = parseUtilityRate(row.securityDeposit);
    const advanceDeposit = parseUtilityRate(row.advanceDeposit);
    const utilityDeposit = parseUtilityRate(row.utilityDeposit);
    if (
      rent == null ||
      water == null ||
      electric == null ||
      securityDeposit == null ||
      advanceDeposit == null ||
      utilityDeposit == null ||
      rent === 0 ||
      water === 0 ||
      electric === 0 ||
      securityDeposit === 0 ||
      advanceDeposit === 0 ||
      utilityDeposit === 0
    ) {
      setFieldError(
        `Enter rent, water, electric, and deposit amounts for ${row.shortName}. This period cannot be 0.`
      );
      return null;
    }
    return {
      buildingId: row.id,
      rent,
      water,
      electric,
      securityDeposit,
      advanceDeposit,
      utilityDeposit,
    };
  };

  const requestSave = () => {
    if (!editingRow || saving) return;
    if (!buildApartmentPayload(editingRow)) return;
    setConfirmOpen(true);
  };

  const confirmSave = async () => {
    if (!editingRow) {
      setConfirmOpen(false);
      return;
    }
    const payload = buildApartmentPayload(editingRow);
    if (!payload) {
      setConfirmOpen(false);
      return;
    }

    setSaving(true);
    try {
      const response = await fetch('/api/reports/apartment-records/utility-rates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monthKey, rates: [payload] }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || json.success === false) {
        throw new Error(json.error || 'Could not save apartment rates');
      }
      const book = parseUtilityRateBook({
        periods: { [monthKey]: json.period ?? {} },
        shared: json.shared ?? {},
      });
      onRates(resolvePeriodRateMap(buildings, book, monthKey));
      showNotification({
        type: 'success',
        title: 'Rates saved',
        message: `${editingRow.shortName} defaults now apply to ${periodLabel}.`,
      });
      setConfirmOpen(false);
      setEditingId(null);
    } catch (err) {
      setConfirmOpen(false);
      showNotification({
        type: 'error',
        title: 'Could not save rates',
        message: err instanceof Error ? err.message : 'Could not save apartment rates',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {appearance === 'item' ? (
        <button
          type="button"
          role="menuitem"
          className={sheetMenuItemClass}
          onClick={openPanel}
          aria-haspopup="dialog"
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0 text-gray-500" aria-hidden />
          Utility rates
        </button>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          leftIcon={<SlidersHorizontal className="h-4 w-4" />}
          onClick={openPanel}
          aria-haspopup="dialog"
        >
          Utility rates
        </Button>
      )}
      {open && mounted
        ? createPortal(
            <div className="fixed inset-0 z-[110] overflow-hidden">
              <div
                className={`absolute inset-0 bg-gray-900/50 transition-opacity duration-300 lg:left-64 ${
                  slidIn ? 'opacity-100' : 'opacity-0'
                }`}
                onClick={close}
                aria-hidden="true"
              />
              <div className="pointer-events-none absolute inset-y-0 left-0 right-0 flex justify-end lg:left-64">
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="utility-config-title"
                  className={`pointer-events-auto relative flex h-full w-full max-w-md flex-col bg-white shadow-2xl transition-transform duration-300 ease-out ${
                    slidIn ? 'translate-x-0' : 'translate-x-full'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-5 py-4">
                    <div className="min-w-0">
                      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                        {periodLabel}
                      </p>
                      <h2 id="utility-config-title" className="mt-1 text-lg font-semibold text-gray-900">
                        Config
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={close}
                      className="rounded-md p-1 text-gray-400 hover:text-gray-700"
                      aria-label="Close"
                      disabled={saving}
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>

                  <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5">
                    <section>
                      <h3 className="text-sm font-semibold text-gray-900">Rates</h3>
                      <p className="mt-0.5 text-xs text-gray-500">
                        Default rent, utilities, and move-in deposits for this billing period. A unit with
                        no amount uses these, so the period does not show 0. Deposit defaults also fill
                        Set occupant.
                      </p>
                      {rows.length === 0 ? (
                        <p className="mt-4 text-sm text-gray-600">No apartments to configure yet.</p>
                      ) : (
                        <ul className="mt-4 space-y-3">
                          {rows.map((row) => {
                            const isEditing = editingId === row.id;
                            const isCollapsed = collapsedIds.includes(row.id) && !isEditing;
                            const fieldsDisabled = !isEditing || saving;
                            const showErrors = Boolean(fieldError) && isEditing;
                            return (
                              <li key={row.id} className="rounded-lg border border-gray-200">
                                <div className="flex items-center gap-2 px-3 py-2.5">
                                  <button
                                    type="button"
                                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900"
                                    aria-expanded={!isCollapsed}
                                    aria-controls={`apartment-rates-${row.id}`}
                                    onClick={() => toggleCollapsed(row.id)}
                                  >
                                    <ChevronDown
                                      aria-hidden
                                      className={`h-4 w-4 shrink-0 text-gray-500 transition-transform ${
                                        isCollapsed ? '-rotate-90' : ''
                                      }`}
                                    />
                                    <span className="truncate text-sm font-medium text-gray-900">
                                      {row.shortName}
                                    </span>
                                  </button>
                                  {!editingId ? (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      leftIcon={<Pencil className="h-3.5 w-3.5" />}
                                      onClick={() => startEditing(row.id)}
                                    >
                                      Edit
                                    </Button>
                                  ) : null}
                                </div>
                                {!isCollapsed ? (
                                  <div
                                    id={`apartment-rates-${row.id}`}
                                    className="space-y-3 border-t border-gray-100 px-3 pb-3 pt-3"
                                  >
                                    <RateField
                                      label="Rent"
                                      apartment={row.shortName}
                                      value={row.rent}
                                      disabled={fieldsDisabled}
                                      invalid={showErrors && isMissingAmount(row.rent)}
                                      onChange={(value) => updateRow(row.id, 'rent', value)}
                                    />
                                    <div className="grid grid-cols-2 gap-3">
                                      <RateField
                                        label="Water"
                                        apartment={row.shortName}
                                        value={row.water}
                                        disabled={fieldsDisabled}
                                        invalid={showErrors && isMissingAmount(row.water)}
                                        onChange={(value) => updateRow(row.id, 'water', value)}
                                      />
                                      <RateField
                                        label="Electric"
                                        apartment={row.shortName}
                                        value={row.electric}
                                        disabled={fieldsDisabled}
                                        invalid={showErrors && isMissingAmount(row.electric)}
                                        onChange={(value) => updateRow(row.id, 'electric', value)}
                                      />
                                    </div>
                                    <div className="space-y-3 border-t border-gray-100 pt-3">
                                      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                                        Move-in deposits
                                      </p>
                                      <RateField
                                        label="Security deposit"
                                        apartment={row.shortName}
                                        value={row.securityDeposit}
                                        required
                                        hint="Kept for the tenant and returned when they move out."
                                        disabled={fieldsDisabled}
                                        invalid={showErrors && isMissingAmount(row.securityDeposit)}
                                        onChange={(value) =>
                                          updateRow(row.id, 'securityDeposit', value)
                                        }
                                      />
                                      <RateField
                                        label="Advance deposit"
                                        apartment={row.shortName}
                                        value={row.advanceDeposit}
                                        required
                                        hint="Rent paid ahead of time."
                                        disabled={fieldsDisabled}
                                        invalid={showErrors && isMissingAmount(row.advanceDeposit)}
                                        onChange={(value) =>
                                          updateRow(row.id, 'advanceDeposit', value)
                                        }
                                      />
                                      <RateField
                                        label="Utility deposit"
                                        apartment={row.shortName}
                                        value={row.utilityDeposit}
                                        required
                                        hint="Held for water and electricity."
                                        disabled={fieldsDisabled}
                                        invalid={showErrors && isMissingAmount(row.utilityDeposit)}
                                        onChange={(value) =>
                                          updateRow(row.id, 'utilityDeposit', value)
                                        }
                                      />
                                    </div>
                                  </div>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                      {fieldError ? (
                        <p role="alert" className="mt-3 text-sm text-red-600">
                          {fieldError}
                        </p>
                      ) : null}
                    </section>
                  </div>

                  <div className="flex items-center justify-end gap-2 border-t border-gray-200 px-5 py-4">
                    {editingId ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={applyDefaults}
                          disabled={saving}
                        >
                          Use defaults
                        </Button>
                        <Button type="button" variant="outline" onClick={cancelEditing} disabled={saving}>
                          Cancel
                        </Button>
                        <Button type="button" onClick={requestSave} disabled={saving}>
                          Save
                        </Button>
                      </>
                    ) : (
                      <Button type="button" variant="outline" onClick={close}>
                        Close
                      </Button>
                    )}
                  </div>

                  {confirmOpen && editingRow ? (
                    <div className="absolute inset-0 z-30 flex items-center justify-center bg-gray-900/40 p-5">
                      <div
                        role="alertdialog"
                        aria-modal="true"
                        aria-labelledby="utility-rates-confirm-title"
                        aria-describedby="utility-rates-confirm-desc"
                        className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl ring-1 ring-gray-200"
                      >
                        <h3
                          id="utility-rates-confirm-title"
                          className="text-base font-semibold text-gray-900"
                        >
                          Save {editingRow.shortName} rates?
                        </h3>
                        <p id="utility-rates-confirm-desc" className="mt-2 text-sm text-gray-600">
                          Rent, utility, and deposit defaults for {editingRow.shortName} will update for{' '}
                          {periodLabel}. Deposit defaults also fill Set occupant. Other apartments stay as
                          they are.
                        </p>
                        <div className="mt-5 flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => setConfirmOpen(false)}
                            disabled={saving}
                          >
                            Cancel
                          </Button>
                          <Button
                            type="button"
                            onClick={() => void confirmSave()}
                            isLoading={saving}
                          >
                            Save rates
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

function RateField({
  label,
  apartment,
  value,
  disabled,
  invalid,
  onChange,
  hint,
  required = false,
}: {
  label: string;
  apartment: string;
  value: string;
  disabled: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
  hint?: string;
  required?: boolean;
}) {
  const id = `${label}-${apartment}`.toLowerCase().replace(/\s+/g, '-');
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium uppercase tracking-wide text-gray-500">
        {label}
        {required ? <span className="text-rose-600"> *</span> : null}
      </label>
      {hint ? <p className="mb-1.5 text-xs text-gray-500">{hint}</p> : null}
      <div className="relative">
        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-500">
          ₱
        </span>
        <Input
          id={id}
          size="sm"
          type="number"
          min="0.01"
          step="0.01"
          inputMode="decimal"
          value={value}
          disabled={disabled}
          isInvalid={invalid}
          required={required}
          onChange={(event) => onChange(event.target.value)}
          aria-label={`${label} for ${apartment}`}
          className="pl-7 text-right tabular-nums focus:ring-gray-900"
        />
      </div>
    </div>
  );
}
