import { isDirectMain } from './is-direct-main.js';
import { activePersonaSignature, readTurnPersona } from '../core/user-personas.js';
import {
  extractWriterDispatchTurnId,
  formatTurnHandoff,
  isStaticWriterDispatch,
} from '../core/story-turn-handoff.js';
import { TavernStorage } from '../core/storage.js';
import {
  assembleSessionStart,
  splitIntoInjectChunks,
  type HistoryBuilder,
  type HistoryItemsBuilder,
} from '../core/prompt-assembler.js';
import { evaluateMacros } from '../core/macro-engine.js';
import { resolveStackedLorebooks } from '../core/lorebook-engine.js';
import { stripThinkingBlocks } from '../core/thinking-utils.js';
import { stripScratchpadUpdateTags } from '../core/scratchpad-utils.js';
import { hasEjsInAssets, initEjsSandbox } from '../core/ejs-engine.js';
import { applyRegexScripts, resolveRegexScripts } from '../core/regex-engine.js';
import { StoryLogStore, resolveStoryKey, sliceHistoryBeforeTargetTurn, visibleTurnsForContext } from '../core/story-log.js';
import {
  mergeChatAnalysisLorebooks,
  resolveActiveOpeningGreeting,
} from '../core/analyzer-engine.js';
import { resolveMemoryPluginConfig } from '../core/memory-engine.js';
import { getEffectiveDbBoundaryOrdinal } from '../core/table-db-engine.js';
import {
  getFreshAnalyzerQueueInfo,
  isAnalyzerSubagentPromptText,
  popAndBuildNextSubagentJob,
} from './analyzer-runner.js';
import {
  consumePendingPlotPlan,
  isPlotPlannerEffectivelyEnabled,
  loadActiveTableDbLorebook,
} from './table-db-runner.js';
import { readRecentTranscriptTexts } from './transcript-reader.js';
import {
  resolvePeriodicAnalyzerConfig,
  resolveTableDatabaseConfig,
  type Lorebook,
  type ScriptInjectedPrompt,
  type StoryTurn,
} from '../core/types.js';

export interface SessionStartInput {
  conversationId?: string;
  rootConversationId?: string;
  lastUserInput?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  transcript_path?: string;
  modelName?: string;
}

export interface HookOutput {
  injectSteps?: Array<{ systemMessage: { systemMessage: string } }>;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function handleSessionStart(
  payload: SessionStartInput,
  storage = new TavernStorage(),
): HookOutput {
  let config = storage.getConfig();

  if (!config.enabled || !config.activeCardId) {
    return {};
  }

  const card = storage.getCard(config.activeCardId);
  if (!card) {
    return {};
  }

  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const activeSlotEarly = config.activeChatSlots?.[card.id] || 'default';
  const storyKeyEarly = resolveStoryKey(card.id, activeSlotEarly);
  const { lorebooks, bookSources } = resolveStackedLorebooks({
    card,
    config,
    storyKey: storyKeyEarly,
    getLorebook: (id) => storage.getLorebook(id),
  });

  const convId = payload.conversationId || 'default';
  const session = storage.getSession(convId);
  // Sync latest live state & MVU statData written by MCP server ('default' shared store)
  let pendingDirectorInput = '';
  let pendingTargetTurnId: string | undefined;
  let turnId: string | undefined;
  let hostBoundWriter = false;
  let scriptInjectedPrompts: ScriptInjectedPrompt[] | undefined;
  const shared = convId === 'default' ? session : storage.getSession('default');
  if (convId !== 'default') {
    session.state = { ...session.state, ...shared.state };
    session.statData = { ...(shared.statData ?? {}) };
  }

  // In Director Mode, only the freshly spawned story-writer subagent unlocks when PreInvocation
  // (after verifying rpModeActive) has promoted pendingDirectorInput within the last 5 minutes.
  // Unrelated windows or subagents never unlock from stagedSidePaneInput alone.
  const hasFreshDirectorInput =
    typeof shared.pendingDirectorInput === 'string' &&
    (shared.pendingDirectorInput.length > 0 ||
      Boolean(shared.pendingDirectorTargetTurnId) ||
      Boolean(shared.pendingDirectorIsSwipe)) &&
    Date.now() - (shared.pendingDirectorInputAt ?? 0) <= 300_000;
  const pendingForkPeek = storage.peekPendingFork();
  const hasMatchingPendingFork = Boolean(pendingForkPeek && pendingForkPeek.cardId === card.id);

  // Detect story-analyzer subagent boot BEFORE story-writer routing so stale pendingDirectorInput
  // from earlier OOC chat messages (or QRF pre-planning staged input) can never hijack a booting
  // story-analyzer subagent. When all 3 optional engines are disabled, skip ALL queue checks cleanly.
  const analyzerEnabled = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer).enabled;
  const tableDbEnabled = resolveTableDatabaseConfig(config.tableDatabase).enabled;
  const plotPlannerActive = isPlotPlannerEffectivelyEnabled(config);
  const anyBackgroundJobEnabled = analyzerEnabled || tableDbEnabled || plotPlannerActive;
  const analyzerQueueInfo =
    !session.rpModeActive && !hasMatchingPendingFork
      ? getFreshAnalyzerQueueInfo(storage)
      : { count: 0, newestCreatedAt: 0, oldestCreatedAt: 0 };

