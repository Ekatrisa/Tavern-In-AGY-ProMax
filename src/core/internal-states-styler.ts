/**
 * Native frontend `<internal_states>` & Scene Header styler (Zero Display Regex needed).
 *
 * Browser-safe and dependency-free. Transforms `<internal_states>...</internal_states>`
 * and `[ 🕰️ ... | 📅 ... | 📍 ... ]` scene headers into semantic `.tis-*` HTML blocks
 * styled automatically by the active UI Studio theme (default: Catppuccin Mocha Neon).
 */

export type InternalStateSectionKind =
  | 'npc'
  | 'thoughts'
  | 'bonds'
  | 'inventory'
  | 'dnd'
  | 'worldsim'
  | 'chekhov'
  | 'gm'
  | 'physics'
  | 'generic';

export function detectInternalStateSection(summaryText: string): InternalStateSectionKind {
  const s = summaryText.replace(/<[^>]+>/g, '').trim();
  const lower = s.toLowerCase();
  if (/💭|🧠|thought|mind|inner|psyche|monologue|mental|feeling|internal/i.test(s)) return 'thoughts';
  if (/❤️|💞|💗|💖|💕|❤|bond|relation|affection|trust|affinity|romance|loyalty/i.test(s)) return 'bonds';
  if (/🎒|💼|📦|💰|inventory|item|gear|equipment|bag|loot|gold|currency|wallet|belonging/i.test(s)) return 'inventory';
  if (/🎲|⚔️|🛡️|⚔|🛡|dnd|d&d|stat|combat|roll|dice|\bhp\b|\bmp\b|status|skill|level|attr|check/i.test(s)) return 'dnd';
  if (/🌍|🌎|🌏|🌐|🗺️|🗺|world|sim|rumor|faction|news|offscreen|ticker|politics/i.test(s)) return 'worldsim';
  if (/🔫|🧵|🔮|chekhov|foreshadow|plot|hook|mystery|clue|thread|flag/i.test(s)) return 'chekhov';
  if (/📓|🎬|📋|🗒|\bgm\b|director|notebook|pacing|meta|guide|stage|ooc/i.test(lower)) return 'gm';
  if (/🧭|📐|👗|🧥|⚛️|⚛|physic|spatial|position|layout|clothing|outfit|posture|anatomy|environment/i.test(s)) return 'physics';
  if (/👥|🧑|🎭|\bnpc\b|npcs|character|roster|cast|companions|party/i.test(s)) return 'npc';
  return 'generic';
}

function stripDangerousMarkup(html: string): string {
  return html
    .replace(/<(script|iframe|object|embed|link|meta)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed|link|meta)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1=$2#$2');
}

function stripLegacyInlineStyles(html: string): string {
  return html.replace(
    /<(details|summary|div|span|p|b|strong|em|i|ul|ol|li|hr|table|tr|td|th|font)\b([^>]*)>/gi,
    (_full, tag: string, attrs: string) => {
      // Preserve explicit pop-in graphics widgets untouched
      if (/tis-pop-graphics/i.test(attrs)) return `<${tag}${attrs}>`;
      const cleaned = attrs
        .replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
        .replace(/\s+color\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
      return `<${tag}${cleaned}>`;
    },
  );
}

/**
 * Formats dash lines like `- <b>Name</b> | text` or `- **Name** | text` inside a section body
 * into clean `<div class="tis-row">...</div>` elements even when `<br>` tags are absent.
 */
function formatSectionBodyRows(bodyHtml: string): string {
  const normalizedBreaks = bodyHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\r\n/g, '\n');

  const lines = normalizedBreaks.split('\n');
  const out: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Convert markdown **bold** inside plain text lines into <b>bold</b>
    const withBold = line.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');

    // Dash-prefixed state row: `- <b>Name</b> | detail` or `- item`
    const dashMatch = withBold.match(/^(?:[-•▪▸]\s+)(.+)$/);
    if (dashMatch) {
      const rowInner = dashMatch[1].replace(/\s*\|\s*/g, ' <span class="tis-sep">|</span> ');
      out.push(`<div class="tis-row">${rowInner}</div>`);
      continue;
    }

    // Plain pipe-delimited row with leading <b>Label</b> | ...
    if (/^<(?:b|strong)\b[^>]*>[\s\S]+?<\/(?:b|strong)>\s*\|/i.test(withBold)) {
      const rowInner = withBold.replace(/\s*\|\s*/g, ' <span class="tis-sep">|</span> ');
      out.push(`<div class="tis-row">${rowInner}</div>`);
      continue;
    }

    // Already structured HTML block (table/ul/div/p/details) — keep as-is
    if (/^<(?:div|p|ul|ol|li|table|tr|hr|details|blockquote|h[1-6])\b/i.test(withBold)) {
      out.push(withBold);
      continue;
    }

    out.push(`<div class="tis-row tis-row-plain">${withBold}</div>`);
  }

  return out.join('\n');
}

