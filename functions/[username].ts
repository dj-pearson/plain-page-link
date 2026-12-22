/**
 * Cloudflare Pages Function for /:username (US-114).
 *
 * This is what serves an agent's page: no rule in public/_redirects can,
 * without either redirecting it to / or swallowing /robots.txt (US-692). It
 * matches every one-segment URL, so it asks the asset server first and steps
 * aside for anything the build wrote (/pricing, /privacy, /robots.txt).
 *
 * A crawler that fetched agentbio.net/jane used to receive index.html's
 * marketing tags and Cover.png. Agents share this link from business cards and
 * Instagram bios; the unfurl was a pitch for the platform, with no trace of
 * the agent.
 *
 * Only crawlers are served the rewritten document. A human gets the SPA's
 * index.html with one change: its manifest link names the agent's
 * manifest (US-553), so install prompts see the right app before any script
 * runs. Nothing about the app's behaviour, caching or hydration changes, and
 * no database read is made for a person.
 *
 * Everything that can fail — a missing binding, an unreachable database, a
 * four-second timeout — falls back to the plain app. An unknown username is a
 * 404. A social card is worth having; it is not worth risking the page itself for.
 */

import { routeParam, serveProfileRoute, type PagesContext } from './_lib/profile-route';

export const onRequestGet = (context: PagesContext): Promise<Response> =>
  serveProfileRoute(
    context,
    routeParam(context.params.username),
    new URL(context.request.url).searchParams.get('listing'),
    false
  );

/** A HEAD is not routed to onRequestGet; link checkers and some crawlers send one (US-692). */
export const onRequestHead = onRequestGet;
