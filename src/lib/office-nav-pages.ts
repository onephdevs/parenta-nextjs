/**
 * Every office module and its subpages.
 * Daily modules stay on the sidebar. The rest, including subpages, appear when
 * Settings → Pages → More pages is on.
 */

export const SHOW_MORE_PAGES_KEY = 'show_more_pages';

export const SHOW_MORE_PAGES_EVENT = 'parenta-show-more-pages';

export interface NavPage {
  name: string;
  href: string;
}

export interface NavModule {
  name: string;
  href: string;
  /** On the sidebar even when More pages is off. */
  daily?: boolean;
  children?: NavPage[];
}

export const OFFICE_MODULES: NavModule[] = [
  { name: 'Dashboard', href: '/admin', daily: true },
  { name: 'Inquiry', href: '/admin/tenants/inquiries', daily: true },
  {
    name: 'Apartment records',
    href: '/admin/reports/apartment-records',
    daily: true,
    children: [{ name: 'Status report', href: '/admin/reports/apartment-records/status' }],
  },
  {
    name: 'Properties',
    href: '/admin/properties',
    daily: true,
    children: [
      { name: 'Buildings', href: '/admin/buildings' },
      { name: 'Rooms', href: '/admin/rooms' },
    ],
  },
  {
    name: 'Tenants',
    href: '/admin/tenants',
    daily: true,
    children: [{ name: 'Reservations', href: '/admin/tenants/reservations' }],
  },
  { name: 'Maintenance', href: '/admin/maintenance', daily: true },
  { name: 'Users', href: '/admin/users', daily: true },
  { name: 'Activity', href: '/admin/activity', daily: true },
  {
    name: 'Leasing',
    href: '/admin/leasing',
    children: [{ name: 'Lease templates', href: '/admin/lease-templates' }],
  },
  {
    name: 'Documents',
    href: '/admin/documents',
    children: [
      { name: 'Lease designer', href: '/admin/documents/lease-designer' },
      { name: 'Templates', href: '/admin/documents/templates' },
      { name: 'Categories', href: '/admin/documents/categories' },
    ],
  },
  {
    name: 'Financial',
    href: '/admin/financial',
    children: [
      { name: 'Payments', href: '/admin/financial/payments' },
      { name: 'Invoices', href: '/admin/financial/invoices' },
      { name: 'Expenses', href: '/admin/financial/expenses' },
      { name: 'Late fees', href: '/admin/financial/late-fees/apply' },
      { name: 'Late fee rules', href: '/admin/financial/late-fees/settings' },
      { name: 'Financial dashboard', href: '/admin/financial/dashboard' },
      { name: 'Financial reports', href: '/admin/financial/reports' },
      { name: 'Advanced analytics', href: '/admin/financial/advanced-analytics' },
      { name: 'Payment gateways', href: '/admin/financial/payment-gateways' },
    ],
  },
  {
    name: 'Bills & Expenses',
    href: '/admin/bills-expenses',
    children: [
      { name: 'Utility bills', href: '/admin/bills-expenses/utility-bills' },
      { name: 'Unit groups', href: '/admin/bills-expenses/unit-groups' },
      { name: 'Bill reports', href: '/admin/bills-expenses/reports' },
    ],
  },
  {
    name: 'Utilities',
    href: '/admin/utilities/readings',
    children: [{ name: 'Cost allocation', href: '/admin/utilities/cost-allocation' }],
  },
  { name: 'Assets', href: '/admin/assets' },
  {
    name: 'Reports',
    href: '/admin/reports',
    children: [
      { name: 'Tenant list', href: '/admin/reports/tenant-list' },
      { name: 'Collected amount', href: '/admin/reports/collected-amount' },
      { name: 'Deposits', href: '/admin/reports/deposits' },
      { name: 'Vacant rooms', href: '/admin/reports/vacant-rooms' },
      { name: 'Unit month', href: '/admin/reports/unit-month' },
      { name: 'Portfolio', href: '/admin/reports/portfolio' },
      { name: 'Month-close', href: '/admin/reports/disbursement' },
      { name: 'Expense report', href: '/admin/reports/expenses' },
    ],
  },
  { name: 'Tasks', href: '/admin/tasks' },
  { name: 'Feedback', href: '/admin/survey' },
  { name: 'Knowledge base', href: '/admin/knowledge-base' },
  { name: 'Notifications', href: '/admin/notifications' },
  { name: 'Analytics', href: '/admin/analytics' },
  { name: 'History import', href: '/admin/tools/history-import' },
  { name: 'Bulk operations', href: '/admin/bulk-operations' },
  { name: 'Export', href: '/admin/export' },
];

export function parseShowMorePages(raw: unknown): boolean {
  const value = String(raw ?? '').trim().toLowerCase();
  return value === 'true' || value === '1' || value === 'on' || value === 'yes';
}
