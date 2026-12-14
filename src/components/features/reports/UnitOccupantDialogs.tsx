'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog, FormField, Input, Textarea } from '@/components/ui';
import { formatCurrency } from '@/lib/utils/formatCurrency';
import { useNotifications } from '@/hooks/useNotifications';
import { MOVE_OUT_NOTE_MAX, buildMoveOutDepositNote } from '@/lib/move-out-note';

export interface OccupantUnit {
  roomId: string;
  unit: string;
  tenantId: string | null;
  tenantName: string | null;
  phone: string | null;
  email: string | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
  emergencyContactRelationship?: string | null;
  leaseStart: string | null;
  monthlyRate: number;
}

/** "Unit 5" stays "Unit 5"; a bare "5" becomes "Unit 5"; "Store" and "Admin" are left as they are. */
function unitLabel(unit: string): string {
  const text = String(unit || '').trim();
  return /^(unit\b|store$|admin$)/i.test(text) ? text : `Unit ${text}`;
}

function todayIso(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function isoDay(value: string | null | undefined): string {
  const day = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
}

/** "Tenant Unit 5" is the stand-in name used until the real occupant is entered. */
function isStandInName(name: string | null | undefined): boolean {
  return /^tenant\b/i.test(String(name || '').trim());
}

/** A required move-in amount: blank or 0 is missing; anything else must be a peso amount up to 10,000,000. */
function parseRequiredMoney(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0 || value > 10_000_000) return null;
  return Math.round(value * 100) / 100;
}

async function postJson(url: string, body: Record<string, unknown>) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.success) {
    throw new Error(json.error || 'Something went wrong. Try again.');
  }
  return json as { success: true; data: Record<string, unknown>; message?: string };
}

/**
 * Names the person in a unit. For a vacant unit this is the move-in: the backend creates the
 * tenant and lease from the unit's rent and opens the rent invoice. For an occupied unit it
 * corrects the record (name, contact, move-in date, an agreed rent).
 */
