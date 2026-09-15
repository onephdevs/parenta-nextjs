import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import {
  ADMIN_SURVEY_KEY,
  ADMIN_SURVEY_QUESTIONS,
  ADMIN_SURVEY_VERSION,
  validateAdminSurveyAnswers,
} from '@/lib/admin-survey/questions';
import { displayNameFromParts } from '@/lib/admin-survey/submitter';
import {
  createAdminSurveyResponse,
  getLatestAdminSurveyResponse,
} from '@/lib/api/admin-survey';
import { logActivitySafe } from '@/lib/services/activity-logger';

export async function GET() {
  try {
    const { session, error } = await requireAdmin();
    if (error) return error;

    const userId = String(session!.user.id || '');
    if (!userId) {
      return NextResponse.json({ success: false, error: 'Missing user' }, { status: 400 });
    }

    const latest = await getLatestAdminSurveyResponse(userId);
    return NextResponse.json({
      success: true,
      data: {
        surveyKey: ADMIN_SURVEY_KEY,
        surveyVersion: ADMIN_SURVEY_VERSION,
        questions: ADMIN_SURVEY_QUESTIONS,
        latestResponse: latest,
      },
    });
  } catch (err) {
    console.error('GET /api/admin/survey error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load survey' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const { session, error } = await requireAdmin();
    if (error) return error;

    const user = session!.user;
    const userId = String(user.id || '').trim();
    if (!userId) {
      return NextResponse.json(
        { success: false, error: 'Unable to identify the signed-in user' },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const validated = validateAdminSurveyAnswers(body.answers);
    if (!validated.ok) {
      return NextResponse.json({ success: false, error: validated.error }, { status: 400 });
    }

    const submittedByName = displayNameFromParts(
      user.firstName,
      user.lastName,
      user.email,
      user.username
    );

    const data = await createAdminSurveyResponse({
      userId,
      submittedByName,
      submittedByEmail: user.email || null,
      submittedByUsername: user.username || null,
      submittedByRole: user.role || null,
      answers: validated.answers,
    });

    logActivitySafe({
      actorUserId: userId,
      actorRole: 'admin',
      actionType: 'survey.submitted',
      category: 'system',
      entityType: 'admin_survey_response',
      entityId: data.id,
      entityLabel: 'Product feedback',
      metadata: {
        submittedByName: data.submittedByName,
        submittedByEmail: data.submittedByEmail,
      },
      link: '/admin/survey',
      skipNotifications: true,
      notifyActor: false,
    });

    return NextResponse.json({ success: true, data }, { status: 201 });
  } catch (err) {
    console.error('POST /api/admin/survey error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to save survey' },
      { status: 500 }
    );
  }
}
