-- Office-staff product feedback: star ratings + comments so we can see
-- unused modules, slow workflows, and changes people did not want.

CREATE TABLE IF NOT EXISTS admin_survey_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_key text NOT NULL DEFAULT 'admin_product_feedback',
  survey_version integer NOT NULL DEFAULT 1,
  submitted_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT admin_survey_responses_version_chk CHECK (survey_version >= 1),
  CONSTRAINT admin_survey_responses_key_chk CHECK (char_length(trim(survey_key)) BETWEEN 1 AND 80)
);

CREATE TABLE IF NOT EXISTS admin_survey_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  response_id uuid NOT NULL REFERENCES admin_survey_responses(id) ON DELETE CASCADE,
  question_key text NOT NULL,
  rating smallint,
  comment_text text,
  skipped boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_survey_answers_question_key_chk'
      AND conrelid = 'admin_survey_answers'::regclass
  ) THEN
    ALTER TABLE admin_survey_answers
      ADD CONSTRAINT admin_survey_answers_question_key_chk
      CHECK (char_length(trim(question_key)) BETWEEN 1 AND 80);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_survey_answers_rating_chk'
      AND conrelid = 'admin_survey_answers'::regclass
  ) THEN
    ALTER TABLE admin_survey_answers
      ADD CONSTRAINT admin_survey_answers_rating_chk
      CHECK (rating IS NULL OR rating BETWEEN 1 AND 5);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_survey_answers_comment_len_chk'
      AND conrelid = 'admin_survey_answers'::regclass
  ) THEN
    ALTER TABLE admin_survey_answers
      ADD CONSTRAINT admin_survey_answers_comment_len_chk
      CHECK (comment_text IS NULL OR char_length(comment_text) <= 4000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_survey_answers_skip_rating_chk'
      AND conrelid = 'admin_survey_answers'::regclass
  ) THEN
    ALTER TABLE admin_survey_answers
      ADD CONSTRAINT admin_survey_answers_skip_rating_chk
      CHECK (NOT skipped OR rating IS NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_survey_answers_response_question_uq'
      AND conrelid = 'admin_survey_answers'::regclass
  ) THEN
    ALTER TABLE admin_survey_answers
      ADD CONSTRAINT admin_survey_answers_response_question_uq
      UNIQUE (response_id, question_key);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS admin_survey_responses_submitter_idx
  ON admin_survey_responses (submitted_by_user_id);

CREATE INDEX IF NOT EXISTS admin_survey_responses_survey_created_idx
  ON admin_survey_responses (survey_key, survey_version, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS admin_survey_answers_response_idx
  ON admin_survey_answers (response_id);

CREATE INDEX IF NOT EXISTS admin_survey_answers_question_idx
  ON admin_survey_answers (question_key);

COMMENT ON TABLE admin_survey_responses IS
  'One office-staff product-feedback submission (star ratings + comments).';

COMMENT ON TABLE admin_survey_answers IS
  'Per-question answers for an admin product-feedback submission.';

ALTER TABLE admin_survey_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_survey_answers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE admin_survey_responses FROM PUBLIC;
REVOKE ALL ON TABLE admin_survey_answers FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE admin_survey_responses FROM anon;
    REVOKE ALL ON TABLE admin_survey_answers FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE admin_survey_responses FROM authenticated;
    REVOKE ALL ON TABLE admin_survey_answers FROM authenticated;
  END IF;
END $$;
