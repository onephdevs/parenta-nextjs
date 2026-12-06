import { describe, expect, it } from 'vitest';
import {
  defaultUtilityRates,
  displayUtilityAmount,
  parseStoredUtilityRates,
  parseUtilityRate,
  parseUtilityRateBook,
  ratesForBuildings,
  resolvePeriodRateMap,
} from '@/lib/apartment-utility-rates';

const BALIBAGO_DEFAULTS = {
  water: 194,
  electric: 42,
  rent: 4800,
  securityDeposit: 9600,
  advanceDeposit: 4800,
  utilityDeposit: 1000,
};

const VILLASOL_DEFAULTS = {
  water: 153,
  electric: 42,
  rent: 4800,
  securityDeposit: 9600,
  advanceDeposit: 4800,
  utilityDeposit: 1000,
};

describe('apartment utility rates', () => {
  it('starts from the office defaults', () => {
    expect(defaultUtilityRates('APRTMENT-2 VILLASOL')).toEqual(VILLASOL_DEFAULTS);
    expect(defaultUtilityRates('APARTMENT-1 BALIBAGO')).toEqual(BALIBAGO_DEFAULTS);
    expect(defaultUtilityRates('Other house')).toEqual({
      water: 0,
      electric: 0,
      rent: 0,
      securityDeposit: 0,
      advanceDeposit: 0,
      utilityDeposit: 0,
    });
  });

  it('rejects a blank or negative amount', () => {
    expect(parseUtilityRate('')).toBeNull();
    expect(parseUtilityRate('  ')).toBeNull();
    expect(parseUtilityRate('-1')).toBeNull();
    expect(parseUtilityRate('153')).toBe(153);
    expect(parseUtilityRate('42.5')).toBe(42.5);
  });

  it('keeps only complete saved rows and fills missing rent or deposits as 0', () => {
    expect(
      parseStoredUtilityRates(
        JSON.stringify({
          'b-1': { ...BALIBAGO_DEFAULTS },
          'b-2': { water: -1, electric: 42 },
          'b-3': { electric: 42 },
          'b-4': { water: 160, electric: 40 },
        })
      )
    ).toEqual({
      'b-1': BALIBAGO_DEFAULTS,
      'b-4': {
        water: 160,
        electric: 40,
        rent: 0,
        securityDeposit: 0,
        advanceDeposit: 0,
        utilityDeposit: 0,
      },
    });
    expect(parseStoredUtilityRates('not json')).toEqual({});
  });

  it('uses a saved amount ahead of the default, Balibago then Villasol', () => {
    const rows = ratesForBuildings(
      [
        { id: 'v', shortName: 'Villasol', name: 'Apartment 2 Villasol' },
        { id: 'b', shortName: 'Balibago', name: 'Apartment 1 Balibago' },
      ],
      {
        v: {
          water: 160,
          electric: 40,
          rent: 5000,
          securityDeposit: 10000,
          advanceDeposit: 5000,
          utilityDeposit: 1500,
        },
      }
    );
    expect(rows.map((row) => row.shortName)).toEqual(['Balibago', 'Villasol']);
    expect(rows[0]).toMatchObject(BALIBAGO_DEFAULTS);
    expect(rows[1]).toMatchObject({
      water: 160,
      electric: 40,
      rent: 5000,
      securityDeposit: 10000,
      advanceDeposit: 5000,
      utilityDeposit: 1500,
    });
  });

  it('keeps a billing period’s rates and never resolves Balibago or Villasol to 0', () => {
    const book = parseUtilityRateBook({
      periods: {
        '2026-12': {
          balibago: { water: 0, electric: 42, rent: 0 },
          villasol: {
            water: 160,
            electric: 40,
            rent: 5000,
            securityDeposit: 10000,
            advanceDeposit: 5000,
            utilityDeposit: 1500,
          },
        },
      },
      shared: {
        balibago: {
          water: 200,
          electric: 50,
          rent: 4500,
          securityDeposit: 9000,
          advanceDeposit: 4500,
          utilityDeposit: 800,
        },
      },
    });
    const resolved = resolvePeriodRateMap(
      [
        { id: 'balibago', shortName: 'Balibago' },
        { id: 'villasol', shortName: 'Villasol' },
      ],
      book,
      '2026-12'
    );
    expect(resolved.balibago).toEqual(BALIBAGO_DEFAULTS);
    expect(resolved.villasol).toEqual({
      water: 160,
      electric: 40,
      rent: 5000,
      securityDeposit: 10000,
      advanceDeposit: 5000,
      utilityDeposit: 1500,
    });

    const untouched = resolvePeriodRateMap(
      [{ id: 'balibago', shortName: 'Balibago' }],
      book,
      '2026-11'
    );
    expect(untouched.balibago).toEqual({
      water: 200,
      electric: 50,
      rent: 4500,
      securityDeposit: 9000,
      advanceDeposit: 4500,
      utilityDeposit: 800,
    });
  });

  it('shows the period default when a unit has no bill, and keeps a real amount', () => {
    expect(displayUtilityAmount(null, 42, false)).toBe(42);
    expect(displayUtilityAmount(0, 194, false)).toBe(194);
    expect(displayUtilityAmount(500, 42, false)).toBe(500);
    expect(displayUtilityAmount(null, 42, true)).toBeNull();
    expect(displayUtilityAmount(null, 4800, false)).toBe(4800);
  });
});
