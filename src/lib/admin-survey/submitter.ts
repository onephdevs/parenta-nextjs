export interface AdminSurveySubmitter {
  userId: string;
  name: string | null;
  email: string | null;
  username: string | null;
  role: string | null;
}

export function displayNameFromParts(
  first?: string | null,
  last?: string | null,
  email?: string | null,
  username?: string | null
): string | null {
  const fromParts = `${String(first || '').trim()} ${String(last || '').trim()}`.trim();
  if (fromParts) return fromParts;
  const fromEmail = String(email || '').trim();
  if (fromEmail) return fromEmail;
  const fromUsername = String(username || '').trim();
  return fromUsername || null;
}

export function formatSurveySubmitter(submitter: {
  name?: string | null;
  email?: string | null;
  username?: string | null;
  role?: string | null;
}): string {
  const name = String(submitter.name || '').trim();
  const email = String(submitter.email || '').trim();
  const username = String(submitter.username || '').trim();
  const label = name || email || username || 'Unknown user';
  if (name && email && name !== email) return `${name} (${email})`;
  return label;
}

export function formatSurveySubmitterRole(role?: string | null): string | null {
  const value = String(role || '').trim();
  return value ? value : null;
}
