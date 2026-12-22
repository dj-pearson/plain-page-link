import { expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LeadScoreCard } from './LeadScoreCard';

it('says how hot a lead is and why, in plain words, and claims no AI (US-739)', () => {
  const because = (feature: string, contribution: number) => ({
    feature,
    contribution,
    value: 1,
    direction: 'positive' as const,
  });
  const { container } = render(
    <LeadScoreCard
      score={{
        score: 82,
        priority: 'hot',
        featureImportance: [because('timeline', 1.7), because('is_preapproved', 1.4)],
      }}
    />
  );
  expect(screen.getByRole('heading', { name: 'Lead score' })).toBeInTheDocument();
  expect(screen.getByText('Hot Lead')).toBeInTheDocument();
  expect(screen.getByText('82')).toBeInTheDocument();
  expect(
    screen.getByText('Mostly from: has a time to move, pre-approved or cash.')
  ).toBeInTheDocument();
  expect(container).not.toHaveTextContent(/\bAI\b|is_preapproved/);
});
