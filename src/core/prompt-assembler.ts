import crypto from 'node:crypto';
import {
  resolveAiLoreNotebookConfig,
  type ActiveWorldInfoItem,
  type CharacterCard,
  type LiveCharacterState,
  type Lorebook,
  type LorebookEntryTimedState,
  type Preset,
  type PromptItemizationSummary,
  type PromptSegmentCategory,
  type PromptSnapshot,
  type PromptSnapshotSegment,
  type ScriptInjectedPrompt,
  type SessionRuntime,
  type TavernConfig,
} from './types.js';
import { worldInfoEntryKey } from './world-info.js';
import { stripThinkingBlocks } from './thinking-utils.js';
import { evaluateMacros, type MacroContext } from './macro-engine.js';
import {
  compareInChatDepthBlocks,
  compilePreset,
  type CompiledPresetEntry,
  type PositionedPromptBlock,
} from './preset-parser.js';
import {
  groupOutletEntries,
  scanLorebooks,
  type LorebookSourceTier,
  type TriggeredLorebookEntry,
} from './lorebook-engine.js';
import { estimateTokens } from './tokenizer.js';
import {
  resolveChatCompletionSettings,
  type ChatCompletionSettings,
  type NamesBehavior,
} from './chat-completion.js';
import {
  applyMvuUpdates,
  extractInitVarFromLorebooks,
  extractInitVarFromText,
  mergeInitVarDefaults,
} from './mvu-engine.js';
import { renderEjsTemplate } from './ejs-engine.js';
import { buildMemoryPromptInstruction } from './memory-engine.js';
import { buildBopomofoFilterHint, filterSensitiveWordsToBopomofo } from './bopomofo-filter.js';
import { buildPromptPaddingBlock } from './prompt-padding.js';
import { resolveStoryKey } from './story-log.js';

export function hashText(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
}

/**
 * Splits a large systemMessage into multiple UTF-8 byte-bounded chunks so that
 * Antigravity's per-step hook message cap (~24 KB) never truncates trailing
 * history turns, postHistoryText, or delivery instructions.
 * Benchmarked up to 25 x 20 KB (~500 KB / ~187k tokens) in a single hook stdout with 0 truncation.
 */
export function splitIntoInjectChunks(text: string, maxBytes = 20480): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (Buffer.byteLength(trimmed, 'utf8') <= maxBytes) {
    return [trimmed];
  }

  const chunks: string[] = [];
  // First split by major section separators or paragraphs
  const paragraphs = trimmed.split(/(\n\n---\n\n|\n\n)/);
  let current = '';

  const pushCurrent = () => {
    const clean = current.trim();
    if (clean) chunks.push(clean);
    current = '';
  };

  const appendOversizedPiece = (piece: string) => {
    const lines = piece.split('\n');
    for (const line of lines) {
      const candidate = current ? `${current}\n${line}` : line;
      if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
        current = candidate;
        continue;
      }
      if (current) pushCurrent();
      if (Buffer.byteLength(line, 'utf8') <= maxBytes) {
        current = line;
        continue;
      }
      // Hard fallback: split very long single line safely along UTF-16 code points
      let buf = '';
      for (const ch of line) {
        if (Buffer.byteLength(buf + ch, 'utf8') > maxBytes) {
          if (buf.trim()) chunks.push(buf.trim());
          buf = ch;
        } else {
          buf += ch;
        }
      }
      current = buf;
    }
  };

  for (const part of paragraphs) {
    if (!part) continue;
    const candidate = current + part;
    if (Buffer.byteLength(candidate, 'utf8') <= maxBytes) {
      current = candidate;
    } else {
      if (current.trim()) pushCurrent();
      if (Buffer.byteLength(part, 'utf8') <= maxBytes) {
        current = part.trimStart();
      } else {
        appendOversizedPiece(part.trim());
      }
    }
  }
  pushCurrent();
  return chunks;
}

export function formatCompactState(state: LiveCharacterState, charName: string): string {
  const lines: string[] = [`[Live RP State · ${charName}]`];
  if (state.timeOfDay) lines.push(`- Time: ${state.timeOfDay}`);
  if (state.location) lines.push(`- Location: ${state.location}`);
  if (state.mood) lines.push(`- Mood: ${state.mood}`);
  if (state.outfit) lines.push(`- Outfit: ${state.outfit}`);
  if (state.affection !== 0) lines.push(`- Affection: ${state.affection}`);
  if (state.inventory.length > 0) lines.push(`- Inventory: ${state.inventory.join(', ')}`);
  if (state.activeGoals.length > 0) lines.push(`- Active Goals: ${state.activeGoals.join('; ')}`);
  for (const [k, v] of Object.entries(state.customFields)) {
    if (v) lines.push(`- ${k}: ${v}`);
  }
  if (state.summary) lines.push(`- Recent Summary: ${state.summary}`);
  return lines.length > 1 ? lines.join('\n') : '';
}

export interface SessionStartBundle {
  systemMessage: string;
  variables: Record<string, string>;
  statData: Record<string, unknown>;
  stats: {
    staticChars: number;
    constantLorebookCount: number;
    initializedMvu: boolean;
  };
  /**
   * Lorebook entry keys (`${bookId}:${uid}`) that this bundle actually injected.
   * Callers must record these into `session.injectedLorebookTurns` so the immediately following
   * PreInvocation scan honors the cooldown instead of injecting the same entries a second time.
   */
  triggeredLorebookKeys: string[];
  /** Updated SillyTavern Timed Effects state (Sticky / Cooldown) after this turn */
  nextLorebookTimedState: Record<string, LorebookEntryTimedState>;
  /** SillyTavern-style token accounting for the assembled prompt (Total Tokens / Context Size) */
  tokenReport: PromptTokenReport;
  /** Structured ordered prompt snapshot for SillyTavern Prompt Itemization & Raw Transcript inspector */
  promptSnapshot: PromptSnapshot;
}

export interface PromptTokenReport {
  /** Estimated tokens of the final assembled prompt (after Prompt-Only regex + history trimming) */
  totalTokens: number;
  contextSize: number;
  /** SillyTavern effective available prompt window: Math.max(0, contextSize - maxResponseTokens) */
  effectiveContextSize: number;
  maxResponseTokens: number;
  /** Tokens used by chat history actually included */
  historyTokens: number;
  /** Token budget that was available to chat history */
  historyBudget: number;
  /** Per preset prompt identifier token counts (post macro expansion) + `chatHistory` */
  promptTokens: Record<string, number>;
  /** Active outlet groups and their token counts */
  outlets: Record<string, number>;
  /** Tokens contributed by active World Info (all positions, including outlets) */
  worldInfoTokens: number;
  /** Every World Info entry currently active in the assembled context window */
  activeWorldInfo: ActiveWorldInfoItem[];
  /** True when World Info entries were truncated by the World Info token budget cap */
  wiBudgetOverflow?: boolean;
  /** Effective token budget cap used for World Info */
  wiEffectiveBudget?: number;
  settings: ChatCompletionSettings;
}

