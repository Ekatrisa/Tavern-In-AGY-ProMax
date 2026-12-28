import crypto from 'node:crypto';
import type { Preset, PresetPromptItem, RegexScript } from './types.js';
import { evaluateMacros, type MacroContext } from './macro-engine.js';
import { estimateTokens } from './tokenizer.js';
import {
  extractExtensionTavernHelperScripts,
  extractOriginsFromText,
} from './card-parser.js';
import { isRegexImportJson } from './regex-parser.js';
import { isHelperScriptImportJson, parseRegexPlacement } from './tavern-helper-compat.js';
import { normalizeLineEndings, normalizePayloadText } from './text-normalize.js';

/** Canonical SillyTavern Chat Completion system markers in default prompt order. */
export const SYSTEM_MARKER_DEFS: ReadonlyArray<{ identifier: string; name: string }> = [
  { identifier: 'worldInfoBefore', name: 'Lorebook Before' },
  { identifier: 'personaDescription', name: 'Persona Description' },
  { identifier: 'charDescription', name: 'Char Description' },
  { identifier: 'charPersonality', name: 'Char Personality' },
  { identifier: 'scenario', name: 'Scenario' },
  { identifier: 'worldInfoAfter', name: 'Lorebook After' },
  { identifier: 'dialogueExamples', name: 'Chat Examples' },
  { identifier: 'chatHistory', name: 'Chat History' },
  { identifier: 'aiLoreNotebook', name: 'AI Lore Notebook' },
];

export const SYSTEM_MARKER_MAP: ReadonlyMap<string, string> = new Map(
  SYSTEM_MARKER_DEFS.map((m) => [m.identifier, m.name]),
);

function makeSystemMarkerItem(identifier: string, enabled = true): PresetPromptItem {
  return {
    identifier,
    name: SYSTEM_MARKER_MAP.get(identifier) ?? identifier,
    role: 'system',
    content: '',
    enabled,
    marker: true,
    injectionPosition: 0,
    injectionDepth: identifier === 'aiLoreNotebook' ? 1 : 4,
    injectionOrder: 100,
    isSectionHeader: false,
  };
}

/**
 * Ensures all 8 SillyTavern pinned system markers are present in a preset's prompt list
 * (upgrading any known marker identifier to `marker: true` and inserting missing markers
 * in their canonical ST order before `chatHistory`, preserving existing prompt order).
 */
export function ensureSystemMarkers(prompts: ReadonlyArray<PresetPromptItem>): PresetPromptItem[] {
  const normalized: PresetPromptItem[] = prompts.map((p) => {
    if (SYSTEM_MARKER_MAP.has(p.identifier)) {
      return {
        ...p,
        name: p.name?.trim() ? p.name : SYSTEM_MARKER_MAP.get(p.identifier)!,
        marker: true,
        isSectionHeader: false,
      };
    }
    return p;
  });

  const existingIds = new Set(normalized.map((p) => p.identifier));
  const missingBeforeHistory = SYSTEM_MARKER_DEFS.filter(
    (m) => m.identifier !== 'chatHistory' && m.identifier !== 'aiLoreNotebook' && !existingIds.has(m.identifier),
  );
  const missingChatHistory = !existingIds.has('chatHistory');
  const missingAiLoreNotebook = !existingIds.has('aiLoreNotebook');
  if (missingBeforeHistory.length === 0 && !missingChatHistory && !missingAiLoreNotebook) {
    return normalized;
  }

  const out = [...normalized];
  let historyIdx = out.findIndex((p) => p.identifier === 'chatHistory');
  if (historyIdx === -1) {
    out.push(makeSystemMarkerItem('chatHistory', true));
    historyIdx = out.length - 1;
  }
  if (missingBeforeHistory.length > 0) {
    out.splice(
      historyIdx,
      0,
      ...missingBeforeHistory.map((m) => makeSystemMarkerItem(m.identifier, true)),
    );
    historyIdx += missingBeforeHistory.length;
  }
  // Place `📌 AI Lore Notebook` immediately BELOW `📌 Chat History` by default so updating it
  // NEVER invalidates the 130k+ Chat History KV prefix cache above it.
  if (missingAiLoreNotebook) {
    out.splice(historyIdx + 1, 0, makeSystemMarkerItem('aiLoreNotebook', true));
  }
  return out;
}

