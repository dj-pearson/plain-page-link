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

/**
 * How long a sign-in may wait on the tablet for a connection (US-719). The
 * kiosk removes the visitor's details after this, and submit-lead believes no
 * longer wait than this, so an ended open house closes for good this long after
 * its sign-in window does.
 */
export const HELD_SIGN_IN_MAX_HOURS = 72
export const HELD_SIGN_IN_MAX_MS = HELD_SIGN_IN_MAX_HOURS * 60 * 60 * 1000

/**
 * How long the kiosk says it held a sign-in before it could be sent, or 0.
 *
 * It is a length of time and not a time of day so that a tablet with a wrong
 * clock is still believed correctly. A longer wait than the kiosk allows is
 * not one the kiosk made, and counts for nothing.
 */
export function readHeldMs(raw: unknown): number {
  return typeof raw === 'number' && raw > 0 && raw <= HELD_SIGN_IN_MAX_MS ? raw : 0
}

/**
 * Why this open house cannot take a sign-in filed under this agent, or null.
 *
 * What counts is when the visitor signed in, not when the tablet got its
 * signal back, so a sign-in taken in time and held on the device is accepted
 * after the window. An old link gets no further: the kiosk page takes no new
 * names once the window has closed, whatever happens to be waiting.
 */
export function openHouseSignInRefusal(
  openHouse: OpenHouseForSignIn | null,
  agentId: string,
  now: number = Date.now(),
  heldMs = 0
): string | null {
  if (!openHouse || openHouse.user_id !== agentId || openHouse.status === 'cancelled') {
    return 'That open house is not taking sign-ins'
  }
  return now - heldMs >= openHouseSignInClosesAt(openHouse.ends_at) ? OPEN_HOUSE_ENDED_MESSAGE : null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The lead id a kiosk sign-in is stored under (US-719), or null when the kiosk
 * sent no id of its own.
 *
 * A sign-in whose answer never arrived is sent again. Deriving the primary key
 * from the kiosk's id for it makes the second one collide with the first
 * instead of becoming a second lead, even when both are being handled at once
 * or the visitor's details cannot be matched. Hashed with the agent and the
 * open house so that a browser never picks the id of a row.
 */
export async function signInLeadId(
  agentId: string,
  openHouseId: string,
  submissionId: unknown
): Promise<string | null> {
  if (typeof submissionId !== 'string' || !UUID.test(submissionId)) return null
  const input = `open-house-sign-in:v1:${agentId}:${openHouseId}:${submissionId}`.toLowerCase()
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  const bytes = new Uint8Array(digest).slice(0, 16)
  // Marked as a version 8 (custom) UUID.
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
