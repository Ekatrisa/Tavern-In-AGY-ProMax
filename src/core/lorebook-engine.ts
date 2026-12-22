import crypto from 'node:crypto';
import {
  resolveWorldInfoGlobalSettings,
  type CharacterCard,
  type Lorebook,
  type LorebookEntry,
  type LorebookEntryTimedState,
  type LorebookPosition,
  type TavernConfig,
  type WorldInfoGlobalSettings,
} from './types.js';
import {
  formatKeywordList,
  parseKeywordList,
  recalculateOrdersAfterMove,
  sortEntriesByOrder,
} from './world-info-utils.js';

export { formatKeywordList, parseKeywordList, recalculateOrdersAfterMove, sortEntriesByOrder };

function slugifyId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const hash = crypto.createHash('sha1').update(name + Date.now()).digest('hex').slice(0, 6);
  return `${base || 'lorebook'}-${hash}`;
}

function toStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((x) => String(x).trim()).filter(Boolean);
  if (typeof val === 'string') {
    return parseKeywordList(val);
  }
  return [];
}

/**
 * Unescapes double-escaped literal `\n`, `\r\n`, `\t`, and `\"` sequences that sometimes appear
 * in exported V2/V3 character_book and World Info JSON entries (while leaving EJS/JS code untouched).
 */
export function unescapeDoubleEscapedLoreContent(raw: string): string {
  if (!raw) return raw;
  let out = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!out.includes('\\n') && !out.includes('\\"')) return out;
  // Never rewrite JS/EJS templates that already have real line breaks (e.g. `split('\\n')`)
  if (out.includes('<%') && out.includes('\n')) return out;

  const hasRealNewline = out.includes('\n');
  const hasLiteralNewline = /(?:^|[^\\])(?:\\r\\n|\\n)/.test(out);
  const hasLiteralQuote = /(?:^|[^\\])\\"/.test(out);

  if (!hasRealNewline && hasLiteralNewline) {
    out = out
      .replace(/\\r\\n/g, '\n')
      .replace(/(^|[^\\])\\n/g, '$1\n')
      .replace(/(^|[^\\])\\t/g, '$1\t');
  } else if (hasLiteralNewline && !out.includes('<%')) {
    out = out.replace(/\\r\\n/g, '\n').replace(/(^|[^\\])\\n/g, '$1\n');
  }

  if (hasLiteralQuote && !out.includes('<%')) {
    out = out.replace(/(^|[^\\])\\"/g, '$1"');
  }

  return out;
}

function readExtensionNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) return Number(val.trim());
  return undefined;
}

/** SillyTavern numeric World Info positions (`world_info_position`). */
export const LOREBOOK_POSITION_CODES: Record<LorebookPosition, number> = {
  before_char: 0,
  after_char: 1,
  before_an: 2,
  after_an: 3,
  in_chat: 4,
  before_example: 5,
  after_example: 6,
  outlet: 7,
};

const POSITION_BY_CODE: LorebookPosition[] = [
  'before_char',
  'after_char',
  'before_an',
  'after_an',
  'in_chat',
  'before_example',
  'after_example',
  'outlet',
];

export function mapLorebookPosition(pos: unknown): LorebookPosition {
  if (typeof pos === 'number' && Number.isInteger(pos) && pos >= 0 && pos < POSITION_BY_CODE.length) {
    return POSITION_BY_CODE[pos];
  }
  if (typeof pos === 'string') {
    const s = pos.trim().toLowerCase();
    if (/^\d+$/.test(s)) return mapLorebookPosition(Number(s));
    if ((POSITION_BY_CODE as string[]).includes(s)) return s as LorebookPosition;
    if (s === 'an_top' || s === 'antop') return 'before_an';
    if (s === 'an_bottom' || s === 'anbottom') return 'after_an';
    if (s === 'em_top' || s === 'emtop' || s === 'before_examples') return 'before_example';
    if (s === 'em_bottom' || s === 'embottom' || s === 'after_examples') return 'after_example';
    if (s === 'at_depth' || s === 'depth') return 'in_chat';
  }
  return 'after_char';
}

function mapRole(role: unknown): 'system' | 'user' | 'assistant' {
  if (role === 1 || role === 'user') return 'user';
  if (role === 2 || role === 'assistant') return 'assistant';
  return 'system';
}

function pickOptionalBool(...values: unknown[]): boolean | undefined {
  for (const v of values) {
    if (typeof v === 'boolean') return v;
  }
  return undefined;
}

