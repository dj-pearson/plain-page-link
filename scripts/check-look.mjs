#!/usr/bin/env node
/**
 * Stops the generic look (blue-to-purple gradients, coloured side bars, the
 * default font) coming back, and keeps agents' own pages as they were (US-161).
 *
 * It reads source text. What it catches, what it does not, and why this is our
 * own script and not `npx impeccable detect`, is in docs/design/STREET_SIGN.md.
 *
 * Usage: node scripts/check-look.mjs
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Pages drawn in an agent's own look, and what App.tsx puts over every page. */
export const AGENT_PAGE_ENTRIES = [
  'src/pages/public/FullProfilePage.tsx',
  'src/pages/public/ListingPage.tsx',
  'src/pages/public/SubmitReview.tsx',
  'src/pages/public/OpenHouseSignIn.tsx',
  'src/pages/PublicPage.tsx',
  'src/components/profile/ProfileRoute.tsx',
  'src/components/RouteErrorBoundary.tsx',
  'src/components/PublicBoundary.tsx',
  'src/components/LazyLoadErrorBoundary.tsx',
  'src/components/LoadingSpinner.tsx',
  'src/components/mobile/OfflineIndicator.tsx',
  'src/components/ui/skip-nav.tsx',
  'src/components/ui/live-region.tsx',
  'src/components/ui/route-announcer.tsx',
  'src/components/ui/accessibility-widget.tsx',
  'src/components/ui/cookie-consent.tsx',
];

const OLD_FAMILY =
  /\b(?:bg|text|border(?:-[trblxy])?|ring|ring-offset|from|via|to|fill|stroke|divide|outline|shadow|accent|placeholder|decoration|caret)-(?:blue|sky|cyan|teal|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/;
const BRAND = /-brand-\d{2,3}\b/;
const GRADIENT_CLASS = /\bbg-(?:gradient-to|linear|radial|conic)-?\w*/;
const DARKENS_A_PHOTO =
  /\bbg-gradient-to-t from-black\/\d+(?: via-(?:black\/\d+|transparent))? to-transparent\b/;
const CLIPPED = /\bbg-clip-text\b|background-clip:\s*text/;
const SIDE_BAR =
  /\bborder-[lrse]-(?:[2-9]|\[[2-9])|border-(?:left|right)(?:-width)?:\s*(?:[2-9]|\d{2,})px|border(?:Left|Right):\s*['"`](?:[2-9]|\d{2,})px/;
const CSS_GRADIENT = /\b(?:linear|radial|conic)-gradient\(|createLinearGradient/;
const DEFAULT_FONT = /(?<!local\()['"](?:Inter|Roboto|Poppins|Montserrat|Geist|Space Grotesk)['"]/;
const HEX = /#([0-9a-f]{6})\b/gi;

/** Blue through pink, and not a grey. */
export function isOldHue(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d < 0.02) return false;
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return h >= 185 && h <= 345 && s >= 0.35;
}

/** Whole files a rule does not apply to, and why. An unused line fails. */
export const EXCEPTIONS = {
  'src/pages/auth/Login.tsx': [['hex'], "Google's logo"],
  'src/pages/auth/Register.tsx': [['hex'], "Google's logo"],
  'src/components/tools/listing-description-generator/SocialShare.tsx': [
    ['hex'],
    "Instagram's logo",
  ],
  'src/lib/pageBuilder.ts': [['hex', 'font'], 'what a page block starts with, on an agent page'],
  'src/pages/dashboard/Theme.tsx': [['font'], 'fonts an agent can choose'],
  'src/components/dashboard/ColorPicker.tsx': [['hex'], 'colors an agent can choose'],
  'src/components/pageBuilder/BlockStyleSettings.tsx': [
    ['hex', 'gradient'],
    'backgrounds an agent can choose',
  ],
  'src/components/pageBuilder/ThemeCustomizer.tsx': [['hex'], 'an example of what to type'],
  'src/components/onboarding/OnboardingWizard.tsx': [['hex'], 'the colors of the themes it offers'],
};

const uncomment = (s) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\w])\/\/.*$/gm, '$1');

/**
 * The findings in one file. `where` is 'agent' for what an agent's page uses,
 * 'app' for the rest of src, and 'static' for emails and files outside it.
 */
export function lookFindings(source, where) {
  const out = [];
  uncomment(source)
    .split('\n')
    .forEach((line, i) => {
      const add = (rule, what) => out.push({ line: i + 1, rule, what });
      if (where === 'app' && OLD_FAMILY.test(line))
        add('family', `${line.match(OLD_FAMILY)[0]}: use brand-*, primary or a neutral`);
      if (where === 'agent' && BRAND.test(line))
        add('brand', 'brand-* turns an older agent page green: use blue-*, which each look sets');
      if (CLIPPED.test(line)) add('clip', 'text filled with a background: use weight and size');
      if (SIDE_BAR.test(line))
        add('side-bar', 'a thick bar down one side: use a tint or a full border');
      if (GRADIENT_CLASS.test(line.replace(new RegExp(DARKENS_A_PHOTO, 'g'), '')))
        add('gradient', 'a gradient class: use one flat color');
      if (where === 'agent') return;
      if (CSS_GRADIENT.test(line)) add('gradient', 'a gradient: use one flat color');
      if (DEFAULT_FONT.test(line)) add('font', 'a default font: Overpass comes from --font-body');
      for (const [, hex] of line.matchAll(HEX))
        if (isOldHue(hex)) add('hex', `#${hex}: use a brand color`);
    });
  return out;
}

const walk = (dir, keep) =>
  readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(ROOT, path)).isDirectory()) return walk(path, keep);
    return keep.test(name) && !/\.(test|spec)\./.test(name) ? [path] : [];
  });

