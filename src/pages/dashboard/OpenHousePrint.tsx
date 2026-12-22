/**
 * /dashboard/open-houses/:openHouseId/print: the flyer or the sign for one open
 * house, as it will come out of the printer (US-720).
 *
 * The browser does the printing, and "Save as PDF" in its print window makes
 * the file: sharp text at any size and no PDF library. Outside the dashboard
 * layout so that nothing but the sheet is on the paper.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Loader2, Printer } from 'lucide-react';
import { SEOHead } from '@/components/SEOHead';
import { Button } from '@/components/ui/button';
import {
  OpenHouseFlyer,
  OpenHouseSign,
  SHEET_HEIGHT_PX,
  SHEET_WIDTH_PX,
  type SheetAgent,
  type SheetOpenHouse,
} from '@/components/openHouses/OpenHouseSheets';
import { useAgentTimeZone } from '@/hooks/useAgentTimeZone';
import { usePrintableOpenHouse, type PrintableOpenHouse } from '@/hooks/usePrintableOpenHouse';
import { useProfile, type Profile } from '@/hooks/useProfile';
import { formatNumber } from '@/lib/format';
import { getImageUrl } from '@/lib/images';
import { listingPriceText } from '@/lib/listingPrice';
import { listingPagePath } from '@/lib/listingShare';
import { formatOpenHouseWhen } from '@/lib/openHouseSchedule';
import { cn } from '@/lib/utils';
import { toStringList } from '@/types/profile';

type SheetKind = 'flyer' | 'sign';

const SHEETS: { kind: SheetKind; label: string }[] = [
  { kind: 'flyer', label: 'Flyer' },
  { kind: 'sign', label: 'Sign' },
];

/** Only the sheet is on the paper, whatever else the app has on screen. */
const PRINT_CSS = `
@page { size: letter portrait; margin: 0; }
@media print {
  html, body { margin: 0 !important; background: #fff !important; }
  body * { visibility: hidden !important; }
  .print-sheet, .print-sheet * { visibility: visible !important; }
  .print-sheet { position: absolute; left: 0; top: 0; }
  .print-frame { transform: none !important; position: static !important; width: auto !important; height: auto !important; }
  .print-box { position: static !important; height: auto !important; width: auto !important; margin: 0 !important; overflow: visible !important; border: 0 !important; }
  .print-page { min-height: 0 !important; padding: 0 !important; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

const plural = (n: number, one: string, many: string) =>
  `${formatNumber(n)} ${n === 1 ? one : many}`;

function sheetOpenHouse(row: PrintableOpenHouse, timeZone: string): SheetOpenHouse {
  const listing = row.listings!;
  const [day, time] = formatOpenHouseWhen(row.starts_at, row.ends_at, timeZone, new Date(), {
    long: true,
  }).split(' · ');
  const photo = toStringList(listing.photos)[0] ?? listing.image;
  return {
    day,
    time,
    address: listing.address,
    cityLine: [listing.city, [listing.state, listing.zip_code].filter(Boolean).join(' ')]
      .filter(Boolean)
      .join(', '),
    price: listingPriceText(listing.price),
    facts: [
      listing.bedrooms ? plural(listing.bedrooms, 'bed', 'beds') : null,
      listing.bathrooms ? plural(listing.bathrooms, 'bath', 'baths') : null,
      listing.square_feet ? `${formatNumber(listing.square_feet)} sq ft` : null,
    ].filter((f): f is string => f !== null),
    notes: row.public_notes?.trim() || null,
    // The upload itself, not a web-sized copy: this is going on paper.
    photo: photo ? getImageUrl(photo) : null,
  };
}

function sheetAgent(profile: Profile): SheetAgent {
  return {
    name: profile.full_name || profile.username,
    title: profile.title ?? null,
    brokerage: profile.brokerage_name ?? null,
    brokerageLogo: profile.brokerage_logo ? getImageUrl(profile.brokerage_logo) : null,
    avatar: profile.avatar_url ? getImageUrl(profile.avatar_url) : null,
    phone: profile.phone ?? null,
    license: profile.license_number
      ? `License #${profile.license_number}${profile.license_state ? ` (${profile.license_state})` : ''}`
      : null,
  };
}

/** Resolves when every picture on the sheet has loaded, or cannot be. */
async function picturesReady(root: HTMLElement): Promise<void> {
  await Promise.all(
    [...root.querySelectorAll('img')].map((img) =>
      img.complete
        ? undefined
        : new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
          })
    )
  );
}

