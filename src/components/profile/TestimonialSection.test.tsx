/** US-735: an agent with one review showed it three times on a desktop. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TestimonialSection } from './TestimonialSection';
import type { PublicTestimonial } from '@/types/testimonial';

const reviews = (count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      ({
        id: `t${i}`,
        client_name: `Client ${i}`,
        review: `Review number ${i}`,
        rating: 5,
        sort_order: i,
      }) as PublicTestimonial
  );

/** The names on the desktop grid; phones have their own one-card carousel. */
const desktopNames = (container: HTMLElement) =>
  [...container.querySelectorAll('.md\\:block .grid > *')].map(
    (card) => /Client \d+/.exec(card.textContent ?? '')?.[0]
  );

describe('TestimonialSection (US-735)', () => {
  it.each([
    [1, ['Client 0']],
    [2, ['Client 0', 'Client 1']],
    [3, ['Client 0', 'Client 1', 'Client 2']],
    [7, ['Client 0', 'Client 1', 'Client 2']],
  ])('with %i reviews shows each once', (count, expected) => {
    const { container } = render(<TestimonialSection testimonials={reviews(count)} />);
    expect(desktopNames(container)).toEqual(expected);
  });

  it('shows no review twice when the carousel wraps round', async () => {
    const { container } = render(<TestimonialSection testimonials={reviews(4)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Previous testimonials' }));
    expect(desktopNames(container)).toEqual(['Client 3', 'Client 0', 'Client 1']);
  });

  it('counts one review as a review', () => {
    render(<TestimonialSection testimonials={reviews(1)} />);
    expect(screen.getByText('1 review')).toBeInTheDocument();
  });

  it("shows the client's initials, not a broken picture, when there is no photo", () => {
    const { container } = render(<TestimonialSection testimonials={reviews(1)} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getAllByText('C0').length).toBeGreaterThan(0);
  });
});