const SAMPLING_KEYS = [
  'temperature',
  'temp_openai',
  'top_p',
  'top_p_openai',
  'top_k',
  'top_k_openai',
  'top_a',
  'top_a_openai',
  'min_p',
  'min_p_openai',
  'frequency_penalty',
  'freq_pen_openai',
  'presence_penalty',
  'pres_pen_openai',
  'repetition_penalty',
  'repetition_penalty_openai',
  'openai_max_context',
  'openai_max_tokens',
  'seed',
  'n',
  'stream_openai',
  'squash_system_messages',
  'reasoning_effort',
  'show_thoughts',
  'request_images',
  'function_calling',
  'enable_web_search',
  'image_inlining',
  'inline_image_quality',
  'video_inlining',
  'names_behavior',
  'wrap_in_quotes',
  'top_k_openai',
  'max_context_unlocked',
  'continue_prefill',
  'assistant_prefill',
];

function slugifyId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const hash = crypto.createHash('sha1').update(name + Date.now()).digest('hex').slice(0, 6);
  return `${base || 'preset'}-${hash}`;
}

export function parsePresetJson(
  raw: unknown,
  opts?: { name?: string; id?: string },
): Preset {
  if (isRegexImportJson(raw)) {
    throw new Error('这是独立正则 JSON，请使用「导入正则 JSON」。');
  }
  if (isHelperScriptImportJson(raw)) {
    throw new Error('这是独立酒馆助手脚本 JSON，请使用「导入助手脚本 JSON」。');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Preset JSON must be an object');
  }

  const obj = raw as Record<string, unknown>;
  const rawPrompts = Array.isArray(obj.prompts)
    ? obj.prompts.filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object' && !Array.isArray(p))
    : [];
  const promptMap = new Map<string, Record<string, unknown>>();
  for (const p of rawPrompts) {
    if (typeof p.identifier === 'string') {
      promptMap.set(p.identifier, p);
    }
  }

  // Pick canonical prompt_order (character_id 100001 is ST's global default, otherwise non-empty last)
  const promptOrders = Array.isArray(obj.prompt_order)
    ? obj.prompt_order.filter((po): po is Record<string, unknown> => Boolean(po) && typeof po === 'object' && !Array.isArray(po))
    : [];
  const targetOrderObj =
    promptOrders.find((po) => po.character_id === 100001 && Array.isArray(po.order) && po.order.length > 0) ??
    [...promptOrders].reverse().find((po) => Array.isArray(po.order) && po.order.length > 0) ??
    promptOrders[promptOrders.length - 1];
  const orderEntries = Array.isArray(targetOrderObj?.order)
    ? targetOrderObj.order.filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object' && !Array.isArray(e))
    : [];

  const ordered: PresetPromptItem[] = [];
  const seen = new Set<string>();

  const toItem = (p: Record<string, unknown>, enabledOverride?: boolean, unused?: boolean): PresetPromptItem => {
    const identifier = String(p.identifier ?? '');
    const content = typeof p.content === 'string' ? normalizeLineEndings(p.content) : '';
    const isKnownMarker = SYSTEM_MARKER_MAP.has(identifier);
    const marker = Boolean(p.marker) || isKnownMarker;
    const roleRaw = String(p.role ?? 'system');
    const role: 'system' | 'user' | 'assistant' =
      roleRaw === 'user' || roleRaw === 'assistant' ? roleRaw : 'system';
    const extraObj = p.extra && typeof p.extra === 'object' && !Array.isArray(p.extra)
      ? { ...(p.extra as Record<string, unknown>) }
      : undefined;
    const rawName = typeof p.name === 'string' && p.name.trim() ? p.name : undefined;
    return {
      identifier,
      name: rawName ?? SYSTEM_MARKER_MAP.get(identifier) ?? (identifier || 'Untitled'),
      role,
      content,
      enabled: enabledOverride !== undefined ? enabledOverride : p.enabled !== false,
      marker,
      injectionPosition: typeof p.injection_position === 'number' ? p.injection_position : 0,
      injectionDepth: typeof p.injection_depth === 'number' ? p.injection_depth : 4,
      injectionOrder: typeof p.injection_order === 'number' ? p.injection_order : 100,
      isSectionHeader: !marker && content.trim().length === 0,
      forbidOverrides: Boolean(p.forbid_overrides),
      ...(unused ? { unused: true } : {}),
      ...(extraObj && Object.keys(extraObj).length > 0 ? { extra: extraObj } : {}),
    };
  };

  for (const entry of orderEntries) {
    const ident = typeof entry.identifier === 'string' ? entry.identifier : '';
    if (!ident) continue;
    const p = promptMap.get(ident);
    if (!p) {
      // SillyTavern presets often omit stub objects for built-in markers in `prompts[]`
      // while referencing them in `prompt_order`. Synthesize the marker in its exact position.
      if (SYSTEM_MARKER_MAP.has(ident) && !seen.has(ident)) {
        seen.add(ident);
        ordered.push(makeSystemMarkerItem(ident, Boolean(entry.enabled)));
      }
      continue;
    }
    seen.add(ident);
    ordered.push(toItem(p, Boolean(entry.enabled), false));
  }

  // Append any prompts not referenced in prompt_order so nothing is lost.
  // When a prompt_order exists, unreferenced prompts belong to `prompts_unused` and stay disabled.
  for (const p of rawPrompts) {
    const ident = typeof p.identifier === 'string' ? p.identifier : '';
    if (!ident || seen.has(ident)) continue;
    ordered.push(toItem(p, orderEntries.length > 0 ? false : undefined, orderEntries.length > 0));
  }

  // Fallback for legacy / simplified presets without `prompts` array
  if (ordered.length === 0) {
    const legacyFields: Array<{ key: string; name: string; afterHistory?: boolean }> = [
      { key: 'main_prompt', name: 'Main Prompt' },
      { key: 'system_prompt', name: 'System Prompt' },
      { key: 'nsfw_prompt', name: 'Auxiliary Prompt' },
      { key: 'jailbreak_prompt', name: 'Post-History Instructions', afterHistory: true },
    ];
    let insertedHistoryMarker = false;
    for (const lf of legacyFields) {
      const val = obj[lf.key];
      if (typeof val === 'string' && val.trim()) {
        if (lf.afterHistory && !insertedHistoryMarker) {
          ordered.push({
            identifier: 'chatHistory',
            name: 'Chat History',
            role: 'system',
            content: '',
            enabled: true,
            marker: true,
            injectionPosition: 0,
            injectionDepth: 4,
            injectionOrder: 100,
            isSectionHeader: false,
          });
          insertedHistoryMarker = true;
        }
        ordered.push({
          identifier: lf.key,
          name: lf.name,
          role: 'system',
          content: val,
          enabled: true,
          marker: false,
          injectionPosition: 0,
          injectionDepth: 4,
          injectionOrder: 100,
          isSectionHeader: false,
        });
      }
    }
  }

  // Extract extensions.regex_scripts (including minDepth / maxDepth / substituteRegex)
  const regexScripts: RegexScript[] = [];
  const origins = new Set<string>();
  const ext = obj.extensions as Record<string, unknown> | undefined;
  const parseOptionalDepth = (v: unknown): number | null => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v.trim());
      if (Number.isFinite(n)) return n;
    }
    return null;
  };
  if (ext && Array.isArray(ext.regex_scripts)) {
    for (const rs of ext.regex_scripts as Array<unknown>) {
      if (!rs || typeof rs !== 'object' || Array.isArray(rs)) continue;
      const rx = rs as Record<string, unknown>;
      const replaceString = normalizeLineEndings(String(rx.replaceString ?? ''));
      extractOriginsFromText(replaceString, origins);
      regexScripts.push({
        id: typeof rx.id === 'string' ? rx.id : undefined,
        scriptName: String(rx.scriptName ?? 'Unnamed Regex'),
        findRegex: String(rx.findRegex ?? ''),
        replaceString,
        disabled: Boolean(rx.disabled),
        placement: parseRegexPlacement(rx.placement),
        trimStrings: Array.isArray(rx.trimStrings) ? rx.trimStrings.map(String) : undefined,
        markdownOnly: Boolean(rx.markdownOnly),
        promptOnly: Boolean(rx.promptOnly),
        runOnEdit: Boolean(rx.runOnEdit),
        minDepth: parseOptionalDepth(rx.minDepth),
        maxDepth: parseOptionalDepth(rx.maxDepth),
        substituteRegex: typeof rx.substituteRegex === 'number' ? rx.substituteRegex : 0,
      });
    }
  }

  const tavernHelperScripts = extractExtensionTavernHelperScripts(ext, origins);

  // Preserve arbitrary custom extensions keys (and tavern_helper.variables) without duplicating scripts/regex_scripts
  let preservedExtensions: Record<string, unknown> | undefined;
  if (ext && typeof ext === 'object' && !Array.isArray(ext)) {
    const extraExt: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(ext)) {
      if (
        k === 'regex_scripts' ||
        k === 'tavern_helper' ||
        k === 'TavernHelper' ||
        k === 'TavernHelper_scripts' ||
        k === 'tavern_helper_scripts'
      ) continue;
      extraExt[k] = v;
    }
    const rawTh = ext.tavern_helper ?? ext.TavernHelper;
    if (Array.isArray(rawTh)) {
      const varsTuple = rawTh.find(
        (entry) =>
          Array.isArray(entry) &&
          entry[0] === 'variables' &&
          entry[1] &&
          typeof entry[1] === 'object' &&
          !Array.isArray(entry[1]),
      ) as [string, Record<string, unknown>] | undefined;
      if (varsTuple) {
        extraExt.tavern_helper = { variables: { ...varsTuple[1] } };
      }
    } else if (rawTh && typeof rawTh === 'object') {
      const thObj = rawTh as Record<string, unknown>;
      if (thObj.variables && typeof thObj.variables === 'object' && !Array.isArray(thObj.variables)) {
        extraExt.tavern_helper = { variables: { ...(thObj.variables as Record<string, unknown>) } };
      }
    }
    if (Object.keys(extraExt).length > 0) preservedExtensions = extraExt;
  }

  const samplingMeta: Record<string, unknown> = {};
  for (const key of SAMPLING_KEYS) {
    if (key in obj) samplingMeta[key] = obj[key];
  }

  const name = opts?.name ?? 'Imported Preset';

  return {
    id: opts?.id ?? slugifyId(name),
    name,
    prompts: ordered,
    regexScripts,
    ...(preservedExtensions ? { extensions: preservedExtensions } : {}),
    resourceOrigins: origins.size ? [...origins] : undefined,
    tavernHelperScripts: tavernHelperScripts.length > 0 ? tavernHelperScripts : undefined,
    samplingMeta,
    importedAt: new Date().toISOString(),
  };
}

