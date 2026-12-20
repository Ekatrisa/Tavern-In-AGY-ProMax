/**
 * Browser-safe World Info keyword parsing, formatting, and Insertion Order sorting helpers
 * (zero Node.js dependencies so both backend and React UI can import directly).
 */

/**
 * SillyTavern-style keyword parser: splits on top-level commas or newlines while keeping
 * `/regex/flags` patterns (which may contain commas like `/foo{1,3}|a,b/gi`) intact.
 */
export function parseKeywordList(raw: string): string[] {
  if (!raw) return [];
  const out: string[] = [];
  let buf = '';
  let inRegex = false;
  let inCharClass = false;
  let escaped = false;

  const flush = () => {
    const trimmed = buf.trim();
    if (trimmed) out.push(trimmed);
    buf = '';
  };

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inRegex) {
      buf += ch;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '[') {
        inCharClass = true;
        continue;
      }
      if (ch === ']' && inCharClass) {
        inCharClass = false;
        continue;
      }
      if (ch === '/' && !inCharClass) {
        while (i + 1 < raw.length && /[a-z]/i.test(raw[i + 1])) {
          i += 1;
          buf += raw[i];
        }
        inRegex = false;
      }
      continue;
    }

    if (ch === '\r') continue;
    if (ch === ',' || ch === '\n') {
      flush();
      continue;
    }
    if (ch === '/' && buf.trim().length === 0) {
      const nlIdx = raw.indexOf('\n', i + 1);
      const searchEnd = nlIdx === -1 ? raw.length : nlIdx;
      const nextSlash = raw.indexOf('/', i + 1);
      if (nextSlash !== -1 && nextSlash < searchEnd) {
        inRegex = true;
        inCharClass = false;
        escaped = false;
      }
    }
    buf += ch;
  }
  flush();
  return out;
}

export function formatKeywordList(keys: ReadonlyArray<string>): string {
  return keys.map((k) => k.trim()).filter(Boolean).join(', ');
}

/** Stable ascending sort by numeric Insertion Order (`order`). */
export function sortEntriesByOrder<T extends { order?: number }>(entries: ReadonlyArray<T>): T[] {
  return entries
    .map((item, idx) => ({
      item,
      idx,
      order: typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : 100,
    }))
    .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.idx - b.idx))
    .map((x) => x.item);
}

/**
 * Computes new strictly non-decreasing numeric Insertion Order values after dragging an entry
 * to a new position so that sorting by `order` ascending keeps the exact dragged position.
 * Preserves untouched entries' order numbers whenever a midpoint integer fits between neighbors.
 */
export function recalculateOrdersAfterMove(
  orderedList: ReadonlyArray<{ order: number }>,
  movedIndex: number,
): number[] {
  const orders = orderedList.map((e) => (Number.isFinite(e.order) ? e.order : 100));
  if (orders.length <= 1 || movedIndex < 0 || movedIndex >= orders.length) return orders;

  const prev = movedIndex > 0 ? orders[movedIndex - 1] : undefined;
  const next = movedIndex < orders.length - 1 ? orders[movedIndex + 1] : undefined;

  if (prev === undefined && next !== undefined) {
    orders[movedIndex] = next - 10;
    return orders;
  }
  if (next === undefined && prev !== undefined) {
    orders[movedIndex] = prev + 10;
    return orders;
  }
  if (prev !== undefined && next !== undefined) {
    if (next - prev >= 2) {
      orders[movedIndex] = Math.floor((prev + next) / 2);
      return orders;
    }
    orders[movedIndex] = prev + 1;
    for (let i = movedIndex + 1; i < orders.length; i++) {
      if (orders[i] <= orders[i - 1]) {
        orders[i] = orders[i - 1] + 1;
      }
    }
  }
  return orders;
}
