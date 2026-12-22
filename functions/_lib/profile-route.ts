/**
 * The crawler response for an agent's public URLs (US-114, US-176, US-242),
 * shared by functions/[username].ts and, since US-275, by
 * functions/[username]/listing/[listingId].ts. Moved here from [username].ts
 * unchanged apart from taking the listing id as an argument.
 */

import {
  buildListingBody,
  buildListingTags,
  buildProfileBody,
  buildProfileTags,
  injectSocialTags,
  isCrawler,
  isReservedNonRoute,
  isReservedSegment,
  type BodyListing,
  type ListingMeta,
  type ProfileBodyOptions,
  type ProfileMeta,
} from './social-meta';
import { profileManifestPath } from './profile-manifest';
import { siteOrigin } from './site-origin';
import { needsCanonicalRedirect, normalizeUsername } from '../../src/lib/username';
import {
  selectListingForPage,
  selectVisibleProfileListings,
} from '../../src/lib/publicListingVisibility';

export interface Env {
  /** Same values the SPA build uses; set in the Pages project's variables. */
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  /** The site's canonical origin (US-595); see site-origin.ts. */
  VITE_APP_URL?: string;
  /** Cloudflare Pages' static-asset binding, used to read the app's document. */
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
}

export interface PagesContext {
  request: Request;
  env: Env;
  params: { username?: string | string[]; listingId?: string | string[] };
  next: () => Promise<Response>;
}

/** `id` is read only to scope a ?listing= lookup to this agent's own listings. */
type ProfileRow = ProfileMeta & { id: string };

const PROFILE_COLUMNS =
  'id,username,full_name,bio,avatar_url,og_image,seo_title,seo_description,title,brokerage_name,service_cities,license_number,license_state,phone,email_display';
const LISTING_COLUMNS =
  'id,status,address,city,state,price,bedrooms,bathrooms,square_feet,description,photos,image,property_type';
/** The profile body's listing rows (US-539): what a link label needs, no photos. */
const BODY_LISTING_COLUMNS = 'id,status,address,city,state,price,bedrooms,bathrooms,square_feet';
/**
 * Enough rows to fill the body after the visibility filter drops the hidden
 * ones; the sitemap, not this page, is what lists every home.
 */
const BODY_LISTING_FETCH_LIMIT = 40;
/** The two toggles that decide whether a listing is public (anon holds SELECT on these). */
const SETTINGS_COLUMNS = 'show_listings,show_sold_properties';
/** The profile body also honours the contact toggle (anon holds SELECT on it too). */
const PROFILE_SETTINGS_COLUMNS = 'show_listings,show_sold_properties,show_contact_buttons';

type ListingRow = ListingMeta & { id: string; status?: string | null };

interface VisibilitySettings {
  show_listings?: boolean | null;
  show_sold_properties?: boolean | null;
  show_contact_buttons?: boolean | null;
}

/** The upstream must answer quickly or not at all; a crawler will not wait. */
const UPSTREAM_TIMEOUT_MS = 4000;