export interface PresetSlots {
  worldInfoBefore?: string;
  personaDescription?: string;
  charDescription?: string;
  charPersonality?: string;
  scenario?: string;
  worldInfoAfter?: string;
  dialogueExamples?: string;
  aiLoreNotebook?: string;
}

export interface CompilePresetOptions {
  /** Optional EJS template renderer executed before macro evaluation on every prompt block */
  ejsRender?: (raw: string) => string;
}

export interface PositionedPromptBlock {
  text: string;
  depth: number;
  role: 'system' | 'user' | 'assistant';
  order: number;
  seq: number;
  identifier?: string;
  name?: string;
  source?: 'preset' | 'world_info' | 'script';
  isOutletOnly?: boolean;
  outletNames?: string[];
}

export interface CompiledPresetEntry {
  identifier: string;
  name: string;
  role: 'system' | 'user' | 'assistant';
  text: string;
  marker?: boolean;
  isOutletOnly?: boolean;
  outletNames?: string[];
}

const OUTLET_MACRO_RE = /\{\{outlet::([^}]+)\}\}/gi;

function analyzeOutletContent(raw: string): { isOutletOnly: boolean; outletNames: string[] } {
  const outletNames: string[] = [];
  OUTLET_MACRO_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = OUTLET_MACRO_RE.exec(raw)) !== null) {
    const n = m[1].trim();
    if (n) outletNames.push(n);
  }
  if (outletNames.length === 0) return { isOutletOnly: false, outletNames };
  const remainder = raw
    .replace(/\{\{\/\/[\s\S]*?\}\}/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(OUTLET_MACRO_RE, '')
    .trim();
  return { isOutletOnly: remainder.length === 0, outletNames };
}

