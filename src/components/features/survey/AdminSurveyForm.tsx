'use client';

import { useMemo, useState } from 'react';
import { useSession } from 'next-auth/react';
import {
  ADMIN_SURVEY_COMMENT_MAX,
  ADMIN_SURVEY_QUESTIONS,
  ADMIN_SURVEY_SECTIONS,
  questionsBySection,
  validateAdminSurveyAnswers,
  type AdminSurveyAnswerInput,
} from '@/lib/admin-survey/questions';
import { displayNameFromParts, formatSurveySubmitter } from '@/lib/admin-survey/submitter';
import type { AdminSurveyResponseSummary } from '@/lib/admin-survey/types';
import {
  Button,
  Card,
  FormField,
  Textarea,
} from '@/components/ui';
import { StarRatingInput } from './StarRatingInput';
import { useNotifications } from '@/hooks/useNotifications';
import { formatShortDate } from '@/lib/utils';

interface AdminSurveyFormProps {
  latestResponse: AdminSurveyResponseSummary | null;
  onSubmitted: (response: AdminSurveyResponseSummary) => void;
}

function emptyAnswers(): Record<string, AdminSurveyAnswerInput> {
  return Object.fromEntries(
    ADMIN_SURVEY_QUESTIONS.map((question) => [
      question.key,
      {
        questionKey: question.key,
        rating: null,
        commentText: '',
        skipped: false,
      },
    ])
  );
}

function answersFromResponse(
  response: AdminSurveyResponseSummary | null
): Record<string, AdminSurveyAnswerInput> {
  const next = emptyAnswers();
  if (!response) return next;
  for (const answer of response.answers) {
    next[answer.questionKey] = {
      questionKey: answer.questionKey,
      rating: answer.rating,
      commentText: answer.commentText || '',
      skipped: answer.skipped,
    };
  }
  return next;
}

export function AdminSurveyForm({ latestResponse, onSubmitted }: AdminSurveyFormProps) {
  const { data: session } = useSession();
  const { showNotification } = useNotifications();
  const [answers, setAnswers] = useState(() => answersFromResponse(latestResponse));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signedInAs = formatSurveySubmitter({
    name: displayNameFromParts(
      session?.user?.firstName,
      session?.user?.lastName,
      session?.user?.email,
      session?.user?.username
    ),
    email: session?.user?.email,
    username: session?.user?.username,
    role: session?.user?.role,
  });

  const sections = useMemo(
    () =>
      ADMIN_SURVEY_SECTIONS.map((section) => ({
        key: section,
        questions: questionsBySection(section),
      })).filter((section) => section.questions.length > 0),
    []
  );

  const patch = (key: string, update: Partial<AdminSurveyAnswerInput>) => {
    setAnswers((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        questionKey: key,
        ...update,
      },
    }));
  };

  const handleSubmit = async () => {
    const payload = Object.values(answers);
    const validated = validateAdminSurveyAnswers(payload);
    if (!validated.ok) {
      setError(validated.error);
      showNotification(validated.error, 'error');
      return;
    }

    setSaving(true);
    setError(null);
    showNotification('Saving survey...', 'info');
    try {
      const res = await fetch('/api/admin/survey', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ answers: payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        const message = json.error || 'Failed to save survey';
        setError(message);
        showNotification(message, 'error');
        return;
      }
      showNotification('Survey saved. Thank you.', 'success');
      onSubmitted(json.data);
    } catch {
      setError('Failed to save survey');
      showNotification('Failed to save survey', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {latestResponse ? (
        <p className="text-sm text-gray-600">
          Last submitted {formatShortDate(latestResponse.createdAt)} as{' '}
          {formatSurveySubmitter({
            name: latestResponse.submittedByName,
            email: latestResponse.submittedByEmail,
            username: latestResponse.submittedByUsername,
            role: latestResponse.submittedByRole,
          })}
          . You can update your answers and submit again.
        </p>
      ) : (
        <p className="text-sm text-gray-600">
          This response will be saved as <span className="font-medium text-gray-900">{signedInAs}</span>.
        </p>
      )}

      {sections.map((section) => {
        const first = section.questions[0];
        return (
          <Card key={section.key}>
            <h2 className="text-lg font-semibold text-gray-900">{first.sectionTitle}</h2>
            {first.sectionHint ? (
              <p className="mt-1 text-sm text-gray-600">{first.sectionHint}</p>
            ) : null}
            <div className="mt-5 space-y-6">
              {section.questions.map((question) => {
                const value = answers[question.key];
                if (question.kind === 'comment') {
                  return (
                    <FormField
                      key={question.key}
                      htmlFor={question.key}
                      label={question.prompt}
                    >
                      <Textarea
                        id={question.key}
                        rows={3}
                        maxLength={ADMIN_SURVEY_COMMENT_MAX}
                        value={value?.commentText || ''}
                        onChange={(event) =>
                          patch(question.key, { commentText: event.target.value })
                        }
                        placeholder="Optional"
                      />
                    </FormField>
                  );
                }

                return (
                  <div key={question.key} className="border-t border-gray-100 pt-5 first:border-t-0 first:pt-0">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <p id={question.key} className="text-sm font-medium text-gray-900">
                          {question.prompt}
                          {question.required ? (
                            <span className="ml-0.5 text-red-600">*</span>
                          ) : null}
                        </p>
                        {question.skippable ? (
                          <label className="mt-2 inline-flex items-center gap-2 text-sm text-gray-600">
                            <input
                              type="checkbox"
                              className="rounded border-gray-300"
                              checked={Boolean(value?.skipped)}
                              onChange={(event) =>
                                patch(question.key, {
                                  skipped: event.target.checked,
                                  rating: event.target.checked ? null : value?.rating,
                                })
                              }
                            />
                            I don&apos;t use this
                          </label>
                        ) : null}
                      </div>
                      <StarRatingInput
                        id={question.key}
                        name={question.key}
                        value={value?.skipped ? null : value?.rating ?? null}
                        disabled={Boolean(value?.skipped) || saving}
                        onChange={(rating) => patch(question.key, { rating, skipped: false })}
                        lowLabel={question.starsLowLabel}
                        highLabel={question.starsHighLabel}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        );
      })}

      {error ? (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="button" onClick={handleSubmit} isLoading={saving}>
          Submit survey
        </Button>
      </div>
    </div>
  );
}
