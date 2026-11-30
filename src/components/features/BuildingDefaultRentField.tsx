'use client';

import { FormField } from '@/components/forms/FormField';
import { Input } from '@/components/ui/Input';
import { SectionCard } from '@/components/ui/SectionedFormShell';

export interface BuildingDefaultRentFieldProps {
  value: number | null | undefined;
  onChange: (next: number | undefined) => void;
  disabled?: boolean;
}

/**
 * Default unit rent for a property. This is the one place rent is set up front:
 * new units start with it, and a lease inherits the unit's rent.
 */
export default function BuildingDefaultRentField({
  value,
  onChange,
  disabled,
}: BuildingDefaultRentFieldProps) {
  return (
    <SectionCard title="Default monthly rent">
      <FormField
        label="Rent per unit"
        htmlFor="defaultMonthlyRate"
        hint="New units start with this rent, and a lease uses the unit's rent unless a different amount is agreed on the lease. Leave blank to set rent unit by unit."
      >
        <div className="relative">
          <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-gray-500">
            ₱
          </span>
          <Input
            type="number"
            id="defaultMonthlyRate"
            name="defaultMonthlyRate"
            min={0}
            step={0.01}
            className="pl-7"
            disabled={disabled}
            value={value ?? ''}
            onChange={(e) => {
              const raw = e.target.value;
              onChange(raw === '' ? undefined : Number(raw));
            }}
            placeholder="e.g., 4800"
          />
        </div>
      </FormField>
    </SectionCard>
  );
}
