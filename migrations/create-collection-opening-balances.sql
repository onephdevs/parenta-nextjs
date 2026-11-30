-- Opening balance for the running collection total, one per building.
--
-- The office sheet carries a typed "Previous Total Collection" that the system cannot recompute,
-- because the payments behind it were never entered here. An opening balance stands in for
-- everything collected up to `as_of_date`; the page then adds the payments recorded after it.
-- Payments dated on or before as_of_date are left out of the running total so nothing counts twice.
CREATE TABLE IF NOT EXISTS collection_opening_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  as_of_date date NOT NULL,
  amount numeric(14, 2) NOT NULL CHECK (amount >= 0),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('sheet', 'manual')),
  source_label text,
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT collection_opening_balances_building_unique UNIQUE (building_id)
);