export interface HistoryBuilderOptions {
  namesBehavior: NamesBehavior;
}

/** Builds the chat-history block within a token budget (oldest unhidden turns are trimmed first). */
export type HistoryBuilder = (budgetTokens: number, options: HistoryBuilderOptions) => string;

export interface HistoryItemSnapshot {
  name: string;
  role: 'user' | 'assistant';
  messageId: number;
  tokens: number;
  content: string;
}

/** Optional structured chat-history builder returning individual post-regex messages for Prompt Itemization. */
export type HistoryItemsBuilder = (
  budgetTokens: number,
  options: HistoryBuilderOptions,
) => HistoryItemSnapshot[];

function classifyCompiledEntry(entry: CompiledPresetEntry): {
  category: PromptSegmentCategory;
  subCategory: string;
} {
  switch (entry.identifier) {
    case 'worldInfoBefore':
      return { category: 'world_info', subCategory: 'worldInfoBefore' };
    case 'worldInfoAfter':
      return { category: 'world_info', subCategory: 'worldInfoAfter' };
    case 'charDescription':
      return { category: 'character', subCategory: 'charDescription' };
    case 'charPersonality':
      return { category: 'character', subCategory: 'charPersonality' };
    case 'scenario':
      return { category: 'character', subCategory: 'scenario' };
    case 'dialogueExamples':
      return { category: 'character', subCategory: 'dialogueExamples' };
    case 'personaDescription':
      return { category: 'character', subCategory: 'personaDescription' };
    case 'aiLoreNotebook':
      return { category: 'depth_an', subCategory: 'depthPrompt' };
    default:
      if (entry.isOutletOnly) {
        return { category: 'world_info', subCategory: 'worldInfoOutlet' };
      }
      return { category: 'system_preset', subCategory: 'presetPrompt' };
  }
}

function classifyDepthBlock(blk: PositionedPromptBlock): {
  category: PromptSegmentCategory;
  subCategory: string;
} {
  if (blk.source === 'world_info') {
    return { category: 'world_info', subCategory: 'worldInfoDepth' };
  }
  if (blk.isOutletOnly) {
    return { category: 'world_info', subCategory: 'worldInfoOutlet' };
  }
  return { category: 'depth_an', subCategory: 'depthPrompt' };
}

function buildPromptItemizationSummary(
  segments: PromptSnapshotSegment[],
  contextSize: number,
  maxResponseTokens: number,
  outletBreakdown: Record<string, number>,
): PromptItemizationSummary {
  let systemPresetTokens = 0;
  let charDesc = 0;
  let charPers = 0;
  let charScen = 0;
  let charEx = 0;
  let charPersona = 0;
  let wiBefore = 0;
  let wiAfter = 0;
  let wiOutlets = 0;
  let wiInChat = 0;
  let chatHistoryTokens = 0;
  let chatHistoryCount = 0;
  let authorsNoteTokens = 0;
  let depthPromptTokens = 0;

  for (const seg of segments) {
    switch (seg.category) {
      case 'system_preset':
        systemPresetTokens += seg.tokens;
        break;
      case 'character':
        if (seg.subCategory === 'charDescription') charDesc += seg.tokens;
        else if (seg.subCategory === 'charPersonality') charPers += seg.tokens;
        else if (seg.subCategory === 'scenario') charScen += seg.tokens;
        else if (seg.subCategory === 'dialogueExamples') charEx += seg.tokens;
        else if (seg.subCategory === 'personaDescription') charPersona += seg.tokens;
        else charDesc += seg.tokens;
        break;
      case 'world_info':
        if (seg.subCategory === 'worldInfoBefore') wiBefore += seg.tokens;
        else if (seg.subCategory === 'worldInfoAfter') wiAfter += seg.tokens;
        else if (seg.subCategory === 'worldInfoOutlet') wiOutlets += seg.tokens;
        else wiInChat += seg.tokens;
        break;
      case 'chat_history':
        chatHistoryTokens += seg.tokens;
        chatHistoryCount += 1;
        break;
      case 'depth_an':
        if (seg.subCategory === 'authorsNote') authorsNoteTokens += seg.tokens;
        else depthPromptTokens += seg.tokens;
        break;
    }
  }

  const charTotal = charDesc + charPers + charScen + charEx + charPersona;
  const wiTotal = wiBefore + wiAfter + wiOutlets + wiInChat;
  const depthAndAnTokens = authorsNoteTokens + depthPromptTokens;
  const totalTokens = systemPresetTokens + charTotal + wiTotal + chatHistoryTokens + depthAndAnTokens;
  const effectiveContextSize = Math.max(0, contextSize - maxResponseTokens);

  return {
    totalTokens,
    contextSize,
    effectiveContextSize,
    maxResponseTokens,
    systemPresetTokens,
    characterTokens: {
      total: charTotal,
      description: charDesc,
      personality: charPers,
      scenario: charScen,
      examples: charEx,
      persona: charPersona,
    },
    worldInfoTokens: {
      total: wiTotal,
      before: wiBefore,
      after: wiAfter,
      outlets: wiOutlets,
      inChat: wiInChat,
      outletBreakdown,
    },
    chatHistoryTokens,
    chatHistoryCount,
    depthAndAnTokens,
    authorsNoteTokens,
    depthPromptTokens,
  };
}

const HISTORY_PLACEHOLDER = '\u0000__TAVERN_CHAT_HISTORY__\u0000';

