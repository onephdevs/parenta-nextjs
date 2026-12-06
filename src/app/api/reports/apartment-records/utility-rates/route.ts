import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import pool from '@/lib/db';
import { parseUtilityRate, type UtilityKindRates } from '@/lib/apartment-utility-rates';
import {
  loadUtilityRateBook,
  savePeriodUtilityRates,
} from '@/lib/apartment-utility-rates-settings';

export const dynamic = 'force-dynamic';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MONTH_RE = /^\d{4}-\d{2}$/;

export async function GET(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const monthKey = request.nextUrl.searchParams.get('month') || '';
    if (!MONTH_RE.test(monthKey)) {
      return NextResponse.json(
        { success: false, error: 'Choose a billing period' },
        { status: 400 }
      );
    }

    const book = await loadUtilityRateBook();
    return NextResponse.json({
      success: true,
      monthKey,
      period: book.periods[monthKey] ?? {},
      shared: book.shared,
    });
  } catch (err) {
    console.error('[utility-rates] read failed', err);
    return NextResponse.json(
      { success: false, error: 'Could not load apartment rates' },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const { error } = await requireAdmin();
    if (error) return error;

    const body = await request.json().catch(() => null);
    const monthKey = typeof body?.monthKey === 'string' ? body.monthKey : '';
    if (!MONTH_RE.test(monthKey)) {
      return NextResponse.json(
        { success: false, error: 'Choose a billing period' },
        { status: 400 }
      );
    }
    const rows = Array.isArray(body?.rates) ? body.rates : null;
    if (!rows || rows.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'Add rent, utility, and deposit amounts for each apartment',
        },
        { status: 400 }
      );
    }

    const updates: Record<string, UtilityKindRates> = {};
    for (const row of rows) {
      if (!row || typeof row !== 'object') {
        return NextResponse.json(
          {
            success: false,
            error: 'Each apartment needs rent, water, electric, and deposit amounts',
          },
          { status: 400 }
        );
      }
      const buildingId = typeof row.buildingId === 'string' ? row.buildingId : '';
      if (!UUID_RE.test(buildingId)) {
        return NextResponse.json(
          { success: false, error: 'Choose an apartment on this page' },
          { status: 400 }
        );
      }
      const water = parseUtilityRate(row.water);
      const electric = parseUtilityRate(row.electric);
      const rent = parseUtilityRate(row.rent);
      const securityDeposit = parseUtilityRate(row.securityDeposit);
      const advanceDeposit = parseUtilityRate(row.advanceDeposit);
      const utilityDeposit = parseUtilityRate(row.utilityDeposit);
      if (
        water == null ||
        electric == null ||
        rent == null ||
        securityDeposit == null ||
        advanceDeposit == null ||
        utilityDeposit == null ||
        water === 0 ||
        electric === 0 ||
        rent === 0 ||
        securityDeposit === 0 ||
        advanceDeposit === 0 ||
        utilityDeposit === 0
      ) {
        return NextResponse.json(
          {
            success: false,
            error: 'Rent, water, electric, and deposit amounts for this billing period cannot be 0',
          },
          { status: 400 }
        );
      }
      updates[buildingId] = {
        water,
        electric,
        rent,
        securityDeposit,
        advanceDeposit,
        utilityDeposit,
      };
    }

    const ids = Object.keys(updates);
    const found = await pool.query(`SELECT id FROM buildings WHERE id = ANY($1::uuid[])`, [ids]);
    if (found.rows.length !== ids.length) {
      return NextResponse.json(
        { success: false, error: 'One of these apartments is no longer on the books' },
        { status: 400 }
      );
    }

    const book = await savePeriodUtilityRates(monthKey, updates);
    return NextResponse.json({
      success: true,
      monthKey,
      period: book.periods[monthKey] ?? {},
      shared: book.shared,
    });
  } catch (err) {
    console.error('[utility-rates] save failed', err);
    return NextResponse.json(
      { success: false, error: 'Could not save apartment rates' },
      { status: 500 }
    );
  }
}
