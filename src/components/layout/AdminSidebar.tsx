'use client';

import React, { useEffect, useState } from 'react';
import { signOut, useSession } from 'next-auth/react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BrandLogo } from '@/components/ui/BrandLogo';
import {
  OFFICE_MODULES,
  SHOW_MORE_PAGES_EVENT,
  SHOW_MORE_PAGES_KEY,
  parseShowMorePages,
  type NavModule,
} from '@/lib/office-nav-pages';

interface MenuItem {
  name: string;
  href?: string;
  icon?: React.ReactElement;
  children?: MenuItem[];
}

type NavEntry = MenuItem | { type: 'divider'; id: string };

function isDivider(entry: NavEntry): entry is { type: 'divider'; id: string } {
  return 'type' in entry && entry.type === 'divider';
}

const NAV_BG = '#000000';
const NAV_ACCENT = '#FFFFFF';
const LATO = 'var(--font-lato), Lato, sans-serif';

function navIcon(path: string) {
  return (
    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={path} />
    </svg>
  );
}

const MORE_PAGE_ICONS: Record<string, React.ReactElement> = {
  '/admin/leasing': navIcon(
    'M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z'
  ),
  '/admin/documents': navIcon(
    'M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z'
  ),
  '/admin/financial': navIcon(
    'M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z'
  ),
  '/admin/notifications': navIcon(
    'M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9'
  ),
  '/admin/analytics': navIcon(
    'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z'
  ),
  '/admin/tools/history-import': navIcon(
    'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12'
  ),
  '/admin/bulk-operations': navIcon(
    'M4 6h16M4 10h16M4 14h16M4 18h16'
  ),
  '/admin/export': navIcon('M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z'),
  '/admin/bills-expenses': navIcon(
    'M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z'
  ),
  '/admin/utilities/readings': navIcon('M13 10V3L4 14h7v7l9-11h-7z'),
  '/admin/assets': navIcon(
    'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4'
  ),
  '/admin/reports': navIcon(
    'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z'
  ),
  '/admin/tasks': navIcon(
    'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4'
  ),
  '/admin/survey': navIcon(
    'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z'
  ),
  '/admin/knowledge-base': navIcon(
    'M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253'
  ),
};

interface AdminSidebarProps {
  /** When true, show icon-only rail so navigation stays usable. */
  collapsed?: boolean;
}

