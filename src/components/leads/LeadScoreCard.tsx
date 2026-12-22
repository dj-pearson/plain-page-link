/**
 * A lead's score and what it came from. It is a set of rules, so it is not
 * called AI (US-739).
 *
 * No icons: theirs are in the Leads page's chunk, and listing that chunk's
 * imports for preloading costs the dialog more than this card weighs.
 */
import type { ReactElement } from 'react';
import type { FeatureContribution } from '@/lib/ml-lead-scoring';
import { leadScoreReasons } from '@/lib/leadScoreReasons';

const LEVELS = {
  hot: { label: 'Hot Lead', text: 'text-red-600 dark:text-red-400', bar: 'bg-red-500' },
  warm: { label: 'Warm Lead', text: 'text-amber-600 dark:text-amber-400', bar: 'bg-amber-500' },
  cold: { label: 'Cold Lead', text: 'text-slate-600 dark:text-slate-300', bar: 'bg-slate-400' },
};

interface LeadScoreCardProps {
  score: {
    score: number;
    priority: keyof typeof LEVELS;
    featureImportance?: FeatureContribution[];
  };
}

export function LeadScoreCard({ score: lead }: LeadScoreCardProps): ReactElement | null {
  const level = LEVELS[lead.priority];
  const reasons = leadScoreReasons(lead.featureImportance);
  return (
    <div className="space-y-3">
      <h3 className="font-semibold text-sm text-muted-foreground uppercase tracking-wide">
        Lead score
      </h3>
      <div className="p-4 rounded-lg border bg-gradient-to-r from-background to-muted/30">
        <div className="flex items-center justify-between mb-3">
          <span className={`text-lg font-bold ${level.text}`}>{level.label}</span>
          <span className="text-2xl font-bold text-foreground">{lead.score}</span>
        </div>
        <div className="w-full bg-muted rounded-full h-2">
          <div
            className={`h-2 rounded-full transition-all ${level.bar}`}
            style={{ width: `${Math.min(lead.score, 100)}%` }}
          />
        </div>
        {reasons.length > 0 && (
          <p className="mb-0 mt-3 text-xs text-muted-foreground">
            Mostly from: {reasons.join(', ').toLowerCase()}.
          </p>
        )}
      </div>
    </div>
  );
}
