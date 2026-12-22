import type { TavernStorage } from '../core/storage.js';
import {
  assembleSessionStart,
  type HistoryBuilder,
  type HistoryItemsBuilder,
  type PromptTokenReport,
} from '../core/prompt-assembler.js';
import { hasEjsInAssets, initEjsSandbox, renderEjsTemplate } from '../core/ejs-engine.js';
import { evaluateMacros, type MacroContext } from '../core/macro-engine.js';
import { groupOutletEntries, resolveStackedLorebooks, scanLorebooks } from '../core/lorebook-engine.js';
import { SYSTEM_MARKER_MAP } from '../core/preset-parser.js';
import { applyRegexScripts, resolveRegexScripts } from '../core/regex-engine.js';
import { buildMessageIdMap } from '../core/message-ids.js';
import { StoryLogStore, resolveStoryKey, visibleTurnsForContext } from '../core/story-log.js';
import { stripThinkingBlocks } from '../core/thinking-utils.js';
import { stripScratchpadUpdateTags } from '../core/scratchpad-utils.js';
import { estimateTokens } from '../core/tokenizer.js';
import { mergeChatAnalysisLorebooks, resolveActiveOpeningGreeting } from '../core/analyzer-engine.js';
import { loadActiveTableDbLorebook } from './table-db-runner.js';
import {
  createDefaultState,
  resolvePeriodicAnalyzerConfig,
  resolveTableDatabaseConfig,
  type LiveCharacterState,
  type Lorebook,
  type PromptSnapshot,
  type StoryTurn,
} from '../core/types.js';

export interface PromptTokenReportResult extends PromptTokenReport {
  /** Number of turns in the active branch */
  turnCount: number;
  /** Hidden message count (excluded from context and Total Tokens) */
  hiddenMessageCount: number;
  /** First (oldest) message ID included in active context when older messages were trimmed; null if all fit */
  contextCutoffMessageId?: number | null;
  /** Count of unhidden older messages trimmed outside the active context window */
  trimmedHistoryCount?: number;
}

export interface InspectPromptItem {
  name: string;
  role: 'system' | 'user' | 'assistant';
  tokens: number;
  content: string;
  messageId?: number;
}

export interface InspectPromptMarkerResult {
  identifier: string;
  title: string;
  totalTokens: number;
  items: InspectPromptItem[];
}

