import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LazyLoadErrorBoundary } from './LazyLoadErrorBoundary';

const Broken = () => {
  throw new Error('Failed to fetch dynamically imported module');
};

describe('LazyLoadErrorBoundary fallback', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockReturnValue(undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // US-697: null was read as "no fallback", so an optional block that failed to
  // load replaced the page around it with the full-page error.
  it('renders nothing when the fallback is null', () => {
    const { container } = render(
      <LazyLoadErrorBoundary fallback={null}>
        <Broken />
      </LazyLoadErrorBoundary>
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('still shows the default page when no fallback is given', () => {
    render(
      <LazyLoadErrorBoundary>
        <Broken />
      </LazyLoadErrorBoundary>
    );
    expect(screen.getAllByRole('button').length).toBeGreaterThan(0);
  });
});
