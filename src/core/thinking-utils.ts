/**
 * Browser-safe utilities for extracting and stripping model thinking/reasoning tags
 * (`<think>`, `<thinking>`, `<thought>`).
 *
 * Used by:
 * - `connection-client.ts` & `commit-turn.ts` to capture model reasoning cleanly into `turn.thought`
 * - `story-log.ts` & `prompt-assembler.ts` to ALWAYS strip thinking blocks from historical turns
 *   so thoughts never accumulate in AI context
 * - `FloorRenderer.tsx` to render collapsible "💭 Thought Process" bars without duplicating prose
 */

const THINK_BLOCK_RE = /<(think|thinking|thought)\b[^>]*>([\s\S]*?)<\/\1>/gi;
const DANGLING_THINK_RE = /<(think|thinking|thought)\b[^>]*>[\s\S]*$/i;

export function extractThinkingBlocks(text: string): { thought?: string; cleaned: string } {
  if (!text || !/<(?:think|thinking|thought)\b/i.test(text)) {
    return { cleaned: text };
  }
  const thoughts: string[] = [];
  const stripped = text.replace(THINK_BLOCK_RE, (_full, _tag, inner: string) => {
    const trimmed = inner.trim();
    if (trimmed) thoughts.push(trimmed);
    return '';
  });
  const cleaned = stripped.replace(/^\s*\n+/, '').replace(/\n{3,}/g, '\n\n').trim();
  return {
    ...(thoughts.length > 0 ? { thought: thoughts.join('\n\n') } : {}),
    cleaned,
  };
}

export function stripThinkingBlocks(text: string): string {
  if (!text || !/<(?:think|thinking|thought)\b/i.test(text)) {
    return text;
  }
  return text
    .replace(THINK_BLOCK_RE, '')
    .replace(DANGLING_THINK_RE, '')
    .replace(/^\s*\n+/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
