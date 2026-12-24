/**
 * Browser- and Node-safe interceptor for the KV-cache-friendly "📓 AI Lore Notebook"
 * (`<scratchpad_update>`, `<scratchpad_delete>`, `<scratchpad_append>`, `<scratchpad_clear>`).
 *
 * Supported operations at the end of a model reply (all tags are stripped from saved prose so
 * Chat History remains 100% immutable clean story prose):
 * - `<scratchpad_update>...complete updated notebook...</scratchpad_update>` — replaces the entire notebook
 * - `<scratchpad_update></scratchpad_update>` or `<scratchpad_update/>` or `<scratchpad_clear/>` — clears the notebook to `""`
 * - `<scratchpad_delete>...heading or lines...</scratchpad_delete>` — removes matching markdown section(s),
 *   exact substring(s), or line(s) from the existing notebook without rewriting the whole notebook
 * - `<scratchpad_append>...new notes...</scratchpad_append>` — appends new notes onto the existing notebook
 */

const SCRATCHPAD_TAG_RE =
  /<(scratchpad_update|scratchpad_delete|scratchpad_append|scratchpad_clear)\b[^>]*?(?:\/>|>([\s\S]*?)<\/\1>)/gi;
const DANGLING_SCRATCHPAD_RE =
  /<(?:scratchpad_update|scratchpad_delete|scratchpad_append|scratchpad_clear)\b[^>]*>[\s\S]*$/i;
const HAS_SCRATCHPAD_TAG_RE =
  /<(?:scratchpad_update|scratchpad_delete|scratchpad_append|scratchpad_clear)\b/i;

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function cleanNotebookWhitespace(text: string): string {
  return normalizeNewlines(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripHeadingSyntax(line: string): string {
  return line.trim().replace(/^#{1,6}\s*/, '').replace(/^\*\*|\*\*$/g, '').trim().toLowerCase();
}

function headingLevel(line: string): number {
  const m = /^\s*(#{1,6})\s+/.exec(line);
  return m ? m[1].length : 0;
}

/**
 * Removes a matching markdown section (heading + body up to the next heading of equal or higher level),
 * an exact multi-line substring, or matching bullet/line items from `existing`.
 */
function applyScratchpadDelete(existing: string, deleteSpecRaw: string): string {
  const base = normalizeNewlines(existing);
  const spec = normalizeNewlines(deleteSpecRaw).trim();
  if (!base.trim()) return '';
  if (!spec) return cleanNotebookWhitespace(base);

  // 1) Exact verbatim multi-line substring match (handles multi-line block deletions cleanly;
  //    single-line specs fall through so a heading like `## Volume 4 Arc` removes its entire section)
  if (spec.includes('\n') && base.includes(spec)) {
    return cleanNotebookWhitespace(base.replace(spec, ''));
  }

  // 2) Line-by-line section heading or individual line/bullet deletion
  const targets = spec
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  let lines = base.split('\n');

  for (const target of targets) {
    const normTarget = target.toLowerCase();
    const normTargetNoBullet = target.replace(/^[-*•]\s+/, '').trim().toLowerCase();
    const normHeadingTarget = stripHeadingSyntax(target);

    // 2a) Check if target matches a markdown heading -> remove the entire section
    let removedSection = false;
    const nextAfterSection: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const lvl = headingLevel(lines[i]);
      if (lvl > 0 && normHeadingTarget && stripHeadingSyntax(lines[i]) === normHeadingTarget) {
        removedSection = true;
        // Skip this heading and all lines until next heading of level <= lvl
        let j = i + 1;
        while (j < lines.length) {
          const nextLvl = headingLevel(lines[j]);
          if (nextLvl > 0 && nextLvl <= lvl) break;
          j++;
        }
        i = j - 1;
        continue;
      }
      nextAfterSection.push(lines[i]);
    }
    if (removedSection) {
      lines = nextAfterSection;
      continue;
    }

    // 2b) Otherwise remove exact or bullet-normalized matching lines
    const filtered = lines.filter((line) => {
      const trimmed = line.trim().toLowerCase();
      if (!trimmed) return true;
      if (trimmed === normTarget) return false;
      const noBullet = trimmed.replace(/^[-*•]\s+/, '').trim();
      if (normTargetNoBullet && noBullet === normTargetNoBullet) return false;
      // Also match `Key: ...` prefix when model writes `Key:` or full bullet phrase >= 6 chars
      if (normTargetNoBullet.length >= 6 && noBullet.startsWith(normTargetNoBullet)) return false;
      return true;
    });
    lines = filtered;
  }

  return cleanNotebookWhitespace(lines.join('\n'));
}

export function extractScratchpadUpdate(
  text: string,
  existingNotebook = '',
): {
  updatedNotebook?: string;
  cleaned: string;
} {
  if (!text || !HAS_SCRATCHPAD_TAG_RE.test(text)) {
    return { cleaned: text };
  }
  let touched = false;
  let working = cleanNotebookWhitespace(existingNotebook);
  const stripped = text.replace(SCRATCHPAD_TAG_RE, (_full, rawTag: string, rawInner?: string) => {
    const tag = rawTag.toLowerCase();
    const inner = (rawInner ?? '').trim();
    touched = true;
    if (tag === 'scratchpad_clear') {
      working = '';
    } else if (tag === 'scratchpad_update') {
      working = cleanNotebookWhitespace(inner);
    } else if (tag === 'scratchpad_delete') {
      working = applyScratchpadDelete(working, inner);
    } else if (tag === 'scratchpad_append') {
      if (inner) {
        working = cleanNotebookWhitespace(working ? `${working}\n\n${inner}` : inner);
      }
    }
    return '';
  });
  const cleaned = stripped.replace(/\n{3,}/g, '\n\n').trimEnd();
  return {
    ...(touched ? { updatedNotebook: working } : {}),
    cleaned,
  };
}

export function stripScratchpadUpdateTags(text: string): string {
  if (!text || !HAS_SCRATCHPAD_TAG_RE.test(text)) {
    return text;
  }
  return text
    .replace(SCRATCHPAD_TAG_RE, '')
    .replace(DANGLING_SCRATCHPAD_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}
