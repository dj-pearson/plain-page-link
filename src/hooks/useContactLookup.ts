/**
 * Finding a client by email or phone (US-722).
 *
 * The browser never holds the plain values or their fingerprints, so
 * pii-crypto is asked. It compares whole addresses and numbers, never parts of
 * one, and it is asked only about something that could be a whole one, once
 * the typing stops: a name never leaves the page.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/useAuthStore';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { lookUpContactsByDetails } from '@/lib/pii';

export interface DetailsQuery {
  kind: 'email' | 'phone';
  value: string;
  /** False for the start of one, which cannot be looked up. */
  whole: boolean;
}

/** What the search box holds, if it is an email or phone number or the start of one. */
export function readDetailsQuery(query: string): DetailsQuery | null {
  const value = query.trim();
  if (value.includes('@')) {
    return {
      kind: 'email',
      value: value.toLowerCase(),
      whole: /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(value),
    };
  }
  const digits = value.replace(/\D/g, '').length;
  if (digits < 3 || !/^[+\d\s().-]+$/.test(value)) return null;
  // The range pii-crypto can fingerprint (normalisePhoneForLookup).
  return { kind: 'phone', value, whole: digits >= 7 && digits <= 15 };
}

export interface ContactLookup {
  kind: 'email' | 'phone' | null;
  status: 'idle' | 'partial' | 'checking' | 'found' | 'none' | 'unfinished' | 'failed';
  ids: ReadonlySet<string>;
  retry?: () => void;
}

const NOBODY: ReadonlySet<string> = new Set();

export function useContactLookup(query: string): ContactLookup {
  const userId = useAuthStore((s) => s.user?.id);
  const typed = readDetailsQuery(query);
  const settled = readDetailsQuery(useDebouncedValue(query, 600));
  const isSettled = !!typed?.whole && settled?.value === typed.value;

  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ['contacts', 'by-details', userId, typed?.kind, typed?.value],
    queryFn: () => lookUpContactsByDetails({ [typed!.kind]: typed!.value }),
    enabled: !!userId && isSettled,
    retry: false,
    staleTime: 60 * 1000,
    gcTime: 60 * 1000,
  });
  const ids = useMemo(
    () => (data?.matches.length ? new Set(data.matches.map((m) => m.id)) : NOBODY),
    [data]
  );

  if (!typed) return { kind: null, status: 'idle', ids: NOBODY };
  const { kind } = typed;
  if (!typed.whole) return { kind, status: 'partial', ids: NOBODY };
  if (ids.size > 0) return { kind, status: 'found', ids };
  if (!isSettled || isFetching) return { kind, status: 'checking', ids };
  const retry = () => void refetch();
  if (isError) return { kind, status: 'failed', ids, retry };
  if (!data) return { kind, status: 'checking', ids };
  if (!data.complete) return { kind, status: 'unfinished', ids, retry };
  return { kind, status: 'none', ids };
}
