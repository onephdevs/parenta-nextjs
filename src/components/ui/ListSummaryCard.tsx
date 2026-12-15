'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';

export interface ListSummaryCardProps {
  title: string;
  value: ReactNode;
  footer: ReactNode;
  icon: ReactNode;
  className?: string;
}

/** Billing-style summary tile used across admin list pages. */
export function ListSummaryCard({
  title,
  value,
  footer,
  icon,
  className,
}: ListSummaryCardProps) {
  return (
    <div className={cn('overflow-hidden rounded-lg bg-white shadow', className)}>
      <div className="p-5">
        <div className="flex items-center">
          <div className="flex-shrink-0">{icon}</div>
          <div className="ml-5 w-0 flex-1">
            <dl>
              <dt className="truncate text-sm font-medium text-gray-900">{title}</dt>
              <dd className="text-lg font-medium text-gray-900">{value}</dd>
            </dl>
          </div>
        </div>
      </div>
      <div className="bg-gray-50 px-5 py-3">
        <div className="text-sm text-gray-900">{footer}</div>
      </div>
    </div>
  );
}

export interface ListStatusItem {
  key: string;
  label: string;
  /** Tailwind background class for the dot, such as `bg-rose-500`. */
  dot: string;
  emphasis?: boolean;
  href?: string;
}

/** One quiet count line, matching Apartment records. Zero counts stay so the morning read is complete. */
export function ListStatusLine({ items }: { items: ListStatusItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-gray-700">
      {items.map((item) => {
        const className = 'flex items-center gap-2';
        const inner = (
          <>
            <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', item.dot)} />
            <span className={item.emphasis ? 'font-semibold text-gray-900' : undefined}>{item.label}</span>
          </>
        );
        if (item.href) {
          return (
            <Link key={item.key} href={item.href} className={cn(className, 'hover:text-gray-900')}>
              {inner}
            </Link>
          );
        }
        return (
          <span key={item.key} className={className}>
            {inner}
          </span>
        );
      })}
    </div>
  );
}
