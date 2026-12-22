/** Emailing a client the details of an appointment (US-727), through appointment-email. */
import { useQuery } from '@tanstack/react-query';
import { callEdgeFunction } from '@/lib/edgeFunctions';

export type AppointmentPerson = { contact_id: string } | { lead_id: string };

/** Mirrors AppointmentEmailAnswer in appointment-email/appointmentEmail.ts. */
type Answer =
  | { status: 'allowed' }
  | { status: 'sent'; duplicate: boolean }
  | { status: 'refused'; reason: string; message: string }
  | { status: 'unknown'; message: string };

const ask = (body: Record<string, unknown>) =>
  callEdgeFunction<Answer>('appointment-email', { auth: true, body });

const NOT_AVAILABLE = 'Emailing appointments is not available right now.';

/** Whether this person can be emailed: null once known to be fine, else why not. */
export function useAppointmentEmailCheck(person: AppointmentPerson | null) {
  const query = useQuery({
    queryKey: ['appointment-email', person],
    enabled: !!person,
    retry: false,
    staleTime: 30 * 1000,
    queryFn: async (): Promise<string | null> => {
      const answer = await ask({ action: 'check', ...person });
      if (answer.status === 'allowed') return null;
      return 'message' in answer ? answer.message : NOT_AVAILABLE;
    },
  });
  return {
    isChecking: query.isLoading,
    refusal: query.isError ? NOT_AVAILABLE : (query.data ?? null),
    isAllowed: query.isSuccess && query.data === null,
  };
}

/** Sends the appointment as saved. Never throws: it is saved whatever happens here. */
export async function emailAppointment(
  appointmentId: string,
  name: string
): Promise<{ ok: boolean; message: string }> {
  try {
    const answer = await ask({ action: 'send', appointment_id: appointmentId });
    if (answer.status === 'sent') {
      return {
        ok: true,
        message: answer.duplicate
          ? `${name} already has these details, so no second email went.`
          : `${name} was emailed.`,
      };
    }
    return {
      ok: false,
      message:
        answer.status === 'unknown'
          ? `The email to ${name} was not confirmed. It may have been sent.`
          : `${name} was not emailed. ${'message' in answer ? answer.message : NOT_AVAILABLE}`,
    };
  } catch {
    // No answer is not proof of no email.
    return {
      ok: false,
      message: `We could not confirm the email to ${name}. It may not have gone.`,
    };
  }
}
