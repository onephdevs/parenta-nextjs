import { describe, expect, it } from 'vitest';
import {
  EXPENSE_CATEGORIES,
  formatReportCategoryLabel,
  normalizeExpenseCategory,
} from '@/lib/constants/bills-expenses';

describe('gas expense category', () => {
  it('is an office expense category', () => {
    expect(EXPENSE_CATEGORIES).toContain('gas');
  });

  it.each(['gas', 'Gas', 'lpg', 'LPG gas', 'cooking gas'])('maps %s to gas', (raw) => {
    expect(normalizeExpenseCategory(raw)).toBe('gas');
  });

  it('labels gas for reports', () => {
    expect(formatReportCategoryLabel('gas')).toBe('Gas');
  });

  it('still sends unknown values to other', () => {
    expect(normalizeExpenseCategory('mystery')).toBe('other');
  });
});
