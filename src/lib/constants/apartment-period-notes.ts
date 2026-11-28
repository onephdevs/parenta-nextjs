/** One short note per unit per billing cycle. Empty text clears it. */
export const APARTMENT_NOTE_MAX_LENGTH = 280;

export type ApartmentNoteWritePlan =
  | { action: 'delete' }
  | { action: 'upsert'; body: string };

export function planApartmentNoteWrite(body: string): ApartmentNoteWritePlan {
  const trimmed = body.trim().slice(0, APARTMENT_NOTE_MAX_LENGTH);
  if (!trimmed) return { action: 'delete' };
  return { action: 'upsert', body: trimmed };
}
