export const ADMIN_SURVEY_KEY = 'admin_product_feedback';
export const ADMIN_SURVEY_VERSION = 1;
export const ADMIN_SURVEY_COMMENT_MAX = 4000;

export type AdminSurveySection =
  | 'overall'
  | 'modules'
  | 'time'
  | 'changes'
  | 'comments';

export type AdminSurveyQuestionKind = 'stars' | 'comment';

export interface AdminSurveyQuestion {
  key: string;
  section: AdminSurveySection;
  sectionTitle: string;
  sectionHint?: string;
  prompt: string;
  kind: AdminSurveyQuestionKind;
  required: boolean;
  skippable?: boolean;
  starsLowLabel?: string;
  starsHighLabel?: string;
}

export const ADMIN_SURVEY_QUESTIONS: AdminSurveyQuestion[] = [
  {
    key: 'overall_useful',
    section: 'overall',
    sectionTitle: 'Overall',
    prompt: 'How useful is Parenta for your day-to-day work?',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'overall_easy',
    section: 'overall',
    sectionTitle: 'Overall',
    prompt: 'How easy is the app to use overall?',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Very hard',
    starsHighLabel: 'Very easy',
  },
  {
    key: 'overall_confidence',
    section: 'overall',
    sectionTitle: 'Overall',
    prompt: 'How confident are you that data in the app is correct?',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Not confident',
    starsHighLabel: 'Very confident',
  },
  {
    key: 'module_dashboard',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    sectionHint: 'Skip any area you never use.',
    prompt: 'Dashboard (overview, needs attention, quick actions)',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_properties',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Properties, buildings, and rooms',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_tenants',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Tenants, inquiries, and reservations',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_leasing',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Leasing and move-outs',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_payments',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Invoices and payments',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_utilities',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Utility bills and cost allocation',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_expenses',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Expenses',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_maintenance',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Maintenance tickets and task boards',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_documents',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Documents and lease templates',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_reports',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Reports (collections, apartment records, month close)',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_training',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Knowledge base / training videos',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'module_settings',
    section: 'modules',
    sectionTitle: 'Module usefulness',
    prompt: 'Settings, users, and notifications',
    kind: 'stars',
    required: false,
    skippable: true,
    starsLowLabel: 'Not useful',
    starsHighLabel: 'Very useful',
  },
  {
    key: 'time_record_payment',
    section: 'time',
    sectionTitle: 'Time to complete work',
    sectionHint: 'Higher stars mean the work feels faster and easier.',
    prompt: 'Recording a tenant payment',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Very slow',
    starsHighLabel: 'Fast',
  },
  {
    key: 'time_create_invoice',
    section: 'time',
    sectionTitle: 'Time to complete work',
    prompt: 'Creating or sending invoices',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Very slow',
    starsHighLabel: 'Fast',
  },
  {
    key: 'time_utility_bills',
    section: 'time',
    sectionTitle: 'Time to complete work',
    prompt: 'Entering utility bills and splitting costs',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Very slow',
    starsHighLabel: 'Fast',
  },
  {
    key: 'time_onboarding',
    section: 'time',
    sectionTitle: 'Time to complete work',
    prompt: 'Onboarding a new tenant (inquiry → reservation → lease)',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Very slow',
    starsHighLabel: 'Fast',
  },
  {
    key: 'time_month_close',
    section: 'time',
    sectionTitle: 'Time to complete work',
    prompt: 'Closing the month (collections, reports, follow-ups)',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Very slow',
    starsHighLabel: 'Fast',
  },
  {
    key: 'time_maintenance',
    section: 'time',
    sectionTitle: 'Time to complete work',
    prompt: 'Handling a maintenance request',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Very slow',
    starsHighLabel: 'Fast',
  },
  {
    key: 'time_find_record',
    section: 'time',
    sectionTitle: 'Time to complete work',
    prompt: 'Finding a tenant, room, or payment when you need it',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Very slow',
    starsHighLabel: 'Fast',
  },
  {
    key: 'change_easier',
    section: 'changes',
    sectionTitle: 'Changes you did not want',
    sectionHint: 'Think about recent updates to the app.',
    prompt: 'Recent updates made my work easier (not harder)',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Strongly disagree',
    starsHighLabel: 'Strongly agree',
  },
  {
    key: 'change_necessary',
    section: 'changes',
    sectionTitle: 'Changes you did not want',
    prompt: 'New screens or steps feel necessary (not extra work)',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Strongly disagree',
    starsHighLabel: 'Strongly agree',
  },
  {
    key: 'change_find_old_tasks',
    section: 'changes',
    sectionTitle: 'Changes you did not want',
    prompt: 'I can still do my old tasks without hunting for them',
    kind: 'stars',
    required: true,
    starsLowLabel: 'Strongly disagree',
    starsHighLabel: 'Strongly agree',
  },
  {
    key: 'comment_slowed_down',
    section: 'comments',
    sectionTitle: 'What should we change?',
    prompt: 'Which feature or change slowed you down the most?',
    kind: 'comment',
    required: false,
  },
  {
    key: 'comment_remove',
    section: 'comments',
    sectionTitle: 'What should we change?',
    prompt: 'Which feature would you remove or undo?',
    kind: 'comment',
    required: false,
  },
  {
    key: 'comment_improve_first',
    section: 'comments',
    sectionTitle: 'What should we change?',
    prompt: 'Which feature should we improve first, and why?',
    kind: 'comment',
    required: false,
  },
];

