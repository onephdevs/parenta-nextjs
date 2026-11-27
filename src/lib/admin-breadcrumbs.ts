const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AdminBreadcrumb {
  href: string;
  label: string;
  isCurrent: boolean;
}

/**
 * Sidebar items whose URL still sits under an old parent.
 * The crumb skips that parent so it matches the menu.
 */
const SHORTCUTS: Array<{ prefix: string; label: string }> = [
  { prefix: '/admin/reports/apartment-records', label: 'Apartment records' },
  { prefix: '/admin/tenants/inquiries', label: 'Inquiry' },
];

function defaultUuidLabel(parent: string | undefined): string {
  switch (parent) {
    case 'leasing':
    case 'lease-management':
      return 'Lease';
    case 'lease-templates':
      return 'Template';
    case 'tenants':
      return 'Tenant';
    case 'buildings':
      return 'Building';
    case 'rooms':
      return 'Room';
    case 'invoices':
      return 'Invoice';
    case 'payments':
      return 'Payment';
    case 'expenses':
      return 'Expense';
    case 'utility-bills':
      return 'Utility bill';
    default:
      return 'Details';
  }
}

function segmentLabel(
  segment: string,
  parent: string | undefined,
  href: string,
  overrides: Record<string, string>
): string {
  const override = overrides[href];
  if (override) return override;
  if (UUID_REGEX.test(segment)) return defaultUuidLabel(parent);
  return segment.charAt(0).toUpperCase() + segment.slice(1).replace(/-/g, ' ');
}

export function buildAdminBreadcrumbs(
  pathname: string,
  overrides: Record<string, string> = {}
): AdminBreadcrumb[] {
  const shortcut = SHORTCUTS.find(
    (item) => pathname === item.prefix || pathname.startsWith(`${item.prefix}/`)
  );

  if (shortcut) {
    const tail = pathname.slice(shortcut.prefix.length).split('/').filter(Boolean);
    const crumbs: AdminBreadcrumb[] = [
      { href: '/admin', label: 'Admin', isCurrent: false },
      {
        href: shortcut.prefix,
        label: shortcut.label,
        isCurrent: tail.length === 0,
      },
    ];
    tail.forEach((segment, index) => {
      const href = `${shortcut.prefix}/${tail.slice(0, index + 1).join('/')}`;
      const parent = index === 0 ? shortcut.prefix.split('/').pop() : tail[index - 1];
      crumbs.push({
        href,
        label: segmentLabel(segment, parent, href, overrides),
        isCurrent: index === tail.length - 1,
      });
    });
    return crumbs;
  }

  const paths = pathname.split('/').filter(Boolean);
  return paths.map((segment, index) => {
    const href = '/' + paths.slice(0, index + 1).join('/');
    return {
      href,
      label: segmentLabel(segment, paths[index - 1], href, overrides),
      isCurrent: index === paths.length - 1,
    };
  });
}
