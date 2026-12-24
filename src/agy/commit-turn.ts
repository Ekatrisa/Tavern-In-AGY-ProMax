import { clearTurnHandoff } from '../core/story-turn-handoff.js';
import { applyMvuUpdates, computeMvuBlockSignature } from '../core/mvu-engine.js';
import { readableMvuData } from '../core/mvu-data.js';
import { closeDanglingCotTags } from '../core/regex-engine.js';
import { extractThinkingBlocks } from '../core/thinking-utils.js';
import { extractScratchpadUpdate, stripScratchpadUpdateTags } from '../core/scratchpad-utils.js';
import { TavernStorage } from '../core/storage.js';
import { StoryLogStore, resolveStoryKey, storyTurnText } from '../core/story-log.js';
import {
  resolveAiLoreNotebookConfig,
  type LiveCharacterState,
  type MvuCommand,
  type PromptSnapshot,
  type StoryTurn,
  type TavernConfig,
} from '../core/types.js';
import { buildMessageIdMap } from '../core/message-ids.js';
import { resolveActiveOpeningGreeting } from '../core/analyzer-engine.js';
import { readTurnPersona } from '../core/user-personas.js';
import { evaluatePostCommitBackgroundWork } from './analyzer-runner.js';
import { dispatchImTurnOutput } from './im-dispatcher.js';

const DEFAULT_SESSION_ID = 'default';

export interface CommitStoryTurnInput {
  turnId?: string | null;
  userMessage?: string | null;
  narrative: string;
  thought?: string | null;
  location?: string | null;
  timeOfDay?: string | null;
  mood?: string | null;
  outfit?: string | null;
  affection?: number | string | null;
  affectionDelta?: number | string | null;
  inventory?: Array<string | number> | null;
  activeGoals?: Array<string | number> | null;
  summary?: string | null;
  customFields?: Record<string, unknown> | null;
  options?: Array<
    | string
    | {
        label?: string | null;
        category?: string | null;
        text?: string | null;
      }
  > | null;
  /** Optional exact PromptSnapshot captured by direct external/local generation */
  promptSnapshot?: PromptSnapshot | null;
  /** Optional target turnId being regenerated / swiped / completed in-place (prevents duplicate turns) */
  targetTurnId?: string | null;
  /** When true, appends narrative into `swipes[]` on `targetTurnId` and activates the new swipe */
  isSwipe?: boolean;
}

export type CommitStoryTurnResult =
  | {
      ok: false;
      errorMessage: string;
    }
  | {
      ok: true;
      turn: StoryTurn;
      slimCommittedTurn: Omit<StoryTurn, 'statData'>;
      sessionState: LiveCharacterState;
      statData: Record<string, unknown>;
      latestOptions: Array<{ label: string; category: string; text: string }>;
      mvuAppliedCount: number;
      analyzerEval: ReturnType<typeof evaluatePostCommitBackgroundWork>;
      analyzerNotice: string;
      summaryText: string;
    };

function getActiveStoryKey(config: TavernConfig): string {
  const cardId = config.activeCardId || 'default';
  const slotId = config.activeChatSlots?.[cardId] || 'default';
  return resolveStoryKey(cardId, slotId);
}