export function SetOccupantDialog({
  isOpen,
  onClose,
  unit,
  monthKey,
  onSaved,
  depositDefaults,
}: {
  isOpen: boolean;
  onClose: () => void;
  unit: OccupantUnit;
  monthKey: string;
  onSaved: () => void;
  /** Period defaults from Config; fill blank move-in amounts for a vacant unit. */
  depositDefaults?: {
    securityDeposit?: number;
    advanceDeposit?: number;
    utilityDeposit?: number;
  } | null;
}) {
  const { showNotification } = useNotifications();
  const occupied = Boolean(unit.tenantId);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [moveIn, setMoveIn] = useState('');
  const [agreedRent, setAgreedRent] = useState('');
  const [securityDeposit, setSecurityDeposit] = useState('');
  const [advanceRent, setAdvanceRent] = useState('');
  const [utilityDeposit, setUtilityDeposit] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [emergencyName, setEmergencyName] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [emergencyRelationship, setEmergencyRelationship] = useState('');
  const [extraName, setExtraName] = useState('');
  const [extraRelationship, setExtraRelationship] = useState('');
  const [extraPhone, setExtraPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);

  // Fill the form once, when the dialog opens. The unit object is rebuilt on every render of the
  // page behind (and again when the records refresh), so depending on it would wipe what the
  // office has already typed.
  const unitRef = useRef(unit);
  unitRef.current = unit;
  const defaultsRef = useRef(depositDefaults);
  defaultsRef.current = depositDefaults;
  useEffect(() => {
    if (!isOpen) return;
    const current = unitRef.current;
    const defaults = defaultsRef.current;
    const hasTenant = Boolean(current.tenantId);
    setName(isStandInName(current.tenantName) ? '' : current.tenantName || '');
    setPhone(current.phone || '');
    setEmail(current.email || '');
    setMoveIn(hasTenant ? isoDay(current.leaseStart) : todayIso());
    setAgreedRent('');
    setSecurityDeposit(
      !hasTenant && (defaults?.securityDeposit ?? 0) > 0 ? String(defaults?.securityDeposit) : ''
    );
    setAdvanceRent(
      !hasTenant && (defaults?.advanceDeposit ?? 0) > 0 ? String(defaults?.advanceDeposit) : ''
    );
    setUtilityDeposit(
      !hasTenant && (defaults?.utilityDeposit ?? 0) > 0 ? String(defaults?.utilityDeposit) : ''
    );
    setPaidOn('');
    setEmergencyName(unit.emergencyContactName || '');
    setEmergencyPhone(unit.emergencyContactPhone || '');
    setEmergencyRelationship(unit.emergencyContactRelationship || '');
    setExtraName('');
    setExtraRelationship('');
    setExtraPhone('');
    setError(null);
    setAttempted(false);
  }, [isOpen, unit.roomId]);

  const rentValue = agreedRent.trim() === '' ? null : Number(agreedRent);
  const rentInvalid = rentValue != null && (!Number.isFinite(rentValue) || rentValue <= 0);
  const rentDiffers = rentValue != null && !rentInvalid && rentValue !== unit.monthlyRate;
  const depositValue = parseRequiredMoney(securityDeposit);
  const advanceValue = parseRequiredMoney(advanceRent);
  const utilityValue = parseRequiredMoney(utilityDeposit);
  const depositInvalid = !occupied && depositValue == null;
  const advanceInvalid = !occupied && advanceValue == null;
  const utilityInvalid = !occupied && utilityValue == null;
  const moneyInvalid = depositInvalid || advanceInvalid || utilityInvalid;
  const moveInTotal = occupied
    ? 0
    : (depositValue ?? 0) + (advanceValue ?? 0) + (utilityValue ?? 0);
  const canSave = !rentInvalid && !moneyInvalid && !saving;
  const label = unitLabel(unit.unit);

  const save = async () => {
    if (!canSave) {
      setAttempted(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await postJson('/api/reports/apartment-records/occupant', {
        roomId: unit.roomId,
        name: name.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        moveInDate: moveIn || null,
        monthlyRate: rentValue,
        monthKey,
        ...(occupied
          ? {}
          : {
              deposit: depositValue ?? 0,
              advance: advanceValue ?? 0,
              utilityDeposit: utilityValue ?? 0,
              paidOn: moveInTotal > 0 ? paidOn || moveIn || null : null,
            }),
        emergencyContactName: emergencyName.trim() || null,
        emergencyContactPhone: emergencyPhone.trim() || null,
        emergencyContactRelationship: emergencyRelationship.trim() || null,
        additionalOccupantName: extraName.trim() || null,
        additionalOccupantRelationship: extraRelationship.trim() || null,
        additionalOccupantPhone: extraPhone.trim() || null,
      });
      const recorded = (result.data.moveInPayments || {}) as Record<string, unknown>;
      const recordedParts = [
        ['security deposit', recorded.deposit],
        ['advance rent', recorded.advance],
        ['utility deposit', recorded.utilityDeposit],
      ]
        .filter(([, amount]) => Number(amount) > 0)
        .map(([labelText, amount]) => `${formatCurrency(Number(amount))} ${labelText}`);
      const who = name.trim();
      showNotification({
        type: 'success',
        title: occupied ? 'Occupant updated' : 'Moved in',
        message: occupied
          ? who
            ? `${label} now shows ${who}.`
            : `${label} occupant saved.`
          : `${who ? `${who} is in ${label}` : `${label} is occupied`}. Rent is ${formatCurrency(
              Number(result.data.monthlyRate) || unit.monthlyRate
            )} a month.${recordedParts.length ? ` Recorded ${recordedParts.join(', ')}.` : ''}${
              result.data.leaseDocumentId ? ' A draft lease agreement was prepared.' : ''
            }${result.data.additionalOccupantSaved ? ' The person living with them is on the occupant list.' : ''}`,
      });
      onSaved();
      onClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not save the occupant';
      setError(message);
      showNotification({ type: 'error', title: 'Could not save the occupant', message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={occupied ? `Edit occupant · ${unitLabel(unit.unit)}` : `Set occupant · ${unitLabel(unit.unit)}`}
      description={
        occupied
          ? 'Correct who is in this unit. The lease and rent stay as they are. Name can be left blank.'
          : 'Moving someone in creates their lease at the unit’s rent. Security deposit, advance, and utility deposit are required.'
      }
      size="md"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} isLoading={saving} disabled={!canSave}>
            {occupied ? 'Save occupant' : 'Move in'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FormField label="Full name" htmlFor="occupant-name">
          <Input
            id="occupant-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Optional — e.g., Maria Dela Cruz"
            autoFocus
          />
        </FormField>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="Phone" htmlFor="occupant-phone">
            <Input
              id="occupant-phone"
              type="tel"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="09xx xxx xxxx"
            />
          </FormField>
          <FormField label="Email" htmlFor="occupant-email">
            <Input
              id="occupant-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@email.com"
            />
          </FormField>
        </div>
        <fieldset className="space-y-4 rounded-md border border-gray-200 p-4">
          <legend className="px-1 text-sm font-medium text-gray-700">Emergency contact</legend>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Name" htmlFor="occupant-emergency-name">
              <Input
                id="occupant-emergency-name"
                value={emergencyName}
                onChange={(event) => setEmergencyName(event.target.value)}
                placeholder="Optional"
              />
            </FormField>
            <FormField label="Phone" htmlFor="occupant-emergency-phone">
              <Input
                id="occupant-emergency-phone"
                type="tel"
                value={emergencyPhone}
                onChange={(event) => setEmergencyPhone(event.target.value)}
                placeholder="Optional"
              />
            </FormField>
            <FormField label="Relationship" htmlFor="occupant-emergency-relationship">
              <Input
                id="occupant-emergency-relationship"
                value={emergencyRelationship}
                onChange={(event) => setEmergencyRelationship(event.target.value)}
                placeholder="Optional"
              />
            </FormField>
          </div>
        </fieldset>
        <fieldset className="space-y-4 rounded-md border border-gray-200 p-4">
          <legend className="px-1 text-sm font-medium text-gray-700">Person living with them</legend>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Name" htmlFor="occupant-extra-name">
              <Input
                id="occupant-extra-name"
                value={extraName}
                onChange={(event) => setExtraName(event.target.value)}
                placeholder="Optional"
              />
            </FormField>
            <FormField label="Relationship" htmlFor="occupant-extra-relationship">
              <Input
                id="occupant-extra-relationship"
                value={extraRelationship}
                onChange={(event) => setExtraRelationship(event.target.value)}
                placeholder="Spouse, child"
              />
            </FormField>
            <FormField label="Phone" htmlFor="occupant-extra-phone">
              <Input
                id="occupant-extra-phone"
                type="tel"
                value={extraPhone}
                onChange={(event) => setExtraPhone(event.target.value)}
                placeholder="Optional"
              />
            </FormField>
          </div>
        </fieldset>
        <FormField
          label="Move-in date"
          htmlFor="occupant-move-in"
          hint="Rent is billed from this date."
        >
          <Input
            id="occupant-move-in"
            type="date"
            value={moveIn}
            onChange={(event) => setMoveIn(event.target.value)}
          />
        </FormField>
        <FormField
          label="Agreed rent (optional)"
          htmlFor="occupant-rent"
          hint={
            unit.monthlyRate > 0
              ? `Leave empty to use the unit rent, ${formatCurrency(unit.monthlyRate)}.`
              : 'This unit has no rent yet. Enter one here, or set it on the unit first.'
          }
          error={rentInvalid ? 'Enter a rent greater than zero' : undefined}
        >
          <Input
            id="occupant-rent"
            type="number"
            min={0}
            step={0.01}
            value={agreedRent}
            onChange={(event) => setAgreedRent(event.target.value)}
            placeholder={unit.monthlyRate > 0 ? String(unit.monthlyRate) : 'e.g., 4800'}
          />
        </FormField>
        {rentDiffers ? (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            This lease will charge {formatCurrency(rentValue as number)} instead of the unit rent
            ({formatCurrency(unit.monthlyRate)}).
          </p>
        ) : null}
        {!occupied ? (
          <fieldset className="space-y-4 rounded-md border border-gray-200 p-4">
            <legend className="px-1 text-sm font-medium text-gray-700">Money received at move-in</legend>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <FormField
                label="Security deposit"
                htmlFor="occupant-deposit"
                required
                hint="Kept for the tenant and returned when they move out."
                error={
                  depositInvalid && (attempted || securityDeposit.trim() !== '')
                    ? 'Enter an amount greater than 0'
                    : undefined
                }
              >
                <Input
                  id="occupant-deposit"
                  type="number"
                  min={0.01}
                  step={0.01}
                  required
                  value={securityDeposit}
                  onChange={(event) => setSecurityDeposit(event.target.value)}
                  aria-invalid={depositInvalid || undefined}
                />
              </FormField>
              <FormField
                label="Advance deposit"
                htmlFor="occupant-advance"
                required
                hint="Rent paid ahead of time."
                error={
                  advanceInvalid && (attempted || advanceRent.trim() !== '')
                    ? 'Enter an amount greater than 0'
                    : undefined
                }
              >
                <Input
                  id="occupant-advance"
                  type="number"
                  min={0.01}
                  step={0.01}
                  required
                  value={advanceRent}
                  onChange={(event) => setAdvanceRent(event.target.value)}
                  aria-invalid={advanceInvalid || undefined}
                />
              </FormField>
              <FormField
                label="Utility deposit"
                htmlFor="occupant-utility-deposit"
                required
                hint="Held for water and electricity."
                error={
                  utilityInvalid && (attempted || utilityDeposit.trim() !== '')
                    ? 'Enter an amount greater than 0'
                    : undefined
                }
              >
                <Input
                  id="occupant-utility-deposit"
                  type="number"
                  min={0.01}
                  step={0.01}
                  required
                  value={utilityDeposit}
                  onChange={(event) => setUtilityDeposit(event.target.value)}
                  aria-invalid={utilityInvalid || undefined}
                />
              </FormField>
            </div>
            <FormField
              label="Paid on"
              htmlFor="occupant-paid-on"
              hint="The day the money was received. Leave as is to use the move-in date."
            >
              <Input
                id="occupant-paid-on"
                type="date"
                value={paidOn || moveIn}
                onChange={(event) => setPaidOn(event.target.value)}
              />
            </FormField>
          </fieldset>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-rose-600">
            {error}
          </p>
        ) : null}
        <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

interface MoveOutPreview {
  tenantId: string;
  tenantName: string;
  depositBalance: number;
  unpaidInvoices: Array<{ id: string; invoiceNumber: string; balanceDue: number; dueDate: string | null; status: string }>;
  unpaidTotal: number;
  suggestedApply: number;
  suggestedRefund: number;
}

/**
 * Ends the tenancy and marks the unit vacant. The lease stays on file as history. If the tenant
 * holds a deposit, the office settles it here: apply to unpaid invoices, refund, keep.
 */
export function MoveOutDialog({
  isOpen,
  onClose,
  unit,
  onSaved,
}: {
  isOpen: boolean;
  onClose: () => void;
  unit: OccupantUnit;
  onSaved: () => void;
}) {
  const { showNotification } = useNotifications();
  const [endDate, setEndDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<MoveOutPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewTry, setPreviewTry] = useState(0);
  const [applyOn, setApplyOn] = useState(false);
  const [refund, setRefund] = useState('');
  const [forfeit, setForfeit] = useState('');
  // The note follows the suggested sentence until the office types their own.
  const [note, setNote] = useState('');
  const [noteEdited, setNoteEdited] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    setEndDate(todayIso());
    setNote('');
    setNoteEdited(false);
    setError(null);
    setPreview(null);
    setPreviewError(null);
  }, [isOpen]);

  // What the tenant holds and owes depends on the last day, so it reloads when the date changes.
  useEffect(() => {
    if (!isOpen || !endDate) return;
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    const query = new URLSearchParams({ roomId: unit.roomId, endDate });
    fetch(`/api/reports/apartment-records/move-out?${query.toString()}`, { credentials: 'include' })
      .then(async (response) => {
        const json = await response.json().catch(() => ({}));
        if (!response.ok || !json.success) {
          throw new Error(json.error || 'Could not load the deposit and unpaid invoices.');
        }
        return json.data as MoveOutPreview;
      })
      .then((data) => {
        if (cancelled) return;
        setPreview(data);
        setApplyOn(data.depositBalance > 0 && data.unpaidTotal > 0);
        setRefund(data.suggestedRefund > 0 ? String(data.suggestedRefund) : '');
        setForfeit('');
      })
      .catch((err) => {
        if (cancelled) return;
        setPreview(null);
        setPreviewError(err instanceof Error ? err.message : 'Could not load the deposit and unpaid invoices.');
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, endDate, unit.roomId, previewTry]);

  const deposit = preview?.depositBalance ?? 0;
  const unpaid = preview?.unpaidTotal ?? 0;
  // Settling only matters when there is a deposit to settle with.
  const canSettle = deposit > 0;
  const appliedAmount = canSettle && applyOn ? Math.min(deposit, unpaid) : 0;
  const refundValue = refund.trim() === '' ? 0 : Number(refund);
  const forfeitValue = forfeit.trim() === '' ? 0 : Number(forfeit);
  const amountsInvalid =
    !Number.isFinite(refundValue) || refundValue < 0 || !Number.isFinite(forfeitValue) || forfeitValue < 0;
  const remaining = Math.round((deposit - appliedAmount - (amountsInvalid ? 0 : refundValue + forfeitValue)) * 100) / 100;
  const overDeposit = canSettle && !amountsInvalid && remaining < -0.005;
  const settlementBlocked = canSettle && (amountsInvalid || overDeposit);

  // The last day must be a day that has come, and not before the lease started.
  const today = todayIso();
  const leaseStartDay = isoDay(unit.leaseStart);
  const dateProblem = !endDate
    ? null
    : endDate > today
      ? 'The last day cannot be in the future. Pick today or an earlier day, or come back on the last day.'
      : leaseStartDay && endDate < leaseStartDay
        ? `The last day is before the lease started on ${leaseStartDay}.`
        : null;

  const suggestedNote =
    canSettle && !amountsInvalid && !overDeposit
      ? buildMoveOutDepositNote({
          depositBalance: deposit,
          appliedTotal: appliedAmount,
          refundAmount: refundValue,
          forfeitAmount: forfeitValue,
        })
      : '';
  const noteValue = noteEdited ? note : suggestedNote;

  const save = async () => {
    // A ref, not just `saving`: a quick double click runs twice before the state has updated.
    if (submitting.current || saving || !endDate || previewLoading || settlementBlocked || dateProblem) return;
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { roomId: unit.roomId, endDate };
      if (noteValue.trim()) body.note = noteValue.trim().slice(0, MOVE_OUT_NOTE_MAX);
      if (canSettle) {
        body.settlement = {
          applyToUnpaid: applyOn && unpaid > 0,
          refundAmount: refundValue,
          forfeitAmount: forfeitValue,
        };
      }
      const result = await postJson('/api/reports/apartment-records/move-out', body);
      const done: string[] = [];
      if (canSettle && appliedAmount > 0) done.push(`${formatCurrency(appliedAmount)} of the deposit went to unpaid invoices`);
      if (canSettle && refundValue > 0) done.push(`${formatCurrency(refundValue)} refunded`);
      if (canSettle && forfeitValue > 0) done.push(`${formatCurrency(forfeitValue)} kept`);
      showNotification({
        type: 'success',
        title: 'Moved out',
        message: `${unitLabel(unit.unit)} is ${result.data.roomStatus === 'reserved' ? 'reserved for the next tenant' : 'vacant'}.${
          done.length ? ` ${done.join(', ')}.` : ''
        }`,
      });
      onSaved();
      onClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not move out';
      setError(message);
      showNotification({ type: 'error', title: 'Could not move out', message });
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={`Move out · ${unitLabel(unit.unit)}`}
      description={`${unit.tenantName || 'The tenant'} leaves this unit. The lease stays on file and the unit becomes vacant.`}
      size="md"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => void save()}
            isLoading={saving}
            disabled={!endDate || previewLoading || settlementBlocked || Boolean(dateProblem)}
          >
            Move out
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormField
          label="Last day in the unit"
          htmlFor="move-out-date"
          error={dateProblem ?? undefined}
        >
          <Input
            id="move-out-date"
            type="date"
            value={endDate}
            max={today}
            min={leaseStartDay || undefined}
            onChange={(event) => setEndDate(event.target.value)}
          />
        </FormField>
        {previewLoading ? (
          <p className="text-sm text-gray-500" role="status">
            Checking the deposit and unpaid invoices…
          </p>
        ) : previewError ? (
          <div role="alert" className="space-y-2 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">
            <p>{previewError}</p>
            <p>You can still move out, but the deposit will be left as it is.</p>
            <Button variant="outline" size="sm" onClick={() => setPreviewTry((n) => n + 1)}>
              Try again
            </Button>
          </div>
        ) : preview && (deposit > 0 || unpaid > 0) ? (
          <div className="space-y-3 rounded-md border border-gray-200 bg-gray-50 p-3">
            <p className="text-sm font-medium text-gray-900">
              Deposit held {formatCurrency(deposit)}. Unpaid {formatCurrency(unpaid)}.
            </p>
            {canSettle ? (
              <>
                {unpaid > 0 ? (
                  <label className="flex items-start gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 rounded border-gray-300"
                      checked={applyOn}
                      onChange={(event) => setApplyOn(event.target.checked)}
                    />
                    <span>
                      Apply to unpaid invoices
                      <span className="block text-xs text-gray-500">
                        Oldest first. Takes {formatCurrency(Math.min(deposit, unpaid))} of the deposit.
                      </span>
                    </span>
                  </label>
                ) : null}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField label="Refund" htmlFor="move-out-refund">
                    <Input
                      id="move-out-refund"
                      type="number"
                      min={0}
                      step={0.01}
                      value={refund}
                      onChange={(event) => setRefund(event.target.value)}
                      placeholder="0.00"
                    />
                  </FormField>
                  <FormField label="Keep (forfeit)" htmlFor="move-out-forfeit">
                    <Input
                      id="move-out-forfeit"
                      type="number"
                      min={0}
                      step={0.01}
                      value={forfeit}
                      onChange={(event) => setForfeit(event.target.value)}
                      placeholder="0.00"
                    />
                  </FormField>
                </div>
                {amountsInvalid ? (
                  <p role="alert" className="text-sm text-rose-600">
                    Enter amounts of zero or more.
                  </p>
                ) : overDeposit ? (
                  <p role="alert" className="text-sm text-rose-600">
                    That is {formatCurrency(Math.abs(remaining))} more than the deposit has left. Lower the refund or
                    the amount kept.
                  </p>
                ) : (
                  <p className="text-sm text-gray-600">
                    {remaining > 0.005
                      ? `${formatCurrency(remaining)} of the deposit stays on the ledger.`
                      : 'The deposit is fully settled.'}
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-gray-600">
                There is no deposit to apply, so the unpaid amount stays on the account.
              </p>
            )}
          </div>
        ) : null}
        <FormField
          label="Note (optional)"
          htmlFor="move-out-note"
          hint={
            suggestedNote && !noteEdited
              ? 'Written from the deposit settlement above. It updates as you change the amounts; edit it to write your own.'
              : 'Saved on the lease and in this unit’s history.'
          }
        >
          <Textarea
            id="move-out-note"
            rows={3}
            maxLength={MOVE_OUT_NOTE_MAX}
            value={noteValue}
            onChange={(event) => {
              setNote(event.target.value);
              setNoteEdited(true);
            }}
            placeholder="e.g., Deposit used for the last month’s rent; the rest was refunded."
          />
          <div className="mt-1 flex items-center justify-between text-xs text-gray-500">
            <span>
              {noteEdited && suggestedNote && note !== suggestedNote ? (
                <button
                  type="button"
                  className="font-medium text-purple-700 hover:underline"
                  onClick={() => {
                    setNote('');
                    setNoteEdited(false);
                  }}
                >
                  Use the suggested note
                </button>
              ) : null}
            </span>
            <span>
              {noteValue.length}/{MOVE_OUT_NOTE_MAX}
            </span>
          </div>
        </FormField>
        {error ? (
          <p role="alert" className="text-sm text-rose-600">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
