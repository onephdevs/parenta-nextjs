"use client";

import { Button } from "@/components/ui/Button";

export default function ApartmentRecordsError({
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-lg space-y-3 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
      <h2 className="text-base font-semibold text-gray-900">
        Couldn&apos;t load apartment records
      </h2>
      <p className="text-sm text-gray-600">
        Nothing was changed. Check your connection, then try again.
      </p>
      <div>
        <Button type="button" size="sm" onClick={() => reset()}>
          Try again
        </Button>
      </div>
    </div>
  );
}
