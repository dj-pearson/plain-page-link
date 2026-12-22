/** How an open deal ends: the two buttons on its details, and their dialogs (US-707). */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Deal } from '@/hooks/useDeals';
import { CloseDealDialog } from './CloseDealDialog';
import { LoseDealDialog } from './LoseDealDialog';

export function DealOutcome({ deal, onDone }: { deal: Deal; onDone(): void }) {
  const [ending, setEnding] = useState<'closed' | 'lost' | null>(null);
  const dialog = { deal, onDone, onClose: () => setEnding(null) };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-[44px]" onClick={() => setEnding('closed')}>
          Mark closed
        </Button>
        <Button variant="outline" className="min-h-[44px]" onClick={() => setEnding('lost')}>
          Mark lost
        </Button>
      </div>
      {ending === 'closed' && <CloseDealDialog {...dialog} />}
      {ending === 'lost' && <LoseDealDialog {...dialog} />}
    </>
  );
}
