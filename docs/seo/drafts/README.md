# Blog guides: drafts for review (US-154)

Nothing here is published, and no redirect has been added. These are drafts for the owner to edit.

## What these were written from

The old posts' text is not in this repository, so **these are new guides, not merges**. They were written from the old posts' addresses (which show the question each was about), the plan in `docs/seo/BLOG_CONSOLIDATION.md`, and what AgentBio's code does today. `blog-content/` holds other articles that quote many statistics without a source, so nothing was taken from it.

Before publishing, read the old posts and move across anything good that is missing here.

## The four guides

| File | Replaces | Question it answers |
| --- | --- | --- |
| [what-to-put-on-your-real-estate-link-in-bio.md](what-to-put-on-your-real-estate-link-in-bio.md) | 7 posts | What goes on the page, and in what order? |
| [linking-listings-tours-and-open-houses.md](linking-listings-tours-and-open-houses.md) | 5 posts | Which link do I share for a home, a tour or an open house? |
| [link-in-bio-for-rental-and-leasing-agents.md](link-in-bio-for-rental-and-leasing-agents.md) | 3 posts | How is this different for rentals? |
| [your-real-estate-agent-profile-page.md](your-real-estate-agent-profile-page.md) | 3 posts | What makes a stranger decide to call me? |

The other 8 old posts go to the one post that already works,
`how-real-estate-agents-use-link-in-bio-to-generate-more-leads-in-2024`. It keeps its address. It still needs its "2024" wording refreshed and its content expanded, which needs its current text, so it is not drafted here.

The proposed redirects are in [redirects-proposal.md](redirects-proposal.md).

## Outside facts used, and their sources

| Fact | Source |
| --- | --- |
| Instagram's own links launched with a limit of five, one shown first | Engadget, 18 April 2023. Instagram may have changed since: Meta now sells a plan with more |
| A link sticker still works in a saved highlight | SociableKIT |
| A standard QR code needs a blank border four modules wide | Keyence |
| Firm name in advertising (12-5), keeping a website current (12-8), firm and state on websites (12-9) | NAR 2026 Code of Ethics |
| Discriminatory housing notices, and who is protected | 24 CFR 100.75, Cornell LII |
| Incentives, relatives' reviews and hiding negative reviews | FTC staff questions and answers |

There are no performance statistics, quotes or customers in any guide. The legal passages are general; have someone qualified read the rental and reviews sections.

## Check before publishing

- Plan numbers (3 listings, 5 links and 3 reviews on Free) come from `src/config/pricing-plans.ts`.
- The profile guide says every review needs approval and tells agents to choose by an even rule. That is guidance to agents, not something AgentBio enforces.
- Sale prices: a setting to hide a sold price per deal is being built separately. If it is live by then, mention it in the listings and profile guides.
