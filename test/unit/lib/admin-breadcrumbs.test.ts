import { describe, expect, it } from 'vitest';
import { buildAdminBreadcrumbs } from '@/lib/admin-breadcrumbs';

describe('admin breadcrumbs', () => {
  it('skips Reports for apartment records', () => {
    expect(buildAdminBreadcrumbs('/admin/reports/apartment-records').map((crumb) => crumb.label)).toEqual([
      'Admin',
      'Apartment records',
    ]);
  });

  it('skips Tenants for inquiry', () => {
    const crumbs = buildAdminBreadcrumbs('/admin/tenants/inquiries');
    expect(crumbs.map((crumb) => crumb.label)).toEqual(['Admin', 'Inquiry']);
    expect(crumbs[1]?.isCurrent).toBe(true);
  });

  it('keeps the path for a normal nested page', () => {
    expect(buildAdminBreadcrumbs('/admin/properties').map((crumb) => crumb.label)).toEqual([
      'Admin',
      'Properties',
    ]);
  });
});
