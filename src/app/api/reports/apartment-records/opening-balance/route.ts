import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import {
  OpeningBalanceError,
  dayBefore,
  listOpeningBalances,
  listOpeningBuildings,
  paymentsUpTo,
  previewOpeningBalancesFromSheet,
  removeOpeningBalance,
  saveOpeningBalance,
} from '@/lib/services/collection-opening-balance';

export const dynamic = 'force-dynamic';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BYTES = 6 * 1024 * 1024;

function fail(error: unknown, fallback: string) {
  const known = error instanceof OpeningBalanceError;
  if (!known) console.error('opening-balance route error:', error);
  return NextResponse.json(
    { success: false, error: known ? error.message : fallback },
    { status: known ? 400 : 500 }
  );
}

/** Balances already set, the apartments to choose from, and the date a new balance defaults to. */
export async function GET(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;
    const startDate = request.nextUrl.searchParams.get('startDate') || '';
    const [balances, buildings] = await Promise.all([listOpeningBalances(), listOpeningBuildings()]);
    return NextResponse.json({
      success: true,
      data: {
        balances,
        buildings,
        // The sheet being imported is the cycle on screen, so its previous total stands the day before.
        defaultAsOfDate: DATE_RE.test(startDate) ? dayBefore(startDate) : null,
      },
    });
  } catch (err) {
    return fail(err, 'Could not load opening balances');
  }
}

/**
 * multipart/form-data (file, asOfDate): read the sheet and preview, saving nothing.
 * application/json ({ coverage }): what a typed amount would replace.
 * application/json ({ items, startDate, endDate }): save what the admin confirmed or typed.
 */
export async function POST(request: NextRequest) {
  try {
    const { session, error } = await requireAdmin();
    if (error) return error;
    const contentType = request.headers.get('content-type') || '';

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      const asOfDate = String(form.get('asOfDate') || '');
      if (!(file instanceof File)) {
        return NextResponse.json({ success: false, error: 'Choose the apartment records sheet' }, { status: 400 });
      }
      if (file.size > MAX_BYTES) {
        return NextResponse.json({ success: false, error: 'File must be 6 MB or smaller' }, { status: 400 });
      }
      const preview = await previewOpeningBalancesFromSheet({
        buffer: Buffer.from(await file.arrayBuffer()),
        fileName: file.name,
        asOfDate,
      });
      return NextResponse.json({ success: true, data: preview });
    }

    const body = await request.json();

    if (body.coverage) {
      const buildingId = String(body.coverage.buildingId || '');
      const asOfDate = String(body.coverage.asOfDate || '');
      if (!UUID_RE.test(buildingId) || !DATE_RE.test(asOfDate)) {
        return NextResponse.json({ success: false, error: 'Choose an apartment and a date' }, { status: 400 });
      }
      return NextResponse.json({
        success: true,
        data: { coveredByOpening: await paymentsUpTo(buildingId, asOfDate) },
      });
    }

    const startDate = String(body.startDate || '');
    const endDate = String(body.endDate || '');
    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
      return NextResponse.json({ success: false, error: 'A valid billing period is required' }, { status: 400 });
    }
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0 || items.length > 20) {
      return NextResponse.json({ success: false, error: 'Add at least one opening balance' }, { status: 400 });
    }

    const saved = [];
    for (const item of items) {
      const buildingId = String(item?.buildingId || '');
      const asOfDate = String(item?.asOfDate || '');
      const amount = Number(item?.amount);
      if (!UUID_RE.test(buildingId)) {
        return NextResponse.json({ success: false, error: 'Choose an apartment for every amount' }, { status: 400 });
      }
      if (!DATE_RE.test(asOfDate)) {
        return NextResponse.json({ success: false, error: 'Choose the date the balance stands as of' }, { status: 400 });
      }
      if (!Number.isFinite(amount) || amount < 0) {
        return NextResponse.json({ success: false, error: 'Enter an amount of zero or more' }, { status: 400 });
      }
      saved.push(
        await saveOpeningBalance({
          buildingId,
          amount,
          asOfDate,
          source: item?.source === 'sheet' ? 'sheet' : 'manual',
          sourceLabel: typeof item?.sourceLabel === 'string' ? item.sourceLabel.slice(0, 200) : null,
          note: typeof item?.note === 'string' ? item.note.slice(0, 500) : null,
          actorUserId: session?.user?.id || null,
          startDate,
          endDate,
        })
      );
    }
    return NextResponse.json({
      success: true,
      data: { balances: saved },
      message: saved.length === 1 ? 'Opening balance saved' : `${saved.length} opening balances saved`,
    });
  } catch (err) {
    return fail(err, 'Could not save the opening balance');
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { session, error } = await requireAdmin();
    if (error) return error;
    const params = request.nextUrl.searchParams;
    const buildingId = params.get('buildingId') || '';
    const startDate = params.get('startDate') || '';
    const endDate = params.get('endDate') || '';
    if (!UUID_RE.test(buildingId) || !DATE_RE.test(startDate) || !DATE_RE.test(endDate)) {
      return NextResponse.json({ success: false, error: 'Choose an apartment' }, { status: 400 });
    }
    const removed = await removeOpeningBalance({
      buildingId,
      actorUserId: session?.user?.id || null,
      startDate,
      endDate,
    });
    if (!removed) {
      return NextResponse.json({ success: false, error: 'No opening balance is set for that apartment' }, { status: 404 });
    }
    return NextResponse.json({ success: true, message: 'Opening balance removed' });
  } catch (err) {
    return fail(err, 'Could not remove the opening balance');
  }
}