export const ADMIN_SURVEY_QUESTION_MAP = new Map(
  ADMIN_SURVEY_QUESTIONS.map((question) => [question.key, question])
);

export const ADMIN_SURVEY_SECTIONS: AdminSurveySection[] = [
  'overall',
  'modules',
  'time',
  'changes',
  'comments',
];

export interface AdminSurveyAnswerInput {
  questionKey: string;
  rating?: number | null;
  commentText?: string | null;
  skipped?: boolean;
}

export interface ValidatedAdminSurveyAnswer {
  questionKey: string;
  rating: number | null;
  commentText: string | null;
  skipped: boolean;
}

export function questionsBySection(section: AdminSurveySection): AdminSurveyQuestion[] {
  return ADMIN_SURVEY_QUESTIONS.filter((question) => question.section === section);
}

function asRating(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n)) return null;
  if (n < 1 || n > 5) return null;
  return n;
}

export function validateAdminSurveyAnswers(
  raw: unknown
): { ok: true; answers: ValidatedAdminSurveyAnswer[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: 'Answers are required' };
  }

  const byKey = new Map<string, AdminSurveyAnswerInput>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Each answer must be an object' };
    }
    const row = item as Record<string, unknown>;
    const questionKey = String(row.questionKey || row.question_key || '').trim();
    if (!questionKey) {
      return { ok: false, error: 'Each answer needs a question key' };
    }
    if (byKey.has(questionKey)) {
      return { ok: false, error: `Duplicate answer for ${questionKey}` };
    }
    byKey.set(questionKey, {
      questionKey,
      rating: asRating(row.rating),
      commentText: typeof row.commentText === 'string'
        ? row.commentText
        : typeof row.comment_text === 'string'
          ? row.comment_text
          : null,
      skipped: Boolean(row.skipped),
    });
  }

  for (const key of byKey.keys()) {
    if (!ADMIN_SURVEY_QUESTION_MAP.has(key)) {
      return { ok: false, error: `Unknown question: ${key}` };
    }
  }

  const answers: ValidatedAdminSurveyAnswer[] = [];

  for (const question of ADMIN_SURVEY_QUESTIONS) {
    const incoming = byKey.get(question.key);
    if (question.kind === 'stars') {
      const skipped = Boolean(incoming?.skipped) && Boolean(question.skippable);
      const rating = skipped ? null : asRating(incoming?.rating);
      if (question.required && !skipped && rating == null) {
        return { ok: false, error: `Please rate: ${question.prompt}` };
      }
      if (!question.required && !question.skippable && rating == null) {
        return { ok: false, error: `Please rate: ${question.prompt}` };
      }
      if (!skipped && incoming && incoming.rating != null && rating == null) {
        return { ok: false, error: 'Star ratings must be a whole number from 1 to 5' };
      }
      if (!skipped && rating == null && question.skippable) {
        answers.push({
          questionKey: question.key,
          rating: null,
          commentText: null,
          skipped: true,
        });
        continue;
      }
      answers.push({
        questionKey: question.key,
        rating,
        commentText: null,
        skipped,
      });
      continue;
    }

    const comment = String(incoming?.commentText || '').trim();
    if (comment.length > ADMIN_SURVEY_COMMENT_MAX) {
      return {
        ok: false,
        error: `Comments must be ${ADMIN_SURVEY_COMMENT_MAX} characters or fewer`,
      };
    }
    if (question.required && !comment) {
      return { ok: false, error: `Please answer: ${question.prompt}` };
    }
    answers.push({
      questionKey: question.key,
      rating: null,
      commentText: comment || null,
      skipped: false,
    });
  }

  return { ok: true, answers };
}
