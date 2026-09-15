'use client';

import { Star } from 'lucide-react';
import {
  ADMIN_SURVEY_QUESTION_MAP,
  ADMIN_SURVEY_QUESTIONS,
} from '@/lib/admin-survey/questions';
import type { AdminSurveyResults } from '@/lib/admin-survey/types';
import {
  Card,
  EmptyState,
  MetricTile,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui';
import { cn, formatDateTime } from '@/lib/utils';
import {
  formatSurveySubmitter,
  formatSurveySubmitterRole,
} from '@/lib/admin-survey/submitter';

interface AdminSurveyResultsPanelProps {
  results: AdminSurveyResults | null;
  loading: boolean;
}

function formatAverage(value: number | null): string {
  if (value == null || Number.isNaN(value)) return '—';
  return value.toFixed(1);
}

function Stars({ value }: { value: number | null }) {
  const rounded = value == null ? 0 : Math.round(value);
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={formatAverage(value)}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Star
          key={star}
          className={cn(
            'h-4 w-4',
            star <= rounded ? 'fill-amber-400 text-amber-400' : 'fill-none text-gray-300'
          )}
          strokeWidth={1.6}
        />
      ))}
    </span>
  );
}

export function AdminSurveyResultsPanel({ results, loading }: AdminSurveyResultsPanelProps) {
  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-24 animate-pulse rounded-lg bg-gray-100" />
        <div className="h-64 animate-pulse rounded-lg bg-gray-100" />
      </div>
    );
  }

  if (!results || results.responseCount === 0) {
    return (
      <Card>
        <EmptyState
          title="No survey responses yet"
          description="Ask office staff to submit the feedback form. Averages and comments will show up here."
        />
      </Card>
    );
  }

  const lowest = [...results.questions]
    .filter((row) => row.averageRating != null && row.ratingCount > 0)
    .sort((a, b) => (a.averageRating || 0) - (b.averageRating || 0))
    .slice(0, 3);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <MetricTile label="Responses" value={results.responseCount} tone="blue" />
        <MetricTile
          label="Overall average"
          value={formatAverage(results.overallAverage)}
          tone={
            results.overallAverage != null && results.overallAverage < 3 ? 'red' : 'green'
          }
        />
        <MetricTile
          label="Comments"
          value={results.comments.length}
          tone="yellow"
        />
      </div>

      {lowest.length > 0 ? (
        <Card>
          <h2 className="text-lg font-semibold text-gray-900">Lowest scores</h2>
          <p className="mt-1 text-sm text-gray-600">
            These are the first places to simplify or reconsider.
          </p>
          <ul className="mt-4 space-y-3">
            {lowest.map((row) => {
              const question = ADMIN_SURVEY_QUESTION_MAP.get(row.questionKey);
              return (
                <li key={row.questionKey} className="flex items-center justify-between gap-4">
                  <span className="text-sm text-gray-800">{question?.prompt || row.questionKey}</span>
                  <span className="flex shrink-0 items-center gap-2 text-sm font-medium text-gray-900">
                    <Stars value={row.averageRating} />
                    {formatAverage(row.averageRating)}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      <Card padding="none">
        <div className="p-6 pb-3">
          <h2 className="text-lg font-semibold text-gray-900">Scores by question</h2>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Question</TableHead>
              <TableHead>Average</TableHead>
              <TableHead>Ratings</TableHead>
              <TableHead>Skipped</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ADMIN_SURVEY_QUESTIONS.filter((question) => question.kind === 'stars').map(
              (question) => {
                const stats = results.questions.find((row) => row.questionKey === question.key);
                const low =
                  stats?.averageRating != null &&
                  stats.ratingCount > 0 &&
                  stats.averageRating < 3;
                return (
                  <TableRow key={question.key} className={low ? 'bg-red-50' : undefined}>
                    <TableCell>
                      <p className="font-medium text-gray-900">{question.prompt}</p>
                      <p className="text-xs text-gray-500">{question.sectionTitle}</p>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Stars value={stats?.averageRating ?? null} />
                        <span className="text-sm text-gray-900">
                          {formatAverage(stats?.averageRating ?? null)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>{stats?.ratingCount ?? 0}</TableCell>
                    <TableCell>{stats?.skipCount ?? 0}</TableCell>
                  </TableRow>
                );
              }
            )}
          </TableBody>
        </Table>
      </Card>

      <Card>
        <h2 className="text-lg font-semibold text-gray-900">Comments</h2>
        {results.comments.length === 0 ? (
          <p className="mt-2 text-sm text-gray-600">No written comments yet.</p>
        ) : (
          <ul className="mt-4 space-y-4">
            {results.comments.map((comment, index) => {
              const question = ADMIN_SURVEY_QUESTION_MAP.get(comment.questionKey);
              return (
                <li key={`${comment.responseId}-${comment.questionKey}-${index}`} className="border-t border-gray-100 pt-4 first:border-t-0 first:pt-0">
                  <p className="text-sm font-medium text-gray-900">
                    {question?.prompt || comment.questionKey}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-gray-700">
                    {comment.commentText}
                  </p>
                  <p className="mt-1 text-xs text-gray-500">
                    {formatSurveySubmitter({
                      name: comment.submittedByName,
                      email: comment.submittedByEmail,
                      role: comment.submittedByRole,
                    })}
                    {formatSurveySubmitterRole(comment.submittedByRole)
                      ? ` · ${formatSurveySubmitterRole(comment.submittedByRole)}`
                      : ''}
                    {' · '}
                    {formatDateTime(comment.createdAt)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card>
        <h2 className="text-lg font-semibold text-gray-900">Recent submissions</h2>
        <ul className="mt-4 divide-y divide-gray-100">
          {results.recentResponses.map((response) => (
            <li key={response.id} className="flex items-center justify-between py-3">
              <div>
                <p className="text-sm font-medium text-gray-900">
                  {formatSurveySubmitter({
                    name: response.submittedByName,
                    email: response.submittedByEmail,
                    username: response.submittedByUsername,
                    role: response.submittedByRole,
                  })}
                </p>
                <p className="text-xs text-gray-500">
                  {formatSurveySubmitterRole(response.submittedByRole)
                    ? `${formatSurveySubmitterRole(response.submittedByRole)} · `
                    : ''}
                  {formatDateTime(response.createdAt)}
                </p>
              </div>
              <span className="flex items-center gap-2 text-sm text-gray-900">
                <Stars value={response.averageRating} />
                {formatAverage(response.averageRating)}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
