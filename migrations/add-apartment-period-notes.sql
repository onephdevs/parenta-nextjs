-- One payment-status note per unit per billing cycle (16th–15th).
-- The category is a fixed list. The text explains the status. Paid/unpaid stays on the amounts.

CREATE TABLE IF NOT EXISTS apartment_period_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT apartment_period_notes_room_period UNIQUE (room_id, period_start, period_end),
  CONSTRAINT apartment_period_notes_period CHECK (period_end >= period_start),
  CONSTRAINT apartment_period_notes_body_length CHECK (char_length(body) <= 280)
);

CREATE INDEX IF NOT EXISTS idx_apartment_period_notes_period
  ON apartment_period_notes (period_start, period_end);
