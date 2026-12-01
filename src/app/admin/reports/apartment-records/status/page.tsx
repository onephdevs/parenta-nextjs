import { getServerSession } from 'next-auth/next';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { getApartmentRecords } from '@/lib/services/apartment-records-service';
import ApartmentStatusReportView from '@/components/features/reports/ApartmentStatusReportView';

export const metadata = {
  title: 'Status report | Apartment records | Parenta',
  description: 'Units grouped by status: overdue, unpaid, part paid, paid and vacant',
};

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function ApartmentStatusReportPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; buildingId?: string }>;
}) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== 'admin') {
    redirect('/auth/signin');
  }

  const params = await searchParams;
  const buildingIdRaw = params.buildingId || '';
  const initialBuildingId = UUID_RE.test(buildingIdRaw) ? buildingIdRaw : null;
  const month = params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : undefined;

  // All apartments are loaded once so the property filter changes without another request.
  const data = await getApartmentRecords({ month, buildingId: null });

  return (
    <div className="p-6">
      <ApartmentStatusReportView data={data} initialBuildingId={initialBuildingId} />
    </div>
  );
}
