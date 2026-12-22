/**
 * The words a person agrees to before an agent may send them marketing email
 * (US-703). Used by the public forms, the open house kiosk, submit-lead and
 * client-consent, so what is stored is what was shown.
 *
 * Consent is stored with its version and its full text. Changing the wording
 * means adding a version here, never editing one: a page opened before a
 * deploy still sends the old version, and the record must match what that
 * visitor read.
 *
 * No Deno globals: the browser bundle and vitest import this too.
 */

/** Forms a visitor can agree on. Stored as client_email_consents.origin. */
export const CONSENT_FORMS = ['profile_form', 'contact_form', 'page_form', 'showing_form', 'open_house'] as const;
export type ConsentForm = (typeof CONSENT_FORMS)[number];

export const FORM_CONSENT_VERSION = 'form-1';

const FORM_WORDING: Record<string, (agentName: string) => string> = {
  'form-1': (agentName) =>
    `${agentName} may email me about homes, the local market and their real estate services. I can unsubscribe at any time.`,
};

/** The checkbox label, naming the agent. Null without a name: consent to nobody is not consent. */
export function formConsentWording(
  agentName: string | null | undefined,
  version: string = FORM_CONSENT_VERSION
): string | null {
  const name = (agentName ?? '').replace(/\s+/g, ' ').trim();
  const build = Object.prototype.hasOwnProperty.call(FORM_WORDING, version) ? FORM_WORDING[version] : undefined;
  return name && build ? build(name) : null;
}

/** What a form sends when the box is ticked. */
export interface FormConsent {
  form: ConsentForm;
  version: string;
  wording: string;
}

/** What a form sends: the words shown, when the box was ticked. */
export function formConsent(
  form: ConsentForm,
  agentName: string | null | undefined,
  ticked: boolean
): FormConsent | undefined {
  const wording = ticked ? formConsentWording(agentName) : null;
  return wording ? { form, version: FORM_CONSENT_VERSION, wording } : undefined;
}

/**
 * The consent in a submitted form: null when the box was not ticked, 'invalid'
 * when what came is not the wording this agent's form shows. The wording is
 * rebuilt here from the agent's own names, so a request cannot store words
 * nobody was shown.
 */
export function readFormConsent(
  raw: unknown,
  agentNames: readonly (string | null | undefined)[]
): FormConsent | 'invalid' | null {
  if (raw === undefined || raw === null || raw === false) return null;
  if (typeof raw !== 'object') return 'invalid';
  const { form, version, wording } = raw as Record<string, unknown>;
  if (!(CONSENT_FORMS as readonly unknown[]).includes(form)) return 'invalid';
  if (typeof version !== 'string' || typeof wording !== 'string') return 'invalid';
  const shown = agentNames.some((name) => formConsentWording(name, version) === wording);
  return shown ? { form: form as ConsentForm, version, wording } : 'invalid';
}

/** How an agent can have been given consent. Stored as client_email_consents.origin. */
export const CONSENT_METHODS = {
  in_person: 'In person',
  phone: 'By phone',
  message: 'By text or email',
  paper_form: 'On a paper form',
  other_website: 'On another website',
} as const;
export type ConsentMethod = keyof typeof CONSENT_METHODS;

export function isConsentMethod(value: unknown): value is ConsentMethod {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CONSENT_METHODS, value);
}

export const AGENT_CONSENT_VERSION = 'agent-1';

/** What the agent confirms, as a statement they are making. Names nobody, because it is stored. */
export const AGENT_CONSENT_WORDING =
  'This person told me I may send them marketing email. I did not assume it from a past sale, a business card or a bought list. If they complain, I can say when and how they agreed.';
