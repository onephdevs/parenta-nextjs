import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { getAdminSurveyResults } from '@/lib/api/admin-survey';

export async function GET() {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const data = await getAdminSurveyResults();
    return NextResponse.json({ success: true, data });
  } catch (err) {
    console.error('GET /api/admin/survey/results error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load survey results' },
      { status: 500 }
    );
  }
}
