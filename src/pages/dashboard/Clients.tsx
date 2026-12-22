import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatDistanceToNowWords } from '@/lib/relativeTime';
import {
  AlertCircle,
  ChevronRight,
  Download,
  Plus,
  RefreshCw,
  Search,
  Upload,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { PlanLimitNotice } from '@/components/PlanLimitNotice';
import { LazyModal } from '@/components/profile/LazyModal';
import { useMountOnFirstOpen } from '@/hooks/useMountOnFirstOpen';
import { usePlanUsage } from '@/hooks/usePlanUsage';
import {
  RELATIONSHIPS,
  contactName,
  relationshipLabel,
  useContacts,
  type ContactSummary,
  type HouseholdMember,
} from '@/hooks/useContacts';
import { useContactLookup } from '@/hooks/useContactLookup';
import { daysBetween, isTouchDue } from '@/lib/keyDates';

const ALL = 'all';

/** Rows drawn at first, and added each time the agent nears the end (US-713). */
export const ROWS_AT_A_TIME = 100;

/*
 * The add form, the import, the contact detail and the upgrade prompt load when they are
 * first opened, not with the page (US-431, the US-412 pattern). The form and
 * the detail (which embeds the same form for editing) put react-hook-form and
 * zod (form-vendor, 23 KB gzip) on the route of an agent who came to look at
 * their list. Hovering or focusing what opens them warms the chunk.
 */
const loadContactFormDialog = () => import('@/components/clients/ContactFormDialog');
const loadImportDialog = () => import('@/components/clients/ImportContactsDialog');
const loadContactDetail = () => import('@/components/clients/ContactDetail');
const ContactFormDialog = lazy(() =>
  loadContactFormDialog().then((m) => ({ default: m.ContactFormDialog }))
);
const ImportContactsDialog = lazy(() =>
  loadImportDialog().then((m) => ({ default: m.ImportContactsDialog }))
);
const ContactDetail = lazy(() => loadContactDetail().then((m) => ({ default: m.ContactDetail })));
const UpgradeModal = lazy(() =>
  import('@/components/UpgradeModal').then((m) => ({ default: m.UpgradeModal }))
);

// If it cannot be fetched, the page still says the main thing.
const NoClientFound = lazy(() =>
  import('@/components/clients/NoClientFound').catch(() => ({
    default: () => <p className="text-foreground">No clients match.</p>,
  }))
);

/** A failed prefetch is retried by the click that needs the chunk. */
const preloadContactForm = () => void loadContactFormDialog().catch(() => undefined);
const preloadImport = () => void loadImportDialog().catch(() => undefined);
const preloadContactDetail = () => void loadContactDetail().catch(() => undefined);

/** "Sam · Emma, Leo": the partner, then everyone else in the household. */
export function householdSummary(household: HouseholdMember[]): string {
  const partners = household.filter((m) => m.relation === 'spouse').map((m) => m.name);
  const others = household.filter((m) => m.relation !== 'spouse').map((m) => m.name);
  return [partners.join(', '), others.join(', ')].filter(Boolean).join(' · ');
}

/** Case-insensitive match over name, tags, interests, household names and city. */
export function matchesSearch(contact: ContactSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    contactName(contact),
    contact.city ?? '',
    ...contact.tags,
    ...contact.interests,
    ...contact.household.map((m) => m.name),
  ]
    .join('\n')
    .toLowerCase();
  return haystack.includes(q);
}

function NextTouch({ contact, now }: { contact: ContactSummary; now: Date }) {
  if (isTouchDue(contact.next_touch_at, now)) {
    return <span className="font-semibold text-amber-700 dark:text-amber-400">Touch due</span>;
  }
  if (!contact.next_touch_at) return <span className="text-muted-foreground">No cadence</span>;
  const days = daysBetween(now, new Date(contact.next_touch_at));
  return (
    <span className="text-muted-foreground">
      {days === 1 ? 'Next touch tomorrow' : `Next touch in ${days} days`}
    </span>
  );
}

/** Memoised: drawing the next hundred must not draw the thousands above again. */
const ClientRow = memo(function ClientRow({
  contact: c,
  now,
  onOpen,
}: {
  contact: ContactSummary;
  now: Date;
  onOpen: (id: string) => void;
}) {
  const household = householdSummary(c.household);
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(c.id)}
        onPointerEnter={preloadContactDetail}
        onFocus={preloadContactDetail}
        className="flex min-h-[44px] w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">{contactName(c)}</span>
            <Badge variant="secondary">{relationshipLabel(c.relationship)}</Badge>
          </div>
          {household && <p className="truncate text-sm text-muted-foreground">{household}</p>}
          <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-sm">
            <NextTouch contact={c} now={now} />
            <span className="text-muted-foreground">
              {c.last_contacted_at
                ? `Last contacted ${formatDistanceToNowWords(new Date(c.last_contacted_at))} ago`
                : 'Not contacted yet'}
            </span>
          </p>
        </div>
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </li>
  );
});

