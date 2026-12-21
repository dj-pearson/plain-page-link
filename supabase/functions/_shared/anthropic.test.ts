import { describe, it, expect } from 'vitest';
import { claudeText, claudeModelOr, ClaudeRefusalError, CLAUDE_DEFAULT_MODEL } from './anthropic.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('claudeText', () => {
  it('skips a leading thinking block and returns the text', () => {
    const data = {
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: 'planning...', signature: 'x' },
        { type: 'text', text: 'hello ' },
        { type: 'text', text: 'world' },
      ],
    };
    expect(claudeText(data)).toBe('hello world');
  });

  it('throws on a refusal instead of returning an empty string', () => {
    expect(() => claudeText({ stop_reason: 'refusal', content: [] })).toThrow(ClaudeRefusalError);
  });

  it('returns empty for a response with no text block (counter-check: not a throw)', () => {
    expect(claudeText({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'x' }] })).toBe('');
    expect(claudeText(undefined)).toBe('');
  });
});

describe('claudeModelOr', () => {
  it('keeps a configured Claude id and falls back for anything else', () => {
    expect(claudeModelOr('claude-haiku-5-5')).toBe('claude-haiku-5-5');
    expect(claudeModelOr('google/gemini-2.5-flash')).toBe(CLAUDE_DEFAULT_MODEL);
    expect(claudeModelOr(undefined)).toBe(CLAUDE_DEFAULT_MODEL);
  });
});

describe('Anthropic call sites send no request field the current models reject', () => {
  const root = join(__dirname, '..');
  const files = [
    'generate-article',
    'generate-marketing-post',
    'optimize-page-content',
    'publish-article-to-social',
    'generate-content-suggestions',
    'test-ai-model',
  ];
  for (const name of files) {
    it(name, () => {
      const src = readFileSync(join(root, name, 'index.ts'), 'utf8');
      expect(src).not.toMatch(/claude-(3|sonnet-4|opus-4)/);
      expect(src).not.toMatch(/content\[0\]\.text|content\?\.\[0\]\?\.text|\?\.\[0\]\?\.text/);
      expect(src).toMatch(/claudeText\(/);
    });
  }
});