const IN_CHAT_ROLE_RANK: Record<'user' | 'assistant' | 'system', number> = {
  user: 0,
  assistant: 1,
  system: 2,
};

/**
 * SillyTavern official in-chat depth sorting rule:
 * 1. `depth` descending (deeper blocks first; depth 1 before user input, depth 0 after user input)
 * 2. Hard role grouping at the same depth: `user` -> `assistant` -> `system`
 * 3. `order` (`injection_order`) ascending within the same role
 * 4. Original insertion sequence ascending for stability
 */
export function compareInChatDepthBlocks(
  a: PositionedPromptBlock,
  b: PositionedPromptBlock,
): number {
  if (b.depth !== a.depth) return b.depth - a.depth;
  const roleDiff = IN_CHAT_ROLE_RANK[a.role] - IN_CHAT_ROLE_RANK[b.role];
  if (roleDiff !== 0) return roleDiff;
  if (a.order !== b.order) return a.order - b.order;
  return a.seq - b.seq;
}

export interface CompiledPreset {
  staticText: string;
  /** Relative blocks before `chatHistory`, with their roles, for Squash System Messages handling */
  staticEntries: CompiledPresetEntry[];
  postHistoryText: string;
  /** Structured In-Chat (`injection_position === 1`) blocks sorted by official ST depth/role/order rules */
  depthBlocks: PositionedPromptBlock[];
  /** Relative (`injection_position === 0`) blocks positioned after `chatHistory` (PHI / JB / Prefill) */
  trailingPostBlocks: string[];
  /** Structured metadata for trailing relative blocks positioned after `chatHistory` */
  trailingPostEntries: CompiledPresetEntry[];
  /** Rendered token estimate per prompt identifier (post-macro; 0 when the block resolved empty) */
  blockTokens: Record<string, number>;
  variables: Record<string, string>;
  stats: {
    enabledCount: number;
    staticBlockCount: number;
    postHistoryBlockCount: number;
    prefillCount: number;
    staticChars: number;
    postHistoryChars: number;
  };
}

