/**
 * Normalizes line endings (`\r\n` / `\r` -> `\n`) and safely unescapes accidentally
 * double-escaped literal `\n` (`\\n`) / `\r\n` (`\\r\\n`) sequences across Preset prompts,
 * Character Cards, World Info entries, imported `.jsonl` chats, and `<internal_states>` blocks,
 * while preserving fenced/inline code blocks, EJS templates (`<%...%>`), and Windows paths (`C:\new`).
 */

export function normalizeLineEndings(raw: string): string {
  if (!raw) return raw;
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function unescapeTagBody(block: string): string {
  return block
    .replace(/\\r\\n/g, '\n')
    .replace(/(^|[^\\:])\\n/g, '$1\n')
    .replace(/(^|[^\\:])\\t/g, '$1\t');
}

function unescapeLiteralNewlinesSegment(segment: string): string {
  if (!segment || (!segment.includes('\\n') && !segment.includes('\\r'))) return segment;
  // Never rewrite EJS/JS template blocks
  if (segment.includes('<%')) return segment;

  let out = segment;

  // 1. Inside <internal_states>...</internal_states> and <details>...</details>, literal \n is always double-escaped
  out = out.replace(/<internal_states\b[^>]*>[\s\S]*?<\/internal_states>/gi, unescapeTagBody);
  out = out.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, unescapeTagBody);

  if (!out.includes('\\n') && !out.includes('\\r')) return out;

  // 2. If the segment has NO real newlines yet contains literal \r\n or \n, unescape cleanly
  if (!out.includes('\n') && /(?:^|[^\\:])(?:\\r\\n|\\n)/.test(out)) {
    return out
      .replace(/\\r\\n/g, '\n')
      .replace(/(^|[^\\:])\\n/g, '$1\n');
  }

  // 3. Mixed real + double-escaped newlines: unescape literal \r\n and literal \n in prose/HTML
  //    (skipping `\\n` and Windows drive paths like `C:\new`)
  out = out.replace(/\\r\\n/g, '\n');
  let prev = '';
  while (prev !== out) {
    prev = out;
    out = out
      .replace(/(^|[^\\:])\\n(?=(?:\\n|\n|$|<|[ \t]|[-*#>\[—–•"“'A-Z0-9\u4e00-\u9fff]))/g, '$1\n')
      .replace(/([>\n \t])\\n/g, '$1\n');
  }
  return out;
}

export function normalizePayloadText(raw: string): string {
  if (!raw) return raw;
  const lf = normalizeLineEndings(raw);
  if (!lf.includes('\\n') && !lf.includes('\\r')) return lf;

  // Preserve fenced code blocks, inline backtick code spans, and Windows drive paths verbatim (only LF-normalized)
  const parts = lf.split(/(```[\s\S]*?```|`[^`\n]+`|\b[A-Za-z]:\\[^\s"'`<>|]+)/g);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = unescapeLiteralNewlinesSegment(parts[i]);
  }
  return parts.join('');
}
