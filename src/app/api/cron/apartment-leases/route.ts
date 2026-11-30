import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { healApartmentLeases } from '@/lib/services/unit-lease-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Daily job (Vercel Cron) and an admin "run now".
 * Repairs lease/unit drift and opens the current billing period so rent invoices exist.
 * Cron calls carry `Authorization: Bearer $CRON_SECRET`; an admin session also works.
 */
async function authorize(request: NextRequest): Promise<NextResponse | null> {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get('authorization') || '';
  if (secret && header === `Bearer ${secret}`) return null;
  const { error } = await requireAdmin();
  return error;
}

async function run(request: NextRequest) {
  const denied = await authorize(request);
  if (denied) return denied;
  try {
    const result = await healApartmentLeases();
    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    console.error('apartment-leases job failed:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Job failed' },
      { status: 500 }
    );
  }
}

export const GET = run;
export const POST = run;
