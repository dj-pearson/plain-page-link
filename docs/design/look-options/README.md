# Three looks for AgentBio: pick one

US-161. Nothing here is live. Each picture shows real AgentBio pages, restyled. [today.webp](today.webp) shows the same pages as they are now.

**My recommendation is A, Street Sign.** Reasons are at the end.

| | A. Street Sign | B. Listing Brochure | C. Yellow Door |
| --- | --- | --- | --- |
| Picture | [a-street-sign.webp](a-street-sign.webp) | [b-listing-brochure.webp](b-listing-brochure.webp) | [c-yellow-door.webp](c-yellow-door.webp) |
| In one sentence | Every listing starts with an address, so AgentBio looks like the sign on the corner. | The printed brochure on the kitchen island: big photographs, thin rules, one wine red. | A house with pale blue siding and a yellow front door. Yellow shows you where to go in. |
| Feels | Direct, dependable, local | Polished, quiet, higher priced | Friendly, bright, approachable |
| Suits | Working agents of every kind | Luxury and established agents with good photographs | Agents for first-time buyers, newer agents, social media |
| Weak spot | Green is also the "Active" and "done" color, so those need an icon or word as well | Looks plain when photos are poor, and wine sits close to error red | Yellow sits close to the warning color, and cannot be used for text or thin lines on white |

![A. Street Sign](a-street-sign.webp)

![B. Listing Brochure](b-listing-brochure.webp)

![C. Yellow Door](c-yellow-door.webp)

## The details

### A. Street Sign

- **Colors:** sign green `#0B5A3C`, white, ink `#141E19`, slate `#36433D`, page `#F3F6F4`.
- **Font:** Overpass for everything, extra bold for headings. It descends from the lettering on US highway signs. SIL Open Font License 1.1. About 39 KB.
- **Signature:** the white line inside the edge of a sign. It frames the landing page headline and each listing's address.
- **Contrast:** white on green 8.3 to 1; body text on page 15.7; secondary text 6.9.

### B. Listing Brochure

- **Colors:** wine `#7A1E2E`, ink `#191817`, stone `#514E4A`, rule `#DCDBD8`, white page.
- **Fonts:** Libre Caslon Text for headings, a revival of an old book and print typeface; Schibsted Grotesk for everything you read or tap. Both SIL Open Font License 1.1. About 97 KB together.
- **Signature:** square corners, thin rules in place of boxes, and a full-height photograph.
- **Contrast:** white on wine 10.2 to 1; body text 17.7; secondary text 8.3.

### C. Yellow Door

- **Colors:** door yellow `#FFC83D`, ink `#132329`, shutter blue `#1F5566`, siding `#D9E5E9`, page `#EAF0F2`.
- **Fonts:** Bricolage Grotesque for headings, Figtree for everything else. Both SIL Open Font License 1.1. About 152 KB together, which could be cut by shipping only the heading weight.
- **Signature:** the yellow door that holds the phone.
- **Contrast:** ink on yellow 10.4 to 1; links on page 7.2; secondary text 7.0.

WCAG AA asks for 4.5 to 1. An automated contrast check (axe) of the three pages found no failures in A, B or C. The same check on today's pages found six, including the white words on the Email and Text buttons of an agent's public page. It cannot judge text over photographs.

## What it costs to apply

About the same for each, because most of the work is replacing what is there now:

1. **The base, about 6 files:** `tailwind.config.ts`, `src/index.css`, the font files and their loading, `src/lib/themes.ts` (the default theme) and `public/manifest.json`. Pointing the blue, purple and teal names at the new palette in one place recolors most of the 113 component files that use them.
2. **By hand, 52 component files** with a gradient or a fixed pastel color, plus the landing page's opening section and the dashboard's quick actions, number cards and funnel.
3. **Emails and other files outside the app, about 5,** that use today's blue.
4. **Tests and docs:** the contrast tests, the written palette and type scale, and an automatic check so the old look does not creep back.

B needs the most extra work, because boxes become rules on every dashboard page. C needs dark text on every main button, where today's is white. A needs the least.

**Agents' own pages:** an agent who picked a theme keeps it. The new look would only become the default. Whether agents already on today's default "Modern" theme should change too is a separate question for you.

## Why A

- The idea comes from the job: everyone who sells homes works from an address and a sign.
- Strong contrast and heavy letters suit a phone held outdoors.
- One small font file keeps agents' pages light.
- It does not depend on good photographs, as B does, or on yellow, as C does, which gets in the way of warnings in a dashboard full of due dates.

Choose C if standing out on social media matters most. Choose B if you plan to sell mainly to luxury agents.

## How the pictures were made

The app was run on a private copy with sample data: "Casey Sample", "Example Realty" and made-up addresses. Every number is a placeholder. The house photographs are from Unsplash (free license) and are only for these pictures.

Besides colors and fonts, A, B and C change a few things you would be agreeing to: the moving 3D scene at the top of the landing page becomes a picture of an agent's page, a repeated heading and small label there are gone, and the dashboard's quick actions and number cards lose their colored icon tiles. The rest of the wording is as it is now.

Dark mode, emails and other pages have not been drawn. `today.webp` shows the opening section as it is live, including its invented agent and numbers.