  const analyzerRootId = payload.rootConversationId;
  const analyzerOriginId = shared.directorOriginConversationId;
  const analyzerRootMismatch = Boolean(
    analyzerRootId && analyzerOriginId && (analyzerRootId !== analyzerOriginId || convId === analyzerRootId),
  );

  if (
    (anyBackgroundJobEnabled || analyzerQueueInfo.count > 0) &&
    !session.rpModeActive &&
    !hasMatchingPendingFork &&
    !analyzerRootMismatch &&
    analyzerQueueInfo.count > 0
  ) {
    const recentBootTexts = payload.transcriptPath
      ? readRecentTranscriptTexts(payload.transcriptPath, 6)
      : [];
    const explicitAnalyzerBoot =
      isAnalyzerSubagentPromptText(payload.lastUserInput) ||
      recentBootTexts.some((t) => isAnalyzerSubagentPromptText(t));
    // Never hijack an explicit story-writer boot even if a queued backlog job happens to have a newer timestamp!
    const isWriterBootText = (t?: string) =>
      Boolean(
        t &&
          (isStaticWriterDispatch(t) || Boolean(extractWriterDispatchTurnId(t)) || t.includes('story_commit_turn')) &&
          !isAnalyzerSubagentPromptText(t),
      );
    const explicitWriterBoot =
      !explicitAnalyzerBoot &&
      (isWriterBootText(payload.lastUserInput) || recentBootTexts.some((t) => isWriterBootText(t)));
    const analyzerQueueIsNewerOrSole =
      !explicitWriterBoot &&
      (!hasFreshDirectorInput ||
        explicitAnalyzerBoot ||
        analyzerQueueInfo.newestCreatedAt >= (shared.pendingDirectorInputAt ?? 0));

    if (analyzerQueueIsNewerOrSole) {
      const analyzerJob = popAndBuildNextSubagentJob(storage);
      if (analyzerJob) {
        session.isAnalyzerSubagent = true;
        session.isWriterSubagent = true;
        storage.saveSession(session);
        const analyzerChunks = splitIntoInjectChunks(analyzerJob.systemMessage, 20480);
        if (analyzerChunks.length > 0) {
          return {
            injectSteps: analyzerChunks.map((chunk) => ({
              systemMessage: { systemMessage: chunk },
            })),
          };
        }
      }
    }
  }