/** Every source file an entry reaches through its imports. */
export function reachable(entries) {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) return;
    const source = readFileSync(join(ROOT, file), 'utf8');
    for (const [, spec] of source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const base = spec.startsWith('@/')
        ? `src/${spec.slice(2)}`
        : spec.startsWith('.')
          ? relative(ROOT, resolve(ROOT, dirname(file), spec))
          : null;
      if (!base) continue;
      const hit = ['', '.tsx', '.ts', '/index.tsx', '/index.ts']
        .map((ext) => base + ext)
        .find((p) => existsSync(join(ROOT, p)) && statSync(join(ROOT, p)).isFile());
      if (hit) visit(hit);
    }
  };
  for (const entry of entries) {
    if (!existsSync(join(ROOT, entry)))
      throw new Error(`${entry} is gone: update AGENT_PAGE_ENTRIES`);
    visit(entry);
  }
  return seen;
}

/** Sent to a client in the agent's name, so not in AgentBio's colors. */
const AGENTS_OWN_EMAIL = 'supabase/functions/_shared/client-email.ts';
const AGENTS_OWN_REPLY = ['supabase/functions/_shared/email.ts', 'createLeadAutoReply'];

export function checkLook() {
  const agentPage = reachable(AGENT_PAGE_ENTRIES);
  const used = new Set();
  const problems = [];
  const files = [
    ...walk('src', /\.(tsx?|css)$/).filter((f) => f !== 'src/styles/classic-look.css'),
    ...walk('supabase/functions', /\.ts$/).filter((f) => f !== AGENTS_OWN_EMAIL),
    ...walk('functions', /\.ts$/),
    'public/offline.html',
    'public/manifest.json',
    'index.html',
  ];
  for (const file of files) {
    let source = readFileSync(join(ROOT, file), 'utf8');
    if (file === AGENTS_OWN_REPLY[0]) source = withoutFunction(source, AGENTS_OWN_REPLY[1]);
    const where = !file.startsWith('src/') ? 'static' : agentPage.has(file) ? 'agent' : 'app';
    const allowed = EXCEPTIONS[file]?.[0] ?? [];
    for (const f of lookFindings(source, where)) {
      if (allowed.includes(f.rule)) used.add(`${file} ${f.rule}`);
      else problems.push(`${file}:${f.line}  ${f.what}`);
    }
  }
  for (const [file, [rules]] of Object.entries(EXCEPTIONS))
    for (const rule of rules)
      if (!used.has(`${file} ${rule}`))
        problems.push(
          `${file}  no longer needs its "${rule}" exception: remove it from scripts/check-look.mjs`
        );
  return { problems, files: files.length, agentPage: agentPage.size };
}

/** The source with one exported function blanked, keeping the line numbers. */
export function withoutFunction(source, name) {
  const start = source.indexOf(`export function ${name}`);
  if (start === -1)
    throw new Error(`${name} is not in ${AGENTS_OWN_REPLY[0]}: update scripts/check-look.mjs`);
  const end = source.indexOf('\n}\n', start) + 2;
  return (
    source.slice(0, start) + source.slice(start, end).replace(/[^\n]/g, ' ') + source.slice(end)
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { problems, files, agentPage } = checkLook();
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(
      `\n${problems.length} finding(s). The palette and the reasons are in docs/design/STREET_SIGN.md.`
    );
    process.exit(1);
  }
  console.log(
    `Look: ${files} files read (${agentPage} used by agents' pages), nothing from the old look.`
  );
}
