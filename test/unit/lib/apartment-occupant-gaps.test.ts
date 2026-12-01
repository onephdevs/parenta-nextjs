import { describe, expect, it } from 'vitest';
import {
  describeOccupantGaps,
  isStandInTenantName,
  occupantGapsForUnit,
  summarizeOccupantGaps,
} from '@/lib/apartment-occupant-gaps';

describe('isStandInTenantName', () => {
  it('detects the stand-in names', () => {
    expect(isStandInTenantName('Tenant Unit 5')).toBe(true);
    expect(isStandInTenantName('Tenant 5')).toBe(true);
    expect(isStandInTenantName('  tenant 12 ')).toBe(true);
  });

  it('does not flag real names', () => {
    expect(isStandInTenantName('Maria Santos')).toBe(false);
    expect(isStandInTenantName('Tenantson Cruz')).toBe(false);
    expect(isStandInTenantName('')).toBe(false);
    expect(isStandInTenantName(null)).toBe(false);
  });
});

describe('occupantGapsForUnit', () => {
  it('lists name, phone and email in order for a bare stand-in', () => {
    expect(
      occupantGapsForUnit({ tenantName: 'Tenant Unit 5', phone: null, email: '' })
    ).toEqual(['name', 'phone', 'email']);
  });

  it('flags only the stand-in name when contact details exist', () => {
    expect(
      occupantGapsForUnit({ tenantName: 'Tenant 2', phone: '0917', email: 'a@b.co' })
    ).toEqual(['name']);
  });

  it('flags missing contact on a real tenant', () => {
    expect(
      occupantGapsForUnit({ tenantName: 'Maria Santos', phone: '  ', email: 'm@x.co' })
    ).toEqual(['phone']);
    expect(
      occupantGapsForUnit({ tenantName: 'Maria Santos', phone: '0917', email: null })
    ).toEqual(['email']);
  });

  it('has no gaps when everything is filled in', () => {
    expect(
      occupantGapsForUnit({ tenantName: 'Maria Santos', phone: '0917', email: 'm@x.co' })
    ).toEqual([]);
  });

  it('has no gaps for a vacant unit', () => {
    expect(
      occupantGapsForUnit({ tenantName: null, phone: null, email: null, vacant: true })
    ).toEqual([]);
  });
});

describe('summarizeOccupantGaps', () => {
  it('counts each unit once per bucket', () => {
    expect(
      summarizeOccupantGaps([
        { unit: '1', occupantGaps: ['name', 'phone', 'email'] },
        { unit: '2', occupantGaps: ['name'] },
        { unit: '3', occupantGaps: ['email'] },
        { unit: '4', occupantGaps: [] },
        { unit: '5' },
      ])
    ).toEqual({ total: 3, missingName: 2, missingContact: 2 });
  });

  it('skips the admin space', () => {
    expect(
      summarizeOccupantGaps([{ unit: 'Admin', occupantGaps: ['name', 'phone', 'email'] }])
    ).toEqual({ total: 0, missingName: 0, missingContact: 0 });
  });

  it('is zero for no units', () => {
    expect(summarizeOccupantGaps([])).toEqual({ total: 0, missingName: 0, missingContact: 0 });
  });
});

describe('describeOccupantGaps', () => {
  it('joins gaps for display', () => {
    expect(describeOccupantGaps(['name', 'phone'])).toBe('name, phone');
  });
});