  if (config.directorMode) {
    if (!hasFreshDirectorInput) {
      if (
        shared.pendingDirectorInput !== undefined ||
        shared.pendingDirectorTargetTurnId ||
        shared.pendingDirectorIsSwipe ||
        shared.pendingDirectorScriptPrompts
      ) {
        if (
          shared.pendingDirectorInput !== undefined &&
          shared.pendingDirectorInput === shared.lastUserInputForCommit
        ) {
          shared.lastUserInputForCommit = undefined;
          shared.lastTurnPersona = undefined;
        }
        shared.pendingDirectorInput = undefined;
        shared.pendingDirectorInputAt = undefined;
        shared.pendingDirectorTargetTurnId = undefined;
        shared.pendingDirectorIsSwipe = undefined;
        shared.pendingDirectorScriptPrompts = undefined;
        storage.saveSession(shared);
      }
      // If the user just clicked "Fork Branch" into a new conversation, bind this window to RP mode
      // so the first message in the forked window dispatches normally.
      if (hasMatchingPendingFork && !session.rpModeActive) {
        session.rpModeActive = true;
        storage.saveSession(session);
      }
      return {};
    }
    const rootId = payload.rootConversationId;
    const originId = shared.directorOriginConversationId;
    const id = shared.lastIssuedCommitId;
    const trimmedInput = payload.lastUserInput?.trim() ?? '';
    const markerTurnId = extractWriterDispatchTurnId(trimmedInput);
    const isStaticDispatch = isStaticWriterDispatch(trimmedInput);
    // Real modern host metadata must match this dispatch's root and distinguish the child.
    // A marked call from an earlier round is rejected, never retagged with the current ID.
    if (rootId && originId && (rootId !== originId || convId === rootId)) return {};
    if (markerTurnId && markerTurnId !== id) return {};
    if (session.isWriterSubagent) return {};
    pendingDirectorInput = shared.pendingDirectorInput ?? '';
    pendingTargetTurnId = shared.pendingDirectorTargetTurnId ?? shared.activeTargetTurnId;
    const pendingIsSwipe = Boolean(shared.pendingDirectorIsSwipe ?? shared.activeIsSwipe);
    if (pendingTargetTurnId) {
      session.writerTargetTurnId = pendingTargetTurnId;
      session.writerIsSwipe = pendingIsSwipe || undefined;
    }
    const dispatchedPersona =
      pendingDirectorInput === (shared.lastUserInputForCommit ?? '') || Boolean(pendingTargetTurnId)
        ? readTurnPersona(shared, resolveStoryKey(card.id, config.activeChatSlots?.[card.id]))
        : undefined;
    if (dispatchedPersona) {
      turnId = shared.lastIssuedCommitId;
      if (turnId) {
        session.stopHookTurnId = turnId;
        session.stopHookCommittedTurnId = undefined;
      }
      if (turnId && rootId && rootId === originId && convId !== rootId && (isStaticDispatch || Boolean(markerTurnId))) {
        session.writerTurnBinding = { turnId, rootConversationId: rootId };
        hostBoundWriter = true;
      }
      config = { ...config, userName: dispatchedPersona.userName, userPersona: dispatchedPersona.userPersona };
    }
    scriptInjectedPrompts = shared.pendingDirectorScriptPrompts;
    const bootTranscriptPath = payload.transcriptPath ?? payload.transcript_path;
    shared.pendingDirectorInput = undefined;
    shared.pendingDirectorInputAt = undefined;
    shared.pendingDirectorTargetTurnId = undefined;
    shared.pendingDirectorIsSwipe = undefined;
    shared.stagedSidePaneInput = undefined;
    shared.stagedSidePaneInputAt = undefined;
    shared.stagedSubmissionId = undefined;
    shared.stagedTargetTurnId = undefined;
    shared.stagedIsSwipe = undefined;
    shared.pendingDirectorScriptPrompts = undefined;
    shared.stagedScriptPrompts = undefined;
    shared.stagedScriptPromptsAt = undefined;
    shared.activeWriterConversationId = convId !== 'default' ? convId : undefined;
    if (bootTranscriptPath) {
      shared.activeWriterTranscriptPath = bootTranscriptPath;
      session.writerTranscriptPath = bootTranscriptPath;
    }
    storage.saveSession(shared);
    session.isWriterSubagent = true;
    // Persist isWriterSubagent immediately before assembleSessionStart() so hooks see it atomically
    storage.saveSession(session);
  } else {
    const hasFreshStagedPrompts =
      Array.isArray(shared.stagedScriptPrompts) &&
      shared.stagedScriptPrompts.length > 0 &&
      Date.now() - (shared.stagedScriptPromptsAt ?? 0) <= 300_000;
    if (config.statelessPerTurn && hasFreshStagedPrompts) {
      scriptInjectedPrompts = shared.stagedScriptPrompts;
    }
    if (
      shared.pendingDirectorInput ||
      shared.stagedSidePaneInput ||
      shared.pendingDirectorScriptPrompts ||
      (config.statelessPerTurn && (shared.stagedScriptPrompts || shared.stagedScriptPromptsAt))
    ) {
      shared.pendingDirectorInput = undefined;
      shared.pendingDirectorInputAt = undefined;
      shared.stagedSidePaneInput = undefined;
      shared.stagedSidePaneInputAt = undefined;
      shared.stagedSubmissionId = undefined;
      shared.pendingDirectorScriptPrompts = undefined;
      if (config.statelessPerTurn) {
        shared.stagedScriptPrompts = undefined;
        shared.stagedScriptPromptsAt = undefined;
      }
      storage.saveSession(shared);
    }
    // Non-director isolation: only inject into conversations bound via `/rp`, stateless per-turn mode,
    // or a freshly forked story branch; normal coding windows stay 100% untouched.
    if (hasMatchingPendingFork && !session.rpModeActive) {
      session.rpModeActive = true;
    }
    if (!session.rpModeActive && !config.statelessPerTurn) {
      return {};
    }
  }

