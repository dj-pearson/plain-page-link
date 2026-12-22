import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AdminDashboard } from './AdminDashboard';

vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: () => ({ user: { id: 'u1' }, role: 'admin' }),
}));
// Each tab's panel, named, so the test sees which one is open.
const { panel } = vi.hoisted(() => ({
  panel: (name: string) => () => <div>panel: {name}</div>,
}));
vi.mock('@/components/admin/UserManagementPanel', () => ({ UserManagementPanel: panel('users') }));
vi.mock('@/components/admin/SEOManager', () => ({ SEOManager: panel('seo') }));
vi.mock('@/components/admin/SlowQueriesWidget', () => ({
  SlowQueriesWidget: panel('slow queries'),
}));

const at = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <AdminDashboard />
    </MemoryRouter>
  );

describe('AdminDashboard tabs (US-126)', () => {
  it('opens on users', () => {
    at('/admin');
    expect(screen.getByText('panel: users')).toBeInTheDocument();
  });

  it('opens the tab an SEO alert email links to', async () => {
    at('/admin?tab=seo');
    expect(await screen.findByText('panel: seo')).toBeInTheDocument();
    expect(screen.queryByText('panel: users')).not.toBeInTheDocument();
  });

  it('sends the page it replaced to that tab', () => {
    expect(readFileSync('src/App.tsx', 'utf8')).toMatch(
      /path="\/admin\/seo" element=\{<Navigate to="\/admin\?tab=seo" replace \/>\}/
    );
  });
});
