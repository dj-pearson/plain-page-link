/** In the client form: the client who referred this one, if a client did (US-724). */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ClientPicker } from '@/components/deals/ClientPicker';

export function ReferrerPicker({
  value,
  onChange,
  exclude,
  typed,
}: {
  value: string;
  onChange(id: string): void;
  /** The client being edited: nobody refers themselves. */
  exclude?: string;
  /** What the agent wrote under "Referred by", to start the search from. */
  typed: string;
}) {
  const [open, setOpen] = useState(!!value);
  if (!open) {
    return (
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        Link to one of your clients
      </Button>
    );
  }
  return (
    <div className="space-y-2">
      <ClientPicker
        value={value}
        onChange={onChange}
        label="Client who referred them"
        exclude={exclude}
        initialQuery={typed.trim()}
      />
      {!value && (
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Not one of my clients
        </Button>
      )}
    </div>
  );
}