  const activeSlotForAnalysis = config.activeChatSlots?.[card.id] || 'default';
  const storyKeyForAnalysis = resolveStoryKey(card.id, activeSlotForAnalysis);
  const pendingPlotPlan = plotPlannerActive
    ? consumePendingPlotPlan(storage, storyKeyForAnalysis)
    : null;
  const tableDbState = tableDbEnabled
    ? storage.getStoryTableDatabase(storyKeyForAnalysis)
    : null;
  const tableDbLorebook = tableDbEnabled
    ? loadActiveTableDbLorebook(storage, storyKeyForAnalysis, {
        recalledCodes: pendingPlotPlan?.recalledCodes,
      })
    : null;
  const memCfg = resolveMemoryPluginConfig(config.memoryPlugin);
  const tableDbTakeoverActive = Boolean(
    memCfg.enabled &&
      memCfg.longTermMode === 'table_db_takeover' &&
      tableDbEnabled &&
      tableDbLorebook,
  );
  const tableDbCoveredOrdinal = tableDbTakeoverActive
    ? getEffectiveDbBoundaryOrdinal(tableDbState)
    : 0;
  const openingRawText = resolveActiveOpeningGreeting(
    card,
    config.activeGreetingIndices?.[storyKeyForAnalysis] ?? 0,
  );
  const hasOpeningGreeting = Boolean(openingRawText);
  const greetingHidden = Boolean(config.hiddenGreetings?.[storyKeyForAnalysis]);

  // Always auto-resume existing story turns for the active card (or pending fork if staged)
  let historyTurns: StoryTurn[] = [];
  const recentTurnTexts: string[] = [];
  const storyLog = new StoryLogStore(storage.rootDir);
  const activeRegexScripts = resolveRegexScripts(storage.getGlobalRegexScripts(), preset, card);
  // Peek before consuming: a fork staged for a DIFFERENT card must stay on disk so switching back
  // to that card can still resume it. Consuming unconditionally silently destroyed the payload.
  const pendingForkNow = storage.peekPendingFork();
  const pendingFork =
    pendingForkNow && pendingForkNow.cardId === card.id ? storage.consumePendingFork() : null;
  if (pendingFork) {
    session.state = { ...session.state, ...pendingFork.state };
    if (pendingFork.statData) {
      session.statData = { ...pendingFork.statData };
    }
    historyTurns = pendingFork.turns;
  } else {
    historyTurns = storyLog.readTurns(storyKeyForAnalysis);
  }
  // Deduplicate active / edited / swiped / paired `userOnly` turn:
  // `sliceHistoryBeforeTargetTurn` slices strictly prior to `pendingTargetTurnId` (excluding
  // target T's userMessage, Swipe 0 narrative, AND any separate paired `userOnly` turn right before T),
  // or excludes a matching trailing `userOnly` turn when no explicit targetTurnId is set.
  const slicedHistory = sliceHistoryBeforeTargetTurn(
    historyTurns,
    pendingTargetTurnId,
    pendingDirectorInput,
  );
  const historyForBuilder = slicedHistory.historyTurns;
  if (!pendingDirectorInput.trim() && slicedHistory.effectiveUserInput) {
    pendingDirectorInput = slicedHistory.effectiveUserInput;
  }

