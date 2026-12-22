import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUYER_QUALIFIERS } from './leadFormSchema';
import {
  BLANK_CRITERIA,
  BUYER_PROPERTY_TYPES,
  criteriaErrors,
  criteriaFromDeal,
  criteriaFromLead,
  hasCriteria,
  parseAreas,
  parsePriceLimit,
  parsePriceRange,
  toBuyerCriteria,
} from './buyerCriteria';

it('offers exactly the property types the database accepts', () => {
  const sql = readFileSync(
    join(process.cwd(), 'supabase/migrations/20261222000708_listing_buyer_matches.sql'),
    'utf8'
  );
  const accepted = /criteria_property_types <@ ARRAY\[([^\]]*)\]/.exec(sql)?.[1] ?? '';
  expect(accepted.match(/[a-z_]+/g)).toEqual(BUYER_PROPERTY_TYPES.map((t) => t.value));
});

describe('parsePriceLimit', () => {
  it.each([
    ['$450,000', 450000],
    ['450k', 450000],
    ['1.1M', 1100000],
    ['', null],
    ['450', undefined],
    ['about 450k', undefined],
    ['4,50', undefined],
    ['-450k', undefined],
  ])('reads %j as %j', (text, expected) => {
    expect(parsePriceLimit(text)).toBe(expected);
  });
});

describe('parsePriceRange', () => {
  it.each([
    ['400000-450000', 400000, 450000],
    ['$400,000 to $450,000', 400000, 450000],
    ['500-750k', 500000, 750000],
    ['under 500k', null, 500000],
    ['over $1M', 1000000, null],
    ['450000', null, null],
    ['750k-500k', null, null],
    ['flexible', null, null],
    [null, null, null],
  ])('reads %j', (text, min, max) => {
    expect(parsePriceRange(text)).toEqual({ min, max });
  });
});

describe('criteriaFromLead', () => {
  const buyer = (price_range: string | null, form_data: Record<string, string> = {}) =>
    criteriaFromLead({ lead_type: 'buyer', price_range, form_data });

  it('reads every price and bedroom answer the buyer form offers', () => {
    const options = (key: string) =>
      (BUYER_QUALIFIERS.find((q) => q.key === key)?.options ?? []).map(([value]) => value);
    expect(
      options('priceRange').map((v) => {
        const c = buyer(v);
        return [v, c.min_price, c.max_price];
      })
    ).toEqual([
      ['0-250k', '', '250,000'],
      ['250k-500k', '250,000', '500,000'],
      ['500k-750k', '500,000', '750,000'],
      ['750k-1m', '750,000', '1,000,000'],
      ['1m-2m', '1,000,000', '2,000,000'],
      ['2m+', '2,000,000', ''],
    ]);
    expect(options('bedrooms').map((bedrooms) => buyer(null, { bedrooms }).min_beds)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
    expect(
      options('propertyType').map((propertyType) => buyer(null, { propertyType }).types)
    ).toEqual([['single_family'], ['condo', 'townhouse'], ['multi_family'], ['land'], []]);
  });

  it('takes nothing from a seller, whose answers describe the home they have', () => {
    expect(
      criteriaFromLead({
        lead_type: 'seller',
        price_range: '500k-750k',
        form_data: { bedrooms: '4', propertyType: 'condo' },
      })
    ).toEqual(BLANK_CRITERIA);
  });

  it('survives form_data that is not an object', () => {
    expect(criteriaFromLead({ lead_type: 'buyer', price_range: null, form_data: ['3'] })).toEqual(
      BLANK_CRITERIA
    );
  });
});

describe('parseAreas', () => {
  it.each([
    ['Austin, Round Rock, 78704', ['Austin', 'Round Rock', '78704']],
    ['Austin, tx, 78704', ['Austin, TX', '78704']],
    ['Austin TX; Dallas', ['Austin, TX', 'Dallas']],
    ['Austin, TX 78704', ['78704']],
    ['Austin TX 78704-1234', ['78704']],
    ['austin, Austin , , ', ['austin']],
    ['', []],
  ])('reads %j', (text, expected) => {
    expect(parseAreas(text)).toEqual(expected);
  });
});

describe('storing criteria', () => {
  it('stores blanks as null, and reads back what it stored', () => {
    expect(hasCriteria(toBuyerCriteria(BLANK_CRITERIA))).toBe(false);
    const stored = {
      criteria_min_price: 400000,
      criteria_max_price: 1250000,
      criteria_min_beds: 3,
      criteria_min_baths: 2.5,
      criteria_property_types: ['condo'],
      criteria_areas: ['Austin, TX', '78704'],
    };
    expect(toBuyerCriteria(criteriaFromDeal(stored))).toEqual(stored);
  });

  it('refuses what it cannot read, and a range the wrong way round', () => {
    expect(criteriaErrors(BLANK_CRITERIA)).toEqual({});
    expect(criteriaErrors({ ...BLANK_CRITERIA, min_price: '450', max_price: 'any' })).toEqual({
      min_price: expect.any(String),
      max_price: expect.any(String),
    });
    expect(criteriaErrors({ ...BLANK_CRITERIA, min_price: '2m', max_price: '1m' })).toEqual({
      max_price: 'This is below the lowest price',
    });
  });
});
