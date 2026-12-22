import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { PublicFooter } from '@/components/layout/PublicFooter';
import { EqualHousingMark } from './EqualHousingMark';
import { ProfileComplianceFooter } from './ProfileComplianceFooter';

describe('the Equal Housing Opportunity logo (US-746)', () => {
  it("is HUD's artwork on every footer, named, and on white whatever is behind it", () => {
    render(
      <MemoryRouter>
        <EqualHousingMark />
        <ProfileComplianceFooter profile={{ username: 'jane' }} showBranding={false} />
        <PublicFooter />
      </MemoryRouter>
    );
    const marks = screen.getAllByRole('img', { name: /^Equal Housing Opportunity/ });
    expect(marks).toHaveLength(3);
    for (const mark of marks) {
      expect(mark.getAttribute('src')).toContain('equal-housing-opportunity');
      expect(mark).toHaveClass('bg-white');
    }
  });

  it('is the full size of the file HUD publishes for print', () => {
    const png = readFileSync('src/assets/equal-housing-opportunity.png');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1130, 1209]);
  });
});
