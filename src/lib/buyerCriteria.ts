/**
 * What a buyer is looking for (US-708): the deals.criteria_* columns, the text
 * the deal form holds for them, and what a lead's own answers fill in.
 *
 * The matching itself is listing_buyer_matches() in the database
 * (20261222000708). Nothing here decides whether a home fits.
 */
import type { DealRow } from '@/lib/deals';
import type { Lead } from '@/types/lead';

export type BuyerCriteria = Pick<
  DealRow,
  | 'criteria_min_price'
  | 'criteria_max_price'
  | 'criteria_min_beds'
  | 'criteria_min_baths'
  | 'criteria_property_types'
  | 'criteria_areas'
>;

/** The types the listing forms store, in the words an agent reads. */
export const BUYER_PROPERTY_TYPES = [
  { value: 'single_family', label: 'Single family' },
  { value: 'condo', label: 'Condo' },
  { value: 'townhouse', label: 'Townhouse' },
  { value: 'multi_family', label: 'Multi-family' },
  { value: 'land', label: 'Land' },
  { value: 'commercial', label: 'Commercial' },
] as const;

export const MAX_AREAS = 20;

/** The criteria as the form holds them. Blank text and an empty list mean "any". */
export interface CriteriaText {
  min_price: string;
  max_price: string;
  min_beds: string;
  min_baths: string;
  types: string[];
  /** Cities and zip codes, separated by commas. */
  areas: string;
}

export const BLANK_CRITERIA: CriteriaText = {
  min_price: '',
  max_price: '',
  min_beds: '',
  min_baths: '',
  types: [],
  areas: '',
};

const AMOUNT = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d{1,12})(\.\d+)?\s*(k|m)?$/i;
const UNITS: Record<string, number> = { k: 1_000, m: 1_000_000 };

function readAmount(text: string): { value: number; unit: string } | null {
  const found = AMOUNT.exec(text.trim());
  if (!found) return null;
  const unit = (found[3] ?? '').toLowerCase();
  // Rounded, since 1.1 * 1,000,000 is not a whole number in floating point.
  const value = Number(found[1].replace(/,/g, '') + (found[2] ?? '')) * (UNITS[unit] ?? 1);
  return { value: Math.round(value * 100) / 100, unit };
}

/**
 * A price limit an agent typed: "$450,000", "450k" and "1.2M" all read. Null
 * when blank; undefined when it is something else, or too small to be the price
 * of a home ("450" may mean 450,000, and guessing would hide listings).
 */
export function parsePriceLimit(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const amount = readAmount(text);
  return amount && amount.value >= 1000 && amount.value < 1e12 ? amount.value : undefined;
}

/**
 * leads.price_range as limits. The buyer form sends "0-250k", "500k-750k" and
 * "2m+"; older leads hold "400000-450000" or a phrase like "under 500k".
 * Anything else, one bare number included, sets no limit: it is not known
 * whether that was a floor, a ceiling or a middle.
 */
export function parsePriceRange(text: string | null | undefined): {
  min: number | null;
  max: number | null;
} {
  const none = { min: null, max: null };
  const words = (text ?? '').trim().toLowerCase();
  const one = (limit: string) => parsePriceLimit(limit) ?? null;

  const ceiling = /^(?:under|below|up to|max)\s+(.+)$/.exec(words);
  if (ceiling) return { min: null, max: one(ceiling[1]) };
  const floor = /^(?:over|above|from|min)\s+(.+)$/.exec(words) ?? /^(.+)\+$/.exec(words);
  if (floor) return { min: one(floor[1]), max: null };

  const ends = words.split(/\s*(?:-|–|—|\bto\b)\s*/);
  if (ends.length !== 2) return none;
  const high = readAmount(ends[1]);
  let low = readAmount(ends[0]);
  // "500-750k" says the unit once, for both.
  if (low && high && !low.unit && low.value < 1000) low = readAmount(ends[0] + high.unit);
  if (!low || !high || high.value < 1000 || low.value > high.value) return none;
  return { min: low.value >= 1000 ? low.value : null, max: high.value };
}

/** "3" is 3 and "5+" is 5; anything else is no minimum. */
function parseMinimum(answer: unknown): string {
  const found = typeof answer === 'string' ? /^(\d{1,2}(?:\.5)?)\+?$/.exec(answer.trim()) : null;
  return found && Number(found[1]) > 0 ? String(Number(found[1])) : '';
}

/**
 * The buyer form's property types as the listing types they cover. Its condo
 * choice reads "Condo/Townhouse". "Luxury Estate" is not a type a listing has,
 * so it sets nothing.
 */
