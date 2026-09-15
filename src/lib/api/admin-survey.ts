import pool from '@/lib/db';
import {
  ADMIN_SURVEY_KEY,
  ADMIN_SURVEY_QUESTIONS,
  ADMIN_SURVEY_VERSION,
  type ValidatedAdminSurveyAnswer,
} from '@/lib/admin-survey/questions';
import { displayNameFromParts } from '@/lib/admin-survey/submitter';
import type {
  AdminSurveyAnswerRow,
  AdminSurveyQuestionStats,
  AdminSurveyResponseSummary,
  AdminSurveyResults,
} from '@/lib/admin-survey/types';

export type {
  AdminSurveyAnswerRow,
  AdminSurveyCommentRow,
  AdminSurveyQuestionStats,
  AdminSurveyRecentResponse,
  AdminSurveyResponseSummary,
  AdminSurveyResults,
} from '@/lib/admin-survey/types';

const RESULTS_COMMENT_LIMIT = 100;
const RESULTS_RESPONSE_LIMIT = 50;

const SUBMITTER_SELECT = `
  r.submitted_by_user_id,
  COALESCE(
    NULLIF(trim(r.submitted_by_name), ''),
    NULLIF(trim(concat_ws(' ', u.first_name, u.last_name)), ''),
    u.email,
    u.username
  ) AS submitted_by_name,
  COALESCE(NULLIF(trim(r.submitted_by_email), ''), u.email) AS submitted_by_email,
  COALESCE(NULLIF(trim(r.submitted_by_username), ''), u.username) AS submitted_by_username,
  COALESCE(NULLIF(trim(r.submitted_by_role), ''), u.role) AS submitted_by_role
`;

function mapSubmitter(row: Record<string, unknown>) {
  return {
    submittedByUserId: String(row.submitted_by_user_id || ''),
    submittedByName:
      (row.submitted_by_name ? String(row.submitted_by_name) : null) ||
      displayNameFromParts(
        row.first_name as string | null,
        row.last_name as string | null,
        row.email as string | null,
        row.username as string | null
      ),
    submittedByEmail: row.submitted_by_email ? String(row.submitted_by_email) : null,
    submittedByUsername: row.submitted_by_username ? String(row.submitted_by_username) : null,
    submittedByRole: row.submitted_by_role ? String(row.submitted_by_role) : null,
  };
}

function mapAnswer(row: Record<string, unknown>): AdminSurveyAnswerRow {
  return {
    questionKey: String(row.question_key),
    rating: row.rating == null ? null : Number(row.rating),
    commentText: row.comment_text ? String(row.comment_text) : null,
    skipped: Boolean(row.skipped),
  };
}

export async function getLatestAdminSurveyResponse(
  userId: string
): Promise<AdminSurveyResponseSummary | null> {
  const response = await pool.query(
    `
    SELECT
      r.id,
      r.survey_key,
      r.survey_version,
      r.created_at,
      ${SUBMITTER_SELECT}
    FROM admin_survey_responses r
    LEFT JOIN users u ON u.id = r.submitted_by_user_id
    WHERE r.submitted_by_user_id = $1
      AND r.survey_key = $2
      AND r.survey_version = $3
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT 1
    `,
    [userId, ADMIN_SURVEY_KEY, ADMIN_SURVEY_VERSION]
  );

  const row = response.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;

  const answers = await pool.query(
    `
    SELECT question_key, rating, comment_text, skipped
    FROM admin_survey_answers
    WHERE response_id = $1
    `,
    [row.id]
  );

  return {
    id: String(row.id),
    surveyKey: String(row.survey_key),
    surveyVersion: Number(row.survey_version),
    createdAt: new Date(String(row.created_at)).toISOString(),
    answers: answers.rows.map((answer) => mapAnswer(answer)),
    ...mapSubmitter(row),
  };
}

