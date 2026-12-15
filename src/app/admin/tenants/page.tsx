import { getAllTenants, getTenantStats } from '@/lib/api/tenants';
import { getAllBuildings } from '@/lib/api/buildings';
import { getTenantListInsights } from '@/lib/services/tenant-list-insights';
import TenantsList from '@/components/features/TenantsList';
import { PageHeader } from '@/components/ui/PageHeader';
import { ListStatusLine } from '@/components/ui/ListSummaryCard';
import { Tenant } from '@/types/database';
import AddTenantButton from '@/components/features/tenants/AddTenantButton';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';

export const revalidate = 60;

async function getTenantsData() {
  try {
    const [tenantsData, stats, buildingsData] = await Promise.all([
      getAllTenants({ page: 1, limit: 500 }),
      getTenantStats(),
      getAllBuildings({ limit: 100 }),
    ]);

    const tenantIds = tenantsData.tenants.map((t) => t.id);
    const insightsMap = await getTenantListInsights(tenantIds);
    const tenants = tenantsData.tenants.map((t) => ({
      ...t,
      insights: insightsMap[t.id],
    }));

    return {
      tenants,
      stats,
      buildings: buildingsData.buildings,
    };
  } catch (error) {
    console.error('Error fetching tenants data:', error);
    return {
      tenants: [],
      stats: null,
      buildings: [],
    };
  }
}

export default async function TenantsPage() {
  const { tenants, stats, buildings } = await getTenantsData();

  return (
    <div className="space-y-6 p-6">
      <PageHeader
        title="Tenants"
        description="Manage your tenant relationships"
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/tenants/inquiries">
              <Button variant="outline">Inquiries</Button>
            </Link>
            <AddTenantButton />
          </div>
        }
      />

      {stats ? (
        <ListStatusLine
          items={[
            {
              key: 'active',
              label: `${stats.active || 0} active`,
              dot: 'bg-emerald-600',
              emphasis: true,
            },
            {
              key: 'pending',
              label: `${stats.pending || 0} pending`,
              dot: 'bg-amber-500',
              emphasis: (stats.pending || 0) > 0,
            },
            { key: 'total', label: `${stats.total || 0} tenants`, dot: 'bg-gray-400' },
          ]}
        />
      ) : null}

      <TenantsList tenants={tenants as Tenant[]} buildings={buildings} />
    </div>
  );
}