export function commitStoryTurnSync(
  args: CommitStoryTurnInput,
  storage: TavernStorage,
  storyLog = new StoryLogStore(storage.rootDir),
): CommitStoryTurnResult {
  const config = storage.getConfig();
  // Always use the shared canonical session store ('default') so UI, hooks, and subagents never split-brain
  const session = storage.getSession(DEFAULT_SESSION_ID);
  const st = session.state;
  const storyKey = getActiveStoryKey(config);
  const turnPersona = readTurnPersona(session, storyKey);
  if (
    (session.lastIssuedCommitId || args.turnId) &&
    (!turnPersona || !args.turnId || args.turnId !== session.lastIssuedCommitId || !config.enabled)
  ) {
    return {
      ok: false,
      errorMessage:
        !args.turnId && turnPersona && config.enabled
          ? 'Missing story turn ID. Submit only with the fixed ID originally bound to this reply; never read or reuse a newer ID.'
          : 'Stale story turn ID. The active turn or save has changed; do not retry this reply.',
    };
  }
  const userName = turnPersona?.userName ?? (config.userName || 'User');

  const toNum = (v: number | string | null | undefined): number | undefined => {
    if (v === null || v === undefined || v === '') return undefined;
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : undefined;
  };

  if (args.location != null) st.location = args.location;
  if (args.timeOfDay != null) st.timeOfDay = args.timeOfDay;
  if (args.mood != null) st.mood = args.mood;
  if (args.outfit != null) st.outfit = args.outfit;
  const affectionNum = toNum(args.affection);
  if (affectionNum !== undefined) st.affection = affectionNum;
  const deltaNum = toNum(args.affectionDelta);
  if (deltaNum !== undefined) st.affection += deltaNum;
  if (args.inventory != null) st.inventory = args.inventory.map(String);
  if (args.activeGoals != null) st.activeGoals = args.activeGoals.map(String);
  if (args.summary != null) st.summary = args.summary;
  if (args.customFields != null) {
    const normalizedCustom: Record<string, string> = {};
    for (const [k, v] of Object.entries(args.customFields)) {
      if (v !== null && v !== undefined) {
        normalizedCustom[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
    }
    st.customFields = { ...st.customFields, ...normalizedCustom };
  }
  st.updatedAt = new Date().toISOString();

  // Intercept <scratchpad_update> / <scratchpad_delete> / <scratchpad_append> / <scratchpad_clear>
  // across all backends BEFORE MVU/prose persistence so Chat History remains 100% immutable clean prose.
  const existingNotebookContent = storage.getBranchLoreNotebook(storyKey).content;
  const scratchpadExtracted = extractScratchpadUpdate(args.narrative, existingNotebookContent);
  // Close any dangling CoT tags before MVU/memory extraction so mentions inside CoT never bridge across prose
  const healedNarrativeInput = closeDanglingCotTags(scratchpadExtracted.cleaned);
  // Apply generic MVU JSONPatch / _.set / _.add / _.insert / _.remove updates if present in narrative
  const activeCardForMvu = config.activeCardId ? storage.getCard(config.activeCardId) : null;
  const mvuCommands: MvuCommand[] = [];
  const mvuRes = applyMvuUpdates(session.statData ?? {}, healedNarrativeInput, {
    userName,
    charName: activeCardForMvu?.name,
    onCommand: (command) => mvuCommands.push(command),
  });
  session.statData = mvuRes.statData;
  // Record what was applied so PreInvocation never re-applies the same non-idempotent
  // `_.add` / `_.insert` payload it later reads back out of the transcript.
  // Scoped by `cardId#slotId`: two cards (or two playthroughs) may emit byte-identical payloads.
  session.lastCommittedMvuSignature = `${activeCardForMvu?.id ?? 'none'}#${
    config.activeChatSlots?.[config.activeCardId ?? ''] || 'default'
  }|${computeMvuBlockSignature(healedNarrativeInput)}`;

  const normalizedOptions = (args.options ?? [])
    .map((o, idx) => {
      if (typeof o === 'string') {
        return { label: `Option ${idx + 1}`, category: 'Action', text: o };
      }
      const text = (o.text ?? o.label ?? '').trim();
      const label = (o.label ?? o.category ?? `Option ${idx + 1}`).trim();
      return { label, category: (o.category ?? label).trim(), text };
    })
    .filter((o) => o.text.length > 0);
  const resolvedUserMessage =
    (args.userMessage && args.userMessage.trim()) ||
    ((!session.lastTurnPersona || turnPersona) && session.lastUserInputForCommit?.trim()) ||
    undefined;
  const turnSource = session.lastTurnSource ?? 'chat';
  const turnImTarget = session.lastTurnImTarget;
  const resolvedPromptSnapshot =
    args.promptSnapshot ?? storage.consumePendingPromptSnapshot(storyKey) ?? undefined;
  const text = storyTurnText(mvuRes.cleanedText, mvuRes.displayText);
  // Extract inline <think>/<thinking>/<thought> into turn.thought so it renders cleanly
  // in the collapsible "💭 Thought Process" bar across all backends.
  const extractedThinking = extractThinkingBlocks(text.narrative);
  const combinedThought =
    [args.thought?.trim() ?? '', extractedThinking.thought ?? ''].filter(Boolean).join('\n\n') || undefined;
  const cleanedDisplay =
    text.displayNarrative !== undefined ? stripScratchpadUpdateTags(text.displayNarrative) : undefined;
  const finalNarrative = (extractedThinking.cleaned || text.narrative).trim();
  if (!finalNarrative && !(cleanedDisplay ?? '').trim()) {
    return {
      ok: false,
      errorMessage: 'Empty assistant reply; skipped committing 0t stub.',
    };
  }
  const resolvedTargetTurnId =
    (args.targetTurnId && args.targetTurnId.trim()) ||
    session.activeTargetTurnId ||
    undefined;
  const resolvedIsSwipe = Boolean(args.isSwipe ?? session.activeIsSwipe);
  const turn = storyLog.appendTurn(
    storyKey,
    {
      userMessage: resolvedUserMessage,
      userName,
      narrative: finalNarrative,
      ...(cleanedDisplay !== undefined ? { displayNarrative: cleanedDisplay } : {}),
      ...(mvuCommands.length ? { mvuCommands } : {}),
      thought: combinedThought,
      memorySummary: text.memorySummary || args.summary?.trim() || undefined,
      statsSnapshot: { ...st },
      statData: session.statData,
      options: normalizedOptions.length > 0 ? normalizedOptions : undefined,
      ...(resolvedPromptSnapshot ? { hasPromptSnapshot: true } : {}),
    },
    resolvedTargetTurnId ? { targetTurnId: resolvedTargetTurnId, isSwipe: resolvedIsSwipe } : undefined,
  );

  // Persist AI Lore Notebook update when enabled & self-updates are allowed
  const nbCfg = resolveAiLoreNotebookConfig(config.aiLoreNotebook);
  if (scratchpadExtracted.updatedNotebook !== undefined && nbCfg.enabled && nbCfg.allowAiSelfUpdates) {
    try {
      const allTurnsNow = storyLog.readTurns(storyKey);
      const hasOpening = Boolean(
        activeCardForMvu &&
          resolveActiveOpeningGreeting(activeCardForMvu, config.activeGreetingIndices?.[storyKey] ?? 0),
      );
      const idMap = buildMessageIdMap(allTurnsNow, { hasOpening });
      const aiMsgEntry = [...idMap].reverse().find((m) => m.turnId === turn.turnId && m.kind === 'assistant');
      storage.saveBranchLoreNotebook(storyKey, {
        content: scratchpadExtracted.updatedNotebook,
        updatedAt: new Date().toISOString(),
        lastUpdatedMessageId: aiMsgEntry?.id ?? turn.index,
      });
    } catch {
      // non-fatal best-effort notebook persistence
    }
  }

  if (resolvedPromptSnapshot) {
    try {
      storage.savePromptSnapshot(storyKey, turn.turnId, resolvedPromptSnapshot, turn.swipeId ?? 0);
    } catch {
      // non-fatal best-effort prompt snapshot persistence
    }
  }

  // Consume the pending input and its persona only once the floor is on disk.
  clearTurnHandoff(session);
  session.latestOptions = normalizedOptions;
  session.directorTurnState = 'committed';
  session.directorCommittedAt = Date.now();
  storage.saveSession(session);
  if (session.conversationId !== DEFAULT_SESSION_ID) {
    const shared = storage.getSession(DEFAULT_SESSION_ID);
    shared.directorTurnState = 'committed';
    shared.directorCommittedAt = session.directorCommittedAt;
    shared.lastUserInputForCommit = undefined;
    shared.lastTurnPersona = undefined;
    shared.lastTurnSource = undefined;
    shared.lastTurnImTarget = undefined;
    shared.statData = session.statData;
    shared.lastCommittedMvuSignature = session.lastCommittedMvuSignature;
    storage.saveSession(shared);
  }

  // Non-blocking outbound IM delivery (never delays turn commit or side-pane refresh)
  void dispatchImTurnOutput(storage, {
    turn,
    charName: activeCardForMvu?.name,
    userName: config.userName,
    avatarDataUrl: activeCardForMvu?.avatarDataUrl,
    turnSource,
    turnImTarget,
  }).catch((err) => {
    console.error('[TavernIM] Outbound dispatch error:', err);
  });

  // Unified post-commit background work (strict TableDB -> RUBY ordering, supports both external_api & flash subagent)
  const analyzerEval = evaluatePostCommitBackgroundWork(storage, {
    card: activeCardForMvu,
    storyKey,
    turns: storyLog.readTurns(storyKey),
  });
  const analyzerSubagentType =
    config.directorSubagentType === 'story-writer-enhanced'
      ? 'story-analyzer-enhanced'
      : 'story-analyzer';
  const analyzerTypeSuffix =
    analyzerSubagentType === 'story-analyzer-enhanced' ? ` type=${analyzerSubagentType}` : '';
  const analyzerNotice =
    analyzerEval.mode === 'subagent' && analyzerEval.queuedCount > 0
      ? ` [PENDING_ANALYSIS:${analyzerEval.queuedCount} model=${analyzerEval.subagentModel ?? 'flash'}${analyzerTypeSuffix}]`
      : analyzerEval.mode === 'external_api' && analyzerEval.queuedCount > 0
        ? ` (Background archive/table sync started: ${analyzerEval.queuedCount})`
        : '';

  const { statData: _omitTurnStat, ...slimCommittedTurn } = turn;
  return {
    ok: true,
    turn,
    slimCommittedTurn,
    sessionState: session.state,
    statData: readableMvuData(session.statData ?? {}),
    latestOptions: session.latestOptions,
    mvuAppliedCount: mvuRes.appliedCount,
    analyzerEval,
    analyzerNotice,
    summaryText: `Committed turn #${turn.index} (${turn.turnId}). MVU patches applied: ${mvuRes.appliedCount}.${analyzerNotice}`,
  };
}

export async function commitStoryTurn(
  args: CommitStoryTurnInput,
  storage: TavernStorage,
  storyLog = new StoryLogStore(storage.rootDir),
): Promise<CommitStoryTurnResult> {
  return commitStoryTurnSync(args, storage, storyLog);
}