/**
 * Evaluates a parsed Preset in strict prompt_order sequence:
 * - Items before `chatHistory` (and injectionPosition === 0) compile into `staticText` (L1 SessionStart)
 * - Items with `injectionPosition === 1` compile into `depthBlocks`, ordered by `depth` desc,
 *   role (`user` -> `assistant` -> `system`), and `injectionOrder` asc.
 * - Relative items after `chatHistory` compile into `trailingPostBlocks` (placed AFTER depth 0 blocks).
 * - Enabled `role: "assistant"` items after `chatHistory` are bridged as structured continuation anchors.
 * - `setvar` / `getvar` state and optional EJS rendering flow seamlessly from top to bottom.
 */
export function compilePreset(
  preset: Preset,
  ctx: MacroContext,
  slots: PresetSlots = {},
  options: CompilePresetOptions = {},
): CompiledPreset {
  const staticBlocks: string[] = [];
  const staticEntries: CompiledPreset['staticEntries'] = [];
  const depthBlocks: PositionedPromptBlock[] = [];
  const trailingPostBlocks: string[] = [];
  const trailingPostEntries: CompiledPreset['trailingPostEntries'] = [];
  const blockTokens: Record<string, number> = {};

  let afterChatHistory = false;
  let enabledCount = 0;
  let prefillCount = 0;
  let seq = 0;

  const renderBlock = (raw: string): string => {
    const afterEjs = options.ejsRender ? options.ejsRender(raw) : raw;
    return normalizePayloadText(evaluateMacros(afterEjs, ctx)).trim();
  };

  for (const item of preset.prompts) {
    if (!item.enabled || item.unused) continue;
    enabledCount += 1;

    if (item.marker) {
      if (item.identifier === 'chatHistory') {
        afterChatHistory = true;
        continue;
      }

      const slotValue = resolveSlot(item.identifier, slots);
      blockTokens[item.identifier] = 0;
      if (slotValue && slotValue.trim().length > 0) {
        const renderedSlot = renderBlock(slotValue);
        if (renderedSlot) {
          blockTokens[item.identifier] = estimateTokens(renderedSlot);
          const markerRole: 'system' | 'user' | 'assistant' = item.role || 'system';
          const markerName = item.name || SYSTEM_MARKER_MAP.get(item.identifier) || item.identifier;
          if (item.injectionPosition === 1) {
            depthBlocks.push({
              text: formatRoleTaggedBlock(markerRole, renderedSlot, false),
              depth: item.injectionDepth ?? 0,
              role: markerRole,
              order: item.injectionOrder ?? 100,
              seq: seq++,
              identifier: item.identifier,
              name: markerName,
              source: 'preset',
            });
          } else {
            const slotEntry: CompiledPresetEntry = {
              identifier: item.identifier,
              name: markerName,
              role: markerRole,
              text: renderedSlot,
              marker: true,
            };
            if (afterChatHistory) {
              trailingPostBlocks.push(renderedSlot);
              trailingPostEntries.push(slotEntry);
            } else {
              staticBlocks.push(renderedSlot);
              staticEntries.push(slotEntry);
            }
          }
        }
      }
      continue;
    }

    if (item.isSectionHeader) {
      continue;
    }

    const rendered = renderBlock(item.content);
    blockTokens[item.identifier] = rendered ? estimateTokens(rendered) : 0;
    // SillyTavern omits prompt blocks that resolve to empty/whitespace after macro expansion
    // (e.g. a block containing only {{outlet::Dynamic}} when no Dynamic entries triggered).
    if (!rendered) continue;

    const outletInfo = analyzeOutletContent(item.content);

    if (item.injectionPosition === 1) {
      depthBlocks.push({
        text: formatRoleTaggedBlock(item.role, rendered, false),
        depth: item.injectionDepth,
        role: item.role,
        order: item.injectionOrder,
        seq: seq++,
        identifier: item.identifier,
        name: item.name || item.identifier,
        source: 'preset',
        isOutletOnly: outletInfo.isOutletOnly,
        outletNames: outletInfo.outletNames.length > 0 ? outletInfo.outletNames : undefined,
      });
    } else if (afterChatHistory) {
      if (item.role === 'assistant') {
        prefillCount += 1;
        const txt = formatRoleTaggedBlock('assistant', rendered, true);
        trailingPostBlocks.push(txt);
        trailingPostEntries.push({
          identifier: item.identifier,
          name: item.name || item.identifier,
          role: 'assistant',
          text: txt,
          isOutletOnly: outletInfo.isOutletOnly,
          outletNames: outletInfo.outletNames.length > 0 ? outletInfo.outletNames : undefined,
        });
      } else {
        const txt = formatRoleTaggedBlock(item.role, rendered, false);
        trailingPostBlocks.push(txt);
        trailingPostEntries.push({
          identifier: item.identifier,
          name: item.name || item.identifier,
          role: item.role,
          text: txt,
          isOutletOnly: outletInfo.isOutletOnly,
          outletNames: outletInfo.outletNames.length > 0 ? outletInfo.outletNames : undefined,
        });
      }
    } else {
      staticBlocks.push(rendered);
      staticEntries.push({
        identifier: item.identifier,
        name: item.name || item.identifier,
        role: item.role,
        text: rendered,
        isOutletOnly: outletInfo.isOutletOnly,
        outletNames: outletInfo.outletNames.length > 0 ? outletInfo.outletNames : undefined,
      });
    }
  }

  // Official ST order: depth desc -> role (user -> assistant -> system) -> order asc -> seq asc
  depthBlocks.sort(compareInChatDepthBlocks);

  const postHistoryBlocks = [...depthBlocks.map((b) => b.text), ...trailingPostBlocks];
  const staticText = staticBlocks.join('\n\n');
  const postHistoryText = postHistoryBlocks.join('\n\n');

  return {
    staticText,
    staticEntries,
    postHistoryText,
    depthBlocks,
    trailingPostBlocks,
    trailingPostEntries,
    blockTokens,
    variables: { ...ctx.vars },
    stats: {
      enabledCount,
      staticBlockCount: staticBlocks.length,
      postHistoryBlockCount: postHistoryBlocks.length,
      prefillCount,
      staticChars: staticText.length,
      postHistoryChars: postHistoryText.length,
    },
  };
}

