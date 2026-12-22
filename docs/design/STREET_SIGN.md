# Street Sign: AgentBio's palette and type scale

US-161. The owner chose this look on 2026-12-22 from [three options](look-options/README.md). Every listing starts with an address, so AgentBio looks like the sign on the corner: one green, white, heavy plain lettering, and a thin white line inside the edge.

The values live in `src/index.css`. `tailwind.config.ts` points the class names at them. `src/palette.test.ts` measures their contrast, and `npm run check:look` stops the old look coming back.

## Color

Use the class name, never the hex.

| Role | Classes | Main values |
| --- | --- | --- |
| Sign green: buttons, links, the selected item, "active", "done" | `brand-*`, `primary` | `#0B5A3C` (600), hover `#094A31` (700), tint `#EDF5F0` (50) |
| Text and lines | `gray-*`, `foreground`, `muted-foreground`, `border` | ink `#141E19`, second text `#495850`, line `#D3DCD7` |
| Page behind cards | `gray-50`, `muted` | `#F3F6F4` |
| Due soon, needs a look | `amber-*` | `#8A6206` text, `#FDEDB8` tint |
| Overdue, failed, delete | `red-*`, `destructive` | `#AE2323` text, `#FDF1F1` tint |

- **Green means both "brand" and "done".** A green status always has a word or an icon as well. A new lead is solid green; a won one is pale green with a tick.
- **One flat color, no gradients.** The only gradient left is black over the foot of a photograph, so white text reads.
- **Emphasis is weight and size,** not a second color.
- **A card has a border or a tint, not a shadow too.** Shadows are for what floats: menus, dialogs, a card under the pointer.
- **Charts** use `CHART_COLORS` (`src/lib/chartColors.ts`), in order, with a legend.

`blue-*`, `purple-*`, `indigo-*`, `sky-*` and `pink-*` still exist as class names, for one reason: see "Agents' own pages".

## Type

Overpass for everything (SIL Open Font License 1.1, `public/licenses/overpass-OFL.txt`). It descends from the lettering on US road signs. One variable file covers every weight: 39 KB for English, and a second file that downloads only for names with letters outside it.

| Use | Size | Weight |
| --- | --- | --- |
| Opening headline | 44 px phone, 60 tablet, 76 desktop | 900 |
| Marketing section heading | 36, then 48 | 900 |
| Dashboard page title | 28 to 40, by window width | 800 (`font-bold`) |
| Card and section title | 18 to 24 | 700 (`font-semibold`) |
| Big number | 34, tabular figures | 800 |
| Body | 16 to 18, line height 1.6 | 400 |
| Small text | 14; 12 for a label only | 400 or 500 |

`font-semibold` is 700 and `font-bold` is 800 here, one step heavier than usual, because Overpass runs light. Letter spacing is -0.02em on large headings and normal elsewhere; no small spaced-out capitals above headings. Keep lines of text to about 65 characters.

Until the font arrives, "Overpass Fallback" shows the reader's own Arial, stretched to the same widths and line height, so the page does not move.

## Shape

Corners are 6 px on buttons and fields and 12 px on large blocks. The white line inside the edge is the signature. It is used on the opening section, the sign-in panel, share images, and each listing's address on an agent's page. Do not put it anywhere else, or it stops meaning anything.

## Share images

Each marketing page has a 1200 x 630 picture for when its link is posted: its own title on the sign (`npm run social-images`, US-175). PNG, because LinkedIn's help page lists JPG, PNG and GIF for link previews and not WebP, and because lettering on one flat color is 25 KB or less as a PNG and blurs as a JPEG. An agent's page keeps showing the agent's own picture.

## Agents' own pages

An agent who was here before this look keeps the page they had, exactly. Only a new agent starts with the `street-sign` theme.

- `profileLook()` (`src/lib/profileLook.ts`) decides. Only the `street-sign` theme gets the new look. No theme, `default`, `modern`, every other preset, every custom theme and anything unreadable is "classic".
- `useProfileLook` puts `data-look="classic"` on the page, and `src/styles/classic-look.css` sets every color, corner, shadow, weight and font back to its old value. That file is frozen. Do not update it with the design.
- So components an agent's page uses must keep the ordinary color names (`blue-600`, not `brand-600`): on a classic page they are blue again. `check:look` and `src/classic-look.test.ts` both hold this.

## Dark

The dark colors are set and measured, but nothing in AgentBio turns dark mode on: there is no switch, and it does not follow the device. Many screens still have fixed white panels. Treat dark as prepared, not finished.

## What the check does and does not catch

`npm run check:look` (`scripts/check-look.mjs`) runs in CI and reads the source. It fails on:

- a blue, purple, pink or teal class outside an agent's page, and a `brand-*` class inside one;
- a gradient class, other than black over a photo, and gradient-filled text;
- a written-out blue, purple or pink color, or a CSS gradient, in the app, the emails or the static files (not in files agents' pages use, which carry the themes);
- a colored bar thicker than 1 px down one side of a box;
- Inter or another default font named outside the theme list.

Exceptions are listed in the script, each with a reason, and one that is no longer needed also fails.

It does **not** see: layout habits, such as rows of identical cards or cards inside cards; contrast on the finished page (the accessibility tests measure that); a class name put together while the page runs; colors stored in the database or inside pictures; or anything about the words. A pass means the listed things are absent. It does not mean a page looks good.

It is our own script and not `npx impeccable detect`, for two reasons. Without a browser that tool falls back to pattern matching and says its own result is an undercount. And it cannot know that blue is right on one agent's page and wrong on the dashboard. It is still useful by hand when reviewing a page.

The Google and Instagram logos keep their own colors. So do the two emails that go to a client in the agent's name (`client-email.ts` and the auto-reply in `email.ts`): those are the agent's, and stay neutral.

On 2026-12-22, `npx impeccable@4.13.20 detect src` reported nothing: no gradient text, AI palette, side tab, overused font, gray on color or border accent. By its own words that is an undercount.