export async function assembleDirectGenerationBundle(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  opts: {
    pendingInput?: string;
    omitDeliveryBlock?: boolean;
    overrideTurns?: StoryTurn[];
    /** Optional target turnId being regenerated / swiped / completed — slices history strictly prior to it */
    targetTurnId?: string;
    overrideStatData?: Record<string, unknown>;
    overrideState?: LiveCharacterState;
  } = {},
) {
  const config = storage.getConfig();
  if (!config.activeCardId) return null;
  const card = storage.getCard(config.activeCardId);
  if (!card) return null;
  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const slot = config.activeChatSlots?.[card.id] || 'default';
  const storyKey = resolveStoryKey(card.id, slot);
  const { lorebooks, bookSources } = resolveStackedLorebooks({
    card,
    config,
    storyKey,
    getLorebook: (id) => storage.getLorebook(id),
  });
  if (hasEjsInAssets(card, preset, lorebooks)) {
    try {
      await initEjsSandbox();
    } catch {
      // EJS falls back to raw text when the sandbox is unavailable
    }
  }

  const rawTurns = opts.overrideTurns ?? storyLog.readTurns(storyKey);
  const pendingInputTrimmed = opts.pendingInput?.trim() ?? '';
  const explicitTargetIdx =
    !opts.overrideTurns && opts.targetTurnId
      ? rawTurns.findIndex((t) => t.turnId === opts.targetTurnId)
      : -1;
  const lastRawTurn = rawTurns.length > 0 ? rawTurns[rawTurns.length - 1] : undefined;
  // Deduplicate active / edited / swiped / trailing `userOnly` turn:
  // pass strictly turns prior to the target turn so `currentUserInput` is NEVER duplicated in historyTurns.
  const turns =
    explicitTargetIdx !== -1
      ? rawTurns.slice(0, explicitTargetIdx)
      : !opts.overrideTurns &&
          pendingInputTrimmed &&
          lastRawTurn?.userOnly &&
          ((lastRawTurn.userMessage ?? '').trim() === pendingInputTrimmed ||
            (!(lastRawTurn.userMessage ?? '').trim() && pendingInputTrimmed === 'Continue.'))
        ? rawTurns.slice(0, -1)
        : rawTurns;
  const shared = storage.getSession('default');
  const session = {
    ...shared,
    variables: { ...(shared.variables ?? {}) },
    statData: opts.overrideStatData !== undefined ? { ...opts.overrideStatData } : { ...(shared.statData ?? {}) },
    state: opts.overrideState ? { ...opts.overrideState } : { ...shared.state },
    turnCount: opts.overrideTurns ? opts.overrideTurns.length : shared.turnCount,
    injectedLorebookTurns: {},
    isWriterSubagent: config.directorMode !== false,
  };

  const analyzerEnabled = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer).enabled;
  const tableDbEnabled = resolveTableDatabaseConfig(config.tableDatabase).enabled;
  const tableDbLorebook = tableDbEnabled ? loadActiveTableDbLorebook(storage, storyKey) : null;
  const openingText = resolveActiveOpeningGreeting(card, config.activeGreetingIndices?.[storyKey] ?? 0);
  const hasOpeningGreeting = Boolean(openingText);
  const greetingHidden = Boolean(config.hiddenGreetings?.[storyKey]);

  const chatAnalysisLorebook = analyzerEnabled ? storage.getChatAnalysisLorebook(storyKey) : null;
  const mergedBooks = chatAnalysisLorebook
    ? mergeChatAnalysisLorebooks(card.embeddedLorebook, lorebooks, chatAnalysisLorebook)
    : { embeddedLorebook: card.embeddedLorebook, lorebooks };
  const effectiveLorebooks = tableDbLorebook ? [...mergedBooks.lorebooks, tableDbLorebook] : mergedBooks.lorebooks;
  const effectiveCard =
    mergedBooks.embeddedLorebook !== card.embeddedLorebook
      ? { ...card, embeddedLorebook: mergedBooks.embeddedLorebook }
      : card;

  const activeRegexScripts = resolveRegexScripts(storage.getGlobalRegexScripts(), preset, card);
  const wiSettings = config.worldInfoSettings;
  const includeNames = wiSettings?.includeNames !== false;
  const maxRecentWindow = Math.max(
    12,
    wiSettings?.scanDepth ?? 5,
    wiSettings?.maxDepth ?? 0,
    ...(effectiveLorebooks.map((b) => b.scanDepth || 4)),
  );
  const pendingInput = opts.pendingInput?.trim();
  const recentTurnTexts: string[] = [];
  const visTurns = visibleTurnsForContext(turns);
  const scanSlice = maxRecentWindow >= visTurns.length ? visTurns : visTurns.slice(-maxRecentWindow);
  let scanDepth = pendingInput ? 1 : 0;
  const scannedRecentReversed: string[] = [];
  for (let i = scanSlice.length - 1; i >= 0; i--) {
    const t = scanSlice[i];
    const macroCtx = {
      char: card.name,
      user: t.userName || config.userName || 'User',
      persona: config.userPersona,
      scenario: card.scenario,
      vars: { ...session.variables },
      statData: session.statData,
    };
    if (!t.userOnly && t.narrative) {
      const aiDepth = scanDepth++;
      const baseAi = stripScratchpadUpdateTags(stripThinkingBlocks(t.narrative));
      const cleaned =
        activeRegexScripts.length > 0
          ? applyRegexScripts(baseAi, activeRegexScripts, {
              placement: 2,
              target: 'prompt',
              depth: aiDepth,
              macroCtx,
            })
          : baseAi;
      if (cleaned.trim()) {
        scannedRecentReversed.push(includeNames ? `${card.name}: ${cleaned}` : cleaned);
      }
    }
    if (t.userMessage) {
      const userDepth = scanDepth++;
      const speaker = t.userName || config.userName || 'User';
      const cleanedUser =
        activeRegexScripts.length > 0
          ? applyRegexScripts(t.userMessage, activeRegexScripts, {
              placement: 1,
              target: 'prompt',
              depth: userDepth,
              macroCtx,
            })
          : t.userMessage;
      if (cleanedUser.trim()) {
        scannedRecentReversed.push(includeNames ? `${speaker}: ${cleanedUser}` : cleanedUser);
      }
    }
  }
  scannedRecentReversed.reverse();
  recentTurnTexts.push(...scannedRecentReversed);
  if (pendingInput) {
    const speaker = config.userName || 'User';
    const cleanedPending =
      activeRegexScripts.length > 0
        ? applyRegexScripts(pendingInput, activeRegexScripts, {
            placement: 1,
            target: 'prompt',
            depth: 0,
            macroCtx: {
              char: card.name,
              user: speaker,
              persona: config.userPersona,
              scenario: card.scenario,
              vars: { ...session.variables },
              statData: session.statData,
            },
          })
        : pendingInput;
    if (cleanedPending.trim()) {
      recentTurnTexts.push(includeNames ? `${speaker}: ${cleanedPending}` : cleanedPending);
    }
  }

  const userName = config.userName || 'User';
  const renderedOpening = openingText
    ? evaluateMacros(openingText, {
        char: card.name,
        user: userName,
        persona: config.userPersona,
        scenario: card.scenario,
        vars: { ...session.variables },
        statData: session.statData,
      }).trim()
    : '';

  const initialHistoryDepth = pendingInput ? 1 : 0;
  const historyBuilder: HistoryBuilder | undefined =
    turns.length > 0
      ? (budgetTokens, o) =>
          storyLog.formatForForkResume(
            turns,
            card.name,
            config.legacyUserName || userName,
            {
              // Strictly controlled by Context Size (tokens) and manual /hide state
              maxContextTokens: budgetTokens,
              hasOpeningGreeting,
              namesBehavior: o.namesBehavior,
              initialDepth: initialHistoryDepth,
            },
            activeRegexScripts,
          )
      : undefined;

  const historyItemsBuilder: HistoryItemsBuilder = (budgetTokens, o) =>
    storyLog.collectBudgetedHistoryItems(
      turns,
      card.name,
      config.legacyUserName || userName,
      {
        maxContextTokens: budgetTokens,
        namesBehavior: o.namesBehavior,
        hasOpening: hasOpeningGreeting,
        openingText: renderedOpening,
        greetingHidden,
        initialDepth: initialHistoryDepth,
      },
      activeRegexScripts,
    );

  const branchNotebook = storage.getBranchLoreNotebook(storyKey);
  const bundle = assembleSessionStart({
    config: { ...config, memoryPlugin: undefined },
    card: effectiveCard,
    preset,
    lorebooks: effectiveLorebooks,
    session,
    historyBuilder,
    historyItemsBuilder,
    greetingHidden,
    recentTurnTexts,
    currentUserInput: pendingInput || undefined,
    loreNotebookText: branchNotebook.content,
    tableDbEnabled: tableDbEnabled && Boolean(tableDbLorebook),
    bookSources,
    deterministicProbability: !pendingInput,
    omitDeliveryBlock: Boolean(opts.omitDeliveryBlock),
    regexScripts: activeRegexScripts,
  });

  let hiddenMessageCount = config.hiddenGreetings?.[storyKey] && hasOpeningGreeting ? 1 : 0;
  for (const t of turns) {
    if (t.userMessage && t.userHidden) hiddenMessageCount += 1;
    if (!t.userOnly && t.hidden) hiddenMessageCount += 1;
  }

  return {
    bundle,
    turns,
    hiddenMessageCount,
    card: effectiveCard,
    preset,
    effectiveLorebooks,
    activeRegexScripts,
    recentTurnTexts,
    openingText,
    hasOpeningGreeting,
    greetingHidden: Boolean(config.hiddenGreetings?.[storyKey]),
    storyKey,
    config,
    session,
  };
}

