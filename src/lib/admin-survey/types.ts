export interface AdminSurveyAnswerRow {
  questionKey: string;
  rating: number | null;
  commentText: string | null;
  skipped: boolean;
}

export interface AdminSurveyResponseSummary {
  id: string;
  surveyKey: string;
  surveyVersion: number;
  submittedByUserId: string;
  submittedByName: string | null;
  submittedByEmail: string | null;
  submittedByUsername: string | null;
  submittedByRole: string | null;
  createdAt: string;
  answers: AdminSurveyAnswerRow[];
}

export interface AdminSurveyQuestionStats {
  questionKey: string;
  ratingCount: number;
  skipCount: number;
  averageRating: number | null;
  starCounts: [number, number, number, number, number];
}

export interface AdminSurveyCommentRow {
  responseId: string;
  questionKey: string;
  commentText: string;
  submittedByUserId: string;
  submittedByName: string | null;
  submittedByEmail: string | null;
  submittedByRole: string | null;
  createdAt: string;
}

export interface AdminSurveyRecentResponse {
  id: string;
  submittedByUserId: string;
  submittedByName: string | null;
  submittedByEmail: string | null;
  submittedByUsername: string | null;
  submittedByRole: string | null;
  createdAt: string;
  averageRating: number | null;
}

export interface AdminSurveyResults {
  responseCount: number;
  overallAverage: number | null;
  questions: AdminSurveyQuestionStats[];
  comments: AdminSurveyCommentRow[];
  recentResponses: AdminSurveyRecentResponse[];
}
