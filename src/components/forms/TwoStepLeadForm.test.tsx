/**
 * US-228: a lead exists after step one; step two only adds to it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders as render, screen, userEvent, waitFor } from '@/test/test-utils';

const submitLead = vi.fn();
const enrichLead = vi.fn();
vi.mock('@/lib/leadSubmission', () => ({
  submitLead: (...a: unknown[]) => submitLead(...a),
  enrichLead: (...a: unknown[]) => enrichLead(...a),
  trackFormSubmission: vi.fn(),
}));
vi.mock('@/config/email-consent', () => ({ ASK_VISITORS_FOR_EMAIL_CONSENT: true }));
vi.mock('@/hooks/useFormOpenTracking', () => ({ useFormOpenTracking: () => undefined }));

import { BuyerInquiryForm } from './BuyerInquiryForm';
import { HomeValuationForm } from './HomeValuationForm';
import {
  FORM_CONSENT_VERSION,
  formConsentWording,
} from '../../../supabase/functions/_shared/email-consent';

describe('two-step lead forms', () => {
  beforeEach(() => {
    submitLead
      .mockReset()
      .mockResolvedValue({ success: true, leadId: 'lead-1', updateToken: 'tok' });
    enrichLead.mockReset().mockResolvedValue({ success: true, leadId: 'lead-1' });
  });

  it('creates the lead from a name and a phone alone, then adds the optional details', async () => {
    const user = userEvent.setup();
    render(<BuyerInquiryForm agentId="agent-1" agentName="Jane" />);

    await user.type(screen.getByLabelText(/your name/i), 'Dana Rivers');
    await user.type(screen.getByLabelText(/^phone/i), '555-123-4567');
    await user.click(screen.getByRole('button', { name: /send to jane/i }));

    await waitFor(() => expect(submitLead).toHaveBeenCalledTimes(1));
    expect(submitLead.mock.calls[0][0]).toMatchObject({
      agentId: 'agent-1',
      leadType: 'buyer',
      name: 'Dana Rivers',
      phone: '555-123-4567',
      email: undefined,
    });

    // Step two: everything optional.
    await user.selectOptions(await screen.findByLabelText(/price range/i), '500k-750k');
    await user.click(screen.getByRole('button', { name: /add these details/i }));
    await waitFor(() =>
      expect(enrichLead).toHaveBeenCalledWith('lead-1', 'tok', { priceRange: '500k-750k' })
    );
    expect(await screen.findByText(/inquiry received/i)).toBeInTheDocument();
  });

  it('skipping step two leaves the lead as it is', async () => {
    const user = userEvent.setup();
    render(<BuyerInquiryForm agentId="agent-1" agentName="Jane" />);
    await user.type(screen.getByLabelText(/your name/i), 'Dana Rivers');
    await user.type(screen.getByLabelText(/^email/i), 'dana@example.com');
    await user.click(screen.getByRole('button', { name: /send to jane/i }));
    await user.click(await screen.findByRole('button', { name: /skip/i }));
    expect(enrichLead).not.toHaveBeenCalled();
    expect(await screen.findByText(/inquiry received/i)).toBeInTheDocument();
  });

  it('asks for an email or a phone, and for the address on a valuation', async () => {
    const user = userEvent.setup();
    render(<HomeValuationForm agentId="agent-1" agentName="Jane" />);
    await user.type(screen.getByLabelText(/your name/i), 'Dana Rivers');
    await user.click(screen.getByRole('button', { name: /send to jane/i }));
    expect(await screen.findByText(/please give an email or a phone number/i)).toBeInTheDocument();
    expect(screen.getByText(/please enter the property address/i)).toBeInTheDocument();
    expect(submitLead).not.toHaveBeenCalled();
  });

  it('offers marketing email unticked, naming the agent, and sends it only when ticked (US-703)', async () => {
    const user = userEvent.setup();
    const fill = async () => {
      await user.type(screen.getByLabelText(/your name/i), 'Dana Rivers');
      await user.type(screen.getByLabelText(/^email/i), 'dana@example.com');
    };
    const first = render(<BuyerInquiryForm agentId="agent-1" agentName="Jane" />);
    const box = screen.getByRole('checkbox', { name: /^jane may email me/i });
    expect(box).not.toBeChecked();
    expect(box).not.toBeRequired();
    await fill();
    await user.click(screen.getByRole('button', { name: /send to jane/i }));
    await waitFor(() => expect(submitLead).toHaveBeenCalledTimes(1));
    expect(submitLead.mock.calls[0][0].emailConsent).toBeUndefined();
    first.unmount();

    render(<BuyerInquiryForm agentId="agent-1" agentName="Jane" />);
    await fill();
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: /send to jane/i }));
    await waitFor(() => expect(submitLead).toHaveBeenCalledTimes(2));
    expect(submitLead.mock.calls[1][0].emailConsent).toEqual({
      form: 'profile_form',
      version: FORM_CONSENT_VERSION,
      wording: formConsentWording('Jane'),
    });
  });

  it('asks how they heard of the agent on step two only, and who referred them (US-731)', async () => {
    const user = userEvent.setup();
    render(<HomeValuationForm agentId="agent-1" agentName="Jane" />);
    const heard = () => screen.queryByLabelText('How did you hear about me?');
    const who = () => screen.queryByLabelText('Who referred you?');
    expect(heard()).toBeNull();
    await user.type(screen.getByLabelText(/your name/i), 'Dana Rivers');
    await user.type(screen.getByLabelText(/^phone/i), '555-123-4567');
    await user.type(screen.getByLabelText(/property address/i), '1 Main St');
    await user.click(screen.getByRole('button', { name: /send to jane/i }));

    await screen.findByLabelText('How did you hear about me?');
    expect(heard()).not.toBeRequired();
    expect(who()).toBeNull();
    await user.selectOptions(heard()!, 'referral');
    await user.type(who()!, 'Pat Lee');
    // A name typed before changing the answer is not sent.
    await user.selectOptions(heard()!, 'zillow');
    expect(who()).toBeNull();
    await user.click(screen.getByRole('button', { name: /add these details/i }));
    await waitFor(() =>
      expect(enrichLead).toHaveBeenCalledWith('lead-1', 'tok', { heardFrom: 'zillow' })
    );
  });
});