export default function AdminSidebar({ collapsed = false }: AdminSidebarProps) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const [expandedSections, setExpandedSections] = useState<string[]>([]);
  const [showMorePages, setShowMorePages] = useState(false);

  const displayName =
    [session?.user?.firstName, session?.user?.lastName].filter(Boolean).join(' ') ||
    session?.user?.email ||
    'Admin';

  const isActive = (href: string) => {
    // Exact match for dashboard root so /admin does not light up on every admin page
    if (href === '/admin') {
      return pathname === '/admin';
    }
    // Inquiry lives under /admin/tenants/inquiries and must not also light Tenants
    if (href === '/admin/tenants') {
      return (
        pathname === '/admin/tenants' ||
        (pathname.startsWith('/admin/tenants/') &&
          !pathname.startsWith('/admin/tenants/inquiries'))
      );
    }
    // Apartment records lives under /admin/reports and must not also light Reports
    if (href === '/admin/reports') {
      return (
        pathname === '/admin/reports' ||
        (pathname.startsWith('/admin/reports/') &&
          !pathname.startsWith('/admin/reports/apartment-records'))
      );
    }
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  useEffect(() => {
    let cancelled = false;

    const apply = (raw: unknown) => {
      if (!cancelled) setShowMorePages(parseShowMorePages(raw));
    };

    const load = async () => {
      try {
        const response = await fetch('/api/settings');
        const data = await response.json();
        if (data.success) apply(data.settings?.[SHOW_MORE_PAGES_KEY]);
      } catch {
        apply(false);
      }
    };

    void load();

    const onChange = (event: Event) => {
      apply((event as CustomEvent<boolean>).detail);
    };
    window.addEventListener(SHOW_MORE_PAGES_EVENT, onChange);
    return () => {
      cancelled = true;
      window.removeEventListener(SHOW_MORE_PAGES_EVENT, onChange);
    };
  }, []);

  const dailyMenu: NavEntry[] = [
    {
      name: 'Dashboard',
      href: '/admin',
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
        </svg>
      ),
    },
    {
      name: 'Inquiry',
      href: '/admin/tenants/inquiries',
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
        </svg>
      ),
    },
    {
      name: 'Apartment records',
      href: '/admin/reports/apartment-records',
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
      ),
    },
    { type: 'divider', id: 'after-records' },
    {
      name: 'Properties',
      href: '/admin/properties',
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
        </svg>
      ),
    },
    {
      name: 'Tenants',
      href: '/admin/tenants',
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
        </svg>
      ),
    },
    { type: 'divider', id: 'after-tenants' },
    {
      name: 'Maintenance',
      href: '/admin/maintenance',
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"
          />
        </svg>
      ),
    },
    {
      name: 'Users',
      href: '/admin/users',
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"
          />
        </svg>
      ),
    },
    {
      name: 'Activity',
      href: '/admin/activity',
      icon: (
        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
          />
        </svg>
      ),
    },
  ];

  const childrenFor = (href: string | undefined) => {
    if (!showMorePages || !href) return undefined;
    const match = OFFICE_MODULES.find((module) => module.href === href);
    if (!match?.children?.length) return undefined;
    return match.children.map((child) => ({ name: child.name, href: child.href }));
  };

  const moreModules: NavModule[] = showMorePages
    ? OFFICE_MODULES.filter((module) => !module.daily)
    : [];

  const menuItems: NavEntry[] = [
    ...dailyMenu.map((entry) => {
      if (isDivider(entry) || !entry.href) return entry;
      const children = childrenFor(entry.href);
      return children ? { ...entry, children } : entry;
    }),
    ...(moreModules.length > 0
      ? [
          { type: 'divider' as const, id: 'more-pages' },
          ...moreModules.map((module) => ({
            name: module.name,
            href: module.href,
            icon: MORE_PAGE_ICONS[module.href] ?? navIcon('M4 6h16M4 12h16M4 18h16'),
            children: module.children?.map((child) => ({ name: child.name, href: child.href })),
          })),
        ]
      : []),
  ];

  // Expand only the section that owns the current route; everything else stays collapsed
  useEffect(() => {
    const activeParents = menuItems
      .filter((entry): entry is MenuItem => !isDivider(entry))
      .filter(
        (item) =>
          (item.href && isActive(item.href)) ||
          item.children?.some((child) => child.href && isActive(child.href))
      )
      .map((item) => item.name);
    setExpandedSections(activeParents);
    // menuItems / isActive are driven by pathname
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const toggleSection = (sectionName: string) => {
    setExpandedSections((prev) => (prev.includes(sectionName) ? [] : [sectionName]));
  };

  const parentRowClass = (highlighted: boolean) =>
    `flex w-full items-center rounded-lg text-sm transition-colors ${
      collapsed
        ? `justify-center px-0 py-2.5 ${
            highlighted
              ? 'bg-white/10 font-semibold text-white'
              : 'font-medium text-white/70 hover:bg-white/[0.06] hover:text-white'
          }`
        : `gap-3 px-2.5 py-1.5 ${
            highlighted
              ? 'bg-white/10 font-semibold text-white'
              : 'font-medium text-white/70 hover:bg-white/[0.06] hover:text-white'
          }`
    }`;

  const renderChildLink = (child: MenuItem) => {
    const childActive = child.href ? isActive(child.href) : false;
    return (
      <li key={child.name}>
        <Link
          href={child.href!}
          className={`block rounded-lg px-2.5 py-1.5 text-sm transition-colors ${
            childActive
              ? 'bg-white/10 font-semibold'
              : 'font-normal text-white/55 hover:bg-white/[0.06] hover:text-white'
          }`}
          style={childActive ? { color: NAV_ACCENT } : undefined}
        >
          {child.name}
        </Link>
      </li>
    );
  };

  const renderMenuItem = (item: MenuItem) => {
    const hasChildren = Boolean(item.children && item.children.length > 0);
    const isExpanded = !collapsed && expandedSections.includes(item.name);
    // A child that duplicates the parent href should not steal the parent highlight.
    const childIsActive = Boolean(
      item.children?.some((child) => {
        if (!child.href || !isActive(child.href)) return false;
        if (item.href && child.href === item.href) return false;
        return true;
      })
    );
    const active = item.href ? isActive(item.href) : false;
    // Parent highlight only when this page is active and no distinct child owns the route
    const parentHighlight = hasChildren ? active && !childIsActive : active;
    const sectionAccent = parentHighlight || childIsActive;

    if (hasChildren) {
      return (
        <div key={item.name}>
          {item.href ? (
            <Link
              href={item.href}
              className={parentRowClass(parentHighlight)}
              title={collapsed ? item.name : undefined}
              aria-label={collapsed ? item.name : undefined}
              onClick={() => {
                if (!collapsed) setExpandedSections([item.name]);
              }}
            >
              {item.icon && (
                <span
                  className="flex h-5 w-5 flex-shrink-0 items-center justify-center"
                  style={{ color: sectionAccent ? NAV_ACCENT : 'currentColor' }}
                >
                  {item.icon}
                </span>
              )}
              {!collapsed && <span>{item.name}</span>}
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => toggleSection(item.name)}
              className={parentRowClass(parentHighlight)}
              aria-expanded={isExpanded}
              title={collapsed ? item.name : undefined}
              aria-label={collapsed ? item.name : undefined}
            >
              {item.icon && (
                <span
                  className="flex h-5 w-5 flex-shrink-0 items-center justify-center"
                  style={{ color: sectionAccent ? NAV_ACCENT : 'currentColor' }}
                >
                  {item.icon}
                </span>
              )}
              {!collapsed && <span>{item.name}</span>}
            </button>
          )}
          {isExpanded && (
            <ul className="mt-0.5 space-y-0.5 pl-8">
              {item.children?.map((child) => renderChildLink(child))}
            </ul>
          )}
        </div>
      );
    }

    return (
      <Link
        key={item.name}
        href={item.href!}
        className={parentRowClass(active)}
        title={collapsed ? item.name : undefined}
        aria-label={collapsed ? item.name : undefined}
        onClick={() => setExpandedSections([])}
      >
        {item.icon && (
          <span
            className="flex h-5 w-5 flex-shrink-0 items-center justify-center"
            style={{ color: active ? NAV_ACCENT : 'currentColor' }}
          >
            {item.icon}
          </span>
        )}
        {!collapsed && <span>{item.name}</span>}
      </Link>
    );
  };

  return (
    <div
      className="flex h-full flex-col"
      style={{ backgroundColor: NAV_BG, fontFamily: LATO }}
    >
      {/* Logo */}
      <div
        className={`flex h-16 items-center border-b border-white/10 ${
          collapsed ? 'justify-center px-2' : 'px-4'
        }`}
      >
        <Link
          href="/admin"
          className="flex items-center"
          aria-label="Alfonso Properties"
          title={collapsed ? 'Alfonso Properties' : undefined}
        >
          <BrandLogo
            variant={collapsed ? 'mark' : 'full'}
            height={collapsed ? 28 : 32}
            priority
            className="brightness-0 invert"
          />
        </Link>
      </div>

      {/* Navigation */}
      <nav className={`flex-1 overflow-y-auto py-3 ${collapsed ? 'px-1.5' : 'px-3'}`}>
        <div className="space-y-0.5">
          {menuItems.map((entry) =>
            isDivider(entry) ? (
              <div
                key={entry.id}
                role="separator"
                className={`my-3 border-t border-white/10 ${collapsed ? 'mx-1' : 'mx-2'}`}
              />
            ) : (
              renderMenuItem(entry)
            )
          )}
        </div>
      </nav>

      {/* User Profile */}
      <div className={`border-t border-white/10 ${collapsed ? 'p-2' : 'p-4'}`}>
        {collapsed ? (
          <div className="flex flex-col items-center gap-2">
            <Link
              href="/admin/profile"
              title={displayName}
              aria-label={displayName}
              className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-semibold uppercase text-black"
              style={{ backgroundColor: NAV_ACCENT }}
            >
              {session?.user?.firstName || session?.user?.lastName ? (
                `${session.user.firstName?.charAt(0) || ''}${session.user.lastName?.charAt(0) || ''}`
              ) : (
                <svg className="h-5 w-5 text-black" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                </svg>
              )}
            </Link>
            <button
              onClick={() => signOut({ callbackUrl: '/auth/signin' })}
              className="p-1.5 text-white/40 transition-colors hover:text-white"
              title="Sign out"
              aria-label="Sign out"
            >
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
            </button>
          </div>
        ) : (
          <div className="flex items-center space-x-3">
            <div className="flex-shrink-0">
              <div
                className="flex h-10 w-10 items-center justify-center rounded-full text-sm font-semibold uppercase text-black"
                style={{ backgroundColor: NAV_ACCENT }}
              >
                {session?.user?.firstName || session?.user?.lastName ? (
                  `${session.user.firstName?.charAt(0) || ''}${session.user.lastName?.charAt(0) || ''}`
                ) : (
                  <svg className="h-6 w-6 text-black" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                  </svg>
                )}
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-white">{displayName}</p>
              <p className="truncate text-xs text-white/50">{session?.user?.email || ''}</p>
            </div>
            <button
              onClick={() => signOut({ callbackUrl: '/auth/signin' })}
              className="p-1 text-white/40 transition-colors hover:text-white"
              title="Sign out"
            >
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

