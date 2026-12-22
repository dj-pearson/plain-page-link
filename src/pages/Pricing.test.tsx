/**
 * US-270: the plan cards on /pricing rendered raw subscription_plans feature
 * keys — "CustomThemes", "RemoveBranding", "AiListingDescriptions" — on the
 * page an agent buys from.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders, screen, userEvent, within } from '@/test/test-utils';

const { invokeMock, seoHeadMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  seoHeadMock: vi.fn((_props: { schema: unknown }) => null),
}));

vi.mock('@/hooks/useSubscription', async (orig) => {
  const actual = await orig<typeof import('@/hooks/useSubscription')>();
  return {
    ...actual,
    useSubscription: () => ({
      subscription: null,
      isLoading: false,
      plans: [
        {
          id: 'p-free',
          name: 'free',
          price_monthly: 0,
          price_yearly: 0,
          stripe_price_id: null,
          stripe_price_id_monthly: null,
          stripe_price_id_yearly: null,
          features: { analytics: true, customThemes: false, openHouseManagement: true },
          limits: { listings: 3, links: 5, leads_per_month: 10, analytics_days: 30 },
        },
        {
          id: 'p-pro',
          name: 'professional',
          price_monthly: 49,
          price_yearly: 490,
          stripe_price_id: null,
          stripe_price_id_monthly: 'price_1QproMonthlyAB',
          stripe_price_id_yearly: 'price_1QproYearlyABC',
          features: {
            analytics: true,
            customThemes: true,
            customDomain: true,
            removeBranding: true,
            leadScoring: true,
            aiListingDescriptions: true,
            openHouseManagement: true,
          },
          limits: {
            listings: 25,
            links: -1,
            leads_per_month: -1,
            analytics_days: 365,
            ai_listing_descriptions_per_month: 25,
            workflows: 10,
            emails_per_month: 2000,
            sms_per_month: 500,
          },
        },
        {
          // What production held (US-696): an id Stripe has never issued.
          id: 'p-team',
          name: 'team',
          price_monthly: 99,
          price_yearly: 990,
          stripe_price_id: null,
          stripe_price_id_monthly: 'price_team_monthly',
          stripe_price_id_yearly: null,
          features: {},
          limits: { listings: -1 },
        },
        {
          id: 'p-starter',
          name: 'starter',
          price_monthly: 29,
          price_yearly: 290,
          stripe_price_id: null,
          stripe_price_id_monthly: 'price_1QstarterMonth',
          stripe_price_id_yearly: null,
          features: {},
          limits: { listings: 10 },
        },
        {
          // A real price, and still not bought from a card (US-712).
          id: 'p-enterprise',
          name: 'enterprise',
          price_monthly: 299,
          price_yearly: 2990,
          stripe_price_id: null,
          stripe_price_id_monthly: 'price_1QenterpriseMo',
          stripe_price_id_yearly: null,
          features: {},
          limits: { listings: -1 },
        },
      ],
    }),
  };
});
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/pricing/AddOnWaitlist', () => ({ AddOnWaitlist: () => null }));
vi.mock('@/components/layout/PublicHeader', () => ({ PublicHeader: () => null }));
vi.mock('@/components/layout/PublicFooter', () => ({ PublicFooter: () => null }));
vi.mock('@/components/SEOHead', () => ({ SEOHead: seoHeadMock }));
vi.mock('@/lib/edgeFunctions', () => ({ edgeFunctions: { invoke: invokeMock } }));

import Pricing from './Pricing';

describe('Pricing plan cards', () => {
  it('words each card instead of printing feature keys', () => {
    renderWithProviders(<Pricing />);

    const pro = screen.getByRole('heading', { name: /professional/i }).closest('div.relative');
    expect(pro).not.toBeNull();
    const card = within(pro as HTMLElement);

    expect(card.getByText('25 AI listing descriptions a month')).toBeInTheDocument();
    expect(card.getByText('Premium themes')).toBeInTheDocument();
    // On the plan row, but nothing serves one yet (US-699).
    expect(card.queryByText(/domain/i)).not.toBeInTheDocument();
    expect(card.getByText('No AgentBio branding')).toBeInTheDocument();

    const items = card.getAllByRole('listitem').map((li) => li.textContent ?? '');
    for (const text of items) {
      expect(text.replace(/AgentBio/g, ''), text).not.toMatch(/[a-z][A-Z]/);
    }
    // Metered in the database, not delivered by the product yet.
    expect(items.join(' ')).not.toMatch(/sms|text message|automated email|workflow|sequence/i);
  });
});

describe('Pricing plans without a Stripe price (US-696)', () => {
  const card = (name: RegExp) =>
    within(screen.getByRole('heading', { name }).closest('div.relative') as HTMLElement);

  it('keeps the card, says why it cannot be bought, and calls nothing', async () => {
    renderWithProviders(<Pricing />);
    const team = card(/^team$/i);
    expect(team.getByText('$99')).toBeInTheDocument();
    const button = team.getByRole('button', { name: 'Coming Soon' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/can't buy Team online yet/i);
    await userEvent.click(button);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('sells the monthly plan but not a yearly one it has no price for', async () => {
    renderWithProviders(<Pricing />);
    expect(card(/^starter$/i).getByRole('button', { name: 'Subscribe' })).toBeEnabled();

    await userEvent.click(screen.getByRole('switch'));
    expect(card(/^starter$/i).getByRole('button', { name: 'Coming Soon' })).toBeDisabled();
    expect(card(/^starter$/i).getByText(/Choose monthly billing/)).toBeInTheDocument();
    expect(card(/^professional$/i).getByRole('button', { name: 'Subscribe' })).toBeEnabled();
  });

  it('leaves the free plan a working sign-up link', () => {
    renderWithProviders(<Pricing />);
    const link = card(/^free$/i).getByRole('link', { name: 'Get Started' });
    expect(link).toHaveAttribute('href', '/auth/register');
    expect(link).not.toHaveAttribute('disabled');
  });
});

describe('Enterprise and what is in stock (US-712)', () => {
  it('opens an email to us, and shows the address for anyone without a mail app', () => {
    renderWithProviders(<Pricing />);
    const link = screen.getByRole('link', { name: 'Contact Sales' });
    expect(link).toHaveAttribute(
      'href',
      'mailto:support@agentbio.net?subject=AgentBio%20Enterprise%20plan'
    );
    expect(link).not.toHaveAttribute('disabled');
    expect(link).toHaveAccessibleDescription(/support@agentbio\.net/);
  });

  it('marks in stock only the plans that can be bought', () => {
    renderWithProviders(<Pricing />);
    const graph = (
      seoHeadMock.mock.lastCall?.[0].schema as {
        '@graph': { '@type': string; offers?: { name: string; availability?: string }[] }[];
      }
    )['@graph'];
    const offers = graph.find((node) => node['@type'] === 'Product')?.offers ?? [];
    expect(offers).toHaveLength(5);
    expect(offers.filter((offer) => offer.availability).map((offer) => offer.name)).toEqual([
      'Free Plan',
      'Professional Plan',
      'Starter Plan',
    ]);
  });
});
