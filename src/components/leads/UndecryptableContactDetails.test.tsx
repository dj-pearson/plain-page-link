import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { UndecryptableContactDetails } from './UndecryptableContactDetails';
import { keepUndecryptable } from '@/components/clients/ContactFormDialog';

describe('UndecryptableContactDetails (US-707)', () => {
  it('says which stored detail could not be decrypted', () => {
    render(<UndecryptableContactDetails fields={['email', 'phone']} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The stored email and phone could not be decrypted'
    );
  });

  it('names a single field', () => {
    render(<UndecryptableContactDetails fields={['phone']} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The stored phone number could not be decrypted'
    );
  });

  it('renders nothing when everything opened', () => {
    const { container } = render(<UndecryptableContactDetails fields={undefined} />);
    expect(container).toBeEmptyDOMElement();
    const empty = render(<UndecryptableContactDetails fields={[]} />);
    expect(empty.container).toBeEmptyDOMElement();
  });
});

describe('editing a client whose stored detail would not decrypt (US-707)', () => {
  const input = {
    first_name: 'Dana',
    email: null,
    phone: '512 555 0142',
    relationship: 'past_client',
  } as const;

  it('leaves the stored value alone when the field is left blank', () => {
    const out = keepUndecryptable({ ...input }, { undecryptable: ['email'] });
    expect('email' in out).toBe(false);
    expect(out.phone).toBe('512 555 0142');
  });

  it('replaces it when the agent types a new value', () => {
    const out = keepUndecryptable(
      { ...input, email: 'dana@example.com' },
      { undecryptable: ['email'] }
    );
    expect(out.email).toBe('dana@example.com');
  });

  it('changes nothing for a client whose details opened', () => {
    expect(keepUndecryptable({ ...input }, { undecryptable: undefined })).toEqual(input);
  });
});
