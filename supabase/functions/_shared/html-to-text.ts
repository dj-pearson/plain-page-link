/**
 * The plain-text part of an email, made from its HTML (US-690).
 *
 * For our own templates only: well-formed markup we wrote, with visitor text
 * already escaped into it. Not a sanitizer. Its output is text and must never
 * be put back into HTML.
 */
const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&amp;': '&',
};

export function htmlToText(html: string): string {
  return (
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(head|style|script)\b[\s\S]*?<\/\1>/gi, '')
      // The template's own indentation is not content; a visitor's line breaks
      // sit in white-space: pre-line blocks and are kept.
      .replace(/<p\b[^>]*white-space:\s*pre-line[^>]*>([\s\S]*?)<\/p>/gi, (_, inner: string) => `<p>${inner.trim().replace(/\r?\n/g, '<br>')}</p>`)
      .replace(/\s+/g, ' ')
      .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, label: string) => `${label.trim()}: ${href}`)
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?(p|div|h[1-6]|ul|ol|table|tr)\b[^>]*>/gi, '\n\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&(?:nbsp|lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity])
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}
