import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { loadBillingCycleMode } from '@/lib/billing-cycle-settings';
import { setUnitOccupant, UnitLeaseError } from '@/lib/services/unit-lease-service';
import { MoveInAmountError, normalizeMoveInAmounts } from '@/lib/services/unit-deposit-service';

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function text(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * POST /api/reports/apartment-records/occupant
 * Body: { roomId, name?, phone?, email?, moveInDate?, monthlyRate?, monthKey?,
 *         deposit?, advance?, utilityDeposit?, paidOn? }
 * `deposit`, `advance` and `utilityDeposit` (0 to 10,000,000) are recorded only for a new move-in.
 * Name is optional: leave it blank and the unit gets a stand-in ("Tenant Unit N"). A unit with no
 * tenant gets its lease created here; a unit that already has one has the occupant record
 * corrected. Rent follows the unit unless `monthlyRate` is an agreed exception.
 */
export async function POST(request: NextRequest) {
  try {
    const { session, error } = await requireAdmin();
    if (error) return error;
    await loadBillingCycleMode();

    const body = await request.json().catch(() => ({}));
    const roomId = typeof body.roomId === 'string' ? body.roomId : '';
    if (!UUID_RE.test(roomId)) {
      return NextResponse.json({ success: false, error: 'A valid unit is required' }, { status: 400 });
    }
    const name = text(body.name) || '';
    const monthlyRate =
      body.monthlyRate == null || body.monthlyRate === '' ? null : Number(body.monthlyRate);
    if (monthlyRate != null && (!Number.isFinite(monthlyRate) || monthlyRate <= 0 || monthlyRate > 10_000_000)) {
      return NextResponse.json(
        { success: false, error: 'Enter a rent greater than zero, or leave it empty to use the unit rent' },
        { status: 400 }
      );
    }

    let amounts;
    try {
      amounts = normalizeMoveInAmounts({
        deposit: body.deposit,
        advance: body.advance,
        utilityDeposit: body.utilityDeposit,
      });
    } catch (amountError) {
      if (amountError instanceof MoveInAmountError) {
        return NextResponse.json(
          { success: false, error: amountError.message, code: 'invalid_amount' },
          { status: 400 }
        );
      }
      throw amountError;
    }
    const paidOn = text(body.paidOn, 10);
    if (paidOn && !/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
      return NextResponse.json(
        { success: false, error: 'Paid-on date must be a valid date' },
        { status: 400 }
      );
    }

    const result = await setUnitOccupant({
      roomId,
      name,
      phone: text(body.phone, 50),
      email: text(body.email, 200),
      moveInDate: text(body.moveInDate, 10),
      monthlyRate,
      monthKey: text(body.monthKey, 7),
      actorUserId: session?.user?.id || null,
      ...amounts,
      paidOn,
      emergencyContactName: text(body.emergencyContactName),
      emergencyContactPhone: text(body.emergencyContactPhone, 50),
      emergencyContactRelationship: text(body.emergencyContactRelationship, 100),
      additionalOccupantName: text(body.additionalOccupantName),
      additionalOccupantRelationship: text(body.additionalOccupantRelationship, 100),
      additionalOccupantPhone: text(body.additionalOccupantPhone, 50),
    });

    return NextResponse.json({
      success: true,
      data: result,
      message: result.updated
        ? 'Occupant updated'
        : `${name || 'Tenant'} moved in`,
    });
  } catch (err) {
    if (err instanceof UnitLeaseError) {
      return NextResponse.json({ success: false, error: err.message, code: err.code }, { status: 409 });
    }
    console.error('POST /api/reports/apartment-records/occupant error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to save occupant' },
      { status: 500 }
    );
  }
}