export async function createAdminSurveyResponse(input: {
  userId: string;
  submittedByName?: string | null;
  submittedByEmail?: string | null;
  submittedByUsername?: string | null;
  submittedByRole?: string | null;
  answers: ValidatedAdminSurveyAnswer[];
}): Promise<AdminSurveyResponseSummary> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRow = await client.query(
      `
      SELECT first_name, last_name, email, username, role
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [input.userId]
    );
    const dbUser = userRow.rows[0] as Record<string, unknown> | undefined;
    if (!dbUser) {
      throw new Error('Unable to identify the signed-in user');
    }

    const submittedByName =
      String(input.submittedByName || '').trim() ||
      displayNameFromParts(
        dbUser.first_name as string | null,
        dbUser.last_name as string | null,
        dbUser.email as string | null,
        dbUser.username as string | null
      );
    const submittedByEmail =
      String(input.submittedByEmail || '').trim() ||
      (dbUser.email ? String(dbUser.email) : null);
    const submittedByUsername =
      String(input.submittedByUsername || '').trim() ||
      (dbUser.username ? String(dbUser.username) : null);
    const submittedByRole =
      String(input.submittedByRole || '').trim() ||
      (dbUser.role ? String(dbUser.role) : null);

    const inserted = await client.query(
      `
      INSERT INTO admin_survey_responses (
        survey_key,
        survey_version,
        submitted_by_user_id,
        submitted_by_name,
        submitted_by_email,
        submitted_by_username,
        submitted_by_role
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, survey_key, survey_version, submitted_by_user_id, created_at
      `,
      [
        ADMIN_SURVEY_KEY,
        ADMIN_SURVEY_VERSION,
        input.userId,
        submittedByName,
        submittedByEmail,
        submittedByUsername,
        submittedByRole,
      ]
    );
    const response = inserted.rows[0] as Record<string, unknown>;
    const responseId = String(response.id);

    await client.query(
      `
      INSERT INTO admin_survey_answers (
        response_id,
        question_key,
        rating,
        comment_text,
        skipped
      )
      SELECT
        $1,
        item->>'questionKey',
        NULLIF(item->>'rating', '')::smallint,
        NULLIF(item->>'commentText', ''),
        COALESCE((item->>'skipped')::boolean, false)
      FROM jsonb_array_elements($2::jsonb) AS item
      `,
      [
        responseId,
        JSON.stringify(
          input.answers.map((answer) => ({
            questionKey: answer.questionKey,
            rating: answer.rating == null ? '' : String(answer.rating),
            commentText: answer.commentText || '',
            skipped: answer.skipped,
          }))
        ),
      ]
    );

    await client.query('COMMIT');

    const latest = await getLatestAdminSurveyResponse(input.userId);
    if (!latest) {
      throw new Error('Survey saved but could not be reloaded');
    }
    return latest;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Transaction may already be committed or aborted.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function getAdminSurveyResults(): Promise<AdminSurveyResults> {
  const [counts, questionStats, comments, recent] = await Promise.all([
    pool.query(
      `
      SELECT
        COUNT(*)::int AS response_count,
        AVG(a.rating) AS overall_average
      FROM admin_survey_responses r
      LEFT JOIN admin_survey_answers a
        ON a.response_id = r.id
       AND a.rating IS NOT NULL
      WHERE r.survey_key = $1
        AND r.survey_version = $2
      `,
      [ADMIN_SURVEY_KEY, ADMIN_SURVEY_VERSION]
    ),
    pool.query(
      `
      SELECT
        a.question_key,
        COUNT(*) FILTER (WHERE a.rating IS NOT NULL)::int AS rating_count,
        COUNT(*) FILTER (WHERE a.skipped)::int AS skip_count,
        AVG(a.rating) FILTER (WHERE a.rating IS NOT NULL) AS average_rating,
        COUNT(*) FILTER (WHERE a.rating = 1)::int AS star_1,
        COUNT(*) FILTER (WHERE a.rating = 2)::int AS star_2,
        COUNT(*) FILTER (WHERE a.rating = 3)::int AS star_3,
        COUNT(*) FILTER (WHERE a.rating = 4)::int AS star_4,
        COUNT(*) FILTER (WHERE a.rating = 5)::int AS star_5
      FROM admin_survey_answers a
      JOIN admin_survey_responses r ON r.id = a.response_id
      WHERE r.survey_key = $1
        AND r.survey_version = $2
      GROUP BY a.question_key
      `,
      [ADMIN_SURVEY_KEY, ADMIN_SURVEY_VERSION]
    ),
    pool.query(
      `
      SELECT
        r.id AS response_id,
        a.question_key,
        a.comment_text,
        r.created_at,
        ${SUBMITTER_SELECT}
      FROM admin_survey_answers a
      JOIN admin_survey_responses r ON r.id = a.response_id
      LEFT JOIN users u ON u.id = r.submitted_by_user_id
      WHERE r.survey_key = $1
        AND r.survey_version = $2
        AND a.comment_text IS NOT NULL
        AND char_length(trim(a.comment_text)) > 0
      ORDER BY r.created_at DESC, r.id DESC, a.question_key ASC
      LIMIT $3
      `,
      [ADMIN_SURVEY_KEY, ADMIN_SURVEY_VERSION, RESULTS_COMMENT_LIMIT]
    ),
    pool.query(
      `
      SELECT
        r.id,
        r.created_at,
        ${SUBMITTER_SELECT},
        AVG(a.rating) FILTER (WHERE a.rating IS NOT NULL) AS average_rating
      FROM admin_survey_responses r
      LEFT JOIN admin_survey_answers a ON a.response_id = r.id
      LEFT JOIN users u ON u.id = r.submitted_by_user_id
      WHERE r.survey_key = $1
        AND r.survey_version = $2
      GROUP BY
        r.id,
        r.created_at,
        r.submitted_by_user_id,
        r.submitted_by_name,
        r.submitted_by_email,
        r.submitted_by_username,
        r.submitted_by_role,
        u.first_name,
        u.last_name,
        u.email,
        u.username,
        u.role
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT $3
      `,
      [ADMIN_SURVEY_KEY, ADMIN_SURVEY_VERSION, RESULTS_RESPONSE_LIMIT]
    ),
  ]);

  const statsByKey = new Map(
    questionStats.rows.map((row: Record<string, unknown>) => [
      String(row.question_key),
      {
        questionKey: String(row.question_key),
        ratingCount: Number(row.rating_count || 0),
        skipCount: Number(row.skip_count || 0),
        averageRating: row.average_rating == null ? null : Number(row.average_rating),
        starCounts: [
          Number(row.star_1 || 0),
          Number(row.star_2 || 0),
          Number(row.star_3 || 0),
          Number(row.star_4 || 0),
          Number(row.star_5 || 0),
        ] as [number, number, number, number, number],
      } satisfies AdminSurveyQuestionStats,
    ])
  );

  const questions = ADMIN_SURVEY_QUESTIONS.map(
    (question) =>
      statsByKey.get(question.key) ?? {
        questionKey: question.key,
        ratingCount: 0,
        skipCount: 0,
        averageRating: null,
        starCounts: [0, 0, 0, 0, 0],
      }
  );

  const countRow = counts.rows[0] as Record<string, unknown> | undefined;

  return {
    responseCount: Number(countRow?.response_count || 0),
    overallAverage:
      countRow?.overall_average == null ? null : Number(countRow.overall_average),
    questions,
    comments: comments.rows.map((row: Record<string, unknown>) => ({
      responseId: String(row.response_id),
      questionKey: String(row.question_key),
      commentText: String(row.comment_text || ''),
      createdAt: new Date(String(row.created_at)).toISOString(),
      ...mapSubmitter(row),
    })),
    recentResponses: recent.rows.map((row: Record<string, unknown>) => ({
      id: String(row.id),
      createdAt: new Date(String(row.created_at)).toISOString(),
      averageRating: row.average_rating == null ? null : Number(row.average_rating),
      ...mapSubmitter(row),
    })),
  };
}
