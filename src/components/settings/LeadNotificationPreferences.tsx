/**
 * Lead Notification Preferences
 *
 * Lets an agent choose how they're notified of new leads:
 * instant email, a daily digest, or off. Persisted to
 * profiles.notification_preferences.leads and read by the notify-lead edge
 * function, which is the single sender.
 */

import { Bell } from 'lucide-react';
import {
  useNotificationPreferences,
  DIGEST_HOUR_CHOICES,
  type LeadNotificationMode,
  type DigestMode,
} from '@/hooks/useNotificationPreferences';
import { useAgentTimeZone } from '@/hooks/useAgentTimeZone';
import { timeZoneLabel } from '@/lib/timeZone';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { SectionLoadError } from '@/components/dashboard/SectionLoadError';
import { SETUP_TIPS_WORDING } from '../../../supabase/functions/_shared/setup-tips-consent';

const SLA_OPTIONS = [1, 2, 4, 8, 24];

/** 5 -> "5am", 10 -> "10am" (every choice is a morning hour). */
const formatDigestHour = (hour: number) => `${hour}am`;

const OPTIONS: { value: LeadNotificationMode; label: string; description: string }[] = [
  { value: 'instant', label: 'Instant', description: 'Email me the moment a lead comes in' },
  {
    value: 'daily_digest',
    label: 'Daily digest',
    // US-230: the digest exists now. (It did not, and this said so — US-099.)
    // With the morning email off or weekly, notify-lead still sends instantly
    // so no lead waits a week.
    description: 'New leads arrive in your morning email instead of one by one',
  },
  { value: 'off', label: 'Off', description: 'Do not email me about new leads' },
];

export function LeadNotificationPreferences() {
  const { toast } = useToast();
  // One reader and writer for this column — see useNotificationPreferences for
  // why the Leads page and this card must not each hold their own query.
  const {
    leadMode: mode,
    slaHours,
    digestMode,
    digestHour,
    setupTips,
    isLoading,
    isError,
    refetch,
    update,
    updateSetupTips,
  } = useNotificationPreferences();
  // US-518: the hour is read on the agent's own clock. With no zone saved, the
  // first save stores this device's (useNotificationPreferences); with neither,
  // the job sends the UTC edition and ignores the hour, so the control is off.
  const zone = useAgentTimeZone();
  const clockZone = zone.timeZone ?? zone.detected;

  const busy = isLoading || update.isPending || updateSetupTips.isPending;
  const saved = {
    onSuccess: () =>
      toast({
        title: 'Preferences saved',
        description: 'Your notification setting has been updated.',
      }),
    onError: (error: unknown) =>
      toast({
        title: 'Error',
        description: error instanceof Error ? error.message : 'Failed to update preferences.',
        variant: 'destructive',
      }),
  };
  const save = (next: Parameters<typeof update.mutate>[0]) => update.mutate(next, saved);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <Bell className="h-5 w-5 text-primary" />
          <div>
            <CardTitle>Lead Notifications</CardTitle>
            <CardDescription>Choose how you want to hear about new leads</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isError ? (
          // US-612: with the read failed the selects would show the defaults
          // as if they were the agent's choices. Say so instead.
          <SectionLoadError
            message="Your notification settings did not load."
            onRetry={() => void refetch()}
            retryLabel="Retry loading notification settings"
          />
        ) : (
          <>
            <Select
              value={mode}
              onValueChange={(value) => save({ leads: value as LeadNotificationMode })}
              disabled={busy}
            >
              <SelectTrigger className="w-full sm:w-72">
                <SelectValue placeholder="Select notification frequency" />
              </SelectTrigger>
              <SelectContent>
                {OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    <span className="font-medium">{opt.label}</span>
                    <span className="block text-xs text-muted-foreground">{opt.description}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="mt-6 space-y-2">
              <p className="text-sm font-medium" id="digest-label">
                Morning email
              </p>
              <p className="text-xs text-muted-foreground">
                New leads, follow-ups due today, clients to check in with and upcoming birthdays and
                anniversaries — sent only when there is something. Monday&apos;s adds last
                week&apos;s numbers.
              </p>
              <Select
                value={digestMode}
                onValueChange={(value) => save({ digest: value as DigestMode })}
                disabled={busy}
              >
                <SelectTrigger className="w-full sm:w-72" aria-labelledby="digest-label">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">Every morning</SelectItem>
                  <SelectItem value="weekly">Mondays only</SelectItem>
                  <SelectItem value="off">Off</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {digestMode !== 'off' && (
              <div className="mt-4 space-y-2">
                <p className="text-sm font-medium" id="digest-hour-label">
                  Send it at
                </p>
                <Select
                  value={String(digestHour)}
                  onValueChange={(value) => save({ digest_hour: Number(value) })}
                  disabled={busy || !clockZone}
                >
                  <SelectTrigger
                    className="w-full sm:w-72"
                    aria-labelledby="digest-hour-label"
                    aria-describedby="digest-hour-hint"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DIGEST_HOUR_CHOICES.map((h) => (
                      <SelectItem key={h} value={String(h)}>
                        {formatDigestHour(h)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground" id="digest-hour-hint">
                  {clockZone
                    ? `Your time: ${timeZoneLabel(clockZone)}.`
                    : 'Set your time zone below to choose the hour.'}
                </p>
              </div>
            )}

            <div className="mt-6 space-y-2">
              <p className="text-sm font-medium">Chase me about unanswered leads after</p>
              <p className="text-xs text-muted-foreground">
                A new lead with no response by this point is flagged on your Leads page, and the
                overdue-lead check emails you about it.
              </p>
              <Select
                value={String(slaHours)}
                onValueChange={(value) => save({ sla_hours: Number(value) })}
                disabled={busy}
              >
                <SelectTrigger className="w-full sm:w-72">
                  <SelectValue placeholder="Select a response window" />
                </SelectTrigger>
                <SelectContent>
                  {SLA_OPTIONS.map((h) => (
                    <SelectItem key={h} value={String(h)}>
                      {h === 1 ? '1 hour' : h === 24 ? '1 day' : `${h} hours`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {setupTips !== null && (
              <div className="mt-6 flex items-start justify-between gap-4">
                <label
                  htmlFor="setup-tips"
                  className="min-h-[44px] flex-1 cursor-pointer space-y-2"
                >
                  <span className="block text-sm font-medium">Setup tips</span>
                  <span id="setup-tips-hint" className="block text-xs text-muted-foreground">
                    {SETUP_TIPS_WORDING} If you used the Unsubscribe link in one of our emails, they
                    stay off whatever you choose here.
                  </span>
                </label>
                <Switch
                  id="setup-tips"
                  aria-describedby="setup-tips-hint"
                  checked={setupTips}
                  onCheckedChange={(on) => updateSetupTips.mutate(on, saved)}
                  disabled={busy}
                />
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
