/** What put a lead's score where it is, in words an agent uses (US-739). */
import type { FeatureContribution } from '@/lib/ml-lead-scoring';

/** Only what a lead did or said. The hour and the device move it too little to mention. */
const REASONS: Record<string, string> = {
  is_preapproved: 'Pre-approved or cash',
  timeline: 'Has a time to move',
  has_phone: 'Left a phone number',
  message_quality: 'Wrote a message',
  listing_views: 'Looked at your homes',
  lead_type: 'Kind of enquiry',
  source_quality: 'Where they came from',
};

/** The reasons that raised the score, strongest first. */
export function leadScoreReasons(
  contributions: readonly FeatureContribution[] | null | undefined
): string[] {
  return (contributions ?? [])
    .filter((c) => c.contribution > 0.05 && c.feature in REASONS)
    .slice(0, 3)
    .map((c) => REASONS[c.feature]);
}
