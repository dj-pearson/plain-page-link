import { describe, it, expect } from 'vitest';

import { makeLead } from '@/test/fixtures/lead';
import { clientFromLead, relationshipForLead, splitName } from './leadToClient';

describe('splitName', () => {
  it('keeps everything but the last word as the first name', () => {
    expect(splitName('Mary Ann Smith')).toEqual({ first_name: 'Mary Ann', last_name: 'Smith' });
  });

  it('treats a single word as a first name', () => {
    expect(splitName('  Cher ')).toEqual({ first_name: 'Cher', last_name: null });
  });
});

describe('relationshipForLead', () => {
  it('maps what the form said to where they are', () => {
    expect(relationshipForLead('buyer')).toBe('active_buyer');
    expect(relationshipForLead('open_house')).toBe('active_buyer');
    expect(relationshipForLead('valuation')).toBe('active_seller');
    expect(relationshipForLead('contact')).toBe('prospect');
  });
});

// US-621: the property, price range, timeline and last contact used to be lost.
describe('clientFromLead', () => {
  const asked = {
    message: 'Can I see it Saturday?',
    listing_id: null,
    property_address: '12 Main St, Austin',
    price_range: 'Up to $500k',
    timeline: 'Within 3 months',
    preapproved: null,
    form_data: null,
    contacted_at: '2026-12-20T15:00:00Z',
  };

  it('keeps what a buyer asked about in the notes, not as their address', () => {
    const client = clientFromLead(makeLead({ ...asked, lead_type: 'buyer' }));
    expect(client.address).toBeNull();
    expect(client.notes).toMatch(
      /^Can I see it Saturday\?\n\nAsked about: 12 Main St, Austin\n.*: Up to \$500k\n.*: Within 3 months$/
    );
    expect(client.last_contacted_at).toBe('2026-12-20T15:00:00Z');
  });

  it('puts a seller’s own home in the address', () => {
    const client = clientFromLead(makeLead({ ...asked, lead_type: 'seller' }));
    expect(client.address).toBe('12 Main St, Austin');
    expect(client.notes).not.toContain('12 Main St');
    expect(client.notes).toContain('Within 3 months');
  });

  it('treats a seller lead about one of the agent’s listings as asking about it', () => {
    const client = clientFromLead(makeLead({ ...asked, lead_type: 'seller', listing_id: 'l1' }));
    expect(client.address).toBeNull();
    expect(client.notes).toContain('Asked about: 12 Main St, Austin');
  });

  it('leaves blank what the lead never gave', () => {
    const client = clientFromLead(
      makeLead({
        lead_type: 'contact',
        message: null,
        listing_id: null,
        property_address: null,
        price_range: null,
        timeline: null,
        preapproved: null,
        form_data: null,
        contacted_at: null,
      })
    );
    expect(client).toMatchObject({ address: null, notes: null, last_contacted_at: null });
  });
});