const LEAD_TYPES: Record<string, string[]> = {
  'single-family': ['single_family'],
  condo: ['condo', 'townhouse'],
  'multi-family': ['multi_family'],
  land: ['land'],
};

const priceText = (n: number | null) => (n === null ? '' : n.toLocaleString('en-US'));

/**
 * What a buyer lead's answers fill in. Only a buyer lead's: a seller's bedrooms
 * and type describe the home they have. No form asks a buyer where they want to
 * live, so the areas are left for the agent.
 */
export function criteriaFromLead(
  lead: Pick<Lead, 'lead_type' | 'price_range' | 'form_data'>
): CriteriaText {
  if (lead.lead_type !== 'buyer') return BLANK_CRITERIA;
  const answers =
    lead.form_data && typeof lead.form_data === 'object' && !Array.isArray(lead.form_data)
      ? lead.form_data
      : {};
  const price = parsePriceRange(lead.price_range);
  const type = answers.propertyType;
  return {
    ...BLANK_CRITERIA,
    min_price: priceText(price.min),
    max_price: priceText(price.max),
    min_beds: parseMinimum(answers.bedrooms),
    min_baths: parseMinimum(answers.bathrooms),
    types: (typeof type === 'string' && LEAD_TYPES[type]) || [],
  };
}

/**
 * Cities and zips from one comma-separated line. "Austin, TX" is one area, and
 * so is "Austin, TX 78704", which means the zip.
 */
export function parseAreas(text: string): string[] {
  const areas: string[] = [];
  for (const part of text.split(/[,;\n]+/).map((p) => p.trim().replace(/\s+/g, ' '))) {
    if (!part) continue;
    const last = areas[areas.length - 1];
    const lastIsBareCity = last !== undefined && !/^\d{5}$/.test(last) && !last.includes(',');
    const zip = /^(?:(.*?)\s)?(\d{5})(?:-\d{4})?$/.exec(part);
    if (zip) {
      if (lastIsBareCity && /^[a-z]{2}$/i.test(zip[1] ?? '')) areas.pop();
      areas.push(zip[2]);
    } else if (lastIsBareCity && /^[a-z]{2}$/i.test(part)) {
      areas[areas.length - 1] = `${last}, ${part.toUpperCase()}`;
    } else {
      areas.push(part.replace(/^(.+)\s([A-Z]{2})$/, '$1, $2'));
    }
  }
  const seen = new Set<string>();
  return areas.filter((a) => !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase()));
}

export function criteriaFromDeal(deal: Partial<BuyerCriteria>): CriteriaText {
  return {
    min_price: priceText(deal.criteria_min_price ?? null),
    max_price: priceText(deal.criteria_max_price ?? null),
    min_beds: deal.criteria_min_beds ? String(deal.criteria_min_beds) : '',
    min_baths: deal.criteria_min_baths ? String(deal.criteria_min_baths) : '',
    types: deal.criteria_property_types ?? [],
    areas: (deal.criteria_areas ?? []).join(', '),
  };
}

/** The columns to write. The text has passed criteriaErrors. */
export function toBuyerCriteria(text: CriteriaText): BuyerCriteria {
  const areas = parseAreas(text.areas);
  return {
    criteria_min_price: parsePriceLimit(text.min_price) ?? null,
    criteria_max_price: parsePriceLimit(text.max_price) ?? null,
    criteria_min_beds: text.min_beds ? Number(text.min_beds) : null,
    criteria_min_baths: text.min_baths ? Number(text.min_baths) : null,
    criteria_property_types: text.types.length > 0 ? text.types : null,
    criteria_areas: areas.length > 0 ? areas : null,
  };
}

export function hasCriteria(criteria: Partial<BuyerCriteria>): boolean {
  return Object.entries(criteria).some(([key, v]) => key.startsWith('criteria_') && v != null);
}

/** What stops this being saved, by field. */
export function criteriaErrors(
  text: CriteriaText
): Partial<Record<'min_price' | 'max_price' | 'areas', string>> {
  const errors: ReturnType<typeof criteriaErrors> = {};
  const min = parsePriceLimit(text.min_price);
  const max = parsePriceLimit(text.max_price);
  if (min === undefined) errors.min_price = 'Enter a price, like 400,000 or 400k';
  if (max === undefined) errors.max_price = 'Enter a price, like 500,000 or 500k';
  if (min && max && min > max) errors.max_price = 'This is below the lowest price';
  const areas = parseAreas(text.areas);
  if (areas.length > MAX_AREAS) errors.areas = `Keep this to ${MAX_AREAS} cities or zip codes`;
  else if (areas.some((a) => a.length > 100)) errors.areas = 'Separate the areas with commas';
  return errors;
}
