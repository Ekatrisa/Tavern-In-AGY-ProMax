import { createHash } from 'node:crypto';
import { LOREBOOK_POSITION_CODES, parseLorebookJson, sortEntriesByOrder } from './lorebook-engine.js';
import type { Lorebook, LorebookEntry } from './types.js';

export type WorldInfoDocument = Record<string, unknown> & { entries: Record<string, Record<string, unknown>> };

export function worldInfoEntryKey(entry: LorebookEntry): string {
  return entry.nativeKey ?? entry.uid;
}

function nativeEntry(entry: LorebookEntry): Record<string, unknown> {
  const original = entry.nativeFields ?? {};
  const uid = /^(0|[1-9]\d*)$/.test(entry.uid) && Number.isSafeInteger(Number(entry.uid)) ? Number(entry.uid) : entry.uid;
  const position = LOREBOOK_POSITION_CODES[entry.position] ?? 1;
  const role = entry.role === 'user' ? 1 : entry.role === 'assistant' ? 2 : 0;
  const outletName = entry.position === 'outlet' ? (entry.outletName ?? '') : (entry.outletName ?? undefined);
  // Keep card-embedded (character_book) `extensions` mirrors in sync so V2/V3 exports stay faithful.
  const originalExt = original.extensions && typeof original.extensions === 'object' && !Array.isArray(original.extensions)
    ? original.extensions as Record<string, unknown>
    : undefined;
  const extensions = originalExt
    ? {
        ...originalExt,
        position,
        depth: entry.depth ?? originalExt.depth,
        role,
        selectiveLogic: entry.selectiveLogic,
        ...(entry.matchWholeWords !== undefined
          ? { match_whole_words: entry.matchWholeWords }
          : 'match_whole_words' in originalExt
            ? { match_whole_words: null }
            : {}),
        ...(entry.caseSensitive !== undefined
          ? { case_sensitive: entry.caseSensitive }
          : 'case_sensitive' in originalExt
            ? { case_sensitive: null }
            : {}),
        ...(outletName !== undefined ? { outlet_name: outletName } : {}),
        ...(entry.scanDepth !== undefined
          ? { scan_depth: entry.scanDepth }
          : 'scan_depth' in originalExt
            ? { scan_depth: null }
            : {}),
        ...(entry.sticky !== undefined && (entry.sticky > 0 || 'sticky' in originalExt) ? { sticky: entry.sticky } : {}),
        ...(entry.cooldown !== undefined && (entry.cooldown > 0 || 'cooldown' in originalExt) ? { cooldown: entry.cooldown } : {}),
        ...(entry.delay !== undefined && (entry.delay > 0 || 'delay' in originalExt) ? { delay: entry.delay } : {}),
        ...(entry.probability !== undefined && (entry.probability !== 100 || 'probability' in originalExt) ? { probability: entry.probability } : {}),
        ...(entry.useProbability !== undefined && 'useProbability' in originalExt ? { useProbability: entry.useProbability } : {}),
      }
    : outletName !== undefined
      ? { outlet_name: outletName }
      : undefined;
  return {
    ...original,
    uid: original.uid ?? uid, key: entry.keys, keysecondary: entry.secondaryKeys,
    comment: entry.comment, content: entry.content, disable: !entry.enabled,
    constant: entry.constant, selective: entry.selective, selectiveLogic: entry.selectiveLogic,
    order: entry.order, position,
    depth: entry.depth, role,
    ...(outletName !== undefined ? { outletName } : {}),
    ...(extensions ? { extensions } : {}),
    caseSensitive: entry.caseSensitive ?? null, matchWholeWords: entry.matchWholeWords ?? null,
    excludeRecursion: entry.excludeRecursion, preventRecursion: entry.preventRecursion,
    delayUntilRecursion: entry.delayUntilRecursion, scanDepth: entry.scanDepth ?? null,
    ...(entry.sticky !== undefined && (entry.sticky > 0 || 'sticky' in original) ? { sticky: entry.sticky } : {}),
    ...(entry.cooldown !== undefined && (entry.cooldown > 0 || 'cooldown' in original) ? { cooldown: entry.cooldown } : {}),
    ...(entry.delay !== undefined && (entry.delay > 0 || 'delay' in original) ? { delay: entry.delay } : {}),
    ...(entry.probability !== undefined && (entry.probability !== 100 || 'probability' in original) ? { probability: entry.probability } : {}),
    ...(entry.useProbability !== undefined && (entry.useProbability || 'useProbability' in original) ? { useProbability: entry.useProbability } : {}),
  };
}

export function nativeWorldInfo(book: Lorebook): WorldInfoDocument {
  return {
    ...(book.nativeFields ?? { name: book.name, description: book.description, scan_depth: book.scanDepth,
      token_budget: book.tokenBudget, recursive_scanning: book.recursiveScanning, max_recursion_steps: book.maxRecursionSteps }),
    entries: Object.fromEntries(sortEntriesByOrder(book.entries).map(entry => [worldInfoEntryKey(entry), nativeEntry(entry)])),
  };
}

export function nativeWorldInfoEntry(entry: LorebookEntry): WorldInfoDocument {
  return { entries: { [worldInfoEntryKey(entry)]: nativeEntry(entry) } };
}

export function worldInfoRevision(json: string): string {
  return createHash('sha256').update(json).digest('hex');
}

export function applyNativeWorldInfo(book: Lorebook, data: WorldInfoDocument) {
  if (!data?.entries || Array.isArray(data.entries) || typeof data.entries !== 'object'
    || Object.values(data.entries).some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new Error('世界书 entries 必须是按 UID 索引的条目对象');
  }
  const parsed = parseLorebookJson(data, book.name, book.id);
  if (new Set(parsed.entries.map(entry => entry.uid)).size !== parsed.entries.length) throw new Error('世界书含重复 UID');
  return { ...book, ...parsed, name: book.name, importedAt: book.importedAt };
}

export function applyNativeWorldInfoEntry(book: Lorebook, current: LorebookEntry, data: WorldInfoDocument): LorebookEntry {
  const key = worldInfoEntryKey(current);
  const entries = data?.entries;
  if (!entries || Array.isArray(entries) || typeof entries !== 'object'
    || Object.keys(data).length !== 1 || Object.keys(entries).length !== 1 || !Object.hasOwn(entries, key)) {
    throw new Error('只能保存选中的一条内嵌世界书条目');
  }
  const draft = entries[key];
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('世界书条目格式无效');
  const original = nativeEntry(current);
  if (['uid', 'id'].some(field => Object.hasOwn(draft, field) && draft[field] !== original[field])) {
    throw new Error('不能更改内嵌世界书条目的 UID 或 ID');
  }
  const document = { entries: { [key]: { ...original, ...draft } } };
  const [parsed] = parseLorebookJson(document, book.name, book.id).entries;
  if (parsed.uid !== current.uid) throw new Error('不能更改内嵌世界书条目的 UID 或 ID');
  return { ...current, ...parsed, nativeKey: current.nativeKey };
}
