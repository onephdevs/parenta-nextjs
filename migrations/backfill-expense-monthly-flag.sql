-- Apartment records groups expenses as "Monthly" (repeats every cycle) or "Other" (one-off),
-- matching the office's Sheet3. Monthly is expenses.is_recurring = true. Building electric and
-- water bills are always monthly and need no flag.
-- Mark the existing recurring costs: cleaning, garbage collection, fuel / diesel, salary, and the
-- cleaner's food allowance. One-off items (refunds, surveyor, repairs, supplies) stay Other.
UPDATE expenses
SET is_recurring = true
WHERE COALESCE(is_recurring, false) = false
  AND (
    category IN ('cleaning', 'garbage_collection', 'fuel_diesel', 'staff_salary')
    OR description ILIKE 'Food Allowance for Cleaner%'
  );
