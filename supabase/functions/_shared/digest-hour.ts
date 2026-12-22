/**
 * When the morning email goes out on an agent's own clock. Shared by the job
 * that sends it (scheduled-maintenance) and the Settings page that shows it
 * (US-528): the default was also an environment variable, DIGEST_LOCAL_HOUR,
 * which Settings could not read, so an operator who changed it left every
 * agent who had not chosen an hour being told the wrong one. To change the
 * default, change it here.
 */

/** The local hour an agent who has not chosen one gets it (US-433). */
export const DEFAULT_DIGEST_LOCAL_HOUR = 7;

/** The local hours an agent may choose, in notification_preferences.digest_hour (US-518). */
export const DIGEST_HOUR_CHOICES = [5, 6, 7, 8, 9, 10] as const;
