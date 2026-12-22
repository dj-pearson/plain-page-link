import { describe, it, expect } from 'vitest';
import cases from './listingPrice.cases.json';
import {
  adjustListingPrice,
  compareListingPrices,
  exactListingPrice,
  listingPriceText,
  readListingPrice,
  totalListingPrices,
} from './listingPrice';

describe('readListingPrice (US-714)', () => {
  // verify-schema.mjs runs the same table through parse_listing_price().
  it.each(Object.entries(cases))('reads %j as the database does', (typed, expected) => {
    const read = readListingPrice(typed);
    expect(read && [read.low, read.high]).toEqual(expected);
  });

  it('reads a non-breaking space, a number, and nothing at all', () => {
    expect(readListingPrice('$450,000\u00a0–\u00a0$475,000')).toEqual({
      low: 450000,
      high: 475000,
    });
    expect(readListingPrice(525000)).toEqual({ low: 525000, high: 525000 });
    expect(readListingPrice(null)).toBeNull();
    expect(readListingPrice(`${' 1'.repeat(40)}`)).toBeNull();
  });
});

describe('listingPriceText', () => {
  it.each([
    ['$1.2M', '$1,200,000'],
    ['450k', '$450,000'],
    ['1,250,000', '$1,250,000'],
    ['450-475k', '$450,000 – $475,000'],
    ['Call for  price ', 'Call for price'],
    ['2,500/mo', '2,500/mo'],
    ['450,000+', '450,000+'],
    ['0', ''],
    ['$0.00', ''],
    ['', ''],
    [null, ''],
  ])('%j reads %j', (typed, shown) => {
    expect(listingPriceText(typed)).toBe(shown);
  });
});

describe('exactListingPrice', () => {
  it('gives structured data no number for a range or a phrase', () => {
    expect(exactListingPrice('$1.2M')).toBe(1200000);
    expect(exactListingPrice('450k-475k')).toBeUndefined();
    expect(exactListingPrice('Call for price')).toBeUndefined();
  });
});

describe('sorting and totals', () => {
  it('puts unreadable prices last in both directions', () => {
    const prices = ['Call for price', '900k', '$1.2M', '', '450,000'];
    const sorted = (order: 'low' | 'high') =>
      [...prices].sort((a, b) => compareListingPrices(a, b, order));
    expect(sorted('low')).toEqual(['450,000', '900k', '$1.2M', 'Call for price', '']);
    expect(sorted('high')).toEqual(['$1.2M', '900k', '450,000', 'Call for price', '']);
  });

  it('leaves unreadable prices out of the total and the count', () => {
    expect(
      totalListingPrices([{ price: '$1.2M' }, { price: 'Call for price' }, { price: '400-450k' }])
    ).toEqual({ total: 1600000, priced: 2 });
  });
});

describe('adjustListingPrice', () => {
  it('changes a single amount and leaves anything else alone', () => {
    const tenOff = { type: 'decrease', value: 10, unit: 'percent' } as const;
    expect(adjustListingPrice('$1.2M', tenOff)).toBe('1080000');
    expect(adjustListingPrice('Call for price', tenOff)).toBeNull();
    expect(adjustListingPrice('450k-475k', tenOff)).toBeNull();
    expect(
      adjustListingPrice('450k', { type: 'decrease', value: 450000, unit: 'amount' })
    ).toBeNull();
    expect(
      adjustListingPrice('Call for price', { type: 'set', value: 500000, unit: 'amount' })
    ).toBe('500000');
  });
});
