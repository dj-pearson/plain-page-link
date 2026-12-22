/**
 * The agent's appointments (US-725): for one client, lead or deal, or everything
 * from today on for the dashboard.
 *
 * `appointments` is null when this database has no such table: the app can go
 * out before its migration, and then the feature is not there.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { useAuthStore } from '@/stores/useAuthStore';
import { useAgentTimeZone } from '@/hooks/useAgentTimeZone';
import { errorHandler } from '@/lib/errorHandler';
import { startOfAgentToday } from '@/lib/appointments';

type Row = Database['public']['Tables']['appointments']['Row'];
type Insert = Database['public']['Tables']['appointments']['Insert'];

export type AppointmentStatus = 'scheduled' | 'completed' | 'cancelled' | 'no_show';

export type Appointment = Omit<Row, 'user_id' | 'created_at' | 'updated_at'> & {
  contacts: { first_name: string; last_name: string | null } | null;
  leads: { name: string } | null;
};

/** What the form writes. The version and whose it is are not the browser's. */
export type AppointmentInput = Pick<
  Insert,
  'kind' | 'starts_at' | 'ends_at' | 'location' | 'notes'
> &
  Partial<Pick<Insert, 'contact_id' | 'lead_id' | 'deal_id' | 'listing_id'>>;

/** Whose appointments to list. */
export type AppointmentScope =
  /** With the lead they came from, whose appointments may predate the client. */
  { contactId: string; leadId?: string | null } | { leadId: string } | { dealId: string };

const COLUMNS =
  'id, contact_id, lead_id, deal_id, listing_id, kind, starts_at, ends_at, location, notes, status, sequence, ' +
  'contacts!appointments_contact_id_fkey(first_name, last_name), leads!appointments_lead_id_fkey(name)';

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

/** Far more than one client has, or than a day holds. */
const LIMIT = 100;

export function appointmentPerson(
  appointment: Pick<Appointment, 'contacts' | 'leads'>
): string | null {
  const { contacts: c, leads } = appointment;
  return c ? [c.first_name, c.last_name].filter(Boolean).join(' ') : (leads?.name ?? null);
}

/** The agent's zone, or this device's until one is saved. */
export function useAppointmentZone() {
  const { timeZone, detected, isLoading } = useAgentTimeZone();
  return { timeZone: timeZone ?? detected ?? 'UTC', isSaved: timeZone !== null, isLoading };
}

export function useAppointments(scope: AppointmentScope | 'from_today') {
  const userId = useAuthStore((s) => s.user?.id);
  const { timeZone, isLoading: zoneLoading } = useAppointmentZone();
  const fromToday = scope === 'from_today' ? startOfAgentToday(timeZone) : null;

  return useQuery({
    queryKey: ['appointments', userId, fromToday ?? scope],
    queryFn: async (): Promise<Appointment[] | null> => {
      let q = supabase.from('appointments').select(COLUMNS).eq('user_id', userId!);
      if (fromToday) q = q.gte('starts_at', fromToday).neq('status', 'cancelled');
      else if (typeof scope === 'object') {
        if ('contactId' in scope) {
          q = scope.leadId
            ? q.or(`contact_id.eq.${scope.contactId},lead_id.eq.${scope.leadId}`)
            : q.eq('contact_id', scope.contactId);
        } else if ('leadId' in scope) q = q.eq('lead_id', scope.leadId);
        else q = q.eq('deal_id', scope.dealId);
      }
      const { data, error } = await q
        .order('starts_at', { ascending: !!fromToday })
        .order('id')
        .limit(LIMIT)
        .returns<Appointment[]>();
      if (error) {
        if (MISSING_TABLE_CODES.has(error.code)) return null;
        throw error;
      }
      return data;
    },
    enabled: !!userId && !(fromToday && zoneLoading),
    staleTime: 60 * 1000,
  });
}

export function useAppointmentWrites() {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();

  // Completing one, or undoing that, also writes to the client's or lead's timeline.
  const invalidate = () => {
    for (const key of [
      'appointments',
      'contact-interactions',
      'contact',
      'contacts',
      'contacts-due',
      'lead-activities',
      'leads',
    ]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };
  const report = (action: string) => (error: unknown) =>
    errorHandler.captureException(error as Error, { action, component: 'useAppointments' });

  const create = useMutation({
    mutationFn: async (input: AppointmentInput): Promise<string> => {
      if (!userId) throw new Error('User not authenticated');
      const { data, error } = await supabase
        .from('appointments')
        .insert({ ...input, user_id: userId })
        .select('id')
        .single();
      if (error) throw error;
      return data.id;
    },
    onSuccess: invalidate,
    onError: report('create_appointment'),
  });

  const update = useMutation({
    mutationFn: async ({
      id,
      patch,
    }: {
      id: string;
      patch: Partial<AppointmentInput> & { status?: AppointmentStatus };
    }) => {
      if (!userId) throw new Error('User not authenticated');
      const { data, error } = await supabase
        .from('appointments')
        .update(patch)
        .eq('id', id)
        .eq('user_id', userId)
        .select('id');
      if (error) throw error;
      if (data.length === 0) throw new Error('This appointment no longer exists');
    },
    onSuccess: invalidate,
    onError: report('update_appointment'),
  });

  return { create, update };
}