  // Hidden messages (/hide) are excluded from World Info scanning as well as from AI context.
  // Apply Prompt-Only regex scripts (respecting exact message depth) so stripped blocks like old
  // `<internal_states>` do not ghost-trigger World Info entries.
  const includeNames = config.worldInfoSettings?.includeNames !== false;
  const wiScanWindow = Math.max(
    12,
    config.worldInfoSettings?.scanDepth ?? 5,
    config.worldInfoSettings?.maxDepth ?? 0,
  );
  const visHist = visibleTurnsForContext(historyForBuilder);
  const scanSlice = visHist.slice(-wiScanWindow);
  let scanDepth = pendingDirectorInput ? 1 : 0;
  const scannedRecentReversed: string[] = [];
  for (let i = scanSlice.length - 1; i >= 0; i--) {
    const t = scanSlice[i];
    const macroCtx = {
      char: card.name,
      user: t.userName || config.userName || 'User',
      persona: config.userPersona,
      scenario: card.scenario,
      vars: { ...(session.variables ?? {}) },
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
  if (pendingDirectorInput) {
    const speaker = config.userName || 'User';
    const cleanedPending =
      activeRegexScripts.length > 0
        ? applyRegexScripts(pendingDirectorInput, activeRegexScripts, {
            placement: 1,
            target: 'prompt',
            depth: 0,
            macroCtx: {
              char: card.name,
              user: speaker,
              persona: config.userPersona,
              scenario: card.scenario,
              vars: { ...(session.variables ?? {}) },
              statData: session.statData,
            },
          })
        : pendingDirectorInput;
    if (cleanedPending.trim()) {
      recentTurnTexts.push(includeNames ? `${speaker}: ${cleanedPending}` : cleanedPending);
    }
  }

  const initialHistoryDepth = pendingDirectorInput ? 1 : 0;
  const historyBuilder: HistoryBuilder | undefined =
    historyForBuilder.length > 0
      ? (budgetTokens, opts) =>
          storyLog.formatForForkResume(
            historyForBuilder,
            card.name,
            config.legacyUserName || config.userName || 'User',
            {
              // Strictly controlled by Context Size (tokens) and manual /hide state (no sliding-window message truncation)
              maxContextTokens: budgetTokens,
              hasOpeningGreeting,
              namesBehavior: opts.namesBehavior,
              initialDepth: initialHistoryDepth,
            },
            activeRegexScripts,
          )
      : undefined;

  const chatAnalysisLorebook = analyzerEnabled
    ? storage.getChatAnalysisLorebook(storyKeyForAnalysis)
    : null;
  const mergedBooks = chatAnalysisLorebook
    ? mergeChatAnalysisLorebooks(card.embeddedLorebook, lorebooks, chatAnalysisLorebook)
    : { embeddedLorebook: card.embeddedLorebook, lorebooks };
  const effectiveLorebooks = tableDbLorebook
    ? [...mergedBooks.lorebooks, tableDbLorebook]
    : mergedBooks.lorebooks;
  const effectiveCard =
    mergedBooks.embeddedLorebook !== card.embeddedLorebook
      ? { ...card, embeddedLorebook: mergedBooks.embeddedLorebook }
      : card;

  const userName = config.userName || 'User';
  const renderedOpening = openingRawText
    ? evaluateMacros(openingRawText, {
        char: card.name,
        user: userName,
        persona: config.userPersona,
        scenario: card.scenario,
        vars: { ...(session.variables ?? {}) },
        statData: session.statData,
      }).trim()
    : '';
  const historyItemsBuilder: HistoryItemsBuilder = (budgetTokens, opts) =>
    storyLog.collectBudgetedHistoryItems(
      historyForBuilder,
      card.name,
      config.legacyUserName || userName,
      {
        maxContextTokens: budgetTokens,
        namesBehavior: opts.namesBehavior,
        hasOpening: hasOpeningGreeting,
        openingText: renderedOpening,
        greetingHidden,
        initialDepth: initialHistoryDepth,
      },
      activeRegexScripts,
    );

  const branchNotebook = storage.getBranchLoreNotebook(storyKeyForAnalysis);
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
    currentUserInput: pendingDirectorInput || undefined,
    scriptInjectedPrompts,
    plotPlanText: pendingPlotPlan?.planText,
    loreNotebookText: branchNotebook.content,
    tableDbEnabled: tableDbEnabled && Boolean(tableDbLorebook),
    bookSources,
    regexScripts: activeRegexScripts,
  });

  session.lorebookTimedState = bundle.nextLorebookTimedState;