export default function OpenHousePrint() {
  const { openHouseId } = useParams<{ openHouseId: string }>();
  const [params, setParams] = useSearchParams();
  const kind: SheetKind = params.get('sheet') === 'sign' ? 'sign' : 'flyer';

  const { data: openHouse, isLoading, isError } = usePrintableOpenHouse(openHouseId);
  const { profile, isLoading: profileLoading } = useProfile();
  const zone = useAgentTimeZone();

  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [preparing, setPreparing] = useState(false);
  const ready = !!openHouse?.listings && !!profile && !zone.isLoading;

  // The sheet is drawn at its real size and shrunk to fit the screen.
  useEffect(() => {
    if (!ready) return;
    const fit = () =>
      setScale(Math.min(1, (document.documentElement.clientWidth - 32) / SHEET_WIDTH_PX));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [ready]);

  const print = async () => {
    setPreparing(true);
    if (box.current) await picturesReady(box.current);
    setPreparing(false);
    window.print();
  };

  if (isLoading || profileLoading || zone.isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" aria-hidden="true" />
        <span className="sr-only">Loading open house</span>
      </main>
    );
  }

  if (isError || !openHouse?.listings || !profile || openHouse.status === 'cancelled') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-6">
        <div className="max-w-md text-center">
          <h1 className="text-xl font-semibold text-foreground">
            {openHouse?.status === 'cancelled'
              ? 'This open house was cancelled'
              : 'We couldn’t open this open house'}
          </h1>
          <Button asChild className="mt-5 min-h-[44px]">
            <Link to="/dashboard/open-houses">Back to Open Houses</Link>
          </Button>
        </div>
      </main>
    );
  }

  const timeZone = zone.timeZone ?? zone.detected ?? 'UTC';
  const sheet = sheetOpenHouse(openHouse, timeZone);
  const agent = sheetAgent(profile);
  const origin = window.location.origin;
  const missing = [
    agent.brokerage ? null : 'brokerage',
    agent.license ? null : 'license number',
    agent.phone ? null : 'phone number',
  ].filter((m): m is string => m !== null);
  const name = kind === 'sign' ? 'sign' : 'flyer';

  return (
    <main className="print-page min-h-screen bg-muted px-4 pb-10">
      <SEOHead
        title={`Open house ${name}, ${sheet.address}`}
        description="Print an open house flyer or sign."
        noindex
        nofollow
      />
      <style>{PRINT_CSS}</style>

      <div className="mx-auto max-w-[816px] space-y-3 py-4 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/dashboard/open-houses"
            className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-foreground hover:underline"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Open Houses
          </Link>
          <div className="flex items-center gap-3">
            <div
              role="group"
              aria-label="What to print"
              className="flex overflow-hidden rounded-lg border border-border bg-background"
            >
              {SHEETS.map((s) => (
                <button
                  key={s.kind}
                  type="button"
                  aria-pressed={kind === s.kind}
                  onClick={() => setParams({ sheet: s.kind }, { replace: true })}
                  className={cn(
                    'min-h-[44px] px-4 text-sm font-medium',
                    kind === s.kind
                      ? 'bg-foreground text-background'
                      : 'text-foreground hover:bg-muted'
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <Button
              type="button"
              className="min-h-[44px] gap-2"
              disabled={preparing}
              onClick={() => void print()}
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              {preparing ? 'Loading photos…' : `Print ${name}`}
            </Button>
          </div>
        </div>
        <p className="max-w-prose text-sm text-muted-foreground">
          {kind === 'sign'
            ? 'Scanning the sign opens your sign-in page, so visitors can sign in on their own phone. For a yard sign, choose “Save as PDF” in the print window and send the file to a sign shop: it stays sharp at any size.'
            : 'Scanning the flyer opens this home on your page. To keep or email a copy, choose “Save as PDF” in the print window.'}
        </p>
        {profile.is_published !== true && (
          <p className="max-w-prose rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
            Your page isn’t published, so the QR code won’t open for visitors. Publish your page
            before you print.
          </p>
        )}
        {missing.length > 0 && (
          <p className="max-w-prose rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">
            Your profile has no {missing.join(' or ')}, so it isn’t on this {name}. Your state or
            broker may require it on advertising.{' '}
            <Link to="/dashboard/profile" className="font-semibold underline underline-offset-4">
              Add it to your profile
            </Link>
          </p>
        )}
      </div>

      <div
        ref={box}
        className="print-box relative mx-auto overflow-hidden border border-border"
        style={{ width: SHEET_WIDTH_PX * scale + 2, height: SHEET_HEIGHT_PX * scale + 2 }}
      >
        <div
          className="print-frame absolute left-0 top-0 bg-white"
          style={{
            width: SHEET_WIDTH_PX,
            height: SHEET_HEIGHT_PX,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          {kind === 'sign' ? (
            <OpenHouseSign
              openHouse={sheet}
              agent={agent}
              qrUrl={`${origin}/open-house/${openHouse.id}`}
            />
          ) : (
            <OpenHouseFlyer
              openHouse={sheet}
              agent={agent}
              qrUrl={`${origin}${listingPagePath(profile.username, openHouse.listings.id)}`}
            />
          )}
        </div>
      </div>
    </main>
  );
}
