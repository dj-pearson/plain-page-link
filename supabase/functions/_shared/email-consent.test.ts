import { describe, expect, it } from 'vitest';
import { FORM_CONSENT_VERSION, formConsentWording, readFormConsent } from './email-consent.ts';

describe('form consent (US-703)', () => {
  const wording = formConsentWording('Alex Agent') as string;
  const ticked = { form: 'open_house', version: FORM_CONSENT_VERSION, wording };

  it('names the agent, and does not exist without a name', () => {
    expect(wording).toMatch(/^Alex Agent may email me/);
    expect(formConsentWording('  ')).toBeNull();
    expect(formConsentWording('Alex', 'toString')).toBeNull();
  });

  // A published version is evidence: a new wording needs a new version.
  it('keeps the published wording', () => {
    expect(formConsentWording('A', 'form-1')).toBe(
      'A may email me about homes, the local market and their real estate services. I can unsubscribe at any time.'
    );
  });

  it('is nothing when the box was not ticked', () => {
    for (const raw of [undefined, null, false]) expect(readFormConsent(raw, ['Alex Agent'])).toBeNull();
  });

  it('is accepted only with the words this agent shows', () => {
    expect(readFormConsent(ticked, [null, 'Alex Agent'])).toEqual(ticked);
    expect(readFormConsent(ticked, ['Somebody Else', 'other'])).toBe('invalid');
    expect(readFormConsent({ ...ticked, wording: 'Anything goes' }, ['Alex Agent'])).toBe('invalid');
    expect(readFormConsent({ ...ticked, form: 'made_up' }, ['Alex Agent'])).toBe('invalid');
    expect(readFormConsent(true, ['Alex Agent'])).toBe('invalid');
  });
});
