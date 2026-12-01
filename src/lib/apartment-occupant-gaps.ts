/**
 * Which occupied units still need real occupant details.
 *
 * Units created by the sheet import or the nightly job carry a stand-in tenant ("Tenant Unit 5")
 * with no phone or email. The office uses this to see what is left to fill in. Pure and free of
 * server imports so the records service and the view can both use it.
 */

export type OccupantGap = 'name' | 'phone' | 'email';

export interface OccupantGapInput {
  tenantName: string | null | undefined;
  phone: string | null | undefined;
  email: string | null | undefined;
  /** No tenant on the unit: nothing to fill in. */
  vacant?: boolean;
}

export interface OccupantsNeedingDetails {
  /** Occupied units missing at least one detail. */
  total: number;
  /** Units whose tenant still has a stand-in name. */
  missingName: number;
  /** Units missing a phone number or an email. */
  missingContact: number;
}

/** "Tenant Unit 5" / "Tenant 5" is the stand-in name used until the real occupant is entered. */
export function isStandInTenantName(name: string | null | undefined): boolean {
  return /^tenant\b/i.test(String(name || '').trim());
}

/** What is missing for one unit, in a fixed order: name, phone, email. Vacant units have none. */
export function occupantGapsForUnit(input: OccupantGapInput): OccupantGap[] {
  if (input.vacant) return [];
  const gaps: OccupantGap[] = [];
  if (isStandInTenantName(input.tenantName)) gaps.push('name');
  if (!String(input.phone || '').trim()) gaps.push('phone');
  if (!String(input.email || '').trim()) gaps.push('email');
  return gaps;
}

export interface OccupantGapUnit {
  /** Unit label. The admin/office space is not a rented unit, so it is never counted. */
  unit?: string;
  occupantGaps?: OccupantGap[];
}

/** Counts across units. Each unit counts once per bucket, however many details it lacks. */
export function summarizeOccupantGaps(units: OccupantGapUnit[]): OccupantsNeedingDetails {
  const summary: OccupantsNeedingDetails = { total: 0, missingName: 0, missingContact: 0 };
  for (const unit of units) {
    if (String(unit.unit || '').trim().toLowerCase() === 'admin') continue;
    const gaps = unit.occupantGaps ?? [];
    if (gaps.length === 0) continue;
    summary.total += 1;
    if (gaps.includes('name')) summary.missingName += 1;
    if (gaps.includes('phone') || gaps.includes('email')) summary.missingContact += 1;
  }
  return summary;
}

/** Plain-language list for a unit, e.g. "name, phone". */
export function describeOccupantGaps(gaps: OccupantGap[]): string {
  return gaps.join(', ');
}
