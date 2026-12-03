/**
 * US-714: the browser never asks for the SSO client secret, and a secret
 * entered in the form goes to sso-config-secret, not into the row write.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SSO_CONFIG_COLUMNS } from '@/lib/ssoConfigColumns';
import { splitSecret } from './useSSO';

describe('SSO client secret in the browser (US-714)', () => {
  it('the column list excludes the secret and includes whether one is set', () => {
    const cols = SSO_CONFIG_COLUMNS.split(', ');
    expect(cols).not.toContain('oidc_client_secret');
    expect(cols).toContain('oidc_client_secret_set');
  });

  it('useSSO never selects * or a bare select() on enterprise_sso_config', () => {
    const src = readFileSync('src/hooks/useSSO.ts', 'utf8');
    const blocks = src.split(".from('enterprise_sso_config')").slice(1);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const chain = block.split(';')[0];
      expect(chain).not.toMatch(/\.select\(\s*\)/);
      expect(chain).not.toMatch(/\.select\(\s*'\*'\s*\)/);
    }
  });

  it('splits the secret off the row write; empty keeps the saved one', () => {
    expect(splitSecret({ organization_name: 'Org', oidc_client_secret: 's3cret' })).toEqual({
      row: { organization_name: 'Org' },
      secret: 's3cret',
    });
    expect(splitSecret({ organization_name: 'Org', oidc_client_secret: '' })).toEqual({
      row: { organization_name: 'Org' },
      secret: null,
    });
    expect(splitSecret<{ active: boolean; oidc_client_secret?: string }>({ active: true })).toEqual(
      { row: { active: true }, secret: null }
    );
  });
});
