/**
 * US-711: with no connection, a page never opened on this device has no code
 * to run. The boundary told the agent the app had been updated and to reload.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/lib/sentry', () => ({ captureException: vi.fn(), addBreadcrumb: vi.fn() }));

import { RouteErrorBoundary } from './RouteErrorBoundary';

const Broken = () => {
  throw new Error('Failed to fetch dynamically imported module: /assets/Leads-1.js');
};

const show = (online: boolean) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  render(
    <RouteErrorBoundary section="Dashboard">
      <Broken />
    </RouteErrorBoundary>
  );
};

describe('RouteErrorBoundary when a page cannot be downloaded', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('says the device is offline when it is', () => {
    show(false);
    expect(screen.getByRole('heading', { name: 'You are offline' })).toBeTruthy();
    expect(screen.queryByText(/has been updated/i)).toBeNull();
  });

  it('asks for a reload after a deploy, when there is a connection', () => {
    show(true);
    expect(screen.getByRole('heading', { name: 'Update Required' })).toBeTruthy();
  });
});
