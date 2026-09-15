import { describe, expect, it } from 'vitest';
import {
  displayNameFromParts,
  formatSurveySubmitter,
} from '@/lib/admin-survey/submitter';

describe('survey submitter labels', () => {
  it('prefers first and last name', () => {
    expect(displayNameFromParts('Ada', 'Admin', 'ada@parenta.com', 'ada')).toBe('Ada Admin');
  });

  it('falls back to email then username', () => {
    expect(displayNameFromParts('', '', 'ada@parenta.com', 'ada')).toBe('ada@parenta.com');
    expect(displayNameFromParts('', '', '', 'ada')).toBe('ada');
  });

  it('includes email next to the display name', () => {
    expect(
      formatSurveySubmitter({
        name: 'Ada Admin',
        email: 'ada@parenta.com',
      })
    ).toBe('Ada Admin (ada@parenta.com)');
  });
});
