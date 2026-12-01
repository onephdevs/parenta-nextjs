import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { invalidateDashboardCache } from '@/lib/cache/memory-cache';
import { BILLING_CYCLE_OPTIONS, parseBillingCycleMode } from '@/lib/billing-cycle';
import { loadBillingCycleMode, saveBillingCycleMode } from '@/lib/billing-cycle-settings';

export const dynamic = 'force-dynamic';

/** GET /api/settings/billing-cycle — the apartment billing period setting. */
export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;
  const mode = await loadBillingCycleMode(true);
  return NextResponse.json({ success: true, data: { mode, options: BILLING_CYCLE_OPTIONS } });
}

/** PUT /api/settings/billing-cycle  Body: { mode: 'cycle_16_15' | 'calendar' } */
export async function PUT(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;
    const body = await request.json().catch(() => ({}));
    const raw = String(body?.mode ?? '');
    if (!BILLING_CYCLE_OPTIONS.some((option) => option.value === raw)) {
      return NextResponse.json(
        { success: false, error: 'Choose "Half-month (16th to 15th)" or "Per month (calendar month)"' },
        { status: 400 }
      );
    }
    const mode = await saveBillingCycleMode(parseBillingCycleMode(raw));
    invalidateDashboardCache();
    return NextResponse.json({ success: true, data: { mode }, message: 'Billing period saved' });
  } catch (err) {
    console.error('PUT /api/settings/billing-cycle error:', err);
    return NextResponse.json({ success: false, error: 'Could not save the billing period' }, { status: 500 });
  }
}