interface ParsedDetailsBlock {
  openAttr: boolean;
  summaryHtml: string;
  bodyHtml: string;
  start: number;
  end: number;
}

/**
 * Finds top-level balanced `<details>...</details>` blocks inside `html` (supports arbitrary nesting).
 */
function findTopLevelDetails(html: string): ParsedDetailsBlock[] {
  const results: ParsedDetailsBlock[] = [];
  const tagRe = /<\/?details\b[^>]*>/gi;
  let depth = 0;
  let blockStart = -1;
  let openTagEnd = -1;
  let openAttr = false;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(html)) !== null) {
    const token = m[0];
    const isClose = token.startsWith('</');
    if (!isClose) {
      if (depth === 0) {
        blockStart = m.index;
        openTagEnd = m.index + token.length;
        openAttr = /\bopen(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/i.test(token);
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && blockStart >= 0) {
        const inner = html.slice(openTagEnd, m.index);
        const sumMatch = inner.match(/^\s*<summary\b[^>]*>([\s\S]*?)<\/summary>/i);
        const summaryHtml = sumMatch ? sumMatch[1].trim() : 'Details';
        const bodyHtml = sumMatch ? inner.slice(sumMatch[0].length).trim() : inner.trim();
        results.push({
          openAttr,
          summaryHtml,
          bodyHtml,
          start: blockStart,
          end: m.index + token.length,
        });
        blockStart = -1;
      }
    }
  }
  return results;
}

function renderInnerSections(innerHtml: string): string {
  const nested = findTopLevelDetails(innerHtml);
  if (nested.length === 0) {
    return `<div class="tis-section-body">${formatSectionBodyRows(innerHtml)}</div>`;
  }

  const chunks: string[] = [];
  let cursor = 0;
  for (const blk of nested) {
    const before = innerHtml.slice(cursor, blk.start).trim();
    if (before) {
      chunks.push(`<div class="tis-section-body">${formatSectionBodyRows(before)}</div>`);
    }
    const sectionKind = detectInternalStateSection(blk.summaryHtml);
    const openStr = blk.openAttr ? ' open' : '';
    const subNested = findTopLevelDetails(blk.bodyHtml);
    const renderedBody =
      subNested.length > 0
        ? renderInnerSections(blk.bodyHtml)
        : `<div class="tis-section-body">${formatSectionBodyRows(blk.bodyHtml)}</div>`;
    chunks.push(
      `<details class="tis-section" data-section="${sectionKind}"${openStr}>` +
        `<summary class="tis-section-summary">${blk.summaryHtml}</summary>` +
        `${renderedBody}</details>`,
    );
    cursor = blk.end;
  }
  const tail = innerHtml.slice(cursor).trim();
  if (tail) {
    chunks.push(`<div class="tis-section-body">${formatSectionBodyRows(tail)}</div>`);
  }
  return chunks.join('\n');
}

