-- Drop the category list. The note is whatever the admin types.

ALTER TABLE apartment_period_notes
  DROP CONSTRAINT IF EXISTS apartment_period_notes_category;

ALTER TABLE apartment_period_notes
  DROP COLUMN IF EXISTS category;
