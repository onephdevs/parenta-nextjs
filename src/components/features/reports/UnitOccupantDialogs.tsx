'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog, FormField, Input } from '@/components/ui';
import { formatCurrency } from '@/lib/utils/formatCurrency';
import { useNotifications } from '@/hooks/useNotifications';

export interface OccupantUnit {
  roomId: string;
  unit: string;
  tenantId: string | null;
  tenantName: string | null;
  phone: string | null;
  email: string | null;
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
}: {
  isOpen: boolean;
  onClose: () => void;
  unit: OccupantUnit;
  monthKey: string;
  onSaved: () => void;
}) {
  const { showNotification } = useNotifications();
  const occupied = Boolean(unit.tenantId);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [moveIn, setMoveIn] = useState('');
  const [agreedRent, setAgreedRent] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setName(isStandInName(unit.tenantName) ? '' : unit.tenantName || '');
    setPhone(unit.phone || '');
    setEmail(unit.email || '');
    setMoveIn(occupied ? isoDay(unit.leaseStart) : todayIso());
    setAgreedRent('');
    setError(null);
  }, [isOpen, unit, occupied]);

  const rentValue = agreedRent.trim() === '' ? null : Number(agreedRent);
  const rentInvalid = rentValue != null && (!Number.isFinite(rentValue) || rentValue <= 0);
  const rentDiffers = rentValue != null && !rentInvalid && rentValue !== unit.monthlyRate;
  const canSave = name.trim().length > 0 && !rentInvalid && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      const result = await postJson('/api/reports/apartment-records/occupant', {
        roomId: unit.roomId,
        name: name.trim(),
        phone: phone.trim() || null,
        email: email.trim() || null,
        moveInDate: moveIn || null,
        monthlyRate: rentValue,
        monthKey,
      });
      showNotification({
        type: 'success',
        title: occupied ? 'Occupant updated' : 'Moved in',
        message: occupied
          ? `${unitLabel(unit.unit)} now shows ${name.trim()}.`
          : `${name.trim()} is in ${unitLabel(unit.unit)}. Rent is ${formatCurrency(
              Number(result.data.monthlyRate) || unit.monthlyRate
            )} a month.`,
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
          ? 'Correct who is in this unit. The lease and rent stay as they are.'
          : 'Moving someone in creates their lease automatically at the unit’s rent.'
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
        <FormField label="Full name" htmlFor="occupant-name" required>
          <Input
            id="occupant-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g., Maria Dela Cruz"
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

/** Ends the tenancy and marks the unit vacant. The lease stays on file as history. */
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

  useEffect(() => {
    if (!isOpen) return;
    setEndDate(todayIso());
    setError(null);
  }, [isOpen]);

  const save = async () => {
    if (saving || !endDate) return;
    setSaving(true);
    setError(null);
    try {
      await postJson('/api/reports/apartment-records/move-out', {
        roomId: unit.roomId,
        endDate,
      });
      showNotification({
        type: 'success',
        title: 'Moved out',
        message: `${unitLabel(unit.unit)} is vacant.`,
      });
      onSaved();
      onClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not move out';
      setError(message);
      showNotification({ type: 'error', title: 'Could not move out', message });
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
      title={`Move out · ${unitLabel(unit.unit)}`}
      description={`${unit.tenantName || 'The tenant'} leaves this unit. The lease stays on file and the unit becomes vacant.`}
      size="md"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void save()} isLoading={saving} disabled={!endDate}>
            Move out
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FormField label="Last day in the unit" htmlFor="move-out-date">
          <Input
            id="move-out-date"
            type="date"
            value={endDate}
            onChange={(event) => setEndDate(event.target.value)}
          />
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
