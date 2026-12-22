/**
 * listings.price is text, as the agent typed it. This is the one place that
 * turns it into a number (US-714): stripping the letters used to make "$1.2M"
 * into $1 and "Call for price" into $0 on the agent's public page.
 *
 * It reads exactly what parse_listing_price() in the database reads
 * (20261222000708), so a price shown, sorted or put in JSON-LD is the one
 * buyers are matched on. listingPrice.cases.json holds the two together: the
 * unit test and scripts/verify-schema.mjs both run it.
 *
 * Kept free of `@/` imports so the Pages Functions bundle can import it.
 */
import { formatPrice } from './format';

export interface ListingPrice {
  low: number;
  /** The same as `low` unless the agent gave a range. */
  high: number;
}

const AMOUNT =
  '(?:us\\$|usd|\\$)? ?(\\d{1,3}(?:,\\d{3})+|\\d{1,12})(\\.\\d+)? ?(k|thousand|m|mm|mil|million)?(?: ?usd)?';
const PRICE = new RegExp(`^${AMOUNT}(?: ?(?:-|–|—|to) ?${AMOUNT})?$`);

const UNITS: Record<string, number> = { k: 1e3, t: 1e3, m: 1e6 };

/** Rounded to the cent, since 1.1 * 1,000,000 is not whole in floating point. */
const amount = (digits: string, unit: string | undefined): number =>
  Math.round(Number(digits.replace(/,/g, '')) * (UNITS[unit?.[0] ?? ''] ?? 1) * 100) / 100;

/**
 * The price as numbers, or null when it is not one: "Call for price",
 * "from 450k", "2,500/mo", and anything under 1,000 ("450" may mean 450k).
 */
export function readListingPrice(price: unknown): ListingPrice | null {
  const text = String(price ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  const found = text.length <= 60 ? PRICE.exec(text) : null;
  if (!found) return null;
  const [, lowDigits, lowCents = '', lowUnit, highDigits, highCents = '', highUnit] = found;
  // "1.2-1.4M" and "450-475k" say the unit once, for both.
  const bare = amount(lowDigits + lowCents, undefined);
  const low = amount(lowDigits + lowCents, lowUnit ?? (bare < 1000 ? highUnit : undefined));
  const high = highDigits === undefined ? low : amount(highDigits + highCents, highUnit);
  return low >= 1000 && high >= low ? { low, high } : null;
}

/**
 * The price for a person to read: "$1,200,000", or "$450,000 – $475,000" for a
 * range. A price that is not a number is repeated as the agent typed it, and
 * one that says nothing ("", "0", "$0.00") is an empty string.
 */
export function listingPriceText(price: unknown): string {
  const read = readListingPrice(price);
  if (read) {
    return read.high > read.low
      ? `${formatPrice(read.low)} – ${formatPrice(read.high)}`
      : formatPrice(read.low);
  }
  const typed = String(price ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return /[1-9\p{L}]/u.test(typed) ? typed : '';
}

/**
 * The one number for JSON-LD, or a price per square foot. Undefined for a range
 * as well as for an unreadable price: neither has a single right answer.
 */
export function exactListingPrice(price: unknown): number | undefined {
  const read = readListingPrice(price);
  return read && read.low === read.high ? read.low : undefined;
}

/**
 * What the readable prices add up to, and how many there were. A range counts
 * at its low end.
 */
export function totalListingPrices(listings: readonly { price?: unknown }[]): {
  total: number;
  priced: number;
} {
  const read = listings.map((l) => readListingPrice(l.price)).filter((p) => p !== null);
  return { total: read.reduce((sum, p) => sum + p.low, 0), priced: read.length };
}

/** Sort order by price. A price that cannot be read goes last in either direction. */
export function compareListingPrices(a: unknown, b: unknown, order: 'low' | 'high'): number {
  const [x, y] = [readListingPrice(a), readListingPrice(b)];
  if (!x || !y) return Number(!x) - Number(!y);
  return order === 'low' ? x.low - y.low || x.high - y.high : y.high - x.high || y.low - x.low;
}

export interface PriceAdjustment {
  type: 'increase' | 'decrease' | 'set';
  value: number;
  unit: 'percent' | 'amount';
}

/**
 * The price to store after a bulk change, or null to leave it as it is: 5% off
 * "Call for price" is not a price, and neither is anything at or below zero.
 */
export function adjustListingPrice(price: unknown, change: PriceAdjustment): string | null {
  const now = change.type === 'set' ? 0 : exactListingPrice(price);
  if (now === undefined || !Number.isFinite(change.value)) return null;
  const by = change.unit === 'percent' ? (now * change.value) / 100 : change.value;
  const next =
    change.type === 'set' ? change.value : change.type === 'increase' ? now + by : now - by;
  return next > 0 ? String(Math.round(next * 100) / 100) : null;
}
