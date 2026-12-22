/**
 * How often to be reminded about each kind of client (US-717). Clients with
 * their own setting keep it; everyone else, imported lists included, follows
 * these.
 */
import { CalendarClock } from 'lucide-react';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { RELATIONSHIPS, type ContactRelationship } from '@/hooks/useContacts';
import { useTouchDefaults } from '@/hooks/useTouchDefaults';
import { TOUCH_FREQUENCIES } from '@/lib/keyDates';
import { touchFrequencyLabel } from '@/lib/touchDefaults';

export function TouchDefaultsSetting() {
  const { toast } = useToast();
  const { defaults, isLoading, isUnavailable, isError, refetch, save } = useTouchDefaults();

  if (isUnavailable) return null;

  const change = (relationship: ContactRelationship, value: string) =>
    save.mutate(
      { relationship, days: value === 'never' ? null : Number(value) },
      {
        onSuccess: () => toast({ title: 'Reminder setting saved' }),
        onError: () =>
          toast({
            title: 'Could not save your reminder setting',
            description: 'Nothing was changed. Please try again.',
            variant: 'destructive',
          }),
      }
    );

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <CalendarClock className="h-5 w-5 text-primary" aria-hidden="true" />
          <div>
            <CardTitle>Staying in touch</CardTitle>
            <CardDescription>
              How often to remind you about each kind of client. A client you have set yourself
              keeps their own schedule. When you import a list or change a number here, first
              reminders are spread out so they do not all arrive at once.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isError ? (
          <SectionLoadError
            message="Your reminder settings did not load."
            onRetry={() => void refetch()}
            retryLabel="Retry loading reminder settings"
          />
        ) : (
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {RELATIONSHIPS.map(({ value: relationship, label }) => {
              const days = defaults?.[relationship];
              const labelId = `touch-default-${relationship}`;
              return (
                <div key={relationship} className="space-y-1.5">
                  <p className="text-sm font-medium" id={labelId}>
                    {label}
                  </p>
                  <Select
                    value={days === undefined ? '' : days === null ? 'never' : String(days)}
                    onValueChange={(value) => change(relationship, value)}
                    disabled={isLoading || !defaults || save.isPending}
                  >
                    <SelectTrigger className="h-11" aria-labelledby={labelId}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="never">Never</SelectItem>
                      {typeof days === 'number' &&
                        !TOUCH_FREQUENCIES.some((f) => f.value === days) && (
                          <SelectItem value={String(days)}>{touchFrequencyLabel(days)}</SelectItem>
                        )}
                      {TOUCH_FREQUENCIES.map((f) => (
                        <SelectItem key={f.value} value={String(f.value)}>
                          {f.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
