import { describe, expect, it } from 'vitest';
import { planApartmentNoteWrite } from '@/lib/constants/apartment-period-notes';

describe('planApartmentNoteWrite', () => {
  it('clears the note when the text is empty', () => {
    expect(planApartmentNoteWrite('   ')).toEqual({ action: 'delete' });
  });

  it('saves trimmed text', () => {
    expect(planApartmentNoteWrite('  Paid cash on the 20th  ')).toEqual({
      action: 'upsert',
      body: 'Paid cash on the 20th',
    });
  });
});