function styleSingleInternalStatesInner(rawInner: string, normalizeLegacy: boolean): string {
  let inner = stripDangerousMarkup(rawInner.trim());
  if (normalizeLegacy) {
    inner = stripLegacyInlineStyles(inner);
  }
  const topDetails = findTopLevelDetails(inner);

  // Case 1: Single outer <details> wrapping nested sections
  if (topDetails.length === 1 && inner.slice(0, topDetails[0].start).trim() === '' && inner.slice(topDetails[0].end).trim() === '') {
    const outer = topDetails[0];
    const openStr = outer.openAttr ? ' open' : '';
    const body = renderInnerSections(outer.bodyHtml);
    return (
      `<div class="tis-internal-states">` +
      `<details class="tis-outer-details"${openStr}>` +
      `<summary class="tis-outer-summary">${outer.summaryHtml || 'Internal States'}</summary>` +
      `<div class="tis-outer-body">${body}</div>` +
      `</details></div>`
    );
  }

  // Case 2: Multiple sibling <details> (or raw text) inside <internal_states> — wrap in clean outer details
  const body = renderInnerSections(inner);
  return (
    `<div class="tis-internal-states">` +
    `<details class="tis-outer-details">` +
    `<summary class="tis-outer-summary">Internal States</summary>` +
    `<div class="tis-outer-body">${body}</div>` +
    `</details></div>`
  );
}

/**
 * Matches SillyTavern RP scene headers such as:
 * `[ 🕰️ 14:30 | 📅 Oct 12 | 📍 Harbor Pier ]`
 * (requires brackets with at least 2 pipe-separated segments and a clock/calendar/pin/weather emoji).
 */
const SCENE_HEADER_LINE_RE =
  /^([ \t]*)\[\s*([^\n\[\]]*(?:🕰️?|⏰|🕒|📅|📆|🗓️?|📍|🗺️?|⛅|🌙|☀️|🌧️?)[^\n\[\]]*\|[^\n\[\]]+)\s*\][ \t]*$/gm;

/**
 * Native frontend transformation for `<internal_states>` blocks and `[ 🕰️ ... | 📅 ... | 📍 ... ]`
 * scene headers. Runs BEFORE generic unknown-tag folding so zero Display Regexes are required.
 */
export function styleNativeInternalStates(
  text: string,
  opts: { normalizeLegacyInlineStyles?: boolean } = {},
): string {
  if (!text) return text;
  const normalizeLegacy = opts.normalizeLegacyInlineStyles !== false;
  let result = text;

  // 1. Style explicit <internal_states>...</internal_states> blocks
  if (/<internal_states\b/i.test(result)) {
    result = result.replace(
      /<internal_states\b[^>]*>([\s\S]*?)<\/internal_states>/gi,
      (_full, inner: string) => `\n\n${styleSingleInternalStatesInner(inner, normalizeLegacy)}\n\n`,
    );
  }

  // 2. If a legacy display regex already turned <internal_states> into a top-level <details>
  //    containing nested <details> with recognizable state sections (and normalizeLegacy is ON),
  //    upgrade it cleanly into `.tis-internal-states` so old messages adopt the active theme too.
  if (normalizeLegacy && !result.includes('tis-internal-states') && /<details\b/i.test(result)) {
    const topBlocks = findTopLevelDetails(result);
    if (topBlocks.length > 0) {
      let upgraded = '';
      let cursor = 0;
      for (const blk of topBlocks) {
        upgraded += result.slice(cursor, blk.start);
        const nested = findTopLevelDetails(blk.bodyHtml);
        const looksLikeStatePanel =
          nested.length > 0 ||
          /internal\s*states?|status\s*panel|state\s*tracker|npc|chekhov|gm\s*notebook/i.test(blk.summaryHtml);
        if (looksLikeStatePanel) {
          const rawSlice = result.slice(blk.start, blk.end);
          upgraded += `\n\n${styleSingleInternalStatesInner(rawSlice, true)}\n\n`;
        } else {
          upgraded += result.slice(blk.start, blk.end);
        }
        cursor = blk.end;
      }
      upgraded += result.slice(cursor);
      result = upgraded;
    }
  }

  // 3. Style standalone `[ 🕰️ ... | 📅 ... | 📍 ... ]` scene headers (outside HTML tags)
  if (result.includes('[') && result.includes('|')) {
    result = result.replace(SCENE_HEADER_LINE_RE, (full, indent: string, inner: string) => {
      if (inner.includes('<') && inner.includes('>')) return full;
      const escaped = inner
        .trim()
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      const withSeps = escaped.replace(/\s*\|\s*/g, ' <span class="tis-scene-sep">|</span> ');
      return `${indent}<div class="tis-scene-header">${withSeps}</div>`;
    });
  }

  return result;
}
