import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_SURVEY_QUESTIONS } from '@/lib/admin-survey/questions';

const getLatestAdminSurveyResponse = vi.fn();
const createAdminSurveyResponse = vi.fn();
const getAdminSurveyResults = vi.fn();
const requireAdmin = vi.fn(async () => ({
  error: null,
  session: { user: { id: 'admin-1', role: 'admin' } },
}));

vi.mock('@/lib/api/admin-survey', () => ({
  getLatestAdminSurveyResponse,
  createAdminSurveyResponse,
  getAdminSurveyResults,
}));

vi.mock('@/lib/api-auth', () => ({
  requireAdmin,
}));

vi.mock('@/lib/services/activity-logger', () => ({
  logActivitySafe: vi.fn(),
}));

const { GET, POST } = await import('@/app/api/admin/survey/route');
const { GET: GET_RESULTS } = await import('@/app/api/admin/survey/results/route');

describe('GET /api/admin/survey', () => {
  beforeEach(() => {
    requireAdmin.mockReset();
    requireAdmin.mockResolvedValue({
      error: null,
      session: { user: { id: 'admin-1', role: 'admin' } },
    });
    getLatestAdminSurveyResponse.mockReset();
    getLatestAdminSurveyResponse.mockResolvedValue(null);
  });

  it('rejects unauthenticated callers', async () => {
    requireAdmin.mockResolvedValueOnce({
      error: NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 }),
      session: null,
    });
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it('returns the question catalog', async () => {
    const res = await GET();
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.data.questions.length).toBeGreaterThan(10);
    expect(json.data.surveyKey).toBe('admin_product_feedback');
  });
});

describe('POST /api/admin/survey', () => {
  beforeEach(() => {
    requireAdmin.mockReset();
    requireAdmin.mockResolvedValue({
      error: null,
      session: {
        user: {
          id: 'admin-1',
          role: 'admin',
          firstName: 'Ada',
          lastName: 'Admin',
          email: 'ada@parenta.com',
          username: 'ada',
        },
      },
    });
    createAdminSurveyResponse.mockReset();
  });

  it('rejects incomplete ratings', async () => {
    const res = await POST(
      new Request('http://localhost/api/admin/survey', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers: [{ questionKey: 'overall_useful', rating: 5 }] }),
      }) as never
    );
    expect(res.status).toBe(400);
    expect(createAdminSurveyResponse).not.toHaveBeenCalled();
  });

  it('saves the signed-in staff member with the response', async () => {
    createAdminSurveyResponse.mockResolvedValue({
      id: 'resp-1',
      submittedByName: 'Ada Admin',
      submittedByEmail: 'ada@parenta.com',
    });
    const answers = ADMIN_SURVEY_QUESTIONS.map((question) =>
      question.kind === 'comment'
        ? { questionKey: question.key, commentText: 'Month close is slow' }
        : { questionKey: question.key, rating: 4 }
    );
    const res = await POST(
      new Request('http://localhost/api/admin/survey', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers }),
      }) as never
    );
    expect(res.status).toBe(201);
    expect(createAdminSurveyResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin-1',
        submittedByName: 'Ada Admin',
        submittedByEmail: 'ada@parenta.com',
        submittedByUsername: 'ada',
        submittedByRole: 'admin',
      })
    );
  });
});

describe('GET /api/admin/survey/results', () => {
  beforeEach(() => {
    requireAdmin.mockReset();
    requireAdmin.mockResolvedValue({
      error: null,
      session: { user: { id: 'admin-1', role: 'admin' } },
    });
    getAdminSurveyResults.mockReset();
    getAdminSurveyResults.mockResolvedValue({
      responseCount: 0,
      overallAverage: null,
      questions: [],
      comments: [],
      recentResponses: [],
    });
  });

  it('rejects unauthenticated callers', async () => {
    requireAdmin.mockResolvedValueOnce({
      error: NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 }),
      session: null,
    });
    const res = await GET_RESULTS();
    expect(res.status).toBe(401);
  });

  it('returns aggregated results', async () => {
    const res = await GET_RESULTS();
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(getAdminSurveyResults).toHaveBeenCalled();
  });
});
