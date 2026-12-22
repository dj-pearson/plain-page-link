/** Hot, warm or cold, on a lead in the list. */
import { Flame, TrendingUp } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { LeadScore } from '@/hooks/useMLLeadScoring';

/** Each surface has a dark pair (US-684); LeadScoreBadge.test.tsx holds both to WCAG AA. */
export const LEAD_SCORE_TONE_CLASSES: Record<LeadScore['priority'], string> = {
  hot: 'border-red-200 bg-red-100 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200',
  warm: 'border-amber-200 bg-amber-100 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200',
  cold: 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200',
};

const LABELS: Record<LeadScore['priority'], string> = { hot: 'Hot', warm: 'Warm', cold: 'Cold' };

interface LeadScoreBadgeProps {
  /** Nothing is shown until the lead has one. */
  score: Pick<LeadScore, 'priority' | 'score'> | undefined;
}

export function LeadScoreBadge({ score }: LeadScoreBadgeProps) {
  if (!score) return null;
  const label = LABELS[score.priority];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
        LEAD_SCORE_TONE_CLASSES[score.priority]
      )}
      title={`Priority ${label.toLowerCase()} (${score.score}/100) — from the lead's source, contact details, type, timing and the listings they opened first. Rules-based; no model has been trained.`}
    >
      {score.priority === 'hot' && <Flame className="h-3 w-3" aria-hidden="true" />}
      {score.priority === 'warm' && <TrendingUp className="h-3 w-3" aria-hidden="true" />}
      {label}
      <span className="text-[10px]">{score.score}</span>
    </span>
  );
}
