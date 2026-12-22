/**
 * Where a client leaves an agent a review: the page at /:username/review.
 *
 * close_deal() writes the same address into the review task it adds
 * (add_deal_review_task, 20261222000707); reviewLink.test.ts holds the two
 * together.
 */
export function reviewUrl(username: string, origin: string = window.location.origin): string {
  return `${origin}/${username}/review`;
}
