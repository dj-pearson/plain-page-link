import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

const config = vi.hoisted(() => ({ ASK_VISITORS_FOR_EMAIL_CONSENT: false }));
vi.mock('@/config/email-consent', () => config);

import { EmailConsentField } from './EmailConsentField';

const field = () =>
  render(<EmailConsentField id="c" agentName="Jane" checked={false} onChange={vi.fn()} />);

describe('EmailConsentField', () => {
  afterEach(() => {
    config.ASK_VISITORS_FOR_EMAIL_CONSENT = false;
  });

  it('shows nothing while visitors are not asked', () => {
    field();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('asks, unticked and optional, when switched on', () => {
    config.ASK_VISITORS_FOR_EMAIL_CONSENT = true;
    field();
    const box = screen.getByRole('checkbox', { name: /Jane may email me .*\(Optional\)/ });
    expect(box).not.toBeChecked();
  });

  it('is off as shipped, until a lawyer has approved the words', async () => {
    const real =
      await vi.importActual<typeof import('@/config/email-consent')>('@/config/email-consent');
    expect(real.ASK_VISITORS_FOR_EMAIL_CONSENT).toBe(false);
  });
});
