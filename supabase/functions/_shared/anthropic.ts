/**
 * Helpers for raw-fetch calls to the Anthropic Messages API.
 *
 * Current models (claude-sonnet-5-6, claude-opus-5-6, claude-haiku-5-5) think
 * adaptively, so content[0] can be a thinking block rather than the answer.
 * Read the text blocks by type. A refusal arrives as HTTP 200 with
 * stop_reason "refusal"; that is an error, not an empty success.
 *
 * Request rules for sonnet-5-6 / opus-5-6 (each one is a 400 if broken): no
 * temperature/top_p/top_k, no assistant prefill, no forced tool_choice, no
 * thinking {type:"disabled"} or budget_tokens. Thinking tokens count against
 * max_tokens, so keep max_tokens well above the expected answer length.
 */

/** Default model for content generation when nothing else is configured. */
export const CLAUDE_DEFAULT_MODEL = 'claude-sonnet-5-6';

export class ClaudeRefusalError extends Error {
  constructor() {
    super('Claude declined to answer this request (stop_reason: refusal)');
    this.name = 'ClaudeRefusalError';
  }
}

/** Joins every text block of a Messages API response. Throws on a refusal. */
export function claudeText(data: unknown): string {
  const body = (data ?? {}) as { stop_reason?: string; content?: unknown };
  if (body.stop_reason === 'refusal') throw new ClaudeRefusalError();
  const blocks = Array.isArray(body.content) ? body.content : [];
  return blocks
    .filter((b): b is { type: 'text'; text: string } =>
      !!b && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map((b) => b.text)
    .join('');
}

/** A DB-configured model id, used only if it names a Claude model. */
export function claudeModelOr(configured: unknown, fallback = CLAUDE_DEFAULT_MODEL): string {
  return typeof configured === 'string' && configured.startsWith('claude-') ? configured : fallback;
}
