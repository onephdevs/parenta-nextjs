import { describe, expect, it } from 'vitest';
import {
  generateApartmentRecordsPdf,
  generateApartmentStatusReportPdf,
  pdfMoney,
  pdfSafe,
} from '@/lib/services/apartment-records-pdf';
import { makeRecordsFixture } from './apartment-records-fixture';

describe('apartment records PDF', () => {
  it('formats money without the peso sign the PDF font cannot draw', () => {
    expect(pdfMoney(1234.5)).toBe('PHP 1,234.50');
    expect(pdfSafe('₱500 – café 😀')).toBe('PHP 500 – café ?');
  });

  it('renders the records PDF', async () => {
    const buffer = await generateApartmentRecordsPdf(makeRecordsFixture());
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(buffer.length).toBeGreaterThan(1000);
  });

  it('renders the status report PDF', async () => {
    const buffer = await generateApartmentStatusReportPdf(makeRecordsFixture(), { today: '2026-12-20' });
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
