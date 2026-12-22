/** The fields of one workflow step, or of what starts the workflow (US-705). */
import { useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { LEAD_STATUSES } from '@/lib/leadStatus';
import { newTrigger } from '@/lib/workflowDraft';
import { LEAD_TYPE_OPTIONS, stageOptions } from '@/lib/workflowTrigger';
import type { WorkflowNode } from '@/types/workflow';
import {
  EMAIL_SUBJECT_MAX,
  PLACEHOLDERS,
} from '../../../supabase/functions/_shared/workflow-definition';

const INSERT_LABELS: Record<string, string> = {
  first_name: 'First name',
  agent_name: 'Your name',
  listing_address: 'Listing address',
  open_house_address: 'Open house address',
};

const text = (value: unknown) => (typeof value === 'string' ? value : '');

interface FieldsProps {
  node: WorkflowNode;
  onChange(node: WorkflowNode): void;
}

function Choice({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange(value: string): void;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="h-11 w-full">
          <SelectValue placeholder="Choose one" />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value} className="min-h-[44px]">
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function TriggerFields({ node, onChange }: FieldsProps) {
  const { config } = node;
  const set = (patch: Record<string, unknown>) =>
    onChange({ ...node, config: { ...config, ...patch } });
  const types = Array.isArray(config.leadTypes) ? (config.leadTypes as string[]) : [];
  const side = config.side ?? 'any';

  return (
    <div className="space-y-5">
      <Choice
        id="trigger-kind"
        label="Start when"
        value={node.subtype}
        options={[
          { value: 'lead_created', label: 'A new lead arrives' },
          { value: 'deal_stage_changed', label: 'A deal reaches a stage' },
        ]}
        // The id is kept, so a run that is waiting to start still finds it.
        onChange={(kind) => onChange(newTrigger(kind, node.id))}
      />
      {node.subtype === 'lead_created' ? (
        <fieldset>
          <legend className="text-sm font-medium">Which leads</legend>
          <p className="mt-1 text-sm text-muted-foreground">Tick none for every kind of lead.</p>
          <div className="mt-2 grid sm:grid-cols-2">
            {LEAD_TYPE_OPTIONS.map((o) => (
              <Label
                key={o.value}
                htmlFor={`lead-type-${o.value}`}
                className="flex min-h-[44px] cursor-pointer items-center gap-3 font-normal"
              >
                <Checkbox
                  id={`lead-type-${o.value}`}
                  className="h-5 w-5"
                  checked={types.includes(o.value)}
                  onCheckedChange={(on) =>
                    set({
                      leadTypes:
                        on === true ? [...types, o.value] : types.filter((t) => t !== o.value),
                    })
                  }
                />
                {o.label}
              </Label>
            ))}
          </div>
        </fieldset>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Choice
            id="trigger-side"
            label="Whose deal"
            value={text(side)}
            options={[
              { value: 'any', label: 'Buyers and sellers' },
              { value: 'buy', label: 'Buyers' },
              { value: 'sell', label: 'Sellers' },
            ]}
            onChange={(next) =>
              set({
                side: next,
                // A stage only one side has is not carried to the other.
                stage: stageOptions(next).some((s) => s.value === config.stage)
                  ? config.stage
                  : undefined,
              })
            }
          />
          <Choice
            id="trigger-stage"
            label="Stage"
            value={text(config.stage)}
            options={stageOptions(side)}
            onChange={(stage) => set({ stage })}
          />
        </div>
      )}
    </div>
  );
}

/** A message with buttons that put a client's details in where the cursor is. */
function MessageField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange(value: string): void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const insert = (name: string) => {
    const at = box.current;
    const from = at?.selectionStart ?? value.length;
    const to = at?.selectionEnd ?? value.length;
    const words = `{{${name}}}`;
    onChange(value.slice(0, from) + words + value.slice(to));
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(from + words.length, from + words.length);
    });
  };
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Message</Label>
      <Textarea
        id={id}
        ref={box}
        rows={9}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Add to message">
        <span className="text-sm text-muted-foreground">Add</span>
        {Object.keys(PLACEHOLDERS).map((name) => (
          <Button
            key={name}
            type="button"
            variant="outline"
            className="min-h-[44px] font-normal"
            title={PLACEHOLDERS[name].describe}
            onClick={() => insert(name)}
          >
            {INSERT_LABELS[name]}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function StepFields({ node, onChange }: FieldsProps) {
  const { config } = node;
  const id = (field: string) => `${field}-${node.id}`;
  const set = (patch: Record<string, unknown>) =>
    onChange({ ...node, config: { ...config, ...patch } });
  const number = (raw: string) => (raw === '' ? undefined : Number(raw));

  switch (node.subtype) {
    case 'wait':
      return (
        <div className="grid grid-cols-2 gap-4 sm:max-w-sm">
          <div className="space-y-2">
            <Label htmlFor={id('duration')}>How long</Label>
            <Input
              id={id('duration')}
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              className="h-11"
              value={typeof config.duration === 'number' ? config.duration : ''}
              onChange={(e) => set({ duration: number(e.target.value) })}
            />
          </div>
          <Choice
            id={id('unit')}
            label="Unit"
            value={text(config.unit)}
            options={[
              { value: 'hours', label: 'Hours' },
              { value: 'days', label: 'Days' },
            ]}
            onChange={(unit) => set({ unit })}
          />
        </div>
      );
    case 'send_email':
      return (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor={id('subject')}>Subject</Label>
            <Input
              id={id('subject')}
              className="h-11"
              maxLength={EMAIL_SUBJECT_MAX}
              value={text(config.subject)}
              onChange={(e) => set({ subject: e.target.value })}
            />
          </div>
          <MessageField
            id={id('body')}
            value={text(config.body)}
            onChange={(body) => set({ body })}
          />
        </div>
      );
    case 'create_task':
      return (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor={id('title')}>What to do</Label>
            <Input
              id={id('title')}
              className="h-11"
              maxLength={200}
              placeholder="Call {{first_name}}"
              value={text(config.title)}
              onChange={(e) => set({ title: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-4 sm:max-w-sm">
            <div className="space-y-2">
              <Label htmlFor={id('due')}>Due in days</Label>
              <Input
                id={id('due')}
                type="number"
                inputMode="numeric"
                min={0}
                max={365}
                className="h-11"
                value={typeof config.dueInDays === 'number' ? config.dueInDays : ''}
                onChange={(e) => set({ dueInDays: number(e.target.value) })}
              />
            </div>
            <Choice
              id={id('priority')}
              label="Priority"
              value={text(config.priority)}
              options={[
                { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' },
                { value: 'high', label: 'High' },
              ]}
              onChange={(priority) => set({ priority })}
            />
          </div>
        </div>
      );
    case 'update_lead':
      return (
        <div className="space-y-4">
          <div className="sm:max-w-sm">
            <Choice
              id={id('status')}
              label="Set the status to"
              value={text(config.status)}
              options={LEAD_STATUSES}
              onChange={(status) => set({ status })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id('notes')}>Add a note (optional, only you see it)</Label>
            <Textarea
              id={id('notes')}
              rows={2}
              value={text(config.notes)}
              onChange={(e) => set({ notes: e.target.value })}
            />
          </div>
        </div>
      );
    default:
      return (
        <p className="text-sm text-muted-foreground">
          This kind of step does not run. Remove it to switch the workflow on.
        </p>
      );
  }
}
