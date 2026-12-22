/**
 * US-739: hot, warm and cold have to tell leads apart.
 *
 * Every lead here is one the product's own forms can produce, with the values
 * they store. All but two leave a name, an email and a phone, which is ordinary
 * and is why those cannot decide the score.
 */
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { makeLead } from '@/test/fixtures/lead';
import type { Lead } from '@/types/lead';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: (select: (s: { user: null }) => unknown) => select({ user: null }),
}));

import { timelineReadiness } from '@/lib/ml-lead-scoring';
import { useMLLeadScoring } from './useMLLeadScoring';

/** A Tuesday afternoon enquiry from the page's own form, with nothing optional answered. */
const enquiry = (over: Partial<Lead>): Lead =>
  makeLead({
    lead_type: 'buyer',
    source: 'website',
    status: 'new',
    message: null,
    timeline: null,
    price_range: null,
    preapproved: null,
    form_data: null,
    device: 'mobile',
    visitor_id: '33333333-3333-4333-8333-333333333333',
    created_at: '2026-12-15T14:00:00',
    ...over,
  });

type Priority = 'hot' | 'warm' | 'cold';
const LEADS: Array<[Priority, string, Partial<Lead>, number?]> = [
  ['cold', 'only their contact details', {}],
  [
    'cold',
    'a question by email, no phone',
    {
      lead_type: 'contact',
      source: 'contact_form',
      phone: null,
      message: 'Hi, do you cover Ankeny?',
    },
  ],
  [
    'cold',
    'a seller who is just exploring',
    { lead_type: 'seller', timeline: 'just-exploring', property_address: '12 Oak St' },
  ],
  [
    'cold',
    'a neighbour at an open house',
    {
      lead_type: 'open_house',
      source: 'open_house',
      phone: null,
      timeline: 'Just looking',
      device: 'open_house_kiosk',
    },
  ],
  [
    'cold',
    'a home valuation with an email only',
    { lead_type: 'valuation', phone: null, property_address: '12 Oak St' },
  ],
  [
    'cold',
    'a buyer a year or more out',
    { timeline: '6+-months', price_range: '250k-500k', phone: null },
  ],

  [
    'warm',
    'a question about one home, after looking at three',
    {
      lead_type: 'contact',
      source: 'listing_inquiry',
      message: 'Is this one still available? What are the taxes like?',
    },
    3,
  ],
  [
    'warm',
    'a buyer three to six months out, not approved yet',
    {
      timeline: '3-6-months',
      price_range: '250k-500k',
      preapproved: false,
      message: 'Three beds near a park.',
    },
  ],
  [
    'warm',
    'a home valuation with a phone number',
    { lead_type: 'valuation', property_address: '12 Oak St' },
  ],
  [
    'warm',
    'a friend of a past client, no details yet',
    {
      lead_type: 'contact',
      source: 'referral',
      message: 'Pat Lee gave me your name. We may want to move next year.',
    },
  ],
  [
    'warm',
    'an open house visitor moving within six months',
    {
      lead_type: 'open_house',
      source: 'open_house',
      timeline: '3-6 months',
      preapproved: false,
      device: 'open_house_kiosk',
    },
  ],
  [
    'warm',
    'a buyer with a budget and a sentence',
    { price_range: '500k-750k', message: 'We need a yard for two dogs and a home office.' },
  ],

  [
    'hot',
    'a pre-approved buyer who wants to move now',
    {
      timeline: 'immediate',
      price_range: '250k-500k',
      preapproved: true,
      message: 'Our lease is up in January.',
    },
  ],
  [
    'hot',
    'a seller who wants to list now',
    { lead_type: 'seller', timeline: 'immediate', property_address: '12 Oak St' },
  ],
  [
    'hot',
    'a cash buyer within six months',
    {
      timeline: '3-6-months',
      preapproved: true,
      form_data: { preApprovalStatus: 'cash' },
      message: 'Looking for a rental.',
    },
  ],
  [
    'hot',
    'a booked showing',
    {
      source: 'calendly_showing',
      phone: null,
      message: 'Booked a showing of 12 Oak St through Calendly.',
    },
  ],
  [
    'hot',
    'an approved open house visitor moving within three months',
    {
      lead_type: 'open_house',
      source: 'open_house',
      timeline: '0-3 months',
      preapproved: true,
      device: 'open_house_kiosk',
    },
  ],
];

const wrapper = ({ children }: { children: React.ReactNode }) =>
  createElement(QueryClientProvider, { client: new QueryClient() }, children);
const { scoreLeadObject } = renderHook(() => useMLLeadScoring(), { wrapper }).result.current;
const scoreOf = ([, , lead, views]: (typeof LEADS)[number]) =>
  scoreLeadObject(enquiry(lead), views);

describe('lead scores spread (US-739)', () => {
  it.each(LEADS)('%s: %s', (priority, _who, lead, views) => {
    const score = scoreLeadObject(enquiry(lead), views);
    expect(`${score.priority} ${score.score}`).toMatch(new RegExp(`^${priority} `));
  });

  it('uses the scale rather than the top of it', () => {
    const scores = LEADS.map((lead) => scoreOf(lead).score);
    expect(Math.min(...scores)).toBeLessThan(25);
    expect(Math.max(...scores)).toBeGreaterThan(85);
    expect(scores.filter((s) => s >= 95).length).toBeLessThanOrEqual(1);
    expect(new Set(scores).size).toBeGreaterThan(LEADS.length / 2);
  });

  it('is about the enquiry: working the lead, or waiting, does not change it', () => {
    const lead = LEADS[7][2];
    const before = scoreLeadObject(enquiry(lead)).score;
    for (const later of [
      { status: 'contacted', contacted_at: '2026-12-16T10:00:00' },
      { status: 'lost', closed_at: '2026-12-20T10:00:00' },
      { created_at: '2025-06-10T14:00:00' },
    ] as Partial<Lead>[]) {
      expect(scoreLeadObject(enquiry({ ...lead, ...later })).score).toBe(before);
    }
  });

  it('hardly notices the hour somebody wrote', () => {
    const day = scoreLeadObject(enquiry({}));
    const night = scoreLeadObject(enquiry({ created_at: '2026-12-20T02:00:00' }));
    expect(day.score - night.score).toBeLessThanOrEqual(3);
  });
});

describe('timelineReadiness', () => {
  it.each([
    ['immediate', 1],
    ['ASAP (0-30 days)', 1],
    ['1-3-months', 0.8],
    ['0-3 months', 0.8],
    ['3_months', 0.8],
    ['3-6-months', 0.5],
    ['6+-months', 0.25],
    ['6-12 months', 0.25],
    ['next year', 0.25],
    ['spring', 0.5],
    ['just-looking', 0],
    ['Just exploring', 0],
    ['', 0],
    [null, 0],
  ])('%s is %s', (answer, readiness) => expect(timelineReadiness(answer)).toBe(readiness));
});