async function fetchJson<T>(url: string, apiKey: string): Promise<T[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: {
        apikey: apiKey,
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return (await response.json()) as T[];
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The slice of get_public_profile_page's answer the crawler HTML is built from. */
interface PublicPage {
  profile: ProfileRow;
  /** Every public listing, in the page's own order. */
  listings: (ListingRow & BodyListing)[];
  /** Null when the agent has no settings row: the defaults, which show everything. */
  settings: VisibilitySettings | null;
}

/**
 * The profile, its listings and its toggles in one request (US-341), from the
 * function the page itself reads (US-329). It runs as the anon role, so row
 * security and the column grants apply as they do to the table reads below.
 *
 * `null` for no published profile of that name; `'failed'` when nothing
 * answered in time; `'absent'` when the database answered anything else, such
 * as not having the function yet, and the table reads should be tried.
 */
async function fetchPublicPage(
  base: string,
  apiKey: string,
  username: string
): Promise<PublicPage | null | 'absent' | 'failed'> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(
      `${base}/rest/v1/rpc/get_public_profile_page?_username=${encodeURIComponent(username)}`,
      {
        headers: {
          apikey: apiKey,
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      }
    );
    if (!response.ok) return 'absent';
    const page = (await response.json()) as Partial<PublicPage> | null;
    if (page === null) return null;
    if (!page.profile?.id || !Array.isArray(page.listings)) return 'absent';
    return { profile: page.profile, listings: page.listings, settings: page.settings ?? null };
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The site's 404 document, with a 404 status.
 *
 * `missing` is what next() answered: no rule in _redirects matches a profile
 * URL, so for a path with no file the asset server returns dist/404.html
 * itself. Only the caching and the marker header are ours. This used to fetch
 * /404.html through env.ASSETS, which Pages answers with a redirect to /404 —
 * the status was right and the body was empty (US-692).
 */
function notFoundResponse(missing: Response): Response {
  if (missing.status !== 404) return missing;
  const headers = new Headers(missing.headers);
  headers.set('cache-control', 'public, max-age=0, s-maxage=60');
  headers.set('x-agentbio-prerender', 'not-found');
  return new Response(missing.body, { status: 404, statusText: 'Not Found', headers });
}

/**
 * The app's document (dist/index.html), for a URL that is an agent's page.
 *
 * A `/:username /index.html 200` rule in _redirects cannot do this (US-692):
 * Pages canonicalises /index.html to /, so the rule answered 308 with
 * Location: / and every agent's page sent its visitor to the homepage. A
 * `/:username / 200` rule would serve it, but rules run before static files,
 * so it would also answer /robots.txt and /pricing with the homepage.
 *
 * Asked for as `/`, never `/index.html`, for the same reason. The visitor's
 * conditional headers are not forwarded: a 304 has no body to rewrite.
 */
async function appDocument(context: PagesContext, missing: Response): Promise<Response> {
  try {
    const url = new URL('/', context.request.url).toString();
    const document = await context.env.ASSETS?.fetch(
      new Request(url, { headers: { Accept: 'text/html' } })
    );
    return document?.ok ? document : missing;
  } catch {
    return missing;
  }
}

/** One permanent redirect to the same URL on another path, keeping the query. */
function movedTo(request: Request, pathname: string): Response {
  const url = new URL(request.url);
  url.pathname = pathname;
  return new Response(null, {
    status: 301,
    headers: { location: url.toString(), 'cache-control': 'public, max-age=3600' },
  });
}

/**
 * The listing a crawler may describe, or null.
 *
 * Scoped to this agent: without user_id, /jane?listing=<anyone's id> unfurled
 * another agent's property under Jane's name and URL (US-242).
 *
 * And held to the rule the listing page and the sitemap apply,
 * selectListingForPage (US-382). Before this, an agent who switched "Show
 * listings" off — or "Show sold properties" off — still had a full share card,
 * photo, price and address, served for every hidden home whose URL had ever
 * been shared, while the page itself said the home was not listed.
 *
 * If the settings read fails the listing is withheld: a database blip may cost
 * a listing its card for five minutes, but must not publish a home the agent
 * chose to hide. No settings row means the defaults, which show everything.
 *
 * `listing: null` comes in two kinds, and only one is an answer (US-416):
 * `unknown` means a read errored or timed out, so nothing is known about the
 * home; `hidden` means both reads answered and the home is missing, withdrawn
 * or hidden by the agent's toggles.
 */
type ListingLookup =
  | { state: 'visible'; listing: ListingRow }
  | { state: 'hidden'; listing: null }
  | { state: 'unknown'; listing: null };

async function fetchVisibleListing(
  base: string,
  apiKey: string,
  profileId: string,
  listingId: string,
  page: PublicPage | null
): Promise<ListingLookup> {
  if (page) {
    const shown = selectListingForPage(page.listings, listingId, page.settings);
    return shown ? { state: 'visible', listing: shown } : { state: 'hidden', listing: null };
  }
  const [listings, settings] = await Promise.all([
    fetchJson<ListingRow>(
      `${base}/rest/v1/listings?select=${LISTING_COLUMNS}&id=eq.${encodeURIComponent(listingId)}&user_id=eq.${encodeURIComponent(profileId)}&limit=1`,
      apiKey
    ),
    fetchJson<VisibilitySettings>(
      `${base}/rest/v1/user_settings?select=${SETTINGS_COLUMNS}&user_id=eq.${encodeURIComponent(profileId)}&limit=1`,
      apiKey
    ),
  ]);
  if (!listings || !settings) return { state: 'unknown', listing: null };
  const listing = selectListingForPage(listings, listingId, settings[0] ?? null);
  return listing ? { state: 'visible', listing } : { state: 'hidden', listing: null };
}

/**
 * What the profile body may show (US-539): the listings the page itself would
 * show, in its order (available first, then sold), and whether contact links
 * are allowed.
 *
 * Every row is held to selectListingForPage, the rule the page, the listing
 * route and the sitemap apply, so a home the agent hid is never named here.
 * If either read fails, nothing is shown: the body is a bonus, and a blip
 * must not publish what the agent chose to hide.
 */
async function fetchProfileBodyOptions(
  base: string,
  apiKey: string,
  profileId: string,
  page: PublicPage | null
): Promise<ProfileBodyOptions> {
  if (page) {
    return {
      // The same rows the table read below would fetch.
      listings: selectVisibleProfileListings(
        page.listings.slice(0, BODY_LISTING_FETCH_LIMIT),
        page.settings
      ),
      showContact: page.settings?.show_contact_buttons !== false,
    };
  }
  const [listings, settings] = await Promise.all([
    fetchJson<BodyListing>(
      `${base}/rest/v1/listings?select=${BODY_LISTING_COLUMNS}&user_id=eq.${encodeURIComponent(profileId)}&status=in.(active,pending,under_contract,sold)&order=sort_order.asc,created_at.desc,id.asc&limit=${BODY_LISTING_FETCH_LIMIT}`,
      apiKey
    ),
    fetchJson<VisibilitySettings>(
      `${base}/rest/v1/user_settings?select=${PROFILE_SETTINGS_COLUMNS}&user_id=eq.${encodeURIComponent(profileId)}&limit=1`,
      apiKey
    ),
  ]);
  if (!settings) return { listings: [], showContact: false };
  const toggles = settings[0] ?? null;
  const rows = (listings ?? []).filter((row) => typeof row?.id === 'string');
  return {
    // The same set, in the same order, FullProfilePage offers in its JSON-LD (US-586).
    listings: selectVisibleProfileListings(rows, toggles),
    showContact: toggles?.show_contact_buttons !== false,
  };
}

/**
 * Replace any robots meta with noindex, follow. The prerendered homepage
 * carries its own (index), which must not survive on a 404.
 */
export function markNoindex(html: string): string {
  const stripped = html.replace(/<meta\s+name="robots"[^>]*>/gi, '');
  return stripped.includes('</head>')
    ? stripped.replace('</head>', '    <meta name="robots" content="noindex, follow" />\n  </head>')
    : stripped;
}

const MANIFEST_LINK = /<link\b[^>]*\brel=["']?manifest["']?[^>]*>/gi;

/** index.html's iOS home-screen label, with its own indentation and line break. */
const APPLE_WEB_APP_TITLE =
  /[ \t]*<meta\b[^>]*\bname=["']?apple-mobile-web-app-title["']?[^>]*>[ \t]*\r?\n?/gi;

/**
 * Drop the "AgentBio" apple-mobile-web-app-title meta from an agent's page
 * (US-569).
 *
 * Safari prefers that meta over everything else as the label for Add to Home
 * Screen, so a buyer saving agentbio.net/jane got an icon called "AgentBio".
 * useProfileManifest lifts it once React runs; this does the same in the HTML
 * the parser sees first, so a slow or failed bundle still leaves the label to
 * the page title, which on the crawler path is the agent's name.
 */
export function dropAppleWebAppTitle(html: string): string {
  return html.replace(APPLE_WEB_APP_TITLE, '');
}

/** index.html's preload of the site's own font (US-161). */
const FONT_PRELOAD = /[ \t]*<link\b[^>]*\bas=["']?font["']?[^>]*>[ \t]*\r?\n?/gi;

/**
 * Drop the site's font preload from an agent's page (US-161). Most agents'
 * themes do not use Overpass, and a visitor on a phone should not wait for a
 * font the page never shows. One that does still loads it from the stylesheet.
 */
export function dropFontPreload(html: string): string {
  return html.replace(FONT_PRELOAD, '');
}

/**
 * Point the document's web app manifest at the agent's own (US-471).
 *
 * index.html links /manifest.json, the AgentBio dashboard app (start_url
 * /dashboard). In the browser useProfileManifest swaps it once React runs; the
 * crawler HTML is never touched by React, so it went on naming the dashboard
 * app under the agent's URL. Every manifest link is removed and exactly one,
 * naming /:username/manifest.json, goes back in its place (or before </head>
 * if the document had none). The AgentBio home-screen label goes with it
 * (dropAppleWebAppTitle, US-569) and the font preload (US-161): every caller is serving an agent's page.
 */
export function linkProfileManifest(html: string, username: string): string {
  const link = `<link rel="manifest" href="${profileManifestPath(username)}" />`;
  let placed = false;
  const out = dropFontPreload(dropAppleWebAppTitle(html)).replace(MANIFEST_LINK, () => {
    if (placed) return '';
    placed = true;
    return link;
  });
  if (placed) return out;
  return out.includes('</head>') ? out.replace('</head>', `    ${link}\n  </head>`) : out;
}

/**
 * The SPA document for a person, naming the agent's manifest (US-553).
 *
 * index.html links /manifest.json, the dashboard app. useProfileManifest
 * swaps it once React runs, but Chrome on Android can judge install
 * eligibility against the manifest the parser saw first, so a buyer could be
 * offered the dashboard app (start_url /dashboard) on an agent's page. The
 * body is otherwise byte-for-byte what the asset server sent, and nothing here
 * reads the database: the username comes from the URL, and the manifest route
 * answers for itself when the handle does not exist.
 *
 * Anything that is not a successful HTML document passes through untouched.
 * content-length and the asset ETag describe the original bytes, so both go;
 * the asset's own cache-control stays.
 */
async function serveHumanDocument(assetResponse: Response, username: string): Promise<Response> {
  const contentType = assetResponse.headers.get('content-type') ?? '';
  if (!assetResponse.ok || !contentType.includes('text/html')) return assetResponse;

  const html = await assetResponse.text();
  const headers = new Headers(assetResponse.headers);
  headers.delete('content-length');
  headers.delete('etag');
  return new Response(linkProfileManifest(html, username), {
    status: assetResponse.status,
    statusText: assetResponse.statusText,
    headers,
  });
}

/** A single route parameter, whichever shape Pages hands it over in. */
export function routeParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * Serve a public profile URL: /:username (optionally with the legacy
 * ?listing=<id>), or /:username/listing/:id (US-275). `listingId` is whichever
 * of the two the URL carried; `listingPath` says which shape it is, which
 * decides the canonical redirect's path.
 */
export async function serveProfileRoute(
  context: PagesContext,
  segment: string | undefined,
  listingId: string | null,
  listingPath: boolean
): Promise<Response> {
  const { request, env, next } = context;

  if (!segment) {
    return next();
  }
  if (isReservedSegment(segment)) {
    // A page, a file or a rule in _redirects: the asset server's answer stands.
    const asset = await next();
    // A reserved word that is not a page (/about, /legal, /api, ...) is a 404
    // for crawlers and people alike (US-435).
    if (isReservedNonRoute(segment)) return notFoundResponse(asset);
    // /Pricing, as a phone's keyboard capitalises it: its one address is lower
    // case, like an agent's below.
    const lower = segment.toLowerCase();
    if (asset.status === 404 && !listingPath && !segment.includes('.') && segment !== lower) {
      return movedTo(request, `/${lower}`);
    }
    return asset;
  }

  // Usernames are stored lower case, so /JaneDoe used to query
  // username=eq.JaneDoe, find nothing, and answer a crawler 404 (US-176) —
  // for a URL printed on business cards and typed on phones that capitalise
  // the first letter. One 301 to the canonical address, for crawlers and
  // people alike: FullProfilePage already redirects in the browser, and this
  // gives the URL a single address before any script runs (US-242).
  if (needsCanonicalRedirect(segment)) {
    const profilePath = `/${encodeURIComponent(normalizeUsername(segment))}`;
    return movedTo(
      request,
      listingPath && listingId
        ? `${profilePath}/listing/${encodeURIComponent(listingId)}`
        : profilePath
    );
  }

  // Whatever the build wrote at this path wins (US-692). This function matches
  // every one-segment URL, and /privacy, /press and /for-real-estate-agents are
  // pages rather than agents: without this a crawler's /privacy was looked up
  // as a username and answered 404, and a person's named a "privacy" manifest.
  const asset = await next();
  if (asset.status !== 404) return asset;
  const username = segment;

  if (!isCrawler(request.headers.get('user-agent'))) {
    return serveHumanDocument(await appDocument(context, asset), username);
  }

  const restUrl = env.VITE_SUPABASE_URL || env.SUPABASE_URL;
  const apiKey = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY;
  if (!restUrl || !apiKey) {
    console.error('[social-meta] no Supabase binding on this Pages project');
    return appDocument(context, asset);
  }

  const base = restUrl.replace(/\/$/, '');
  const answer = await fetchPublicPage(base, apiKey, username);
  const page = typeof answer === 'object' ? answer : null;
  // `null` when the lookup failed, [] when there is no such agent.
  let profiles: ProfileRow[] | null;
  if (answer === 'failed') profiles = null;
  else if (answer === 'absent') {
    profiles = await fetchJson<ProfileRow>(
      `${base}/rest/v1/profiles?select=${PROFILE_COLUMNS}&username=eq.${encodeURIComponent(username)}&is_published=is.true&limit=1`,
      apiKey
    );
  } else profiles = page ? [page.profile] : [];

  const profile = profiles?.[0];
  if (!profile) {
    // The lookup failing and the username not existing are different things,
    // and only one of them is a 404 (US-176).
    //
    // `profiles === null` means the request to PostgREST errored, timed out or
    // was aborted. Answering 404 there would turn a database blip into a
    // deindexing event for every agent on the platform at once, so it falls
    // through to the SPA exactly as before.
    //
    // An empty array means PostgREST answered and there is no published profile
    // with that username. Before this, that returned 200 with the prerendered
    // homepage, so every typo of an agent's handle was a duplicate homepage
    // that Google had to crawl and discard. /:username is the one shape the
    // static files cannot resolve, because telling a real handle from a typo
    // takes the database lookup this function has just done.
    if (profiles === null) {
      return appDocument(context, asset);
    }
    return notFoundResponse(asset);
  }

  // The canonical origin, not the host that served this request (US-595): on
  // the *.pages.dev alias, the request origin made every agent's page claim to
  // be the original there too.
  const origin = siteOrigin(env);
  let tags = buildProfileTags(profile, origin);
  // Undefined means injectSocialTags' heading-and-summary body.
  let body: string | undefined;
  let listingGone = false;
  // The page an answer engine reads about the agent (US-539): /:username, and
  // the legacy /:username?listing=<id> whenever that listing is not described.
  let wantsProfileBody = !listingId;

  if (listingId) {
    const lookup = await fetchVisibleListing(base, apiKey, profile.id, listingId, page);
    // A listing that does not resolve, or that the agent has hidden, keeps the
    // agent's card rather than producing a broken one.
    if (lookup.state === 'visible') {
      tags = buildListingTags(profile, lookup.listing, origin);
      body = buildListingBody(profile, lookup.listing, tags, origin);
    }
    // On its own address, a home that is definitively not public is a 404
    // (US-416). It used to answer 200 with the agent's card while the SPA
    // marked the same URL noindex with a canonical to the profile: a soft 404,
    // which search engines keep re-crawling and may report as an error, for
    // every withdrawn or sold-and-hidden home whose URL was ever shared or
    // listed in the sitemap. The body is still the agent's card, so a preview
    // bot that renders a 404's tags points at the agent rather than at a
    // generic error page.
    //
    // Only when PostgREST answered both reads: a blip ('unknown') must not
    // turn every listing URL into a deindexing event. The legacy
    // /:username?listing= link stays 200, because that URL is the profile.
    listingGone = listingPath && lookup.state === 'hidden';
    // The legacy link IS the profile (it stays 200), so when its listing is
    // not shown it gets the profile's body, not just the heading and summary
    // (US-552). The body is held to the same visibility rule, so the hidden
    // home is never named there either. /:username/listing/:id is the
    // listing's own address and keeps the agent card.
    wantsProfileBody = !listingPath && lookup.state !== 'visible';
  }

  // The agent's page itself: what answer engines read about them (US-539).
  // Read alongside the document rather than before it.
  const [assetResponse, bodyOptions] = await Promise.all([
    appDocument(context, asset),
    wantsProfileBody
      ? fetchProfileBodyOptions(base, apiKey, profile.id, page)
      : Promise.resolve(null),
  ]);
  if (bodyOptions) {
    // The JSON-LD names the same visible homes the body lists (US-551).
    tags = buildProfileTags(profile, origin, bodyOptions.listings);
    body = buildProfileBody(profile, tags, origin, bodyOptions);
  }
  const contentType = assetResponse.headers.get('content-type') ?? '';
  if (!assetResponse.ok || !contentType.includes('text/html')) {
    return assetResponse;
  }

  const html = await assetResponse.text();
  const headers = new Headers(assetResponse.headers);
  headers.delete('content-length');
  // Crawlers re-fetch; a short shared cache keeps a viral link from becoming a
  // read amplifier on the database.
  headers.set('cache-control', 'public, max-age=0, s-maxage=300');

  if (listingGone) {
    headers.set('x-agentbio-prerender', 'listing-not-found');
    headers.set('x-robots-tag', 'noindex');
    return new Response(
      markNoindex(linkProfileManifest(injectSocialTags(html, tags, body), username)),
      {
        status: 404,
        statusText: 'Not Found',
        headers,
      }
    );
  }

  headers.set('x-agentbio-prerender', wantsProfileBody ? 'profile' : 'listing');

  return new Response(linkProfileManifest(injectSocialTags(html, tags, body), username), {
    status: assetResponse.status,
    statusText: assetResponse.statusText,
    headers,
  });
}
