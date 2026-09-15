import { describe, expect, it } from 'vitest';
import {
  ADMIN_SURVEY_QUESTIONS,
  validateAdminSurveyAnswers,
} from '@/lib/admin-survey/questions';

function completeStars(overrides: Record<string, { rating?: number | null; skipped?: boolean }> = {}) {
  return ADMIN_SURVEY_QUESTIONS.map((question) => {
    if (question.kind === 'comment') {
      return { questionKey: question.key, commentText: 'Needs simpler month close' };
    }
    const override = overrides[question.key];
    if (override?.skipped) {
      return { questionKey: question.key, skipped: true, rating: null };
    }
    return {
      questionKey: question.key,
      rating: override && 'rating' in override ? override.rating : 4,
      skipped: false,
    };
  });
}

describe('validateAdminSurveyAnswers', () => {
  it('accepts a complete star rating set', () => {
    const result = validateAdminSurveyAnswers(completeStars());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.answers).toHaveLength(ADMIN_SURVEY_QUESTIONS.length);
      expect(result.answers.every((row) => row.questionKey)).toBe(true);
    }
  });

  it('rejects missing required ratings', () => {
    const answers = completeStars({ overall_useful: { rating: null } });
    const result = validateAdminSurveyAnswers(answers);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/How useful is Parenta/i);
    }
  });

  it('allows skipping unused modules', () => {
    const result = validateAdminSurveyAnswers(
      completeStars({ module_training: { skipped: true } })
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const training = result.answers.find((row) => row.questionKey === 'module_training');
      expect(training).toEqual({
        questionKey: 'module_training',
        rating: null,
        commentText: null,
        skipped: true,
      });
    }
  });

  it('treats unanswered skippable modules as skipped', () => {
    const result = validateAdminSurveyAnswers(
      completeStars({ module_expenses: { rating: null } })
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const expenses = result.answers.find((row) => row.questionKey === 'module_expenses');
      expect(expenses?.skipped).toBe(true);
      expect(expenses?.rating).toBeNull();
    }
  });

  it('rejects unknown question keys', () => {
    const result = validateAdminSurveyAnswers([
      ...completeStars(),
      { questionKey: 'not_a_real_question', rating: 5 },
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Unknown question/);
    }
  });

  it('rejects ratings outside 1-5', () => {
    const result = validateAdminSurveyAnswers(completeStars({ overall_easy: { rating: 8 } }));
    expect(result.ok).toBe(false);
  });
});
