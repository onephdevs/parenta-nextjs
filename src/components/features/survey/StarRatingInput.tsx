'use client';

import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';

interface StarRatingInputProps {
  id: string;
  name: string;
  value: number | null;
  onChange: (value: number) => void;
  disabled?: boolean;
  lowLabel?: string;
  highLabel?: string;
}

export function StarRatingInput({
  id,
  name,
  value,
  onChange,
  disabled,
  lowLabel = 'Low',
  highLabel = 'High',
}: StarRatingInputProps) {
  return (
    <div>
      <div className="flex items-center gap-1" role="radiogroup" aria-labelledby={id}>
        {[1, 2, 3, 4, 5].map((star) => {
          const selected = value != null && star <= value;
          return (
            <button
              key={star}
              type="button"
              role="radio"
              name={name}
              aria-checked={value === star}
              aria-label={`${star} star${star === 1 ? '' : 's'}`}
              disabled={disabled}
              onClick={() => onChange(star)}
              className={cn(
                'rounded-md p-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-900',
                disabled ? 'cursor-not-allowed opacity-50' : 'hover:scale-105'
              )}
            >
              <Star
                className={cn(
                  'h-7 w-7',
                  selected ? 'fill-amber-400 text-amber-400' : 'fill-none text-gray-300'
                )}
                strokeWidth={1.6}
              />
            </button>
          );
        })}
        {value != null ? (
          <span className="ml-2 text-sm font-medium text-gray-700">{value}/5</span>
        ) : null}
      </div>
      <div className="mt-1 flex max-w-[220px] justify-between text-xs text-gray-500">
        <span>{lowLabel}</span>
        <span>{highLabel}</span>
      </div>
    </div>
  );
}