/**
 * Side-effect-free dry run of the SessionStart prompt assembly for the active card/preset/branch,
 * used by the side pane to display SillyTavern-style "Total Tokens: X / Context Size".
 */
export async function buildPromptTokenReport(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  opts: { pendingInput?: string } = {},
): Promise<PromptTokenReportResult | null> {
  const assembled = await assembleDirectGenerationBundle(storage, storyLog, opts);
  if (!assembled) return null;

  const idMap = buildMessageIdMap(assembled.turns, {
    hasOpening: assembled.hasOpeningGreeting,
    greetingHidden: assembled.greetingHidden,
  });
  const visibleIds = idMap.filter((m) => !m.hidden).map((m) => m.id);
  const includedIds = assembled.bundle.promptSnapshot.segments
    .filter((s) => s.category === 'chat_history' && typeof s.messageId === 'number')
    .map((s) => s.messageId as number);
  const includedSet = new Set(includedIds);
  const trimmedIds = visibleIds.filter((id) => !includedSet.has(id));
  const trimmedHistoryCount = trimmedIds.length;
  const lastTrimmedId = trimmedIds.length > 0 ? Math.max(...trimmedIds) : -1;
  const contextCutoffMessageId =
    trimmedHistoryCount > 0
      ? (includedIds.filter((id) => id > lastTrimmedId).sort((a, b) => a - b)[0] ?? null)
      : null;

  return {
    ...assembled.bundle.tokenReport,
    turnCount: assembled.turns.length,
    hiddenMessageCount: assembled.hiddenMessageCount,
    contextCutoffMessageId,
    trimmedHistoryCount,
  };
}

