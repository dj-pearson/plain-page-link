#!/usr/bin/env node
/**
 * The picture a marketing page shows when its link is posted (US-175):
 * 1200x630, the page's own title on the Street Sign plate.
 *
 *   npm run build && npm run social-images            draw the ones that changed
 *   npm run build && npm run social-images -- --all   draw every one again
 *
 * Reads each title from the built page, so it cannot say something the page
 * does not, and records it in src/config/social-images.json. `verify:seo` fails
 * when a page's title and the recorded one differ. The pictures are committed:
 * the build does not have to draw 50 of them, and a test can measure each file.
 *
 * PNG, not WebP: LinkedIn's help page lists JPG, PNG and GIF for link previews
 * and not WebP. JPEG blurs lettering on a flat color. With this few colors a
 * PNG with a palette is about 15 KB anyway (Cover.png was 577 KB).
 */
/* global document, Image, btoa */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';
import { titleForSocialImage } from './lib/social-image-title.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RECORD = join(ROOT, 'src/config/social-images.json');
const WIDTH = 1200;
const HEIGHT = 630;

const record = JSON.parse(readFileSync(RECORD, 'utf8'));
const all = process.argv.includes('--all');
const font = readFileSync(join(ROOT, 'src/assets/fonts/overpass-latin.woff2')).toString('base64');

const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const html = (title) => `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Overpass; src: url(data:font/woff2;base64,${font}) format('woff2'); font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
body { width: ${WIDTH}px; height: ${HEIGHT}px; padding: 28px; background: #0b5a3c; color: #fff; font-family: Overpass; }
main { height: 100%; border: 6px solid #fff; border-radius: 28px; padding: 52px 60px 40px; display: flex; flex-direction: column; justify-content: space-between; }
h1 { font-weight: 900; line-height: 1.06; letter-spacing: -0.02em; text-wrap: balance; }
footer { display: flex; justify-content: space-between; align-items: baseline; font-weight: 700; font-size: 34px; }
footer span:last-child { font-weight: 400; font-size: 28px; }
</style><main><h1>${escape(title)}</h1><footer><span>AgentBio</span><span>agentbio.net</span></footer></main>`;

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};

/** A PNG with a palette, from RGBA pixels that use at most 256 colors. */
function palettePng(rgba) {
  const index = new Map();
  const rows = Buffer.alloc((WIDTH + 1) * HEIGHT);
  for (let y = 0, p = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++, p += 4) {
      const color = (rgba[p] << 16) | (rgba[p + 1] << 8) | rgba[p + 2];
      if (!index.has(color)) index.set(color, index.size);
      rows[y * (WIDTH + 1) + 1 + x] = index.get(color);
    }
  if (index.size > 256) throw new Error(`${index.size} colors, more than a palette holds`);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(WIDTH, 0);
  head.writeUInt32BE(HEIGHT, 4);
  head.set([8, 3, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', head),
    chunk(
      'PLTE',
      Buffer.from([...index.keys()].flatMap((c) => [c >> 16, (c >> 8) & 255, c & 255]))
    ),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
let drawn = 0;
for (const entry of record) {
  const built = join(ROOT, 'dist', entry.path, 'index.html');
  if (!existsSync(built)) throw new Error(`${built} is missing: run npm run build first`);
  const title = titleForSocialImage(readFileSync(built, 'utf8'));
  const file = join(ROOT, 'public', entry.image);
  if (!all && title === entry.title && existsSync(file)) continue;
  entry.title = title;

  await page.setContent(html(title));
  await page.evaluate(async () => {
    await document.fonts.ready;
    // The largest size at which the title fits in its space.
    const h1 = document.querySelector('h1');
    for (let size = 112; size >= 48; size -= 2) {
      h1.style.fontSize = `${size}px`;
      if (h1.offsetHeight <= 390 && h1.scrollWidth <= h1.clientWidth) return;
    }
    throw new Error('the title does not fit');
  });
  const shot = (await page.screenshot()).toString('base64');
  const pixels = await page.evaluate(async (src) => {
    const image = new Image();
    image.src = `data:image/png;base64,${src}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const bytes = ctx.getImageData(0, 0, image.width, image.height).data;
    let out = '';
    for (let i = 0; i < bytes.length; i += 32768)
      out += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(out);
  }, shot);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, palettePng(Buffer.from(pixels, 'base64')));
  drawn++;
}
await browser.close();

// A page that went takes its picture with it.
const wanted = new Set(record.map((e) => e.image));
for (const name of readdirSync(join(ROOT, 'public/icons/share')))
  if (!wanted.has(`/icons/share/${name}`)) rmSync(join(ROOT, 'public/icons/share', name));

writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`);
console.log(`Social images: ${drawn} drawn, ${record.length - drawn} unchanged.`);
