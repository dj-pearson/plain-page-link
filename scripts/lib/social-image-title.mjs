const decode = (s) =>
  s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * What a page's share image says: its own <title>, up to the first bar and
 * without the brand, which the image shows. SEOHead cuts a title at 60
 * characters; one that was cut is used up to its colon, or gives way to the
 * page's heading, so no picture ends in the middle of a word.
 */
export function titleForSocialImage(html) {
  const raw = decode(/<title[^>]*>([^<]*)<\/title>/.exec(html)?.[1] ?? '');
  let title = raw
    .split(' | ')[0]
    .replace(/\s*[–—-]\s*AgentBio\b.*$/, '')
    .replace(/ [–—-] /, ': ')
    .trim();
  if (/\.\.\.$/.test(title)) {
    title = title.includes(': ')
      ? title.slice(0, title.lastIndexOf(': '))
      : decode(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? '');
  }
  if (!title) throw new Error('the page has no title');
  return title;
}