function pickPositiveNumber(...values: unknown[]): number | undefined {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  }
  return undefined;
}

/**
 * Parses both standalone SillyTavern World Info JSON (`entries` object or array)
 * and Character Card V2/V3 `character_book`.
 */
export function parseLorebookJson(
  raw: unknown,
  fallbackName = 'Imported Lorebook',
  id?: string,
): Lorebook {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Lorebook JSON must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const rawEntries = obj.entries;

  const entryList: [string, Record<string, unknown>][] = Array.isArray(rawEntries)
    ? rawEntries.map((row, index) => [String(row.uid ?? row.id ?? index), row])
    : rawEntries && typeof rawEntries === 'object'
      ? Object.entries(rawEntries as Record<string, Record<string, unknown>>)
      : [];

  const entries: LorebookEntry[] = entryList.map(([nativeKey, e], idx) => {
    const { content: _content, ...nativeFields } = e;
    const ext = (e.extensions && typeof e.extensions === 'object'
      ? e.extensions
      : {}) as Record<string, unknown>;
    const uid = String(e.uid ?? e.id ?? nativeKey ?? idx);
    const disabled = 'disable' in e ? Boolean(e.disable) : 'enabled' in e ? !Boolean(e.enabled) : false;

    // SillyTavern V2/V3 character_book & World Info entries frequently store top-level fallback values
    // (like `position: "after_char"`) while the true SillyTavern position (7=Outlet, 4=At Depth, etc.),
    // outlet_name, depth, role, selectiveLogic, and match_whole_words live inside `entry.extensions`.
    // Prioritize `entry.extensions.*` whenever present!
    const logicRaw = Number(
      ext.selectiveLogic ?? ext.selective_logic ?? e.selectiveLogic ?? e.selective_logic ?? 0,
    );
    const selectiveLogic: 0 | 1 | 2 | 3 =
      logicRaw === 1 || logicRaw === 2 || logicRaw === 3 ? logicRaw : 0;

    const rawPos = ext.position !== undefined && ext.position !== null ? ext.position : e.position;
    const extDepth = readExtensionNumber(ext.depth);
    const topDepth = readExtensionNumber(e.depth);
    const depth = extDepth !== undefined ? extDepth : topDepth;
    const rawRole = ext.role !== undefined && ext.role !== null ? ext.role : e.role;
    const position = mapLorebookPosition(rawPos);
    const outletRaw =
      (typeof ext.outlet_name === 'string' && ext.outlet_name.trim() ? ext.outlet_name : undefined) ??
      (typeof ext.outletName === 'string' && ext.outletName.trim() ? ext.outletName : undefined) ??
      (typeof e.outletName === 'string' && e.outletName.trim() ? e.outletName : undefined) ??
      (typeof e.outlet_name === 'string' && e.outlet_name.trim() ? e.outlet_name : undefined);
    const outletName = typeof outletRaw === 'string' && outletRaw.trim() ? outletRaw.trim() : undefined;

    return {
      uid,
      nativeFields,
      nativeKey,
      keys: toStringArray(e.key ?? e.keys),
      secondaryKeys: toStringArray(e.keysecondary ?? e.secondary_keys),
      selective: Boolean(e.selective),
      selectiveLogic,
      constant: Boolean(e.constant),
      content: unescapeDoubleEscapedLoreContent(String(e.content ?? '')),
      comment: String(e.comment ?? e.name ?? `Entry ${uid}`),
      enabled: !disabled,
      order: Number(e.order ?? e.insertion_order ?? 100),
      position,
      ...(outletName ? { outletName } : {}),
      depth,
      role: mapRole(rawRole),
      caseSensitive: pickOptionalBool(
        ext.case_sensitive,
        ext.caseSensitive,
        e.caseSensitive,
        e.case_sensitive,
      ),
      matchWholeWords: pickOptionalBool(
        ext.match_whole_words,
        ext.matchWholeWords,
        e.matchWholeWords,
        e.match_whole_words,
      ),
      excludeRecursion: Boolean(
        ext.exclude_recursion ?? ext.excludeRecursion ?? e.excludeRecursion ?? e.exclude_recursion,
      ),
      preventRecursion: Boolean(
        ext.prevent_recursion ?? ext.preventRecursion ?? e.preventRecursion ?? e.prevent_recursion,
      ),
      delayUntilRecursion: Boolean(
        ext.delay_until_recursion ??
          ext.delayUntilRecursion ??
          e.delayUntilRecursion ??
          e.delay_until_recursion,
      ),
      scanDepth: pickPositiveNumber(ext.scan_depth, ext.scanDepth, e.scanDepth, e.scan_depth),
      sticky: pickPositiveNumber(ext.sticky, e.sticky) ?? 0,
      cooldown: pickPositiveNumber(ext.cooldown, e.cooldown) ?? 0,
      delay: pickPositiveNumber(ext.delay, e.delay) ?? 0,
      probability: (() => {
        const p = readExtensionNumber(ext.probability ?? e.probability);
        return p !== undefined ? Math.max(0, Math.min(100, Math.round(p))) : 100;
      })(),
      useProbability: pickOptionalBool(ext.useProbability, e.useProbability),
    };
  });

  const name = String(obj.name ?? fallbackName).trim() || fallbackName;

  const { entries: _entries, ...nativeFields } = obj;
  return {
    id: id ?? slugifyId(name),
    nativeFields,
    name,
    description: typeof obj.description === 'string' ? obj.description : undefined,
    scanDepth: Number(obj.scan_depth ?? obj.scanDepth ?? 4),
    tokenBudget: Number(obj.token_budget ?? obj.tokenBudget ?? 2048),
    recursiveScanning: Boolean(obj.recursive_scanning ?? obj.recursiveScanning ?? true),
    maxRecursionSteps: Number(obj.max_recursion_steps ?? 3),
    entries,
    importedAt: new Date().toISOString(),
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeyword(
  haystack: string,
  keyword: string,
  caseSensitive: boolean,
  matchWholeWords = false,
): boolean {
  if (!keyword) return false;
  // Regex syntax: /pattern/flags
  if (keyword.startsWith('/') && keyword.lastIndexOf('/') > 0) {
    const lastSlash = keyword.lastIndexOf('/');
    const pattern = keyword.slice(1, lastSlash);
    const flags = keyword.slice(lastSlash + 1) || (caseSensitive ? '' : 'i');
    try {
      const re = new RegExp(pattern, flags);
      return re.test(haystack);
    } catch {
      return false;
    }
  }
  if (matchWholeWords) {
    try {
      const re = new RegExp(
        `(?<![\\p{L}\\p{N}_])${escapeRegExp(keyword)}(?![\\p{L}\\p{N}_])`,
        caseSensitive ? 'u' : 'iu',
      );
      return re.test(haystack);
    } catch {
      const re = new RegExp(`\\b${escapeRegExp(keyword)}\\b`, caseSensitive ? '' : 'i');
      return re.test(haystack);
    }
  }
  if (caseSensitive) {
    return haystack.includes(keyword);
  }
  return haystack.toLowerCase().includes(keyword.toLowerCase());
}

function findMatchedKeyword(
  haystack: string,
  entry: LorebookEntry,
  globalDefaults?: { caseSensitive: boolean; matchWholeWords: boolean },
): { keyword: string; score: number } | null {
  if (!entry.enabled || !entry.content.trim() || entry.keys.length === 0) return null;
  const cs = entry.caseSensitive !== undefined ? entry.caseSensitive : Boolean(globalDefaults?.caseSensitive);
  const ww = entry.matchWholeWords !== undefined ? entry.matchWholeWords : Boolean(globalDefaults?.matchWholeWords);

  const primaryMatches = entry.keys.filter((k) => matchesKeyword(haystack, k, cs, ww));
  if (primaryMatches.length === 0) return null;
  const matchedPrimary = primaryMatches[0];

  if (!entry.selective || entry.secondaryKeys.length === 0) {
    return { keyword: matchedPrimary, score: primaryMatches.length };
  }

  const hits = entry.secondaryKeys.map((k) => matchesKeyword(haystack, k, cs, ww));
  let secondaryOk = true;
  switch (entry.selectiveLogic) {
    case 0: // AND_ANY
      secondaryOk = hits.some(Boolean);
      break;
    case 1: // NOT_ALL
      secondaryOk = !hits.every(Boolean);
      break;
    case 2: // NOT_ANY
      secondaryOk = !hits.some(Boolean);
      break;
    case 3: // AND_ALL
      secondaryOk = hits.every(Boolean);
      break;
    default:
      secondaryOk = true;
  }
  if (!secondaryOk) return null;
  return {
    keyword: matchedPrimary,
    score: primaryMatches.length + hits.filter(Boolean).length,
  };
}

export type LorebookSourceTier = 'character' | 'chat' | 'global';

export interface LorebookScanOptions {
  recentMessages: string[];
  currentTurn: number;
  cooldownTurns: number;
  injectedLorebookTurns: Record<string, number>;
  tokenBudgetOverride?: number;
  /** Optional SillyTavern Global World Info Activation Settings */
  globalSettings?: Partial<WorldInfoGlobalSettings>;
  /** Effective available prompt context size (Context Size - Max Response) for Context % budget */
  availableContextSize?: number;
  /** Source tier of each lorebook ID ('character' | 'chat' | 'global') for Insertion Strategy */
  bookSources?: Record<string, LorebookSourceTier>;
  /** Per-entry Sticky / Cooldown timed effects state */
  lorebookTimedState?: Record<string, LorebookEntryTimedState>;
  /** When true (e.g. token preview), Trigger % uses deterministic hash instead of Math.random() */
  deterministicProbability?: boolean;
}

export interface TriggeredLorebookEntry {
  bookId: string;
  bookName?: string;
  entryKey: string;
  entry: LorebookEntry;
  /** True when activated by Constant strategy rather than keyword match */
  isConstant?: boolean;
  /** The exact primary keyword (or /regex/, or 'Sticky') that triggered this entry */
  matchedKeyword?: string;
  /** Keyword match score for Group Scoring */
  matchScore?: number;
  /** Source tier of the entry's lorebook */
  sourceTier?: LorebookSourceTier;
}

export interface LorebookScanResult {
  constantBefore: TriggeredLorebookEntry[];
  constantAfter: TriggeredLorebookEntry[];
  triggered: TriggeredLorebookEntry[];
  skippedByCooldown: string[];
  estimatedTokens: number;
  /** Updated per-entry Sticky / Cooldown timed effects state after this turn */
  nextTimedState: Record<string, LorebookEntryTimedState>;
  /** True if one or more triggered entries were dropped because World Info hit its token budget */
  budgetOverflow: boolean;
  /** Effective token budget applied to standard lorebooks */
  effectiveBudget: number;
}

function estimateTokens(text: string): number {
  // Blended heuristic for CJK + English (~2.5 chars/token conservative)
  return Math.ceil(text.length / 2.5);
}

function passesTriggerProbability(
  entry: LorebookEntry,
  entryKey: string,
  currentTurn: number,
  deterministic: boolean,
): boolean {
  const prob = entry.probability ?? 100;
  if (prob >= 100) return true;
  if (entry.useProbability === false) return true;
  if (prob <= 0) return false;
  if (deterministic) {
    // Stable pseudo-random 0..99 based on entryKey + turn so live preview doesn't flicker
    const hash = crypto.createHash('sha1').update(`${entryKey}:${currentTurn}`).digest();
    const roll = (hash[0] * 256 + hash[1]) % 100;
    return roll < prob;
  }
  return Math.random() * 100 < prob;
}

/**
 * SillyTavern-compatible World Info scanner with Global Activation Settings,
 * Stacked Lorebook Insertion Strategy, Timed Effects (Sticky / Cooldown / Delay / Trigger %),
 * Whole-Word Matching, Group Scoring, Min Activations, and Antigravity cooldown deduplication.
 */
export function scanLorebooks(
  lorebooks: Lorebook[],
  options: LorebookScanOptions,
): LorebookScanResult {
  const constantBefore: TriggeredLorebookEntry[] = [];
  const constantAfter: TriggeredLorebookEntry[] = [];
  const candidates: TriggeredLorebookEntry[] = [];
  const candidateKeys = new Set<string>();
  const skippedByCooldown: string[] = [];
  const hasGlobal = Boolean(options.globalSettings);
  const g = resolveWorldInfoGlobalSettings(options.globalSettings);
  const globalMatchDefaults = hasGlobal
    ? { caseSensitive: g.caseSensitive, matchWholeWords: g.matchWholeWords }
    : undefined;
  const timedIn = options.lorebookTimedState ?? {};
  const nextTimedState: Record<string, LorebookEntryTimedState> = {};
  for (const [k, v] of Object.entries(timedIn)) {
    // Retain still-active sticky or cooldown entries
    if (
      (v.stickyUntilTurn !== undefined && v.stickyUntilTurn >= options.currentTurn) ||
      (v.cooldownUntilTurn !== undefined && v.cooldownUntilTurn >= options.currentTurn)
    ) {
      nextTimedState[k] = { ...v };
    }
  }

  const defaultScanDepth = hasGlobal
    ? g.scanDepth
    : Math.max(1, ...lorebooks.map((b) => b.scanDepth || 4));

  const getSliceBuffer = (depth: number): string => {
    if (depth <= 0) return '';
    return options.recentMessages.slice(-depth).join('\n');
  };

  // Collect constants & currently Sticky entries first
  for (const book of lorebooks) {
    const sourceTier: LorebookSourceTier = options.bookSources?.[book.id] ?? 'global';
    for (const entry of book.entries) {
      if (!entry.enabled || !entry.content.trim()) continue;
      if (entry.delay && entry.delay > 0 && options.currentTurn < entry.delay) continue;
      const entryKey = `${book.id}:${entry.uid}`;

      if (entry.constant) {
        const item: TriggeredLorebookEntry = {
          bookId: book.id,
          bookName: book.name,
          entryKey,
          entry,
          isConstant: true,
          sourceTier,
        };
        if (entry.position === 'before_char') {
          constantBefore.push(item);
        } else {
          constantAfter.push(item);
        }
        continue;
      }

      // Sticky entry remains active automatically for N turns after trigger
      const tState = timedIn[entryKey];
      if (tState?.stickyUntilTurn !== undefined && tState.stickyUntilTurn >= options.currentTurn) {
        candidateKeys.add(entryKey);
        candidates.push({
          bookId: book.id,
          bookName: book.name,
          entryKey,
          entry,
          isConstant: false,
          matchedKeyword: `Sticky (until turn ${tState.stickyUntilTurn})`,
          matchScore: 100,
          sourceTier,
        });
      }
    }
  }

  // Iterative scan + recursive expansion
  const recursiveAllowed = hasGlobal ? g.recursiveScan : true;
  const maxSteps = !recursiveAllowed
    ? 1
    : hasGlobal
      ? g.maxRecursionSteps > 0
        ? g.maxRecursionSteps + 1
        : 6
      : Math.max(1, ...lorebooks.map((b) => (b.recursiveScanning ? b.maxRecursionSteps || 3 : 1)));

  const scanPass = (overrideDepth?: number) => {
    let recursionBuffer = '';
    for (let step = 0; step < maxSteps; step++) {
      let addedInStep = false;
      let recursionAdditions = '';

      for (const book of lorebooks) {
        if (step > 0 && !recursiveAllowed) continue;
        if (step > 0 && !hasGlobal && !book.recursiveScanning) continue;
        const sourceTier: LorebookSourceTier = options.bookSources?.[book.id] ?? 'global';

        for (const entry of book.entries) {
          if (!entry.enabled || entry.constant || !entry.content.trim()) continue;
          if (entry.delay && entry.delay > 0 && options.currentTurn < entry.delay) continue;
          if (step === 0 && entry.delayUntilRecursion) continue;
          if (step > 0 && entry.excludeRecursion) continue;

          const entryKey = `${book.id}:${entry.uid}`;
          if (candidateKeys.has(entryKey)) continue;

          // Entry-level per-entry Cooldown (Timed Effects)
          const tState = timedIn[entryKey];
          if (tState?.cooldownUntilTurn !== undefined && tState.cooldownUntilTurn >= options.currentTurn) {
            if (!skippedByCooldown.includes(entryKey)) skippedByCooldown.push(entryKey);
            continue;
          }

          const effectiveDepth =
            overrideDepth !== undefined
              ? overrideDepth
              : entry.scanDepth && entry.scanDepth > 0
                ? entry.scanDepth
                : defaultScanDepth;
          const entryBaseBuffer = getSliceBuffer(effectiveDepth);
          const haystack = step === 0 ? entryBaseBuffer : entryBaseBuffer + recursionBuffer;

          const hit = findMatchedKeyword(haystack, entry, globalMatchDefaults);
          if (hit !== null) {
            if (!passesTriggerProbability(entry, entryKey, options.currentTurn, Boolean(options.deterministicProbability))) {
              continue;
            }
            candidateKeys.add(entryKey);
            candidates.push({
              bookId: book.id,
              bookName: book.name,
              entryKey,
              entry,
              isConstant: false,
              matchedKeyword: hit.keyword,
              matchScore: hit.score,
              sourceTier,
            });
            addedInStep = true;
            if (!entry.preventRecursion) {
              recursionAdditions += '\n' + entry.content;
            }
          }
        }
      }

      if (!addedInStep || !recursionAdditions) break;
      recursionBuffer += recursionAdditions;
    }
  };

  scanPass();

  // SillyTavern Min Activations: if fewer than minActivations matched, scan deeper up to maxDepth
  if (hasGlobal && g.minActivations > 0 && candidates.length < g.minActivations) {
    const hardLimit =
      g.maxDepth > 0 ? Math.min(options.recentMessages.length, g.maxDepth) : options.recentMessages.length;
    for (let d = defaultScanDepth + 1; d <= hardLimit && candidates.length < g.minActivations; d++) {
      scanPass(d);
    }
  }

  // Sort candidates according to Insertion Strategy + optional Group Scoring + Order descending
  const tierRank = (tier?: LorebookSourceTier): number => {
    if (!hasGlobal || g.insertionStrategy === 'sorted_evenly') return 0;
    if (g.insertionStrategy === 'character_first') {
      return tier === 'character' ? 0 : tier === 'chat' ? 1 : 2;
    }
    // global_first
    return tier === 'global' ? 0 : tier === 'chat' ? 1 : 2;
  };
  candidates.sort((a, b) => {
    const tDiff = tierRank(a.sourceTier) - tierRank(b.sourceTier);
    if (tDiff !== 0) return tDiff;
    if (hasGlobal && g.useGroupScoring) {
      const sDiff = (b.matchScore ?? 0) - (a.matchScore ?? 0);
      if (sDiff !== 0) return sDiff;
    }
    return b.entry.order - a.entry.order;
  });

  // Isolate structured TableDB virtual lorebook budget from standard card/external lorebooks
  // so high-order DB rows (10000+) never inflate card budgets or starve card green-light entries.
  const standardBooks = lorebooks.filter((b) => !b.id.startsWith('table-db-'));
  const tableDbBooks = lorebooks.filter((b) => b.id.startsWith('table-db-'));

  let standardBudget: number;
  if (options.tokenBudgetOverride !== undefined) {
    standardBudget = options.tokenBudgetOverride;
  } else if (hasGlobal && (g.contextPercent > 0 || g.budgetCap > 0)) {
    const pctCap =
      g.contextPercent > 0 && options.availableContextSize && options.availableContextSize > 0
        ? Math.max(256, Math.floor((options.availableContextSize * g.contextPercent) / 100))
        : Number.POSITIVE_INFINITY;
    const hardCap = g.budgetCap > 0 ? g.budgetCap : Number.POSITIVE_INFINITY;
    const resolved = Math.min(pctCap, hardCap);
    standardBudget = Number.isFinite(resolved)
      ? resolved
      : Math.max(512, ...(standardBooks.length > 0 ? standardBooks : lorebooks).map((b) => b.tokenBudget || 2048));
  } else {
    standardBudget = Math.max(
      512,
      ...(standardBooks.length > 0 ? standardBooks : lorebooks).map((b) => b.tokenBudget || 2048),
    );
  }
  const tableDbBudget =
    options.tokenBudgetOverride ??
    Math.max(2048, ...tableDbBooks.map((b) => b.tokenBudget || 16384));

  const triggered: TriggeredLorebookEntry[] = [];
  let usedStandardTokens = 0;
  let usedTableDbTokens = 0;
  let triggeredStandardCount = 0;
  let triggeredTableDbCount = 0;
  let budgetOverflow = false;

  for (const item of candidates) {
    const isAlreadySticky =
      timedIn[item.entryKey]?.stickyUntilTurn !== undefined &&
      timedIn[item.entryKey]!.stickyUntilTurn! >= options.currentTurn;
    const lastTurn = options.injectedLorebookTurns[item.entryKey];
    if (
      !isAlreadySticky &&
      lastTurn !== undefined &&
      options.cooldownTurns > 0 &&
      options.currentTurn - lastTurn < options.cooldownTurns
    ) {
      skippedByCooldown.push(item.entryKey);
      continue;
    }

    const cost = estimateTokens(item.entry.content);
    const isTableDb = item.bookId.startsWith('table-db-');
    if (isTableDb) {
      if (triggeredTableDbCount > 0 && usedTableDbTokens + cost > tableDbBudget) {
        continue;
      }
      triggered.push(item);
      usedTableDbTokens += cost;
      triggeredTableDbCount += 1;
    } else {
      if (triggeredStandardCount > 0 && usedStandardTokens + cost > standardBudget) {
        budgetOverflow = true;
        continue;
      }
      triggered.push(item);
      usedStandardTokens += cost;
      triggeredStandardCount += 1;
    }

    // Record Timed Effects (Sticky / Cooldown) when freshly triggered
    if (!isAlreadySticky) {
      const stickyTurns = item.entry.sticky ?? 0;
      const cdTurns = item.entry.cooldown ?? 0;
      if (stickyTurns > 0 || cdTurns > 0) {
        const stickyUntil = stickyTurns > 0 ? options.currentTurn + stickyTurns : undefined;
        const cooldownBase = stickyUntil ?? options.currentTurn;
        const cooldownUntil = cdTurns > 0 ? cooldownBase + cdTurns : undefined;
        nextTimedState[item.entryKey] = {
          ...(stickyUntil !== undefined ? { stickyUntilTurn: stickyUntil } : {}),
          ...(cooldownUntil !== undefined ? { cooldownUntilTurn: cooldownUntil } : {}),
        };
      }
    }
  }

  return {
    constantBefore,
    constantAfter,
    triggered,
    skippedByCooldown,
    estimatedTokens: usedStandardTokens + usedTableDbTokens,
    nextTimedState,
    budgetOverflow,
    effectiveBudget: standardBudget,
  };
}

/**
 * Resolves the stacked World Info books active for a character + chat/branch + global configuration,
 * deduplicating by book ID and tagging each book's source tier ('character' | 'chat' | 'global').
 */
export function resolveStackedLorebooks(params: {
  card: CharacterCard | null;
  config: TavernConfig;
  storyKey: string;
  getLorebook: (id: string) => Lorebook | null;
}): {
  lorebooks: Lorebook[];
  bookSources: Record<string, LorebookSourceTier>;
} {
  const { card, config, storyKey, getLorebook } = params;
  const seen = new Set<string>();
  const lorebooks: Lorebook[] = [];
  const bookSources: Record<string, LorebookSourceTier> = {};

  if (card?.embeddedLorebook) {
    seen.add(card.embeddedLorebook.id);
    bookSources[card.embeddedLorebook.id] = 'character';
  }

  const pushId = (id: string | undefined, tier: LorebookSourceTier) => {
    if (!id || seen.has(id)) return;
    const book = getLorebook(id);
    if (!book) return;
    seen.add(book.id);
    lorebooks.push(book);
    bookSources[book.id] = tier;
  };

  // 1. Character-linked Primary + Additional Lorebooks
  if (card) {
    pushId(card.primaryLorebookId, 'character');
    for (const id of card.additionalLorebookIds ?? []) {
      pushId(id, 'character');
    }
  }

  // 2. Chat / Branch-linked Lorebooks
  for (const id of config.chatLorebookIds?.[storyKey] ?? []) {
    pushId(id, 'chat');
  }

  // 3. Global World Info books ("Active World(s) for all chats")
  for (const id of config.activeLorebookIds ?? []) {
    pushId(id, 'global');
  }

  return { lorebooks, bookSources };
}

/**
 * Merges multiple standalone Lorebooks into a single combined Lorebook with unique UIDs,
 * sorted deterministically by Insertion Order.
 */
export function mergeLorebooks(books: ReadonlyArray<Lorebook>, name: string): Lorebook {
  const mergedName = name.trim() || `Merged World Info (${books.length} books)`;
  const mergedEntries: LorebookEntry[] = [];
  let nextUid = 0;

  for (const book of books) {
    for (const entry of book.entries) {
      const uidStr = String(nextUid++);
      mergedEntries.push({
        ...structuredClone(entry),
        uid: uidStr,
        nativeKey: uidStr,
        nativeFields: undefined,
      });
    }
  }

  return {
    id: slugifyId(mergedName),
    name: mergedName,
    description: `Merged from ${books.map((b) => b.name).join(', ')}`,
    scanDepth: Math.max(4, ...books.map((b) => b.scanDepth || 4)),
    tokenBudget: Math.max(2048, ...books.map((b) => b.tokenBudget || 2048)),
    recursiveScanning: books.some((b) => b.recursiveScanning),
    maxRecursionSteps: Math.max(3, ...books.map((b) => b.maxRecursionSteps || 3)),
    entries: sortEntriesByOrder(mergedEntries),
    importedAt: new Date().toISOString(),
  };
}

/**
 * Groups activated Outlet entries (position 7) by `outletName`, sorted by Insertion Order ascending
 * and joined with newlines. Outlet entries are never auto-injected anywhere else; their text only
 * appears where `{{outlet::Name}}` is used in a Preset prompt or the Author's Note.
 * `render` lets callers run EJS/macros per entry before joining.
 */
export function groupOutletEntries(
  items: ReadonlyArray<TriggeredLorebookEntry>,
  render: (content: string) => string = (s) => s,
): Record<string, string> {
  const groups = new Map<string, TriggeredLorebookEntry[]>();
  for (const item of items) {
    if (item.entry.position !== 'outlet') continue;
    const name = (item.entry.outletName ?? '').trim();
    if (!name) continue;
    const list = groups.get(name) ?? [];
    list.push(item);
    groups.set(name, list);
  }
  const out: Record<string, string> = {};
  for (const [name, list] of groups) {
    const text = [...list]
      .sort((a, b) => a.entry.order - b.entry.order)
      .map((x) => render(x.entry.content).trim())
      .filter(Boolean)
      .join('\n');
    if (text) out[name] = text;
  }
  return out;
}

/** Every distinct outlet name defined across the given lorebooks (for UI autocomplete). */
export function collectOutletNames(lorebooks: ReadonlyArray<Lorebook | undefined | null>): string[] {
  const names = new Set<string>();
  for (const book of lorebooks) {
    for (const e of book?.entries ?? []) {
      const n = e.outletName?.trim();
      if (n) names.add(n);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * Idempotent migration for already-imported cards & standalone lorebooks:
 * - Re-applies SillyTavern V2/V3 `entry.extensions.*` (`position`, `outlet_name`, `depth`, `role`,
 *   `selectiveLogic`, `match_whole_words`, `case_sensitive`) when raw extension fields exist in `nativeFields`.
 * - Unescapes any double-escaped literal `\n` or `\"` in World Info content.
 */
export function migrateLorebookV3Extensions(book: Lorebook): { book: Lorebook; changed: boolean } {
  let changed = false;
  const nextEntries = book.entries.map((entry) => {
    let entryChanged = false;
    const next: LorebookEntry = { ...entry };
    const native = entry.nativeFields;
    const ext =
      native?.extensions && typeof native.extensions === 'object' && !Array.isArray(native.extensions)
        ? (native.extensions as Record<string, unknown>)
        : null;

    if (ext) {
      if (ext.position !== undefined && ext.position !== null) {
        const extPos = mapLorebookPosition(ext.position);
        if (extPos !== next.position) {
          next.position = extPos;
          entryChanged = true;
        }
      }
      const extOutlet =
        (typeof ext.outlet_name === 'string' && ext.outlet_name.trim() ? ext.outlet_name.trim() : undefined) ??
        (typeof ext.outletName === 'string' && ext.outletName.trim() ? ext.outletName.trim() : undefined);
      if (extOutlet && extOutlet !== next.outletName) {
        next.outletName = extOutlet;
        entryChanged = true;
      }
      const extDepth = readExtensionNumber(ext.depth);
      if (extDepth !== undefined && extDepth !== next.depth) {
        next.depth = extDepth;
        entryChanged = true;
      }
      if (ext.role !== undefined && ext.role !== null) {
        const extRole = mapRole(ext.role);
        if (extRole !== next.role) {
          next.role = extRole;
          entryChanged = true;
        }
      }
      const extLogicRaw = readExtensionNumber(ext.selectiveLogic ?? ext.selective_logic);
      if (extLogicRaw !== undefined) {
        const extLogic: 0 | 1 | 2 | 3 =
          extLogicRaw === 1 || extLogicRaw === 2 || extLogicRaw === 3 ? extLogicRaw : 0;
        if (extLogic !== next.selectiveLogic) {
          next.selectiveLogic = extLogic;
          entryChanged = true;
        }
      }
      const extWhole = pickOptionalBool(ext.match_whole_words, ext.matchWholeWords);
      if (extWhole !== undefined && extWhole !== next.matchWholeWords) {
        next.matchWholeWords = extWhole;
        entryChanged = true;
      }
      const extCase = pickOptionalBool(ext.case_sensitive, ext.caseSensitive);
      if (extCase !== undefined && extCase !== next.caseSensitive) {
        next.caseSensitive = extCase;
        entryChanged = true;
      }
    }

    const unescaped = unescapeDoubleEscapedLoreContent(next.content);
    if (unescaped !== next.content) {
      next.content = unescaped;
      entryChanged = true;
    }

    if (entryChanged) {
      changed = true;
      return next;
    }
    return entry;
  });

  return changed ? { book: { ...book, entries: nextEntries }, changed: true } : { book, changed: false };
}