export default function Clients() {
  const { contacts, isLoading, error, refetch } = useContacts();
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [relationship, setRelationship] = useState<string>(ALL);
  const [dueOnly, setDueOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const { canAdd, planName } = usePlanUsage();
  const lookup = useContactLookup(query);
  /** How far an export has got; null when none is running. */
  const [exported, setExported] = useState<number | null>(null);
  const addForm = useMountOnFirstOpen(adding);
  const importDialog = useMountOnFirstOpen(importing);
  const upgradeModal = useMountOnFirstOpen(upgradeOpen);

  // The database refuses a client past the plan's limit; asking first means
  // the agent meets the upgrade prompt before filling in a long form, not after.
  const startAdding = () => {
    if (canAdd('contacts')) setAdding(true);
    else setUpgradeOpen(true);
  };
  const startImport = () => {
    if (canAdd('contacts')) setImporting(true);
    else setUpgradeOpen(true);
  };

  // The open contact lives in the URL so the Overview widget can deep-link to it.
  const selectedId = searchParams.get('client');

  const openContact = useCallback(
    (id: string) => {
      const next = new URLSearchParams(searchParams);
      next.set('client', id);
      setSearchParams(next);
    },
    [searchParams, setSearchParams]
  );

  const closeContact = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('client');
    setSearchParams(next, { replace: true });
  };

  const now = useMemo(() => new Date(), []);
  const dueCount = useMemo(
    () => contacts.filter((c) => isTouchDue(c.next_touch_at, now)).length,
    [contacts, now]
  );

  const filtered = useMemo(
    () =>
      contacts.filter(
        (c) =>
          (matchesSearch(c, query) || lookup.ids.has(c.id)) &&
          (relationship === ALL || c.relationship === relationship) &&
          (!dueOnly || isTouchDue(c.next_touch_at, now))
      ),
    [contacts, query, lookup.ids, relationship, dueOnly, now]
  );

  // Everyone is loaded and searched, but a list of thousands is drawn in steps,
  // so typing in the search box stays quick. A new search starts from the top.
  const listKey = JSON.stringify([query, relationship, dueOnly]);
  const [drawn, setDrawn] = useState({ listKey, count: ROWS_AT_A_TIME });
  const drawnCount = drawn.listKey === listKey ? drawn.count : ROWS_AT_A_TIME;
  const notDrawn = Math.max(0, filtered.length - drawnCount);

  const listRef = useRef<HTMLUListElement>(null);
  const [moreButton, setMoreButton] = useState<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!moreButton || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setDrawn({ listKey, count: drawnCount + ROWS_AT_A_TIME });
        }
      },
      { rootMargin: '800px' }
    );
    observer.observe(moreButton);
    return () => observer.disconnect();
  }, [moreButton, listKey, drawnCount]);

  // Pressing the button moves focus to the first of the new rows, which would
  // otherwise all have been added behind the reader.
  const focusRow = useRef<number | null>(null);
  useEffect(() => {
    if (focusRow.current === null) return;
    listRef.current?.children[focusRow.current]?.querySelector('button')?.focus();
    focusRow.current = null;
  }, [drawnCount]);

  /** Downloads who is on the page: everyone, or the ones the filters leave. */
  const exportCsv = async () => {
    setExported(0);
    try {
      const { exportShown } = await import('@/lib/contactExport');
      await exportShown(filtered, contacts.length, setExported);
    } catch {
      toast.error('Your clients were not exported. Please try again.');
    }
    setExported(null);
  };

  // An agent with nobody here is best served by their old spreadsheet (US-700),
  // so the empty page leads with that and the header steps back.
  const isEmpty = !isLoading && !error && contacts.length === 0;

  const hasFilters = query.trim() !== '' || relationship !== ALL || dueOnly;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold text-foreground">Clients</h1>
          <p className="mt-1 text-muted-foreground">
            Remember the people behind the deals — their families, their dates, and when you last
            checked in.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 sm:flex-nowrap">
          {contacts.length > 0 && (
            <Button
              variant="outline"
              onClick={() => void exportCsv()}
              disabled={exported !== null || filtered.length === 0}
            >
              <Download className="mr-2 h-4 w-4" aria-hidden="true" />
              {exported === null
                ? 'Export'
                : `Exporting ${exported.toLocaleString()} of ${filtered.length.toLocaleString()}`}
            </Button>
          )}
          {!isEmpty && (
            <Button
              variant="outline"
              onClick={startImport}
              onPointerEnter={preloadImport}
              onFocus={preloadImport}
            >
              <Upload className="mr-2 h-4 w-4" aria-hidden="true" />
              Import
            </Button>
          )}
          <Button
            variant={isEmpty ? 'outline' : 'default'}
            onClick={startAdding}
            onPointerEnter={preloadContactForm}
            onFocus={preloadContactForm}
          >
            <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
            Add client
          </Button>
        </div>
      </div>

      <PlanLimitNotice limitKey="contacts" />

      {isLoading ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner size="lg" />
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card p-6"
        >
          <div className="flex items-center gap-2 text-foreground">
            <AlertCircle className="h-5 w-5 text-red-600" aria-hidden="true" />
            <p className="font-medium">Your clients could not be loaded.</p>
          </div>
          <Button variant="outline" onClick={() => void refetch()}>
            <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
            Try again
          </Button>
        </div>
      ) : isEmpty ? (
        <div className="rounded-xl border border-dashed border-border bg-card px-6 py-12 text-center">
          <Users className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <h2 className="mt-4 text-lg font-semibold text-foreground">Start your client sphere</h2>
          <p className="mx-auto mt-2 max-w-prose text-muted-foreground">
            Bring your past clients in from a spreadsheet, birthdays and closing dates included. We
            will tell you when a birthday or home anniversary is coming up, and when someone is due
            for a check-in.
          </p>
          <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Button onClick={startImport} onPointerEnter={preloadImport} onFocus={preloadImport}>
              <Upload className="mr-2 h-4 w-4" aria-hidden="true" />
              Import from a spreadsheet
            </Button>
            <Button
              variant="outline"
              onClick={startAdding}
              onPointerEnter={preloadContactForm}
              onFocus={preloadContactForm}
            >
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
              Add your first client
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-3 md:flex-row md:items-end">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="clients-search">Search</Label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id="clients-search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Name, email, phone, family or tag"
                  className="h-11 pl-9"
                />
              </div>
            </div>
            <div className="space-y-1.5 md:w-52">
              <Label htmlFor="clients-relationship">Relationship</Label>
              <Select value={relationship} onValueChange={setRelationship}>
                <SelectTrigger id="clients-relationship" className="h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All</SelectItem>
                  {RELATIONSHIPS.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              variant={dueOnly ? 'default' : 'outline'}
              aria-pressed={dueOnly}
              onClick={() => setDueOnly((v) => !v)}
              className="md:w-auto"
            >
              Due for a touch ({dueCount})
            </Button>
          </div>

          <p className="text-sm text-muted-foreground" aria-live="polite">
            {filtered.length === contacts.length
              ? `${contacts.length.toLocaleString()} ${contacts.length === 1 ? 'client' : 'clients'}`
              : `Showing ${filtered.length.toLocaleString()} of ${contacts.length.toLocaleString()}`}
          </p>

          {filtered.length === 0 ? (
            <div className="rounded-xl border border-border bg-card px-6 py-10 text-center">
              {lookup.kind ? (
                <Suspense fallback={null}>
                  <NoClientFound lookup={lookup} />
                </Suspense>
              ) : (
                <p className="text-foreground">No clients match.</p>
              )}
              {hasFilters && (
                <Button
                  variant="link"
                  onClick={() => {
                    setQuery('');
                    setRelationship(ALL);
                    setDueOnly(false);
                  }}
                >
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            <ul
              ref={listRef}
              className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
              aria-label="Clients"
            >
              {filtered.slice(0, drawnCount).map((c) => (
                <ClientRow key={c.id} contact={c} now={now} onOpen={openContact} />
              ))}
            </ul>
          )}
          {notDrawn > 0 && (
            <div className="flex justify-center">
              <Button
                ref={setMoreButton}
                variant="outline"
                onClick={() => {
                  focusRow.current = drawnCount;
                  setDrawn({ listKey, count: drawnCount + ROWS_AT_A_TIME });
                }}
              >
                Show more clients ({notDrawn.toLocaleString()} more)
              </Button>
            </div>
          )}
        </>
      )}

      {addForm.mounted && (
        <LazyModal
          onClose={() => {
            setAdding(false);
            addForm.unmount();
          }}
        >
          <ContactFormDialog open={adding} onOpenChange={setAdding} onSaved={openContact} />
        </LazyModal>
      )}
      {importDialog.mounted && (
        <LazyModal
          onClose={() => {
            setImporting(false);
            importDialog.unmount();
          }}
        >
          <ImportContactsDialog open={importing} onOpenChange={setImporting} />
        </LazyModal>
      )}
      {upgradeModal.mounted && (
        <LazyModal
          onClose={() => {
            setUpgradeOpen(false);
            upgradeModal.unmount();
          }}
        >
          <UpgradeModal
            open={upgradeOpen}
            onOpenChange={setUpgradeOpen}
            feature="contacts"
            currentPlan={planName}
          />
        </LazyModal>
      )}

      {selectedId && (
        <LazyModal onClose={closeContact}>
          <ContactDetail
            contactId={selectedId}
            open
            onOpenChange={(open) => {
              if (!open) closeContact();
            }}
          />
        </LazyModal>
      )}
    </div>
  );
}
