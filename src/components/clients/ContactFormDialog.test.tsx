/**
 * US-670 (US-641): adding or editing a client by hand warns when another
 * client already has the email or phone, and lets the agent open that client
 * or save anyway.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, userEvent, waitFor } from '@/test/test-utils';
import type { Contact } from '@/hooks/useContacts';

const { createContact, updateContact, findMatches, touch } = vi.hoisted(() => ({
  touch: { available: true },
  createContact: { mutateAsync: vi.fn(), isPending: false },
  updateContact: { mutateAsync: vi.fn(), isPending: false },
  findMatches: vi.fn(),
}));

vi.mock('@/hooks/useContacts', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useContacts')>('@/hooks/useContacts');
  return { ...actual, useContacts: () => ({ createContact, updateContact }) };
});
vi.mock('@/hooks/useTouchDefaults', () => ({
  useTouchDefaults: () => ({
    defaults: touch.available ? SUGGESTED_TOUCH_DAYS : undefined,
    isUnavailable: !touch.available,
  }),
}));
vi.mock('@/hooks/usePlanUsage', () => ({ usePlanUsage: () => ({ planName: 'Free' }) }));
vi.mock('@/lib/pii', () => ({ findContactsMatchingDetails: findMatches }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { SUGGESTED_TOUCH_DAYS } from '@/lib/touchDefaults';
import { ContactFormDialog, needsDuplicateCheck, duplicateHeadline } from './ContactFormDialog';

// jsdom lacks what a Radix select needs to open.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => undefined;

const dana = {
  id: 'c-dana',
  first_name: 'Dana',
  last_name: 'Reyes',
  lead_id: null,
  matched_on: 'email' as const,
};

function renderAdd(onOpenChange = vi.fn()) {
  renderWithProviders(<ContactFormDialog open onOpenChange={onOpenChange} />);
  return { onOpenChange };
}

async function fillAndSubmit(email: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('First name'), 'Dana');
  await user.type(screen.getByLabelText('Email'), email);
  await user.click(screen.getByRole('button', { name: 'Add client' }));
  return user;
}

beforeEach(() => {
  createContact.mutateAsync.mockReset().mockResolvedValue('new-id');
  updateContact.mutateAsync.mockReset().mockResolvedValue(undefined);
  findMatches.mockReset();
});

describe('needsDuplicateCheck', () => {
  it('checks a new client with an email or phone, and nothing without either', () => {
    expect(needsDuplicateCheck({ email: 'a@b.co', phone: null })).toBe(true);
    expect(needsDuplicateCheck({ email: null, phone: '512 555 0142' })).toBe(true);
    expect(needsDuplicateCheck({ email: null, phone: null })).toBe(false);
  });

  it('checks an edit only when the email or phone changed', () => {
    const original = { email: 'dana@example.com', phone: '(512) 555-0142' };
    expect(
      needsDuplicateCheck({ email: 'DANA@example.com', phone: '512.555.0142' }, original)
    ).toBe(false);
    expect(needsDuplicateCheck({ email: 'new@example.com', phone: '512.555.0142' }, original)).toBe(
      true
    );
    expect(needsDuplicateCheck({ email: null, phone: null }, original)).toBe(false);
  });
});

describe('duplicateHeadline', () => {
  it('names the one client and what matched', () => {
    expect(duplicateHeadline([dana])).toBe('Dana Reyes already has this email');
    expect(duplicateHeadline([{ ...dana, matched_on: 'phone' }])).toBe(
      'Dana Reyes already has this phone number'
    );
    expect(duplicateHeadline([dana, { ...dana, id: 'c2' }])).toMatch(/These clients/);
  });
});

describe('ContactFormDialog duplicate warning (US-670)', () => {
  it('saves straight away when no other client has the details', async () => {
    findMatches.mockResolvedValue([]);
    const { onOpenChange } = renderAdd();
    await fillAndSubmit('dana@example.com');

    await waitFor(() => expect(createContact.mutateAsync).toHaveBeenCalledTimes(1));
    expect(findMatches).toHaveBeenCalledWith({
      email: 'dana@example.com',
      phone: null,
      excludeContactId: null,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('warns instead of saving, links to the existing client, and saves on "Save anyway"', async () => {
    findMatches.mockResolvedValue([dana]);
    renderAdd();
    const user = await fillAndSubmit('dana@example.com');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Dana Reyes already has this email');
    expect(screen.getByRole('link', { name: 'Open Dana' })).toHaveAttribute(
      'href',
      '/dashboard/clients?client=c-dana'
    );
    expect(createContact.mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add client' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(createContact.mutateAsync).toHaveBeenCalledTimes(1));
    expect(createContact.mutateAsync.mock.calls[0][0]).toMatchObject({
      first_name: 'Dana',
      email: 'dana@example.com',
    });
  });

  it('"Save anyway" saves the edits made while the warning showed, without checking again', async () => {
    findMatches.mockResolvedValue([dana]);
    renderAdd();
    const user = await fillAndSubmit('dana@example.com');
    await screen.findByRole('alert');

    await user.type(screen.getByLabelText('First name'), 'h');
    await user.click(screen.getByRole('button', { name: 'Save anyway' }));

    await waitFor(() => expect(createContact.mutateAsync).toHaveBeenCalledTimes(1));
    expect(createContact.mutateAsync.mock.calls[0][0]).toMatchObject({ first_name: 'Danah' });
    expect(findMatches).toHaveBeenCalledTimes(1);
  });

  it('drops the warning once the agent changes the email', async () => {
    findMatches.mockResolvedValue([dana]);
    renderAdd();
    const user = await fillAndSubmit('dana@example.com');
    await screen.findByRole('alert');

    await user.type(screen.getByLabelText('Email'), 'x');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('saves without the check when pii-crypto cannot answer', async () => {
    findMatches.mockRejectedValue(new Error('unreachable'));
    renderAdd();
    await fillAndSubmit('dana@example.com');
    await waitFor(() => expect(createContact.mutateAsync).toHaveBeenCalledTimes(1));
  });

  it('excludes the contact being edited and skips the check when its details are unchanged', async () => {
    const contact = {
      id: 'c-self',
      first_name: 'Dana',
      last_name: null,
      email: 'dana@example.com',
      phone: null,
      relationship: 'past_client',
      preferred_contact: null,
      household: [],
      interests: [],
      tags: [],
      lead_id: null,
    } as unknown as Contact;
    findMatches.mockResolvedValue([]);
    const user = userEvent.setup();
    renderWithProviders(<ContactFormDialog open onOpenChange={vi.fn()} contact={contact} />);

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateContact.mutateAsync).toHaveBeenCalledTimes(1));
    expect(findMatches).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('Email'));
    await user.type(screen.getByLabelText('Email'), 'new@example.com');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(findMatches).toHaveBeenCalledTimes(1));
    expect(findMatches).toHaveBeenCalledWith({
      email: 'new@example.com',
      phone: null,
      excludeContactId: 'c-self',
    });
  });
});

describe('reminder interval (US-717)', () => {
  const saved = {
    id: 'c-1',
    first_name: 'Sam',
    relationship: 'sphere',
    household: [],
    interests: [],
    tags: [],
    touch_frequency_days: null,
    touch_never: true,
  } as unknown as Contact;

  beforeEach(() => {
    touch.available = true;
  });

  async function pick(option: string | RegExp) {
    const user = userEvent.setup();
    await user.click(screen.getByLabelText('Check in'));
    await user.click(await screen.findByRole('option', { name: option }));
    return user;
  }

  it('follows the default for the relationship unless told otherwise', async () => {
    const user = userEvent.setup();
    renderAdd();
    expect(screen.getByLabelText('Check in')).toHaveTextContent('My usual (quarterly)');
    await user.type(screen.getByLabelText('First name'), 'Dana');
    await user.click(screen.getByRole('button', { name: 'Add client' }));
    await waitFor(() => expect(createContact.mutateAsync).toHaveBeenCalled());
    const [input] = createContact.mutateAsync.mock.calls[0];
    expect(input.touch_frequency_days).toBeNull();
    expect(input).not.toHaveProperty('touch_never');
  });

  it('saves "never" as a choice of its own', async () => {
    renderAdd();
    const user = await pick('Never remind me');
    await user.type(screen.getByLabelText('First name'), 'Dana');
    await user.click(screen.getByRole('button', { name: 'Add client' }));
    await waitFor(() =>
      expect(createContact.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ touch_frequency_days: null, touch_never: true })
      )
    );
  });

  it('shows a saved "never", and can go back to the default', async () => {
    renderWithProviders(<ContactFormDialog open onOpenChange={vi.fn()} contact={saved} />);
    expect(screen.getByLabelText('Check in')).toHaveTextContent('Never remind me');
    const user = await pick(/^My usual/);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(updateContact.mutateAsync).toHaveBeenCalledWith({
        id: 'c-1',
        input: expect.objectContaining({ touch_frequency_days: null, touch_never: false }),
      })
    );
  });

  it('is what it was before while the database is behind', async () => {
    touch.available = false;
    const user = userEvent.setup();
    const { touch_never: _never, ...before } = saved;
    renderWithProviders(<ContactFormDialog open onOpenChange={vi.fn()} contact={before} />);
    expect(screen.getByLabelText('Check in')).toHaveTextContent('None');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateContact.mutateAsync).toHaveBeenCalled());
    expect(updateContact.mutateAsync.mock.calls[0][0].input).not.toHaveProperty('touch_never');
  });
});