/**
 * SillyTavern-style "Inspect -> Prompt List" inspector for a system marker (e.g. `chatHistory`,
 * `worldInfoBefore`, `charDescription`, `worldInfoAfter`, etc.) or custom prompt.
 * Returns every active item with exact post-regex / post-macro text and token count.
 */
export async function inspectPromptMarker(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  identifier: string,
): Promise<InspectPromptMarkerResult | null> {
  const assembled = await assembleDirectGenerationBundle(storage, storyLog, {});
  if (!assembled) return null;

  const {
    bundle,
    turns,
    card,
    preset,
    effectiveLorebooks,
    activeRegexScripts,
    recentTurnTexts,
    openingText,
    hasOpeningGreeting,
    greetingHidden,
    config,
    session,
  } = assembled;

  const allBooks = card.embeddedLorebook
    ? [card.embeddedLorebook, ...effectiveLorebooks]
    : effectiveLorebooks;
  const userName = config.userName || 'User';

  const ctx: MacroContext = {
    char: card.name,
    user: userName,
    persona: config.userPersona,
    scenario: card.scenario,
    vars: { ...bundle.variables },
    statData: bundle.statData,
  };

  const ejsRender = (raw: string): string =>
    renderEjsTemplate(raw, {
      statData: bundle.statData,
      vars: ctx.vars,
      card,
      lorebooks: allBooks,
      userName,
    });
  const renderText = (raw: string): string => evaluateMacros(ejsRender(raw), ctx).trim();

  const scan = scanLorebooks(allBooks, {
    recentMessages: recentTurnTexts,
    currentTurn: Math.max(1, session.turnCount + 1),
    cooldownTurns: config.cooldownTurns,
    injectedLorebookTurns: {},
  });
  const allActiveLore = [...scan.constantBefore, ...scan.constantAfter, ...scan.triggered];
  ctx.outlets = groupOutletEntries(allActiveLore, (content) =>
    evaluateMacros(content.includes('<%') ? ejsRender(content) : content, ctx),
  );

  const presetPrompt = preset?.prompts.find((p) => p.identifier === identifier);
  const title = presetPrompt?.name || SYSTEM_MARKER_MAP.get(identifier) || identifier;
  const items: InspectPromptItem[] = [];

  if (identifier === 'chatHistory') {
    const renderedOpening = openingText ? renderText(openingText) : '';
    const historyItems = storyLog.collectBudgetedHistoryItems(
      turns,
      card.name,
      config.legacyUserName || userName,
      {
        maxContextTokens: bundle.tokenReport.historyBudget,
        namesBehavior: bundle.tokenReport.settings.namesBehavior,
        hasOpening: hasOpeningGreeting,
        openingText: renderedOpening,
        greetingHidden,
      },
      activeRegexScripts,
    );
    for (const h of historyItems) {
      items.push(h);
    }
  } else if (identifier === 'worldInfoBefore' || identifier === 'worldInfoAfter') {
    const pos = identifier === 'worldInfoBefore' ? 'before_char' : 'after_char';
    const matched = allActiveLore
      .filter((x) => x.entry.position === pos)
      .sort((a, b) => a.entry.order - b.entry.order);
    for (const m of matched) {
      const text = renderText(m.entry.content);
      if (!text) continue;
      items.push({
        name: m.entry.comment || `Entry #${m.entry.uid}`,
        role: 'system',
        tokens: estimateTokens(text),
        content: text,
      });
    }
  } else if (identifier === 'charDescription') {
    const text = renderText(card.description);
    if (text) items.push({ name: `charDescription (${card.name})`, role: 'system', tokens: estimateTokens(text), content: text });
  } else if (identifier === 'charPersonality') {
    const text = renderText(card.personality);
    if (text) items.push({ name: `charPersonality (${card.name})`, role: 'system', tokens: estimateTokens(text), content: text });
  } else if (identifier === 'scenario') {
    const text = renderText(card.scenario);
    if (text) items.push({ name: 'scenario', role: 'system', tokens: estimateTokens(text), content: text });
  } else if (identifier === 'personaDescription') {
    const text = renderText(config.userPersona);
    if (text) items.push({ name: `personaDescription (${userName})`, role: 'system', tokens: estimateTokens(text), content: text });
  } else if (identifier === 'aiLoreNotebook') {
    const nb = storage.getBranchLoreNotebook(assembled.storyKey);
    const enabled = Boolean(config.aiLoreNotebook?.enabled);
    const text = enabled && nb.content.trim() ? nb.content.trim() : '';
    if (text) {
      items.push({
        name: `aiLoreNotebook${nb.lastUpdatedMessageId !== undefined ? ` (updated @ #${nb.lastUpdatedMessageId})` : ''}`,
        role: 'system',
        tokens: estimateTokens(text),
        content: text,
      });
    }
  } else if (identifier === 'dialogueExamples') {
    const beforeEm = allActiveLore
      .filter((x) => x.entry.position === 'before_example')
      .sort((a, b) => a.entry.order - b.entry.order);
    const afterEm = allActiveLore
      .filter((x) => x.entry.position === 'after_example')
      .sort((a, b) => a.entry.order - b.entry.order);
    for (const m of beforeEm) {
      const text = renderText(m.entry.content);
      if (text) items.push({ name: `[↑EM] ${m.entry.comment}`, role: 'system', tokens: estimateTokens(text), content: text });
    }
    const ex = renderText(card.messageExample ?? '');
    if (ex) items.push({ name: `dialogueExamples (${card.name})`, role: 'system', tokens: estimateTokens(ex), content: ex });
    for (const m of afterEm) {
      const text = renderText(m.entry.content);
      if (text) items.push({ name: `[↓EM] ${m.entry.comment}`, role: 'system', tokens: estimateTokens(text), content: text });
    }
  } else if (presetPrompt) {
    const text = renderText(presetPrompt.content);
    if (text) {
      items.push({
        name: presetPrompt.name,
        role: presetPrompt.role,
        tokens: estimateTokens(text),
        content: text,
      });
    }
  }

  const totalTokens = items.reduce((sum, x) => sum + x.tokens, 0);
  return { identifier, title, totalTokens, items };
}

/**
 * Returns the saved PromptSnapshot for a given assistant turn (or dynamically reconstructs
 * the exact prompt up to that message #N on demand for older/imported .jsonl messages),
 * OR builds a live pre-send Preview Prompt snapshot when `previewInput` is provided.
 */
export async function getOrReconstructPromptSnapshot(
  storage: TavernStorage,
  storyLog: StoryLogStore,
  opts: {
    turnId?: string;
    messageId?: number;
    swipeId?: number;
    previewInput?: string;
  } = {},
): Promise<PromptSnapshot | null> {
  if (opts.previewInput !== undefined) {
    const assembled = await assembleDirectGenerationBundle(storage, storyLog, {
      pendingInput: opts.previewInput,
      omitDeliveryBlock: true,
    });
    if (!assembled) return null;
    return {
      ...assembled.bundle.promptSnapshot,
      preview: true,
      reconstructed: false,
    };
  }

  const config = storage.getConfig();
  if (!config.activeCardId) return null;
  const slot = config.activeChatSlots?.[config.activeCardId] || 'default';
  const storyKey = resolveStoryKey(config.activeCardId, slot);

  if (opts.turnId) {
    const saved = storage.getPromptSnapshot(storyKey, opts.turnId, opts.swipeId);
    if (saved) {
      return {
        ...saved,
        reconstructed: false,
        targetMessageId: opts.messageId ?? saved.targetMessageId,
      };
    }

    const allTurns = storyLog.readTurns(storyKey);
    const turnIdx = allTurns.findIndex((t) => t.turnId === opts.turnId);
    if (turnIdx < 0) return null;
    const targetTurn = allTurns[turnIdx];

    let priorTurns: StoryTurn[];
    let pendingInput: string | undefined;
    if (targetTurn.userMessage && !targetTurn.userHidden) {
      priorTurns = allTurns.slice(0, turnIdx);
      pendingInput = targetTurn.userMessage;
    } else if (
      turnIdx > 0 &&
      allTurns[turnIdx - 1].userOnly &&
      allTurns[turnIdx - 1].userMessage &&
      !allTurns[turnIdx - 1].userHidden
    ) {
      priorTurns = allTurns.slice(0, turnIdx - 1);
      pendingInput = allTurns[turnIdx - 1].userMessage;
    } else {
      priorTurns = allTurns.slice(0, turnIdx);
      pendingInput = undefined;
    }

    let overrideStatData: Record<string, unknown> = {};
    let overrideState: LiveCharacterState = createDefaultState();
    for (let i = priorTurns.length - 1; i >= 0; i--) {
      if (priorTurns[i].statData && Object.keys(overrideStatData).length === 0) {
        overrideStatData = { ...priorTurns[i].statData };
      }
      if (priorTurns[i].statsSnapshot && overrideState.location === '') {
        overrideState = { ...overrideState, ...priorTurns[i].statsSnapshot };
      }
    }

    const assembled = await assembleDirectGenerationBundle(storage, storyLog, {
      pendingInput,
      omitDeliveryBlock: true,
      overrideTurns: priorTurns,
      overrideStatData,
      overrideState,
    });
    if (!assembled) return null;
    return {
      ...assembled.bundle.promptSnapshot,
      reconstructed: true,
      targetMessageId: opts.messageId,
    };
  }

  return null;
}
