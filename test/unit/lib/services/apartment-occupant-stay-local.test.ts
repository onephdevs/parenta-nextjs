/**
 * Occupant-stay checks against the local history database only.
 * Refuses a remote host, including production.
 *
 *   npm run db:history
 *   npm run test:stay-history
 */
import { describe, expect, it } from 'vitest';

function databaseHost(url: string): string {
  try {
    return new URL(url.replace(/^postgres(?:ql)?:\/\//, 'http://')).hostname;
  } catch {
    return '';
  }
}

const url = process.env.DATABASE_URL || '';
const host = databaseHost(url);
const localHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
if (process.env.LOCAL_HISTORY === '1' && url && !localHost) {
  throw new Error(`Refusing history tests against ${host || 'a remote database'}.`);
}
const enabled = process.env.LOCAL_HISTORY === '1' && localHost;

const anaBalibago = 'a1111111-1111-4111-8111-000000000021';
const anaEarlier = 'a1111111-1111-4111-8111-000000000023';
const anaLater = 'a1111111-1111-4111-8111-000000000024';
const danaStay = 'a1111111-1111-4111-8111-000000000025';
const evanStay = 'a1111111-1111-4111-8111-000000000026';
const niaStay = 'a1111111-1111-4111-8111-000000000060';
const niaSplit = 'a1111111-1111-4111-8111-000000000066';

function amount(lines: { label: string; amount: number | null }[], label: string) {
  return lines.find((line) => line.label === label)?.amount ?? 0;
}

describe.skipIf(!enabled)('local occupant stay history', () => {
  it(
    'keeps each stay’s money, files, and handover records on that stay',
    async () => {
      const { getOccupantStay } = await import('@/lib/services/apartment-occupant-stay');

      const ana = await getOccupantStay(anaBalibago);
      expect(ana).not.toBeNull();
      expect(ana!.name).toBe('History Ana');
      expect(ana!.payments.map((row) => row.paymentStatus).sort()).toEqual(
        ['paid', 'paid', 'partial', 'pending'].sort()
      );
      expect(amount(ana!.statement, 'Rent received')).toBe(6800);
      expect(amount(ana!.statement, 'Collection')).toBe(6800);
      expect(amount(ana!.statement, 'Plus cheque')).toBe(4800);
      expect(amount(ana!.statement, 'Less expenses')).toBe(800);
      expect(amount(ana!.statement, 'Less cash allowance')).toBe(500);
      expect(amount(ana!.statement, 'Grand total')).toBe(10300);
      expect(ana!.invoices.map((row) => row.invoiceNumber)).toEqual(['HIST-BAL-1']);
      expect(ana!.utilities.map((row) => row.amount)).toEqual([400]);
      expect(ana!.documents.map((row) => row.name).sort()).toEqual(['Blank early', 'Unit lease']);
      expect(ana!.deposits.map((row) => row.transactionType)).toEqual(['deposit', 'applied']);
      expect(ana!.credits.map((row) => row.description)).toEqual(['Change from June', 'Loose credit']);
      expect(ana!.moveOut).not.toBeNull();
      expect(ana!.maintenance.length).toBeGreaterThan(0);

      const earlier = await getOccupantStay(anaEarlier);
      const later = await getOccupantStay(anaLater);
      expect(earlier!.invoices.map((row) => row.invoiceNumber)).toEqual(['HIST-EARLY']);
      expect(later!.invoices.map((row) => row.invoiceNumber)).toEqual(['HIST-LATE']);
      expect(earlier!.documents.map((row) => row.name)).toEqual(['June file']);
      expect(later!.documents.map((row) => row.name)).toEqual(['July file']);
      expect(earlier!.utilities.map((row) => row.amount)).toEqual([300]);
      expect(later!.utilities.map((row) => row.amount)).toEqual([50]);

      const dana = await getOccupantStay(danaStay);
      const evan = await getOccupantStay(evanStay);
      expect(dana!.notes.map((row) => row.body)).toEqual(['Dana cycle']);
      expect(evan!.notes.map((row) => row.body)).toEqual(['Evan cycle']);
      expect(dana!.changes.map((row) => row.title).join(' ')).toMatch(/assign/i);
      expect(dana!.changes.some((row) => row.description.includes('meter') || row.detail?.includes('meter'))).toBe(
        false
      );
      expect(evan!.changes.map((row) => row.description).join(' ')).toMatch(/Unit 3|meter/i);

      const nia = await getOccupantStay(niaStay);
      expect(nia!.noticeDate).toBe('2026-06-30');
      expect(nia!.window.end).toBe('2026-06-30');
      expect(nia!.invoices.map((row) => row.invoiceNumber)).toEqual(['HIST-NIA-IN']);
      expect(amount(nia!.statement, 'Collection')).toBe(3000);
      expect(amount(nia!.statement, 'Electric charged')).toBe(80);
      expect(nia!.payments.find((row) => row.id === niaSplit)?.amount).toBe(1000);
      expect(nia!.payments.find((row) => row.id === niaSplit)?.receiptHref).toContain('/receipt');
      expect(nia!.deposits.map((row) => row.description)).toContain('Reservation deposit');
      expect(nia!.credits.map((row) => row.description)).toEqual(['Nia credit']);
      expect(nia!.maintenance.map((row) => row.title)).toContain('Hall light');
      expect(nia!.readings.some((row) => row.previous === 100 && row.current === 140)).toBe(true);
      expect(nia!.readings.some((row) => row.current === 18)).toBe(true);
      expect(nia!.changes.map((row) => row.description).join(' ')).toMatch(/Nia mark paid/);
      expect(nia!.changes.map((row) => row.description).join(' ')).not.toMatch(/Nia later/);
    },
    30_000
  );
});
