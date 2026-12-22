/**
 * Until when an open house takes sign-ins (US-661).
 *
 * A kiosk link never changes, so an old one could go on filing leads under an
 * open house from months ago. The window runs past the end time because a
 * tablet at the door is often still in use then, and matches
 * get_public_open_house and open_house_sign_in_ended in the database.
 * submit-lead and the kiosk page share it.
 */
export const OPEN_HOUSE_SIGN_IN_HOURS_AFTER_END = 12

export const OPEN_HOUSE_ENDED_MESSAGE = 'This open house has ended and is no longer taking sign-ins'

/** When sign-ins stop, in epoch milliseconds. */
export function openHouseSignInClosesAt(endsAt: string): number {
  return new Date(endsAt).getTime() + OPEN_HOUSE_SIGN_IN_HOURS_AFTER_END * 60 * 60 * 1000
}

export interface OpenHouseForSignIn {
  user_id: string
  status: string
  ends_at: string
}

/** Why this open house cannot take a sign-in filed under this agent, or null. */
export function openHouseSignInRefusal(
  openHouse: OpenHouseForSignIn | null,
  agentId: string,
  now: number = Date.now()
): string | null {
  if (!openHouse || openHouse.user_id !== agentId || openHouse.status === 'cancelled') {
    return 'That open house is not taking sign-ins'
  }
  return now >= openHouseSignInClosesAt(openHouse.ends_at) ? OPEN_HOUSE_ENDED_MESSAGE : null
}
