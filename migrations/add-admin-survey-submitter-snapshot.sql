-- Snapshot who completed each survey so results keep a name/email/role
-- even if the users row is later renamed.

ALTER TABLE admin_survey_responses
  ADD COLUMN IF NOT EXISTS submitted_by_name text,
  ADD COLUMN IF NOT EXISTS submitted_by_email text,
  ADD COLUMN IF NOT EXISTS submitted_by_username text,
  ADD COLUMN IF NOT EXISTS submitted_by_role text;

UPDATE admin_survey_responses r
SET
  submitted_by_name = COALESCE(
    NULLIF(trim(r.submitted_by_name), ''),
    NULLIF(trim(concat_ws(' ', u.first_name, u.last_name)), ''),
    u.email,
    u.username
  ),
  submitted_by_email = COALESCE(NULLIF(trim(r.submitted_by_email), ''), u.email),
  submitted_by_username = COALESCE(NULLIF(trim(r.submitted_by_username), ''), u.username),
  submitted_by_role = COALESCE(NULLIF(trim(r.submitted_by_role), ''), u.role)
FROM users u
WHERE u.id = r.submitted_by_user_id;

COMMENT ON COLUMN admin_survey_responses.submitted_by_name IS
  'Display name captured when the staff member submitted the survey.';
COMMENT ON COLUMN admin_survey_responses.submitted_by_email IS
  'Email captured when the staff member submitted the survey.';
COMMENT ON COLUMN admin_survey_responses.submitted_by_username IS
  'Username captured when the staff member submitted the survey.';
COMMENT ON COLUMN admin_survey_responses.submitted_by_role IS
  'Role captured when the staff member submitted the survey.';
