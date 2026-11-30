import { describe, expect, it } from 'vitest';
import {
  buildingKeyFromText,
  dayBefore,
  findOpeningBalancesInGrid,
  parseCsvGrid,
  sheetAddsUp,
} from '@/lib/collection-opening-sheet';

const SHEET_TAIL = `,,,"32,046","6,578",,,,,
Aprt-1 Balibago Collection =,,"170,340",,Electrill,Water,,,,
Previous Total Collection =,,"5,980,891",,,,,,,
Over All Collection =,,"6,151,231",,,,,,,
`;

describe('parseCsvGrid', () => {
  it('keeps commas inside quotes and reads every row', () => {
    const grid = parseCsvGrid(SHEET_TAIL);
    expect(grid).toHaveLength(4);
    expect(grid[1][2]).toBe('170,340');
    expect(grid[2][0]).toBe('Previous Total Collection =');
  });

  it('handles quotes, blank cells, CRLF and a byte order mark', () => {
    const grid = parseCsvGrid('\uFEFFa,"b ""q"" c",\r\n,,x\r\n');
    expect(grid).toEqual([
      ['a', 'b "q" c', ''],
      ['', '', 'x'],
    ]);
  });
});

describe('findOpeningBalancesInGrid', () => {
  it('reads the previous total under the apartment heading with the sheet figures beside it', () => {
    const found = findOpeningBalancesInGrid(parseCsvGrid(SHEET_TAIL));
    expect(found).toEqual([
      {
        buildingKey: 'balibago',
        heading: 'Aprt-1 Balibago Collection =',
        previous: 5980891,
        cycle: 170340,
        overall: 6151231,
        row: 3,
      },
    ]);
    expect(sheetAddsUp(found[0])).toBe(true);
  });

  it('finds one entry per apartment when both are present', () => {
    const grid = parseCsvGrid(
      [
        'Aprt-1 Balibago Collection =,,"100",',
        'Previous Total Collection =,,"1,000",',
        'Over All Collection =,,"1,100",',
        ',,,',
        'Aprt-2 Villasol Collection =,,"50",',
        'Previous Total Collection =,,"400",',
        'Over All Collection =,,"450",',
      ].join('\n')
    );
    const found = findOpeningBalancesInGrid(grid);
    expect(found.map((f) => [f.buildingKey, f.previous])).toEqual([
      ['balibago', 1000],
      ['villasol', 400],
    ]);
  });

  it('flags a sheet whose own arithmetic is off', () => {
    const [finding] = findOpeningBalancesInGrid(
      parseCsvGrid('Aprt-1 Balibago Collection =,,"100",\nPrevious Total Collection =,,"1,000",\nOver All Collection =,,"1,200",')
    );
    expect(sheetAddsUp(finding)).toBe(false);
  });

  it('returns nothing when the sheet has no previous total', () => {
    expect(findOpeningBalancesInGrid(parseCsvGrid('Unit 1,15-Jul-26,"4,800"\nTotal Collection,,"248,792"'))).toEqual([]);
  });

  it('keeps a finding with no recognisable apartment so the admin can pick one', () => {
    const [finding] = findOpeningBalancesInGrid(parseCsvGrid('Previous Total Collection =,,"900",'));
    expect(finding.buildingKey).toBeNull();
    expect(finding.previous).toBe(900);
    expect(sheetAddsUp(finding)).toBeNull();
  });
});

describe('helpers', () => {
  it('matches the apartment names used on the sheet and in the system', () => {
    expect(buildingKeyFromText('APARTMENT-1 BALIBAGO')).toBe('balibago');
    expect(buildingKeyFromText('APRTMENT-2 VILLASOL')).toBe('villasol');
    expect(buildingKeyFromText('Aprt-2 Villasol Collection =')).toBe('villasol');
    expect(buildingKeyFromText('test1')).toBeNull();
  });

  it('gives the day before a cycle starts', () => {
    expect(dayBefore('2026-06-16')).toBe('2026-06-15');
    expect(dayBefore('2026-03-01')).toBe('2026-02-28');
  });
});