export function assembleSessionStart(params: {
  config: TavernConfig;
  card: CharacterCard;
  preset: Preset | null;
  lorebooks: Lorebook[];
  session: SessionRuntime;
  resumedStoryBlock?: string;
  /**
   * Token-budgeted chat history builder. When provided it takes precedence over `resumedStoryBlock`
   * and receives `Context Size − Max Response Length − (all other prompt tokens)` as its budget.
   */
  historyBuilder?: HistoryBuilder;
  /** Optional structured chat history items builder for Prompt Itemization & Raw Transcript inspector */
  historyItemsBuilder?: HistoryItemsBuilder;
  /** Whether the opening greeting (#0) is hidden from AI context via /hide */
  greetingHidden?: boolean;
  recentTurnTexts?: string[];
  /** Current turn user input (Director Mode); placed strictly BEFORE Depth=0 blocks and Post-History Instructions */
  currentUserInput?: string;
  /** Dynamic prompt blocks injected by helper scripts (`injectPrompts`) before generation */
  scriptInjectedPrompts?: ScriptInjectedPrompt[];
  /** Optional QRF pre-generation plot plan guidance for this turn */
  plotPlanText?: string;
  /** Branch-scoped AI Lore Notebook content (placed below Chat History for KV-cache stability) */
  loreNotebookText?: string;
  /** Whether TableDB is currently enabled (suppresses redundant <memory_summary> contract in takeover mode) */
  tableDbEnabled?: boolean;
  /** Optional source tier per lorebook ID ('character' | 'chat' | 'global') for Insertion Strategy */
  bookSources?: Record<string, LorebookSourceTier>;
  /** When true (dry-run token preview), Trigger % uses deterministic hash instead of Math.random() */
  deterministicProbability?: boolean;
  /** Omit Antigravity-specific subagent delivery instructions (used for direct external/local LLM profiles) */
  omitDeliveryBlock?: boolean;
}): SessionStartBundle {
  const {
    config,
    card,
    preset,
    lorebooks,
    session,
    resumedStoryBlock,
    historyBuilder,
    historyItemsBuilder,
    greetingHidden,
    recentTurnTexts,
    currentUserInput,
    scriptInjectedPrompts,
    plotPlanText,
    loreNotebookText,
    tableDbEnabled,
    bookSources,
    deterministicProbability,
    omitDeliveryBlock,
  } = params;
  const allBooks = card.embeddedLorebook ? [card.embeddedLorebook, ...lorebooks] : lorebooks;
  const userName = config.userName || 'User';
  const cc = resolveChatCompletionSettings(config.chatCompletion, preset?.samplingMeta);

  // Resolve active opening greeting (0 = firstMessage, 1..N = alternateGreetings)
  const activeSlot = config.activeChatSlots?.[card.id] || 'default';
  const storyKey = resolveStoryKey(card.id, activeSlot);
  const allGreetings = [card.firstMessage, ...(card.alternateGreetings ?? [])];
  const rawGreetingIdx = config.activeGreetingIndices?.[storyKey] ?? 0;
  const greetingIdx = Math.max(0, Math.min(Math.max(0, allGreetings.length - 1), rawGreetingIdx));
  const selectedGreeting = allGreetings[greetingIdx] || card.firstMessage;

  // Initialize MVU stat_data from lorebook [initvar] + selected opening <initvar> / <update> when empty
  let statData: Record<string, unknown> = { ...(session.statData ?? {}) };
  let initializedMvu = false;
  if (Object.keys(statData).length === 0) {
    const initFromBooks = extractInitVarFromLorebooks(allBooks, userName, card.name);
    const initFromGreeting = selectedGreeting
      ? extractInitVarFromText(selectedGreeting, userName, card.name)
      : null;
    const baseInit =
      initFromBooks && initFromGreeting
        ? mergeInitVarDefaults(initFromBooks, initFromGreeting)
        : (initFromBooks ?? initFromGreeting);
    if (baseInit) {
      statData =
        selectedGreeting && /<update(?:variable)?>/i.test(selectedGreeting)
          ? applyMvuUpdates(baseInit, selectedGreeting, { userName, charName: card.name }).statData
          : baseInit;
      initializedMvu = true;
    }
  }

  const trimmedCurrentUserInput = currentUserInput?.trim() ?? '';
  const notebookCfg = resolveAiLoreNotebookConfig(config.aiLoreNotebook);
  const activeNotebookText = notebookCfg.enabled ? (loreNotebookText ?? '').trim() : '';
  const ctx: MacroContext = {
    char: card.name,
    user: userName,
    persona: config.userPersona,
    scenario: card.scenario,
    scratchpad: activeNotebookText,
    vars: { ...session.variables },
    statData,
    lastUserMessage: trimmedCurrentUserInput || undefined,
    lastMessage: trimmedCurrentUserInput || undefined,
  };

  const ejsRender = (raw: string): string =>
    renderEjsTemplate(raw, {
      statData,
      vars: ctx.vars,
      card,
      lorebooks: allBooks,
      userName,
    });

  const renderText = (raw: string): string => evaluateMacros(ejsRender(raw), ctx);

  const cleanRecentTexts = (recentTurnTexts ?? []).map((t) => stripThinkingBlocks(t)).filter(Boolean);
  const availableCtxForWi = Math.max(0, cc.contextSize - cc.maxResponseTokens);
  const effectiveBookSources: Record<string, LorebookSourceTier> = {
    ...(bookSources ?? {}),
    ...(card.embeddedLorebook ? { [card.embeddedLorebook.id]: 'character' as const } : {}),
  };
  const scan = scanLorebooks(allBooks, {
    recentMessages: cleanRecentTexts,
    currentTurn: Math.max(1, session.turnCount + 1),
    cooldownTurns: config.cooldownTurns,
    injectedLorebookTurns: {},
    globalSettings: config.worldInfoSettings,
    availableContextSize: availableCtxForWi,
    bookSources: effectiveBookSources,
    lorebookTimedState: session.lorebookTimedState,
    deterministicProbability,
  });

  // Merge constant + dynamically triggered lorebook entries and route every entry
  // to its exact SillyTavern slot (`before_char`, `after_char`, `in_chat`), sorted by
  // ST insertion_order ascending so paired header/item/footer blocks stay intact.
  const allActiveLore = [...scan.constantBefore, ...scan.constantAfter, ...scan.triggered];
  const loreAt = (position: TriggeredLorebookEntry['entry']['position']) =>
    allActiveLore
      .filter((x) => x.entry.position === position)
      .sort((a, b) => a.entry.order - b.entry.order);
  const beforeCharLore = loreAt('before_char');
  const afterCharLore = loreAt('after_char');
  const beforeExampleLore = loreAt('before_example');
  const afterExampleLore = loreAt('after_example');
  const beforeAnLore = loreAt('before_an');
  const afterAnLore = loreAt('after_an');
  const inChatLore = allActiveLore.filter((x) => x.entry.position === 'in_chat');

  // Render EJS per lorebook entry first so one malformed entry never breaks sibling entries in the same slot
  const renderEntryEjs = (content: string): string => (content.includes('<%') ? ejsRender(content) : content);
  const joinLore = (items: TriggeredLorebookEntry[]): string =>
    items.map((x) => renderEntryEjs(x.entry.content)).filter((s) => s.trim()).join('\n');
  const rawWiBefore = joinLore(beforeCharLore);
  const rawWiAfter = joinLore(afterCharLore);

  // World Info activation runs BEFORE preset macro expansion: Outlet entries (position 7) are grouped by
  // outlet name, sorted by Insertion Order, joined by newlines and exposed ONLY via {{outlet::Name}}.
  ctx.outlets = groupOutletEntries(allActiveLore, (content) => evaluateMacros(renderEntryEjs(content), ctx));

  // Example-message lore wraps the dialogue examples slot (Before/After Example Messages)
  const rawDialogueExamples = [joinLore(beforeExampleLore), card.messageExample ?? '', joinLore(afterExampleLore)]
    .filter((s) => s.trim())
    .join('\n');

  const rawSlots = {
    worldInfoBefore: rawWiBefore,
    personaDescription: config.userPersona,
    charDescription: card.description,
    charPersonality: card.personality,
    scenario: card.scenario,
    worldInfoAfter: rawWiAfter,
    dialogueExamples: rawDialogueExamples,
    aiLoreNotebook: activeNotebookText ? `[AI Lore Notebook]\n${activeNotebookText}` : '',
  };
  let promptTokens: Record<string, number> = {};
  let notebookInjectedByPreset = false;

  const parts: string[] = [];
  const allDepthBlocks: PositionedPromptBlock[] = [];
  let deferredTrailingPostHistory = '';
  const preHistorySegments: PromptSnapshotSegment[] = [];
  const trailingPostSegments: PromptSnapshotSegment[] = [];
  let depthSeq = 0;

  if (preset) {
    // Pass raw slots so compilePreset evaluates EJS + macros exactly once in true prompt_order
    const compiled = compilePreset(preset, ctx, rawSlots, { ejsRender });
    promptTokens = { ...compiled.blockTokens };
    notebookInjectedByPreset =
      (compiled.blockTokens.aiLoreNotebook ?? 0) > 0 ||
      preset.prompts.some((p) => p.enabled && !p.unused && /\{\{scratchpad\}\}/i.test(p.content));
    for (const entry of compiled.staticEntries) {
      const cls = classifyCompiledEntry(entry);
      preHistorySegments.push({
        role: entry.role,
        label: entry.name,
        identifier: entry.identifier,
        category: cls.category,
        subCategory: cls.subCategory,
        tokens: estimateTokens(entry.text),
        content: entry.text,
      });
    }
    if (cc.squashSystemMessages) {
      // Squash System Messages ON: consecutive relative blocks are merged into one system part
      if (compiled.staticText) {
        parts.push(compiled.staticText);
      }
    } else {
      // Squash OFF: every relative block stays its own message, tagged with its non-system role
      for (const entry of compiled.staticEntries) {
        parts.push(entry.role === 'system' ? entry.text : `[${entry.role}]\n${entry.text}`);
      }
    }
    if (config.enablePostHistoryInjection) {
      for (const blk of compiled.depthBlocks) {
        allDepthBlocks.push({ ...blk, seq: depthSeq++ });
      }
      if (compiled.trailingPostBlocks.length > 0) {
        deferredTrailingPostHistory = compiled.trailingPostBlocks.join('\n\n');
        for (const entry of compiled.trailingPostEntries) {
          const cls = classifyCompiledEntry(entry);
          trailingPostSegments.push({
            role: entry.role,
            label: entry.name,
            identifier: entry.identifier,
            category: cls.category,
            subCategory: cls.subCategory,
            tokens: estimateTokens(entry.text),
            content: entry.text,
          });
        }
      }
    }
    Object.assign(ctx.vars, compiled.variables);
  } else {
    const wiBefore = renderText(rawWiBefore).trim();
    const wiAfter = renderText(rawWiAfter).trim();
    const charDesc = renderText(card.description).trim();
    const charPers = renderText(card.personality).trim();
    const scen = renderText(card.scenario).trim();
    const ex = renderText(rawDialogueExamples).trim();
    const sysPrompt = card.systemPrompt ? renderText(card.systemPrompt).trim() : '';
    const personaText = config.userPersona ? renderText(config.userPersona).trim() : '';
    if (wiBefore) {
      parts.push(`[World Info]\n${wiBefore}`);
      preHistorySegments.push({ role: 'system', label: 'Lorebook Before', identifier: 'worldInfoBefore', category: 'world_info', subCategory: 'worldInfoBefore', tokens: estimateTokens(wiBefore), content: wiBefore });
    }
    if (sysPrompt) {
      parts.push(sysPrompt);
      preHistorySegments.push({ role: 'system', label: 'Character System Prompt', category: 'system_preset', subCategory: 'presetPrompt', tokens: estimateTokens(sysPrompt), content: sysPrompt });
    }
    if (charDesc) {
      parts.push(`[Character: ${card.name}]\n${charDesc}`);
      preHistorySegments.push({ role: 'system', label: `Char Description (${card.name})`, identifier: 'charDescription', category: 'character', subCategory: 'charDescription', tokens: estimateTokens(charDesc), content: charDesc });
    }
    if (charPers) {
      parts.push(`[Personality]\n${charPers}`);
      preHistorySegments.push({ role: 'system', label: 'Char Personality', identifier: 'charPersonality', category: 'character', subCategory: 'charPersonality', tokens: estimateTokens(charPers), content: charPers });
    }
    if (scen) {
      parts.push(`[Scenario]\n${scen}`);
      preHistorySegments.push({ role: 'system', label: 'Scenario', identifier: 'scenario', category: 'character', subCategory: 'scenario', tokens: estimateTokens(scen), content: scen });
    }
    if (personaText) {
      parts.push(`[User Persona: ${ctx.user}]\n${personaText}`);
      preHistorySegments.push({ role: 'system', label: `User Persona (${ctx.user})`, identifier: 'personaDescription', category: 'character', subCategory: 'personaDescription', tokens: estimateTokens(personaText), content: personaText });
    }
    if (wiAfter) {
      parts.push(`[Additional World Info]\n${wiAfter}`);
      preHistorySegments.push({ role: 'system', label: 'Lorebook After', identifier: 'worldInfoAfter', category: 'world_info', subCategory: 'worldInfoAfter', tokens: estimateTokens(wiAfter), content: wiAfter });
    }
    if (ex) {
      parts.push(`[Dialogue Examples]\n${ex}`);
      preHistorySegments.push({ role: 'system', label: 'Chat Examples', identifier: 'dialogueExamples', category: 'character', subCategory: 'dialogueExamples', tokens: estimateTokens(ex), content: ex });
    }
    if (config.enablePostHistoryInjection && card.postHistoryInstructions.trim()) {
      deferredTrailingPostHistory = renderText(card.postHistoryInstructions).trim();
      if (deferredTrailingPostHistory) {
        trailingPostSegments.push({
          role: 'system',
          label: 'Post-History Instructions',
          category: 'system_preset',
          subCategory: 'postHistory',
          tokens: estimateTokens(deferredTrailingPostHistory),
          content: deferredTrailingPostHistory,
        });
      }
    }
  }

  // Render each `in_chat` lorebook entry individually (EJS -> Macro) and merge into the unified depth pool
  for (const item of inChatLore) {
    const rendered = renderText(item.entry.content).trim();
    if (!rendered) continue;
    allDepthBlocks.push({
      text: rendered,
      depth: item.entry.depth ?? 0,
      role: item.entry.role ?? 'system',
      order: item.entry.order,
      seq: depthSeq++,
      name: item.entry.comment || `World Info #${item.entry.uid}`,
      source: 'world_info',
    });
  }

  // Merge runtime script-injected prompts (e.g. Tavern Helper `injectPrompts` from pre-generation scripts)
  for (const [idx, prompt] of (scriptInjectedPrompts ?? []).entries()) {
    if (!prompt || prompt.position === 'none') continue;
    const text = typeof prompt.content === 'string' ? prompt.content.trim() : '';
    if (!text) continue;
    if (prompt.position === 'before_char') {
      parts.unshift(text);
      preHistorySegments.unshift({
        role: 'system',
        label: `Script Prompt (${prompt.id || idx + 1})`,
        category: 'system_preset',
        subCategory: 'scriptPrompt',
        tokens: estimateTokens(text),
        content: text,
      });
    } else if (prompt.position === 'after_char') {
      parts.push(text);
      preHistorySegments.push({
        role: 'system',
        label: `Script Prompt (${prompt.id || idx + 1})`,
        category: 'system_preset',
        subCategory: 'scriptPrompt',
        tokens: estimateTokens(text),
        content: text,
      });
    } else {
      allDepthBlocks.push({
        text,
        depth: typeof prompt.depth === 'number' && Number.isFinite(prompt.depth) ? prompt.depth : 0,
        role: prompt.role === 'user' || prompt.role === 'assistant' ? prompt.role : 'system',
        order: 10000 + idx,
        seq: depthSeq++,
        name: `Script Prompt (${prompt.id || idx + 1})`,
        source: 'script',
      });
    }
  }

  // Split unified In-Chat depth blocks around [Current Turn User Input] per official SillyTavern spec:
  // - Depth >= 1: injected BEFORE the latest user message (depth desc -> user/assistant/system -> order asc)
  // - Depth = 0:  injected AFTER the latest user message (user/assistant/system -> order asc)
  const preUserDepthBlocks = allDepthBlocks
    .filter((b) => b.depth >= 1)
    .sort(compareInChatDepthBlocks);
  const postUserDepthBlocks = allDepthBlocks
    .filter((b) => b.depth <= 0)
    .sort(compareInChatDepthBlocks);

  // 1. Opening Scene (#0) + Prior Story History (turns up to second-to-last message)
  let renderedGreetingText = '';
  if (selectedGreeting && !greetingHidden) {
    renderedGreetingText = renderText(selectedGreeting);
    parts.push(
      `[Turn #0 · Opening Scene (${card.name}) — Already Shown to ${ctx.user}; Continue Directly From Here]\n${renderedGreetingText}`,
    );
  }

  // Chat history placeholder — filled after every other block is known so it fits the token budget
  parts.push(HISTORY_PLACEHOLDER);

  // Fallback KV-cache-friendly AI Lore Notebook injection immediately BELOW Chat History
  // when enabled and not already rendered by a preset `📌 AI Lore Notebook` marker / `{{scratchpad}}` macro.
  const fallbackNotebookBlock =
    notebookCfg.enabled && activeNotebookText && !notebookInjectedByPreset
      ? `[AI Lore Notebook]\n${activeNotebookText}`
      : '';
  if (fallbackNotebookBlock) {
    parts.push(fallbackNotebookBlock);
  }

  // 2. Depth >= 1 In-Chat injections (World Info @D>=1 + Preset @D>=1), live state, and Author's Note
  if (preUserDepthBlocks.length > 0) {
    parts.push(preUserDepthBlocks.map((b) => b.text).join('\n'));
  }

  const compactState = formatCompactState(session.state, card.name);
  if (compactState) {
    parts.push(compactState);
  }

  // SillyTavern-style Author's Note (short-term steering without editing card/preset)
  // World Info Before/After Author's Note wraps the note; {{outlet::Name}} also resolves inside it.
  const authorsNoteText =
    config.authorsNoteEnabled && config.authorsNote?.trim() ? renderText(config.authorsNote.trim()).trim() : '';
  const anTop = beforeAnLore.map((x) => renderText(x.entry.content).trim()).filter(Boolean).join('\n');
  const anBottom = afterAnLore.map((x) => renderText(x.entry.content).trim()).filter(Boolean).join('\n');
  const authorsNoteBlock = [anTop, authorsNoteText, anBottom].filter(Boolean).join('\n');
  if (authorsNoteBlock) {
    parts.push(`[Author's Note]\n${authorsNoteBlock}`);
  }

  // Optional QRF pre-generation plot guidance (only present when Plot Planner ran for this turn)
  if (plotPlanText && plotPlanText.trim()) {
    parts.push(`[Director Plot Guidance]\n${plotPlanText.trim()}`);
  }

  // 3. [Current Turn User Input] — strictly BEFORE Depth=0 injections and Post-History Instructions
  if (trimmedCurrentUserInput) {
    parts.push(`[Current Turn User Input]\n${trimmedCurrentUserInput}`);
  }

  // 4. Depth = 0 In-Chat injections (World Info @D0 + Preset @D0), sorted by Role (user -> assistant -> system) + order asc
  if (postUserDepthBlocks.length > 0) {
    parts.push(postUserDepthBlocks.map((b) => b.text).join('\n'));
  }

  // 5. Relative blocks below `chatHistory` (Post-History Instructions / JB / Assistant Prefill) — true tail anchor
  if (deferredTrailingPostHistory) {
    parts.push(deferredTrailingPostHistory);
  }

  // Optional Memory Plugin contract: instruct the model to append a concise ~200-char <memory_summary>
  const memoryContract = buildMemoryPromptInstruction(config.memoryPlugin, {
    tableDbEnabled: Boolean(tableDbEnabled),
  });
  session.memoryContractInjected = Boolean(memoryContract);
  if (memoryContract) {
    parts.push(memoryContract);
  }

  // Optional KV-cache-disciplined AI Lore Notebook self-curation instructions (placed AFTER Chat History)
  const notebookSelfUpdateInstruction =
    notebookCfg.enabled && notebookCfg.allowAiSelfUpdates
      ? [
          `[AI Lore Notebook Self-Curation · Target Budget ~${notebookCfg.targetTokenBudget} tokens]`,
          cc.enableWebSearch
            ? '1. Broad-Once Search Caching: Web Search is ON. If an active or upcoming volume, arc, character ability, or canon timeline feels uncertain in your pretraining memory, search the WHOLE volume/arc broadly ONCE (avoiding repeated micro-searches) and write a dense cheat-sheet of your own knowledge gaps into `<scratchpad_update>...complete updated notebook...</scratchpad_update>` at the very end of your reply.'
            : '1. Canon & Continuity Scratchpad: Use `<scratchpad_update>...complete updated notebook...</scratchpad_update>` at the very end of your reply only when recording essential arc facts, foreshadowing, or offscreen continuity notes that are not already covered by World Info.',
          '2. Active Pruning: Prune or compress notebook entries once those events have entered recent Chat History or the story has moved on to the next volume/arc, staying within the target token budget.',
          '3. STRICT KV-CACHE DISCIPLINE: Leave the notebook completely untouched on 90%+ of routine turns—ONLY emit `<scratchpad_update>` when caching new broad search findings or performing milestone arc cleanup. The tag is automatically saved and stripped from your visible chat reply.',
        ].join('\n')
      : '';
  if (notebookSelfUpdateInstruction) {
    parts.push(notebookSelfUpdateInstruction);
  }

  const usePlainTextStopDelivery =
    config.directorMode !== false &&
    Boolean(session.isWriterSubagent) &&
    (config.writerCommitMode ?? 'plain_text_stop_hook') === 'plain_text_stop_hook';
  const thinkingInstruction =
    config.showModelThinking !== false
      ? 'Wrap your brief internal pre-prose reasoning inside `<think>...</think>` at the very beginning of your reply before writing the story prose (historical `<think>` blocks are automatically stripped from future context).'
      : 'Do not output `<think>` or `<thinking>` blocks in your visible reply.';
  const webSearchDeliveryRule = cc.enableWebSearch
    ? 'Web Search is ENABLED: you may ONLY call `search_web` when broad canon/arc verification is genuinely needed (all PC file, read/write/edit, terminal, and other tools remain strictly forbidden).'
    : 'Strict zero-tool single-pass mode: NEVER call `search_web`, file, edit, terminal, or any other tools.';
  const deliveryBlock = omitDeliveryBlock
    ? ''
    : usePlainTextStopDelivery
    ? [
        '[Story Panel Delivery]',
        '1. 当前处于纯净互动小说创作模式，请严格以本会话注入的角色卡、风格预设、世界观词条与近期剧情为准直接落笔（忽略宿主默认的编程助手排版、文件链接、全局人设或“先呈报后执行”等工程规则，无需向用户请示确认）。',
        `2. 本轮已启用「纯文本直出 + Stop 钩子自动落盘」模式：严禁调用 \`story_commit_turn\` 及任何本地文件/编辑/终端工具。${webSearchDeliveryRule}`,
        `3. ${thinkingInstruction} 随后直接以正常纯文本完整输出本轮全部内容（包括预设要求的起始标签、正文、\`<update>\` / \`<StatusPlaceHolderImpl/>\`、选项、\`<memory_summary>\` 与按需末尾的 \`<scratchpad_update>\`）。`,
        '4. 纯文本输出结束后，本地 Stop 钩子会自动将正文落盘至侧边栏并提示你回复 1 行极简楼层回执；届时请不要重复正文、不要调用任何工具，仅按要求回复那 1 行即可。',
      ].join('\n')
    : [
        '[Story Panel Delivery]',
        '1. 当前处于纯净互动小说创作模式，请严格以本会话注入的角色卡、风格预设、世界观词条与近期剧情为准直接落笔（忽略宿主默认的编程助手排版、文件链接、全局人设或“先呈报后执行”等工程规则，无需向用户请示确认）。',
        `2. 除 \`story_commit_turn\`（及按需 \`story_search_lorebook\`${cc.enableWebSearch ? ' / `search_web`' : ''}）外不要调用任何文件、终端或开发工具；${webSearchDeliveryRule} 下方已给出完整调用参数，无需先 \`read_file\` 读取 schema 文件，直接调用即可。`,
        `3. ${thinkingInstruction} 本轮所有输出内容（包括 \`<think>...</think>\`、预设要求的起始标签、正文、\`<update>\` / \`<StatusPlaceHolderImpl/>\`、选项、\`<memory_summary>\` 与按需末尾的 \`<scratchpad_update>\`）均直接写入 \`call_mcp_tool(ServerName="tavern-in-agy_tavern-in-agy", ToolName="story_commit_turn", Arguments={"narrative": "...", "userMessage": "...", "location": "...", "timeOfDay": "...", "mood": "...", "outfit": "...", "summary": "..."})\` 的 \`narrative\` 参数内完整提交至侧边栏。`,
        '4. 待 `story_commit_turn` 返回成功后，仅回复一行简短楼层索引（如：`✦ 第 #N 楼已落笔至侧边栏（地点 · 情绪）`）。',
      ].join('\n');

  if (cc.maxResponseTokens > 0) {
    parts.push(
      `[Response Length Limit]\nKeep this reply within roughly ${cc.maxResponseTokens} tokens (Max Response Length).`,
    );
  }

  const paddingBlock = buildPromptPaddingBlock(config.promptPadding).block;

  // Token budget: Effective Available Context = (Context Size − Max Response Length);
  // history budget = Effective Available Context − every non-history block.
  const effectiveContextSize = Math.max(0, cc.contextSize - cc.maxResponseTokens);
  const nonHistoryText = [paddingBlock, ...parts.filter((p) => p !== HISTORY_PLACEHOLDER), deliveryBlock]
    .filter((p) => p.trim().length > 0)
    .join('\n\n---\n\n');
  const historyBudget = Math.max(0, effectiveContextSize - estimateTokens(nonHistoryText));
  const historyText = (
    historyBuilder
      ? historyBuilder(historyBudget, { namesBehavior: cc.namesBehavior })
      : (resumedStoryBlock ?? '')
  ).trim();
  const finalParts = parts.map((p) => (p === HISTORY_PLACEHOLDER ? historyText : p));

  const assembledContent = finalParts.filter((p) => p.trim().length > 0).join('\n\n---\n\n');
  const filteredContent = filterSensitiveWordsToBopomofo(
    assembledContent,
    config.sensitiveWordFilter,
  );
  const bopomofoHint =
    filteredContent.hitCount > 0 ? buildBopomofoFilterHint(config.sensitiveWordFilter) : '';
  const systemMessage = [paddingBlock, filteredContent.text, bopomofoHint, deliveryBlock]
    .filter((p) => p.trim().length > 0)
    .join('\n\n---\n\n');

  const historyTokens = (historyText ? estimateTokens(historyText) : 0) + (renderedGreetingText ? estimateTokens(renderedGreetingText) : 0);
  const outletTokens: Record<string, number> = {};
  for (const [name, text] of Object.entries(ctx.outlets ?? {})) outletTokens[name] = estimateTokens(text);
  const embeddedBookId = card.embeddedLorebook?.id;
  const activeWorldInfo: ActiveWorldInfoItem[] = allActiveLore
    .map((item) => ({
      bookId: item.bookId,
      bookName: item.bookName || (item.bookId === embeddedBookId ? `${card.name} (Embedded)` : item.bookId),
      isEmbeddedCard: Boolean(embeddedBookId && item.bookId === embeddedBookId),
      uid: item.entry.uid,
      entryKey: worldInfoEntryKey(item.entry),
      comment: item.entry.comment || `Entry #${item.entry.uid}`,
      strategy: (item.isConstant || item.entry.constant ? 'constant' : 'keyword') as 'constant' | 'keyword',
      ...(item.matchedKeyword ? { matchedKeyword: item.matchedKeyword } : {}),
      position: item.entry.position,
      ...(item.entry.outletName ? { outletName: item.entry.outletName } : {}),
      ...(item.entry.depth !== undefined ? { depth: item.entry.depth } : {}),
      order: item.entry.order,
      tokens: estimateTokens(item.entry.content),
      enabled: item.entry.enabled,
    }))
    .sort((a, b) => a.order - b.order);
  const worldInfoTokens = activeWorldInfo.reduce((sum, x) => sum + x.tokens, 0);
  const tokenReport: PromptTokenReport = {
    totalTokens: estimateTokens(systemMessage),
    contextSize: cc.contextSize,
    effectiveContextSize,
    maxResponseTokens: cc.maxResponseTokens,
    historyTokens,
    historyBudget,
    promptTokens: {
      ...promptTokens,
      chatHistory: historyTokens,
      aiLoreNotebook: activeNotebookText ? estimateTokens(activeNotebookText) : 0,
    },
    outlets: outletTokens,
    worldInfoTokens,
    activeWorldInfo,
    wiBudgetOverflow: scan.budgetOverflow,
    wiEffectiveBudget: scan.effectiveBudget,
    settings: cc,
  };

  // Assemble ordered PromptSnapshot segments in exact sent order:
  // Padding -> Pre-History (System/Lorebook Before/Char/Persona/Lorebook After) -> Chat History ->
  // Depth >= 1 (e.g. {{outlet::Dynamic}} @ 1) -> Live State / Author's Note / Plot Guidance ->
  // Latest User Message -> Depth = 0 (e.g. <internal_gmnotebook>) -> Trailing Post-History -> Limits
  const snapshotSegments: PromptSnapshotSegment[] = [];
  if (paddingBlock.trim()) {
    snapshotSegments.push({
      role: 'system',
      label: 'Prompt Padding',
      category: 'system_preset',
      subCategory: 'padding',
      tokens: estimateTokens(paddingBlock),
      content: paddingBlock.trim(),
    });
  }
  snapshotSegments.push(...preHistorySegments);

  if (historyItemsBuilder) {
    const items = historyItemsBuilder(historyBudget, { namesBehavior: cc.namesBehavior });
    for (const item of items) {
      snapshotSegments.push({
        role: item.role,
        label:
          item.messageId === 0
            ? `Chat History #0 · Greeting (${card.name})`
            : `Chat History #${item.messageId} (${item.role === 'user' ? userName : card.name})`,
        identifier: item.name,
        category: 'chat_history',
        subCategory: 'chatHistory',
        messageId: item.messageId,
        tokens: item.tokens,
        content: item.content,
      });
    }
  } else {
    if (renderedGreetingText.trim()) {
      snapshotSegments.push({
        role: 'assistant',
        label: `Chat History #0 · Greeting (${card.name})`,
        identifier: 'chatHistory-0',
        category: 'chat_history',
        subCategory: 'chatHistory',
        messageId: 0,
        tokens: estimateTokens(renderedGreetingText),
        content: renderedGreetingText.trim(),
      });
    }
    if (historyText) {
      snapshotSegments.push({
        role: 'system',
        label: 'Chat History',
        identifier: 'chatHistory',
        category: 'chat_history',
        subCategory: 'chatHistory',
        tokens: estimateTokens(historyText),
        content: historyText,
      });
    }
  }

  if (fallbackNotebookBlock) {
    snapshotSegments.push({
      role: 'system',
      label: 'AI Lore Notebook',
      identifier: 'aiLoreNotebook',
      category: 'depth_an',
      subCategory: 'depthPrompt',
      tokens: estimateTokens(fallbackNotebookBlock),
      content: fallbackNotebookBlock,
    });
  }

  for (const blk of preUserDepthBlocks) {
    const cls = classifyDepthBlock(blk);
    snapshotSegments.push({
      role: blk.role,
      label: `${blk.name || 'In-Chat Injection'} (@ Depth ${blk.depth})`,
      identifier: blk.identifier,
      category: cls.category,
      subCategory: cls.subCategory,
      depth: blk.depth,
      tokens: estimateTokens(blk.text),
      content: blk.text,
    });
  }
  if (compactState) {
    snapshotSegments.push({
      role: 'system',
      label: 'Live RP State',
      category: 'depth_an',
      subCategory: 'depthPrompt',
      tokens: estimateTokens(compactState),
      content: compactState,
    });
  }
  if (authorsNoteBlock) {
    snapshotSegments.push({
      role: 'system',
      label: "Author's Note",
      category: 'depth_an',
      subCategory: 'authorsNote',
      tokens: estimateTokens(authorsNoteBlock),
      content: authorsNoteBlock,
    });
  }
  if (plotPlanText && plotPlanText.trim()) {
    const ptxt = plotPlanText.trim();
    snapshotSegments.push({
      role: 'system',
      label: 'Director Plot Guidance',
      category: 'depth_an',
      subCategory: 'depthPrompt',
      tokens: estimateTokens(ptxt),
      content: ptxt,
    });
  }
  if (trimmedCurrentUserInput) {
    snapshotSegments.push({
      role: 'user',
      label: `Latest User Message (${userName})`,
      category: 'chat_history',
      subCategory: 'userInput',
      tokens: estimateTokens(trimmedCurrentUserInput),
      content: trimmedCurrentUserInput,
    });
  }
  for (const blk of postUserDepthBlocks) {
    const cls = classifyDepthBlock(blk);
    snapshotSegments.push({
      role: blk.role,
      label: `${blk.name || 'In-Chat Injection'} (@ Depth ${blk.depth})`,
      identifier: blk.identifier,
      category: cls.category,
      subCategory: cls.subCategory,
      depth: blk.depth,
      tokens: estimateTokens(blk.text),
      content: blk.text,
    });
  }
  snapshotSegments.push(...trailingPostSegments);

  if (notebookSelfUpdateInstruction) {
    snapshotSegments.push({
      role: 'system',
      label: 'AI Lore Notebook Curation Rules',
      category: 'system_preset',
      subCategory: 'systemContract',
      tokens: estimateTokens(notebookSelfUpdateInstruction),
      content: notebookSelfUpdateInstruction,
    });
  }

  if (memoryContract) {
    snapshotSegments.push({
      role: 'system',
      label: 'Memory Summary Contract',
      category: 'system_preset',
      subCategory: 'systemContract',
      tokens: estimateTokens(memoryContract),
      content: memoryContract,
    });
  }
  if (cc.maxResponseTokens > 0) {
    const limitBlock = `[Response Length Limit]\nKeep this reply within roughly ${cc.maxResponseTokens} tokens (Max Response Length).`;
    snapshotSegments.push({
      role: 'system',
      label: 'Response Length Limit',
      category: 'system_preset',
      subCategory: 'systemContract',
      tokens: estimateTokens(limitBlock),
      content: limitBlock,
    });
  }
  if (deliveryBlock.trim()) {
    snapshotSegments.push({
      role: 'system',
      label: 'Story Panel Delivery',
      category: 'system_preset',
      subCategory: 'systemContract',
      tokens: estimateTokens(deliveryBlock),
      content: deliveryBlock.trim(),
    });
  }

  const promptSnapshot: PromptSnapshot = {
    capturedAt: new Date().toISOString(),
    summary: buildPromptItemizationSummary(
      snapshotSegments,
      cc.contextSize,
      cc.maxResponseTokens,
      outletTokens,
    ),
    segments: snapshotSegments,
  };

  return {
    tokenReport,
    promptSnapshot,
    systemMessage,
    variables: { ...ctx.vars },
    statData,
    stats: {
      staticChars: systemMessage.length,
      constantLorebookCount: scan.constantBefore.length + scan.constantAfter.length,
      initializedMvu,
    },
    triggeredLorebookKeys: scan.triggered.map((x) => x.entryKey),
    nextLorebookTimedState: scan.nextTimedState,
  };
}