  // Persist pending prompt snapshot so commitStoryTurn attaches the exact sent prompt to the new reply
  try {
    storage.savePendingPromptSnapshot(storyKeyForAnalysis, {
      ...bundle.promptSnapshot,
      model: payload.modelName || 'Antigravity Native',
    });
  } catch {
    // non-fatal best-effort snapshot capture
  }

  session.variables = bundle.variables;
  session.statData = bundle.statData;
  session.sessionStartCardId = card.id;
  session.sessionStartStoryKey = resolveStoryKey(card.id, config.activeChatSlots?.[card.id]);
  session.sessionStartContextEpoch = shared.storyContextEpoch;
  session.sessionStartPresetId = preset?.id ?? '';
  session.sessionStartPersonaSignature = activePersonaSignature(config);
  if (config.enablePostHistoryInjection) {
    session.lastPostHistoryTurn = session.turnCount + 1;
  }
  // Record injected lorebook entries so the next PreInvocation honors the cooldown instead of
  // re-injecting the same keyword-triggered entries it already received from this bundle.
  for (const key of bundle.triggeredLorebookKeys) {
    session.injectedLorebookTurns[key] = session.turnCount + 1;
  }
  storage.saveSession(session);
  // Sync newly initialized MVU statData (e.g. from external active lorebook [initvar]) back to shared 'default' store
  // so story_commit_turn on turn #1 never wipes statData back to {}.
  if (
    convId !== 'default' &&
    Object.keys(shared.statData ?? {}).length === 0 &&
    Object.keys(bundle.statData ?? {}).length > 0
  ) {
    const latestShared = storage.getSession('default');
    if (Object.keys(latestShared.statData ?? {}).length === 0) {
      latestShared.statData = { ...bundle.statData };
      storage.saveSession(latestShared);
    }
  }

  const plainTextStopMode =
    (config.writerCommitMode ?? 'plain_text_stop_hook') === 'plain_text_stop_hook' &&
    Boolean(session.isWriterSubagent);
  // In default plain-text Stop-hook mode, stopHookTurnId is persisted on disk in the session
  // so zero meta-engineering / dispatch UUID text ever pollutes the end of the prompt.
  // Only classic `mcp_tool` mode appends the turnId tool-call handoff at the end.
  const handoff =
    plainTextStopMode || !turnId
      ? ''
      : hostBoundWriter
        ? `The host normally attaches this turn ID. Omit it on the first tool call. Only if the hook was unavailable and this exact turn is still active, use its fixed fallback: ${turnId}. Do not retry a stale reply.`
        : formatTurnHandoff(turnId);
  const systemMessage = [bundle.systemMessage, handoff].filter(Boolean).join('\n\n');
  const chunks = splitIntoInjectChunks(systemMessage, 20480);
  if (chunks.length === 0) {
    return {};
  }

  return {
    injectSteps: chunks.map((chunk) => ({
      systemMessage: {
        systemMessage: chunk,
      },
    })),
  };
}

async function warmupEjsIfNeeded(storage: TavernStorage): Promise<void> {
  let config = storage.getConfig();
  if (!config.enabled || !config.activeCardId) return;
  const card = storage.getCard(config.activeCardId);
  if (!card) return;
  const preset = config.activePresetId ? storage.getPreset(config.activePresetId) : null;
  const activeSlotEarly = config.activeChatSlots?.[card.id] || 'default';
  const storyKeyEarly = resolveStoryKey(card.id, activeSlotEarly);
  const { lorebooks, bookSources } = resolveStackedLorebooks({
    card,
    config,
    storyKey: storyKeyEarly,
    getLorebook: (id) => storage.getLorebook(id),
  });
  if (hasEjsInAssets(card, preset, lorebooks)) {
    await initEjsSandbox();
  }
}

async function main(): Promise<void> {
  const raw = (await readStdin()).trim();
  const payload: SessionStartInput = raw ? JSON.parse(raw) : {};
  const storage = new TavernStorage();
  await warmupEjsIfNeeded(storage);
  const result = handleSessionStart(payload, storage);
  process.stdout.write(JSON.stringify(result));
}

if (isDirectMain(import.meta.url)) {
  main().catch(() => {
    // Never crash the agent loop on hook error; fail open cleanly
    process.stdout.write(JSON.stringify({}));
  });
}
