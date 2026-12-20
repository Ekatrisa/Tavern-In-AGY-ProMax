/**
 * Browser- and Node-safe interceptor for the KV-cache-friendly "📓 AI Lore Notebook"
 * (`<scratchpad_update>...</scratchpad_update>`).
 *
 * When the model emits `<scratchpad_update>...complete updated notebook...</scratchpad_update>`
 * at the end of its reply, `extractScratchpadUpdate`:
 * - Captures the complete replacement notebook contents (using the last block if multiple appear)
 * - Strips every `<scratchpad_update>...</scratchpad_update>` block cleanly from the saved prose
 *   so Chat History remains 100% immutable clean story prose.
 */

const SCRATCHPAD_BLOCK_RE = /<scratchpad_update\b[^>]*>([\s\S]*?)<\/scratchpad_update>/gi;
const DANGLING_SCRATCHPAD_RE = /<scratchpad_update\b[^>]*>[\s\S]*$/i;

export function extractScratchpadUpdate(text: string): {
  updatedNotebook?: string;
  cleaned: string;
} {
  if (!text || !/<scratchpad_update\b/i.test(text)) {
    return { cleaned: text };
  }
  let latest: string | undefined;
  const stripped = text.replace(SCRATCHPAD_BLOCK_RE, (_full, inner: string) => {
    latest = inner.trim();
    return '';
  });
  const cleaned = stripped.replace(/\n{3,}/g, '\n\n').trimEnd();
  return {
    ...(latest !== undefined ? { updatedNotebook: latest } : {}),
    cleaned,
  };
}

export function stripScratchpadUpdateTags(text: string): string {
  if (!text || !/<scratchpad_update\b/i.test(text)) {
    return text;
  }
  return text
    .replace(SCRATCHPAD_BLOCK_RE, '')
    .replace(DANGLING_SCRATCHPAD_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}