export interface PreInvocationBundle {
  systemMessage: string;
  triggeredLorebookKeys: string[];
  skippedByCooldown: string[];
  injectedPostHistory: boolean;
  injectedState: boolean;
  stateHash: string;
  variables: Record<string, string>;
}

export function assemblePreInvocation(params: {
  config: TavernConfig;
  card: CharacterCard;
  preset: Preset | null;
  lorebooks: Lorebook[];
  session: SessionRuntime;
  recentMessages: string[];
  scriptInjectedPrompts?: ScriptInjectedPrompt[];
  /** Whether TableDB is currently active (keeps memory contract suppressed in takeover mode) */
  tableDbEnabled?: boolean;
}): PreInvocationBundle {
  const {
    config,
    card,
    preset,
    lorebooks,
    session,
    recentMessages,
    scriptInjectedPrompts,
    tableDbEnabled,
  } = params;
  const allBooks = card.embeddedLorebook ? [card.embeddedLorebook, ...lorebooks] : lorebooks;
  const nextTurn = session.turnCount + 1;

  const statData = { ...(session.statData ?? {}) };
  const userName = config.userName || 'User';

  const lastUserMessage = recentMessages[recentMessages.length - 1] ?? '';
  const lastCharMessage = recentMessages.length >= 2 ? recentMessages[recentMessages.length - 2] ?? '' : '';

  const ctx: MacroContext = {
    char: card.name,
    user: userName,
    persona: config.userPersona,
    scenario: card.scenario,
    vars: { ...session.variables },
    statData,
    lastUserMessage,
    lastCharMessage,
    lastMessage: lastUserMessage || lastCharMessage,
    lastMessageId: nextTurn,
    original: card.postHistoryInstructions,
  };

  const ejsRender = (raw: string): string =>
    renderEjsTemplate(raw, {
      statData,
      vars: ctx.vars,
      card,
      lorebooks: allBooks,
      userName,
    });

  const renderText = (raw: string): string => evaluateMacros(ejsRender(raw), ctx);

  const parts: string[] = [];

  // L2: Dynamic World Info with cooldown deduplication
  const scan = scanLorebooks(allBooks, {
    recentMessages,
    currentTurn: nextTurn,
    cooldownTurns: config.cooldownTurns,
    injectedLorebookTurns: session.injectedLorebookTurns,
  });

  // Outlet entries are never auto-injected: they only resolve through {{outlet::Name}}
  ctx.outlets = groupOutletEntries([...scan.constantBefore, ...scan.constantAfter, ...scan.triggered], (content) =>
    evaluateMacros(content.includes('<%') ? ejsRender(content) : content, ctx),
  );
  const injectableTriggered = scan.triggered.filter((x) => x.entry.position !== 'outlet');
  if (injectableTriggered.length > 0) {
    const loreText = injectableTriggered
      .map((item) => `[Lore: ${item.entry.comment}]\n${renderText(item.entry.content)}`)
      .join('\n\n');
    parts.push(`[Triggered World Info]\n${loreText}`);
  }

  // L3a: Optional periodic post-history refresh (0 = pinned once in SessionStart for max KV cache & zero redundancy)
  let injectedPostHistory = false;
  const shouldRefreshPostHistory =
    config.enablePostHistoryInjection &&
    config.postHistoryRefreshInterval > 0 &&
    nextTurn - session.lastPostHistoryTurn >= config.postHistoryRefreshInterval;

  if (shouldRefreshPostHistory) {
    if (preset) {
      const compiled = compilePreset(preset, ctx, {}, { ejsRender });
      Object.assign(ctx.vars, compiled.variables);
      if (compiled.postHistoryText.trim()) {
        parts.push(compiled.postHistoryText.trim());
        injectedPostHistory = true;
      }
    } else if (card.postHistoryInstructions.trim()) {
      parts.push(renderText(card.postHistoryInstructions).trim());
      injectedPostHistory = true;
    }
  }

  // L3b: Compact live state anchor (only if state changed)
  const compactState = formatCompactState(session.state, card.name);
  const stateHash = hashText(compactState);
  let injectedState = false;
  if (compactState && stateHash !== session.lastStateInjectedHash) {
    parts.push(compactState);
    injectedState = true;
  }

  // L3c: If memory plugin was toggled on mid-session (non-director mode), inject contract once
  const memContract = buildMemoryPromptInstruction(config.memoryPlugin, {
    tableDbEnabled: Boolean(tableDbEnabled),
  });
  if (memContract && !session.memoryContractInjected) {
    parts.push(memContract);
    session.memoryContractInjected = true;
  } else if (!memContract && session.memoryContractInjected) {
    session.memoryContractInjected = false;
  }

  // L3d: Runtime helper-script injected prompts (e.g. `injectPrompts` from pre-generation scripts)
  for (const prompt of scriptInjectedPrompts ?? []) {
    if (!prompt || prompt.position === 'none') continue;
    const text = typeof prompt.content === 'string' ? prompt.content.trim() : '';
    if (text) parts.push(text);
  }

  const rawPreMessage = parts.filter(Boolean).join('\n\n');
  const filteredPre = filterSensitiveWordsToBopomofo(rawPreMessage, config.sensitiveWordFilter);
  const preBopomofoHint =
    filteredPre.hitCount > 0 ? buildBopomofoFilterHint(config.sensitiveWordFilter) : '';

  return {
    systemMessage: [filteredPre.text, preBopomofoHint].filter(Boolean).join('\n\n'),
    triggeredLorebookKeys: scan.triggered.map((x) => x.entryKey),
    skippedByCooldown: scan.skippedByCooldown,
    injectedPostHistory,
    injectedState,
    stateHash,
    variables: { ...ctx.vars },
  };
}
