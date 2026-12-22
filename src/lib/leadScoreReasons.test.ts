import { describe, expect, it } from 'vitest';
import { MLLeadScoringSystem, FeatureExtractor } from './ml-lead-scoring';
import { leadScoreReasons } from './leadScoreReasons';

const score = (over: object) =>
  new MLLeadScoringSystem().scoreLeadML({
    source: 'website',
    hasPhone: true,
    hasEmail: true,
    messageLength: 80,
    timeOfDay: 14,
    dayOfWeek: 2,
    leadType: 'buyer',
    ...over,
  }).featureImportance;

describe('leadScoreReasons (US-739)', () => {
  it('says why in words, strongest first', () => {
    expect(leadScoreReasons(score({ isPreapproved: true, timeline: 'immediate' }))).toEqual([
      'Has a time to move',
      'Pre-approved or cash',
      'Left a phone number',
    ]);
  });

  it('leaves out what the lead did not do, and never shows a field name', () => {
    const reasons = leadScoreReasons(
      score({ hasPhone: false, messageLength: 0, timeline: 'just-looking' })
    );
    expect(reasons).toEqual(['Where they came from', 'Kind of enquiry']);
    expect(reasons.some((r) => FeatureExtractor.getFeatureNames().includes(r))).toBe(false);
  });

  it('has nothing to say without contributions', () => {
    expect(leadScoreReasons(undefined)).toEqual([]);
  });
});
