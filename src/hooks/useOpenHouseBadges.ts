/**
 * What each listing card on a public page says about its next open house
 * (US-720), keyed by listing id: "Sat, Nov 14 · 1:00–3:00 PM".
 *
 * Reads list_public_open_houses, so a private, cancelled or finished open house
 * is not in it. The time is the one at the property, with the zone's name for a
 * visitor whose clock reads differently (US-669).
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { publicOpenHousesQueryOptions } from '@/lib/publicProfileSideQueries';
import {
  formatOpenHouseWhen,
  needsZoneLabel,
  visitorOpenHouseTimeZone,
} from '@/lib/openHouseSchedule';

export type OpenHouseBadges = Readonly<Record<string, string>>;

const NONE: OpenHouseBadges = {};

export function useOpenHouseBadges(agentId: string | null | undefined): OpenHouseBadges {
  const { data } = useQuery(publicOpenHousesQueryOptions(agentId));
  return useMemo(() => {
    if (!data?.length) return NONE;
    const badges: Record<string, string> = {};
    const soonestFirst = [...data].sort(
      (a, b) => new Date(String(a.starts_at)).getTime() - new Date(String(b.starts_at)).getTime()
    );
    for (const row of soonestFirst) {
      const listingId = String(row.listing_id);
      const starts = new Date(String(row.starts_at));
      const ends = new Date(String(row.ends_at));
      // A page left open, or a cached answer, can outlive the open house.
      if (badges[listingId] || !(ends.getTime() > Date.now()) || isNaN(starts.getTime())) continue;
      const zone = visitorOpenHouseTimeZone(row.time_zone);
      badges[listingId] = formatOpenHouseWhen(
        starts.toISOString(),
        ends.toISOString(),
        zone,
        new Date(),
        { zoneLabel: needsZoneLabel(zone, starts) }
      );
    }
    return badges;
  }, [data]);
}