function formatRoleTaggedBlock(
  _role: 'system' | 'user' | 'assistant',
  rendered: string,
  _isAfterHistoryPrefill: boolean,
): string {
  return rendered;
}

function resolveSlot(identifier: string, slots: PresetSlots): string | undefined {
  switch (identifier) {
    case 'worldInfoBefore':
      return slots.worldInfoBefore;
    case 'personaDescription':
      return slots.personaDescription;
    case 'charDescription':
      return slots.charDescription;
    case 'charPersonality':
      return slots.charPersonality;
    case 'scenario':
      return slots.scenario;
    case 'worldInfoAfter':
      return slots.worldInfoAfter;
    case 'dialogueExamples':
      return slots.dialogueExamples;
    case 'aiLoreNotebook':
      return slots.aiLoreNotebook;
    default:
      return undefined;
  }
}

/**
 * Serializes a preset back into native SillyTavern Chat Completion preset JSON
 * (`prompts` + `prompt_order[character_id=100001]` + sampler/context keys + `extensions.regex_scripts`),
 * preserving every stored sampler and context setting so it re-imports into SillyTavern unchanged.
 */
export function toSillyTavernPresetJson(preset: Preset): Record<string, unknown> {
  const prompts = preset.prompts.map((p) => ({
    identifier: p.identifier,
    name: p.name,
    role: p.role,
    content: p.content,
    system_prompt: ['main', 'nsfw', 'jailbreak', 'enhanceDefinitions'].includes(p.identifier),
    marker: p.marker,
    injection_position: p.injectionPosition,
    injection_depth: p.injectionDepth,
    injection_order: p.injectionOrder,
    forbid_overrides: Boolean(p.forbidOverrides),
    enabled: p.enabled,
    ...(p.extra ? { extra: p.extra } : {}),
  }));
  const order = preset.prompts
    .filter((p) => !p.unused)
    .map((p) => ({ identifier: p.identifier, enabled: p.enabled }));
  const regex_scripts = preset.regexScripts.map((r) => ({
    ...(r.id ? { id: r.id } : {}),
    scriptName: r.scriptName,
    findRegex: r.findRegex,
    replaceString: r.replaceString,
    trimStrings: r.trimStrings ?? [],
    placement: r.placement,
    disabled: r.disabled,
    markdownOnly: Boolean(r.markdownOnly),
    promptOnly: Boolean(r.promptOnly),
    runOnEdit: Boolean(r.runOnEdit),
    substituteRegex: r.substituteRegex ?? 0,
    minDepth: r.minDepth ?? null,
    maxDepth: r.maxDepth ?? null,
  }));
  const meta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(preset.samplingMeta ?? {})) {
    if (v !== null && v !== undefined) meta[k] = v;
  }
  return {
    ...meta,
    prompts,
    prompt_order: [{ character_id: 100001, order }],
    extensions: {
      ...(preset.extensions ?? {}),
      regex_scripts,
    },
  };
}
