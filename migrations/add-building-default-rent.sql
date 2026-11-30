-- Default unit rent per property. New units start with it; units still at 0 inherit it.
-- The unit's monthly_rate stays the price list; a lease inherits the unit rate.
ALTER TABLE buildings
  ADD COLUMN IF NOT EXISTS default_monthly_rate NUMERIC(10,2);

COMMENT ON COLUMN buildings.default_monthly_rate IS
  'Default monthly rent for new units in this property (inherited by rooms.monthly_rate).';

-- Backfill from the most common non-zero unit rate per building.
UPDATE buildings b
SET default_monthly_rate = m.rate
FROM (
  SELECT DISTINCT ON (building_id) building_id, monthly_rate AS rate
  FROM (
    SELECT building_id, monthly_rate, COUNT(*) AS n
    FROM rooms
    WHERE COALESCE(is_active, true)
      AND COALESCE(is_revenue_unit, true)
      AND monthly_rate > 0
    GROUP BY building_id, monthly_rate
  ) t
  ORDER BY building_id, n DESC, monthly_rate DESC
) m
WHERE b.id = m.building_id
  AND b.default_monthly_rate IS NULL;
