import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ChatSlotSummary, MemoryPluginConfig, RegexScript, StorySwipe, StoryTurn } from './types.js';
import { estimateTokens } from './tokenizer.js';
import { applyRegexScripts } from './regex-engine.js';
import { stripThinkingBlocks } from './thinking-utils.js';
import { stripScratchpadUpdateTags } from './scratchpad-utils.js';
import { normalizePayloadText } from './text-normalize.js';
import { renameWithRetry } from './storage.js';
import { splitMvuNarrative } from './mvu-engine.js';
import {
  buildFallbackSummary,
  extractMemorySummary,
  resolveMemoryPluginConfig,
  splitTurnsByRecentFloors,
  stripMemorySummaryTags,
} from './memory-engine.js';

function safeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_');
}

export function storyTurnText(cleanedText: string, displayText?: string) {
  const memory = extractMemorySummary(cleanedText);
  return {
    narrative: memory.strippedText,
    displayNarrative: displayText === undefined || memory.matchedTag !== 'memory_summary'
      ? displayText
      : stripMemorySummaryTags(displayText),
    memorySummary: memory.summary || undefined,
  };
}

export function resolveStoryKey(cardId: string, slotId?: string): string {
  const base = cardId || 'default';
  if (!slotId || slotId === 'default') return base;
  return `${base}__slot_${slotId}`;
}

export function estimateContextTokens(text: string): number {
  return estimateTokens(text);
}

/** Snapshot of one assistant reply variant (SillyTavern swipe) taken from a turn. */
export function turnToSwipe(t: StoryTurn): StorySwipe {
  const s: StorySwipe = { narrative: t.narrative, createdAt: t.createdAt };
  if (t.displayNarrative !== undefined) s.displayNarrative = t.displayNarrative;
  if (t.memorySummary) s.memorySummary = t.memorySummary;
  if (t.thought) s.thought = t.thought;
  if (t.statData) s.statData = t.statData;
  if (t.statsSnapshot) s.statsSnapshot = t.statsSnapshot;
  if (t.options) s.options = t.options;
  return s;
}

/** All swipes of a turn with the live content synced into the active slot. */
export function normalizedSwipes(t: StoryTurn): StorySwipe[] {
  const list = Array.isArray(t.swipes) && t.swipes.length > 0 ? [...t.swipes] : [];
  const current = turnToSwipe(t);
  if (list.length === 0) return [current];
  const idx = Math.max(0, Math.min(list.length - 1, t.swipeId ?? list.length - 1));
  list[idx] = current;
  return list;
}

/** Returns a copy of `t` showing swipe `idx` as its live narrative. */
export function applySwipe(t: StoryTurn, idx: number): StoryTurn {
  return applySwipeList(t, normalizedSwipes(t), idx);
}

function applySwipeList(t: StoryTurn, swipes: StorySwipe[], idx: number): StoryTurn {
  const target = Math.max(0, Math.min(swipes.length - 1, idx));
  const s = swipes[target];
  const next: StoryTurn = { ...t, swipes, swipeId: target, narrative: s.narrative };
  next.displayNarrative = s.displayNarrative;
  next.memorySummary = s.memorySummary;
  next.thought = s.thought;
  next.options = s.options;
  if (s.statData !== undefined) next.statData = s.statData;
  if (s.statsSnapshot !== undefined) next.statsSnapshot = s.statsSnapshot;
  for (const k of ['displayNarrative', 'memorySummary', 'thought', 'options'] as const) {
    if (next[k] === undefined) delete next[k];
  }
  return next;
}

function normalizeTurnMatchText(text?: string): string {
  return (text ?? '').trim().replace(/\r\n/g, '\n');
}

function findLastVisibleTurnIndex(turns: StoryTurn[]): number {
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    const userVis = Boolean(t.userMessage?.trim()) && !t.userHidden;
    const aiVis = !t.userOnly && !t.hidden;
    if (userVis || aiVis) return i;
  }
  return -1;
}

/**
 * Slices `turns` strictly prior to an active target turn `T` (swipe, regenerate, edit-regen, or
 * trailing `userOnly` continuation) so `T.userMessage`, `T.narrative` / all existing swipes of `T`,
 * AND any separate paired `userOnly` turn immediately preceding an assistant-only `T` are completely
 * excluded from `historyTurns` while returning `T`'s user message once for `currentUserInput`.
 */
export function sliceHistoryBeforeTargetTurn(
  turns: StoryTurn[],
  targetTurnId?: string,
  pendingInput?: string,
): {
  historyTurns: StoryTurn[];
  effectiveUserInput?: string;
  targetIndex: number;
  pairedUserTurn?: StoryTurn;
} {
  if (turns.length === 0) {
    return { historyTurns: turns, targetIndex: -1 };
  }
  const explicitUser = normalizeTurnMatchText(pendingInput);
  const trimmedTargetId = targetTurnId?.trim();
  if (trimmedTargetId) {
    const idx = turns.findIndex((t) => t.turnId === trimmedTargetId);
    if (idx !== -1) {
      const before = turns.slice(0, idx);
      const target = turns[idx];
      const targetUser = normalizeTurnMatchText(target.userMessage);
      const lastVisIdx = findLastVisibleTurnIndex(before);
      const lastVisBefore = lastVisIdx >= 0 ? before[lastVisIdx] : undefined;

      // Case 1: Split floor layout (e.g. SillyTavern .jsonl import or /adduser + /addas pair) where
      // `target` is an assistant-only turn (`userMessage` empty) and the preceding visible turn is a
      // paired `userOnly: true` turn. Always strip that paired `userOnly` turn and infer its prompt
      // even when `explicitUser` was omitted/empty!
      if (!targetUser && lastVisBefore?.userOnly) {
        const pairedText = normalizeTurnMatchText(lastVisBefore.userMessage);
        if (pairedText && (!explicitUser || pairedText === explicitUser)) {
          const cleanedBefore = [...before.slice(0, lastVisIdx), ...before.slice(lastVisIdx + 1)];
          return {
            historyTurns: cleanedBefore,
            effectiveUserInput: explicitUser || pairedText,
            targetIndex: idx,
            pairedUserTurn: lastVisBefore,
          };
        }
      }

      // Case 2: Combined turn (or explicit input): also strip any matching paired `userOnly` turn
      // sitting right before `target` so the player's text is never duplicated in prior history.
      const matchRef = explicitUser || targetUser;
      if (matchRef && lastVisBefore?.userOnly && normalizeTurnMatchText(lastVisBefore.userMessage) === matchRef) {
        const cleanedBefore = [...before.slice(0, lastVisIdx), ...before.slice(lastVisIdx + 1)];
        return {
          historyTurns: cleanedBefore,
          effectiveUserInput: matchRef,
          targetIndex: idx,
          pairedUserTurn: lastVisBefore,
        };
      }

      return {
        historyTurns: before,
        effectiveUserInput: explicitUser || targetUser || undefined,
        targetIndex: idx,
      };
    }
  }

  // Fallback safety net (no `targetTurnId`, or `targetTurnId` not found in `turns`):
  // strip a trailing visible `userOnly` turn whose text matches `pendingInput`.
  const lastVisIdx = findLastVisibleTurnIndex(turns);
  const lastTurn = lastVisIdx >= 0 ? turns[lastVisIdx] : undefined;
  if (explicitUser && lastTurn?.userOnly) {
    const lastText = normalizeTurnMatchText(lastTurn.userMessage);
    if (lastText === explicitUser || (!lastText && explicitUser === 'Continue.')) {
      return {
        historyTurns: [...turns.slice(0, lastVisIdx), ...turns.slice(lastVisIdx + 1)],
        effectiveUserInput: lastText || undefined,
        targetIndex: lastVisIdx,
      };
    }
  }

  return { historyTurns: turns, targetIndex: -1 };
}

/**
 * Removes hidden messages (`/hide`, ST `is_system`) from AI context while keeping the visible half
 * of a partially hidden turn.
 */
export function visibleTurnsForContext(turns: StoryTurn[]): StoryTurn[] {
  const out: StoryTurn[] = [];
  for (const t of turns) {
    const userVisible = Boolean(t.userMessage) && !t.userHidden;
    const aiVisible = !t.userOnly && !t.hidden;
    if (userVisible && aiVisible) out.push(t);
    else if (userVisible) out.push({ ...t, userOnly: true });
    else if (aiVisible) {
      const copy = { ...t };
      delete copy.userMessage;
      out.push(copy);
    }
  }
  return out;
}

export interface ResumeBudgetOptions {
  /** Max estimated context tokens for resumed history (default: 150_000). */
  maxContextTokens?: number;
  /** Hard UTF-8 byte safety ceiling for resumed history (default: 480_000). */
  maxContextBytes?: number;
  /** Optional explicit turn cap; 0 or omitted means unlimited (bounded only by context budget). */
  maxTurns?: number;
  /** Optional memory plugin config; when enabled, only recentFullFloors are sent in full prose and earlier turns are condensed to memorySummary. */
  memoryPlugin?: Partial<MemoryPluginConfig>;
  /** Effective TableDB takeover flag (true only when memoryPlugin.longTermMode === 'table_db_takeover' AND tableDatabase.enabled === true) */
  tableDbTakeoverActive?: boolean;
  /** Highest AI ordinal already consolidated into TableDB (opening greeting = 1 when present) */
  tableDbCoveredOrdinal?: number;
  /** Whether the active story has a non-empty opening greeting (#0 counted as ordinal 1) */
  hasOpeningGreeting?: boolean;
  /**
   * SillyTavern "Character Names Behavior": -1 None (role labels only), 0 Default / 1 Completion
   * (speaker name in the turn header), 2 Message Content (prefix each message with "Name: ").
   */
  namesBehavior?: number;
  /** Starting depth offset for the newest historical message (1 when a pending user input sits at depth 0). */
  initialDepth?: number;
}

// Keep at most one recently-read archive's snapshots; large archives use the uncached path.
interface SwipeStash {
  index: number;
  userMessage?: string;
  hidden?: boolean;
  userHidden?: boolean;
  swipes: StorySwipe[];
}
const SNAPSHOT_CACHE_MAX_FILE_BYTES = 32 * 1024 * 1024;
const SNAPSHOT_CACHE_TTL_MS = 10_000;

export class StoryLogStore {
  private readonly storiesDir: string;
  private snapshotCache?: {
    revision: string;
    snapshots: Map<string, StoryTurn['statData']>;
    timer: ReturnType<typeof setTimeout>;
  };

  constructor(dataDir: string) {
    this.storiesDir = path.join(dataDir, 'stories');
    if (!fs.existsSync(this.storiesDir)) {
      fs.mkdirSync(this.storiesDir, { recursive: true });
    }
  }

  private filePath(storyKey: string): string {
    return path.join(this.storiesDir, `${safeKey(storyKey)}.jsonl`);
  }

  getFileRevision(storyKey: string): { revision: string; exists: boolean; size: number } | null {
    try {
      const stat = fs.statSync(this.filePath(storyKey), { bigint: true });
      return {
        revision: JSON.stringify([storyKey, ...[stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].map(String)]),
        exists: true,
        size: Number(stat.size),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
      return { revision: JSON.stringify([storyKey, 'missing']), exists: false, size: 0 };
    }
  }

  /**
   * Lists all playthrough chat slots for a given card (backward-compatible with legacy `<cardId>.jsonl` as `'default'`).
   */
  listSlots(cardId: string, activeSlotId = 'default'): ChatSlotSummary[] {
    const safeCard = safeKey(cardId || 'default');
    const prefix = `${safeCard}__slot_`;
    const files = fs.existsSync(this.storiesDir) ? fs.readdirSync(this.storiesDir) : [];

    const slotIds = new Set<string>(['default']);
    if (activeSlotId) {
      // Only surface the active slot when its file actually exists. Registering it blindly would
      // materialise a stale/typo'd id as an empty, undeletable "ghost" playthrough.
      const activePath = this.filePath(resolveStoryKey(cardId, activeSlotId));
      if (fs.existsSync(activePath)) slotIds.add(activeSlotId);
    }

    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const stem = f.slice(0, -6);
      if (stem === safeCard) {
        slotIds.add('default');
      } else if (stem.startsWith(prefix)) {
        slotIds.add(stem.slice(prefix.length));
      }
    }

    const items: ChatSlotSummary[] = [];
    let extraIndex = 2;
    const orderedIds = Array.from(slotIds).sort((a, b) => {
      if (a === 'default') return -1;
      if (b === 'default') return 1;
      return a.localeCompare(b);
    });

    for (const slotId of orderedIds) {
      const storyKey = resolveStoryKey(cardId, slotId);
      const p = this.filePath(storyKey);
      const turns = this.readTurns(storyKey);
      const stat = fs.existsSync(p) ? fs.statSync(p) : null;
      const updatedAt = turns[turns.length - 1]?.createdAt ?? stat?.mtime.toISOString() ?? '';
      const label =
        slotId === 'default'
          ? `Branch 1 · ${turns.length} turns`
          : `Branch ${extraIndex++} · ${turns.length} turns`;
      items.push({
        slotId,
        storyKey,
        label,
        turnCount: turns.length,
        updatedAt,
      });
    }

    return items;
  }

  createSlot(cardId: string): { slotId: string; storyKey: string } {
    const slotId = `${Date.now()}`;
    const storyKey = resolveStoryKey(cardId, slotId);
    const p = this.filePath(storyKey);
    if (!fs.existsSync(p)) {
      fs.writeFileSync(p, '', 'utf8');
    }
    return { slotId, storyKey };
  }

  deleteSlot(storyKey: string): void {
    const p = this.filePath(storyKey);
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
    }
  }

  readTurns(storyKey: string): StoryTurn[] {
    const p = this.filePath(storyKey);
    if (!fs.existsSync(p)) return [];
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean);
    const turns: StoryTurn[] = [];
    for (const line of lines) {
      try {
        turns.push(JSON.parse(line) as StoryTurn);
      } catch {
        // Skip corrupted line defensively
      }
    }
    return turns;
  }

  readSnapshots(storyKey: string, turnIds: string[]): Map<string, StoryTurn['statData']> {
    const stamp = this.getFileRevision(storyKey);
    if (this.snapshotCache && this.snapshotCache.revision !== stamp?.revision) {
      clearTimeout(this.snapshotCache.timer);
      this.snapshotCache = undefined;
    }
    if (!this.snapshotCache) {
      const wanted = new Set(turnIds);
      const snapshots = new Map<string, StoryTurn['statData']>();
      const cacheable = stamp?.exists && stamp.size <= SNAPSHOT_CACHE_MAX_FILE_BYTES;
      for (const turn of this.readTurns(storyKey)) {
        if (cacheable || wanted.has(turn.turnId)) snapshots.set(turn.turnId, turn.statData);
      }
      // Do not publish a cache for a file that changed during the synchronous read.
      if (cacheable && this.getFileRevision(storyKey)?.revision === stamp.revision) {
        const timer = setTimeout(() => { this.snapshotCache = undefined; }, SNAPSHOT_CACHE_TTL_MS);
        timer.unref();
        this.snapshotCache = { revision: stamp.revision, snapshots, timer };
      } else {
        return new Map(turnIds.map(id => [id, snapshots.get(id)]));
      }
    }
    const snapshots = this.snapshotCache.snapshots;
    return new Map(turnIds.map(id => [id, snapshots.get(id)]));
  }

  appendTurn(
    storyKey: string,
    input: Omit<StoryTurn, 'turnId' | 'index' | 'createdAt'>,
    opts?: { targetTurnId?: string; isSwipe?: boolean },
  ): StoryTurn {
    const existing = this.readTurns(storyKey);
    const lastExisting = existing.length > 0 ? existing[existing.length - 1] : undefined;

    // Explicit targetTurnId commit (e.g. swipe regeneration, edit-and-regenerate, or trailing userOnly completion):
    // commits directly onto that existing target turn without creating a duplicate turn.
    if (!input.userOnly && opts?.targetTurnId) {
      const targetIdx = existing.findIndex((t) => t.turnId === opts.targetTurnId);
      if (targetIdx !== -1) {
        const target = existing[targetIdx];
        const prevVisIdx = findLastVisibleTurnIndex(existing.slice(0, targetIdx));
        const hasPairedPriorUserOnly =
          !target.userMessage?.trim() && prevVisIdx >= 0 && Boolean(existing[prevVisIdx]?.userOnly);
        // On a swipe of an assistant-only turn paired with a separate prior userOnly turn, keep
        // `userMessage: undefined` on the assistant turn so the user bubble is never duplicated.
        const nextUserMsg =
          opts.isSwipe && hasPairedPriorUserOnly
            ? undefined
            : opts.isSwipe
              ? target.userMessage
              : input.userMessage?.trim()
                ? input.userMessage
                : target.userMessage;
        const completed: StoryTurn = {
          ...input,
          userOnly: undefined,
          turnId: opts.isSwipe ? target.turnId : `turn-${Date.now()}-${target.index}`,
          index: target.index,
          ...(nextUserMsg !== undefined ? { userMessage: nextUserMsg } : {}),
          userName: target.userName ?? input.userName,
          ...(target.userHidden ? { userHidden: true } : {}),
          ...(target.hidden ? { hidden: true } : {}),
          createdAt: new Date().toISOString(),
        };
        delete completed.userOnly;
        if (nextUserMsg === undefined) {
          delete completed.userMessage;
        }

        const stash = this.takeSwipeStash(storyKey);
        if (
          stash &&
          stash.index === completed.index &&
          (stash.userMessage ?? '').trim() === (completed.userMessage ?? '').trim()
        ) {
          completed.swipes = [...stash.swipes, turnToSwipe(completed)];
          completed.swipeId = completed.swipes.length - 1;
          if (stash.hidden) completed.hidden = true;
          if (stash.userHidden) completed.userHidden = true;
        } else if (
          !target.userOnly &&
          target.narrative.trim().length > 0 &&
          (opts.isSwipe || (target.userMessage ?? '').trim() === (completed.userMessage ?? '').trim())
        ) {
          // Parallel swipe onto an existing assistant turn: append new output into swipes[] and switch swipeId
          const priorSwipes = normalizedSwipes(target);
          completed.swipes = [...priorSwipes, turnToSwipe(completed)];
          completed.swipeId = completed.swipes.length - 1;
        }

        // Truncate any obsolete turns after targetIdx (e.g. edit-and-regenerate on an earlier turn)
        const nextTurns = [...existing.slice(0, targetIdx), completed];
        this.replaceTurns(storyKey, nextTurns);
        return completed;
      }
    }

    // Completing a trailing user-only message (e.g. after `/del 1` or deleting an AI reply):
    // attach the new Assistant reply directly onto that trailing User turn without creating a duplicate/blank user message.
    if (
      !input.userOnly &&
      lastExisting?.userOnly &&
      (!input.userMessage?.trim() ||
        input.userMessage.trim() === (lastExisting.userMessage ?? '').trim())
    ) {
      const completed: StoryTurn = {
        ...input,
        userOnly: undefined,
        turnId: `turn-${Date.now()}-${lastExisting.index}`,
        index: lastExisting.index,
        userMessage: lastExisting.userMessage,
        userName: lastExisting.userName ?? input.userName,
        ...(lastExisting.userHidden ? { userHidden: true } : {}),
        createdAt: new Date().toISOString(),
      };
      delete completed.userOnly;
      const stash = this.takeSwipeStash(storyKey);
      if (
        stash &&
        stash.index === completed.index &&
        (stash.userMessage ?? '').trim() === (completed.userMessage ?? '').trim()
      ) {
        completed.swipes = [...stash.swipes, turnToSwipe(completed)];
        completed.swipeId = completed.swipes.length - 1;
        if (stash.hidden) completed.hidden = true;
        if (stash.userHidden) completed.userHidden = true;
      }
      existing[existing.length - 1] = completed;
      this.replaceTurns(storyKey, existing);
      return completed;
    }

    const turn: StoryTurn = {
      ...input,
      turnId: `turn-${Date.now()}-${existing.length + 1}`,
      index: existing.length + 1,
      createdAt: new Date().toISOString(),
    };
    // SillyTavern swipes: a reply regenerated for the same message joins the stashed alternatives.
    // Never consume the swipe stash when persisting a `userOnly: true` turn (before the AI reply arrives).
    const stash = !turn.userOnly ? this.takeSwipeStash(storyKey) : null;
    if (
      stash &&
      !turn.userOnly &&
      stash.index === turn.index &&
      (stash.userMessage ?? '').trim() === (turn.userMessage ?? '').trim()
    ) {
      turn.swipes = [...stash.swipes, turnToSwipe(turn)];
      turn.swipeId = turn.swipes.length - 1;
      if (stash.hidden) turn.hidden = true;
      if (stash.userHidden) turn.userHidden = true;
    }
    const p = this.filePath(storyKey);
    let prefix = '';
    if (fs.existsSync(p)) {
      const stat = fs.statSync(p);
      if (stat.size > 0) {
        const fd = fs.openSync(p, 'r');
        try {
          const buf = Buffer.alloc(1);
          fs.readSync(fd, buf, 0, 1, stat.size - 1);
          if (buf[0] !== 0x0a) prefix = '\n';
        } finally {
          fs.closeSync(fd);
        }
      }
    }
    fs.appendFileSync(p, prefix + JSON.stringify(turn) + '\n', 'utf8');
    return turn;
  }

  /** Verify the version of the active floor before applying an iframe's queued write. */
  checkLatestSnapshot(storyKey: string, expectedTurnId: string | null, next?: Record<string, unknown>): boolean {
    const file = this.filePath(storyKey);
    if (!fs.existsSync(file)) return expectedTurnId === null;
    const bytes = fs.readFileSync(file);
    let end = bytes.length;
    // Preserve everything outside the final JSON object, including corrupt older lines,
    // CRLFs, and any trailing whitespace. Only the final record needs parsing.
    while (end && [0x0a, 0x0d, 0x20, 0x09].includes(bytes[end - 1])) end--;
    if (!end) return expectedTurnId === null;
    const start = bytes.lastIndexOf(0x0a, end - 1) + 1;
    let latest: StoryTurn;
    try {
      latest = JSON.parse(bytes.toString('utf8', start, end));
    } catch {
      return false;
    }
    if (typeof latest?.turnId !== 'string' || latest.turnId !== expectedTurnId) return false;
    if (next !== undefined && (!isDeepStrictEqual(latest.statData, next) || !latest.statDataReplaced)) {
      const updated = Buffer.from(JSON.stringify({ ...latest, statData: next, statDataReplaced: true }));
      this.replaceLogFile(file, Buffer.concat([bytes.subarray(0, start), updated, bytes.subarray(end)]));
    }
    return true;
  }

  editTurn(storyKey: string, turnId: string, narrative: string): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const target = turns.find((t) => t.turnId === turnId);
    if (target) {
      const { cleanedText, displayText } = splitMvuNarrative(narrative);
      const text = storyTurnText(displayText === undefined ? narrative : cleanedText, displayText);
      target.narrative = text.narrative;
      target.displayNarrative = text.displayNarrative;
      if (text.memorySummary) target.memorySummary = text.memorySummary;
      if (Array.isArray(target.swipes) && target.swipes.length > 0) {
        const sIdx = Math.max(0, Math.min(target.swipes.length - 1, target.swipeId ?? target.swipes.length - 1));
        target.swipes[sIdx] = turnToSwipe(target);
      }
      this.rewrite(storyKey, turns);
    }
    return turns;
  }

  editTurnUserMessage(storyKey: string, turnId: string, userMessage: string): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const target = turns.find((t) => t.turnId === turnId);
    if (target) {
      const cleaned = userMessage.trim();
      if (cleaned) {
        target.userMessage = cleaned;
      } else {
        delete target.userMessage;
      }
      this.rewrite(storyKey, turns);
    }
    return turns;
  }

  /**
   * Deletes a single individual message (either the user half or the assistant half of a turn)
   * without touching any other turn or its existing `< 1/N >` swipes.
   */
  deleteSingleMessage(
    storyKey: string,
    target: { turnId: string; part: 'user' | 'assistant' },
  ): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === target.turnId);
    if (idx < 0) return turns;

    const current = turns[idx];
    let nextTurns: StoryTurn[];
    if (target.part === 'user') {
      if (current.userOnly) {
        nextTurns = [...turns.slice(0, idx), ...turns.slice(idx + 1)];
      } else {
        const updated: StoryTurn = { ...current };
        delete updated.userMessage;
        delete updated.userHidden;
        delete updated.userName;
        nextTurns = [...turns.slice(0, idx), updated, ...turns.slice(idx + 1)];
      }
    } else {
      if (current.userMessage) {
        const updated: StoryTurn = {
          turnId: current.turnId,
          index: current.index,
          userOnly: true,
          userMessage: current.userMessage,
          ...(current.userName ? { userName: current.userName } : {}),
          ...(current.userHidden ? { userHidden: true } : {}),
          narrative: '',
          createdAt: current.createdAt,
        };
        nextTurns = [...turns.slice(0, idx), updated, ...turns.slice(idx + 1)];
      } else {
        nextTurns = [...turns.slice(0, idx), ...turns.slice(idx + 1)];
      }
    }

    const reindexed = nextTurns.map((t, i) => ({ ...t, index: i + 1 }));
    this.rewrite(storyKey, reindexed);
    return reindexed;
  }

  /**
   * Deletes a specific message and every message after it ("Delete from here"),
   * leaving all earlier messages and all of their `< 1/N >` swipes 100% intact.
   */
  deleteFromMessage(
    storyKey: string,
    target: { turnId: string; part: 'user' | 'assistant' },
  ): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === target.turnId);
    if (idx < 0) return turns;

    let kept: StoryTurn[];
    if (target.part === 'user') {
      kept = turns.slice(0, idx);
    } else {
      const current = turns[idx];
      if (current.userMessage) {
        const userTail: StoryTurn = {
          turnId: current.turnId,
          index: idx + 1,
          userOnly: true,
          userMessage: current.userMessage,
          ...(current.userName ? { userName: current.userName } : {}),
          ...(current.userHidden ? { userHidden: true } : {}),
          narrative: '',
          createdAt: current.createdAt,
        };
        kept = [...turns.slice(0, idx), userTail];
      } else {
        kept = turns.slice(0, idx);
      }
    }

    const reindexed = kept.map((t, i) => ({ ...t, index: i + 1 }));
    this.rewrite(storyKey, reindexed);
    return reindexed;
  }

  /**
   * SillyTavern `/del` and `/del N`: deletes the last `count` individual messages (user or assistant)
   * from the tail of the chat log, leaving the previous surviving message and ALL of its
   * `< 1/N >` swipes 100% intact.
   */
  deleteLastMessages(
    storyKey: string,
    count = 1,
  ): { turns: StoryTurn[]; deletedCount: number } {
    const turns = this.readTurns(storyKey);
    const targetCount = Math.max(1, Math.floor(count));
    let remaining = targetCount;
    let deletedCount = 0;

    while (remaining > 0 && turns.length > 0) {
      const last = turns[turns.length - 1];
      if (!last.userOnly) {
        // Tail message is an assistant message
        remaining -= 1;
        deletedCount += 1;
        if (last.userMessage) {
          turns[turns.length - 1] = {
            turnId: last.turnId,
            index: last.index,
            userOnly: true,
            userMessage: last.userMessage,
            ...(last.userName ? { userName: last.userName } : {}),
            ...(last.userHidden ? { userHidden: true } : {}),
            narrative: '',
            createdAt: last.createdAt,
          };
        } else {
          turns.pop();
        }
      } else if (last.userMessage) {
        // Tail message is a standalone user message
        remaining -= 1;
        deletedCount += 1;
        turns.pop();
      } else {
        // Degenerate empty turn
        turns.pop();
      }
    }

    const reindexed = turns.map((t, i) => ({ ...t, index: i + 1 }));
    if (deletedCount > 0) {
      this.rewrite(storyKey, reindexed);
    }
    return { turns: reindexed, deletedCount };
  }

  editTurnSummary(storyKey: string, turnId: string, memorySummary: string): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const target = turns.find((t) => t.turnId === turnId);
    if (target) {
      const cleaned = memorySummary.trim();
      if (cleaned) {
        target.memorySummary = cleaned;
      } else {
        delete target.memorySummary;
      }
      this.rewrite(storyKey, turns);
    }
    return turns;
  }

  /**
   * Counts non-empty JSONL turn lines by scanning raw UTF-8 bytes directly without JSON.parse.
   */
  countTurns(storyKey: string): number {
    const p = this.filePath(storyKey);
    if (!fs.existsSync(p)) return 0;
    try {
      const buf = fs.readFileSync(p);
      let count = 0;
      let hasNonWhitespace = false;
      for (let i = 0; i < buf.length; i++) {
        const b = buf[i];
        if (b === 0x0a) {
          if (hasNonWhitespace) count += 1;
          hasNonWhitespace = false;
        } else if (b !== 0x0d && b !== 0x20 && b !== 0x09) {
          hasNonWhitespace = true;
        }
      }
      if (hasNonWhitespace) count += 1;
      return count;
    } catch {
      return 0;
    }
  }

  /**
   * Rolls back the JSONL story log:
   * - inclusive=true: keeps turns up to and including `turnId` (drops everything after)
   * - inclusive=false: deletes `turnId` and everything after (for re-rolling that turn)
   */
  rollbackToTurn(
    storyKey: string,
    turnId: string,
    inclusive: boolean,
    options: { keepAsSwipe?: boolean } = {},
  ): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === turnId);
    if (idx === -1) return turns;
    const kept = inclusive ? turns.slice(0, idx + 1) : turns.slice(0, idx);
    const reindexed = kept.map((t, i) => ({ ...t, index: i + 1 }));
    if (!inclusive && options.keepAsSwipe && !turns[idx].userOnly) {
      const removed = turns[idx];
      this.writeSwipeStash(storyKey, {
        index: idx + 1,
        userMessage: removed.userMessage,
        hidden: removed.hidden,
        userHidden: removed.userHidden,
        swipes: normalizedSwipes(removed),
      });
    } else {
      this.takeSwipeStash(storyKey);
    }
    this.rewrite(storyKey, reindexed);
    return reindexed;
  }

  private swipeStashPath(storyKey: string): string {
    return path.join(this.storiesDir, `${safeKey(storyKey)}.swipes.json`);
  }

  private writeSwipeStash(storyKey: string, data: SwipeStash): void {
    fs.writeFileSync(this.swipeStashPath(storyKey), JSON.stringify(data), 'utf8');
  }

  /** Reads and deletes the pending swipe stash (if any). */
  private takeSwipeStash(storyKey: string): SwipeStash | null {
    const p = this.swipeStashPath(storyKey);
    if (!fs.existsSync(p)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as SwipeStash;
      return parsed && Array.isArray(parsed.swipes) ? parsed : null;
    } catch {
      return null;
    } finally {
      try {
        fs.unlinkSync(p);
      } catch {
        // ignore
      }
    }
  }

  /** Whether a regenerated reply is pending to be merged as a new swipe. */
  hasPendingSwipe(storyKey: string): boolean {
    return fs.existsSync(this.swipeStashPath(storyKey));
  }

  /** Restores the stashed swipes as-is (e.g. when a regeneration is cancelled). */
  restorePendingSwipe(storyKey: string): StoryTurn[] {
    const stash = this.takeSwipeStash(storyKey);
    const turns = this.readTurns(storyKey);
    if (!stash || stash.swipes.length === 0) return turns;
    const lastTurn = turns.length > 0 ? turns[turns.length - 1] : undefined;
    const replacesTrailingUserOnly = Boolean(
      lastTurn?.userOnly &&
        stash.index === lastTurn.index &&
        (stash.userMessage ?? '').trim() === (lastTurn.userMessage ?? '').trim(),
    );
    if (!replacesTrailingUserOnly && stash.index !== turns.length + 1) return turns;
    const last = stash.swipes.length - 1;
    const base: StoryTurn = {
      turnId: `turn-${Date.now()}-${stash.index}`,
      index: stash.index,
      narrative: '',
      createdAt: new Date().toISOString(),
      swipes: stash.swipes,
      swipeId: last,
    };
    if (stash.userMessage) base.userMessage = stash.userMessage;
    if (stash.hidden) base.hidden = true;
    if (stash.userHidden) base.userHidden = true;
    const restored = applySwipeList(base, stash.swipes, last);
    const next = replacesTrailingUserOnly ? [...turns.slice(0, -1), restored] : [...turns, restored];
    this.rewrite(storyKey, next);
    return next;
  }

  /**
   * Automatically cleans up failed/canceled 0-token empty Assistant stubs (`!userOnly` with
   * empty narrative/displayNarrative and no non-empty swipes). If the turn had a userMessage,
   * converts it cleanly to `userOnly: true` so the user's message is preserved; otherwise drops it.
   */
  pruneEmptyAssistantStubs(storyKey: string): number {
    const turns = this.readTurns(storyKey);
    if (turns.length === 0) return 0;
    let changed = 0;
    const cleaned: StoryTurn[] = [];
    for (const t of turns) {
      if (t.userOnly) {
        cleaned.push(t);
        continue;
      }
      const hasBody = Boolean((t.narrative ?? '').trim() || (t.displayNarrative ?? '').trim());
      const hasNonEmptySwipe = Boolean(
        t.swipes?.some((s) => Boolean((s.narrative ?? '').trim() || (s.displayNarrative ?? '').trim())),
      );
      if (hasBody || hasNonEmptySwipe) {
        cleaned.push(t);
        continue;
      }
      changed += 1;
      if ((t.userMessage ?? '').trim()) {
        cleaned.push({
          ...t,
          userOnly: true,
          narrative: '',
          displayNarrative: undefined,
          thought: undefined,
          swipes: undefined,
          swipeId: undefined,
        });
      }
    }
    if (changed > 0) {
      const reindexed = cleaned.map((t, idx) => ({ ...t, index: idx + 1 }));
      this.replaceTurns(storyKey, reindexed);
    }
    return changed;
  }

  /**
   * Manually insert an Assistant or User message (zero AI call) either at the end of the branch
   * or immediately below a specific message (`afterTurnId` + `afterPart`).
   */
  insertManualMessage(
    storyKey: string,
    opts: {
      role: 'user' | 'assistant';
      text: string;
      userName?: string;
      thought?: string;
      displayNarrative?: string;
      afterTurnId?: string;
      afterPart?: 'user' | 'assistant';
    },
  ): { turns: StoryTurn[]; insertedTurn: StoryTurn } {
    const trimmed = opts.text.trim();
    if (!trimmed) throw new Error('Message content cannot be empty.');
    const existing = this.readTurns(storyKey);
    const nowIso = new Date().toISOString();
    const makeId = (idx: number) => `turn-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;

    // Case 1: Append at end (no afterTurnId)
    if (!opts.afterTurnId) {
      if (opts.role === 'user') {
        const insertedTurn = this.appendTurn(storyKey, {
          userOnly: true,
          userMessage: trimmed,
          userName: opts.userName || 'User',
          narrative: '',
        });
        return { turns: this.readTurns(storyKey), insertedTurn };
      }
      const insertedTurn = this.appendTurn(storyKey, {
        narrative: trimmed,
        ...(opts.displayNarrative !== undefined ? { displayNarrative: opts.displayNarrative } : {}),
        ...(opts.thought ? { thought: opts.thought } : {}),
      });
      return { turns: this.readTurns(storyKey), insertedTurn };
    }

    // Case 2: Insert immediately below Greeting (#0) — prepend to start of turn list
    if (opts.afterTurnId === '__greeting__') {
      const firstTurn: StoryTurn =
        opts.role === 'user'
          ? {
              turnId: makeId(1),
              index: 1,
              userOnly: true,
              userMessage: trimmed,
              userName: opts.userName || 'User',
              narrative: '',
              createdAt: nowIso,
            }
          : {
              turnId: makeId(1),
              index: 1,
              narrative: trimmed,
              ...(opts.displayNarrative !== undefined ? { displayNarrative: opts.displayNarrative } : {}),
              ...(opts.thought ? { thought: opts.thought } : {}),
              createdAt: nowIso,
            };
      const reindexed = [firstTurn, ...existing].map((t, i) => ({ ...t, index: i + 1 }));
      this.replaceTurns(storyKey, reindexed);
      return { turns: reindexed, insertedTurn: reindexed[0] };
    }

    // Case 3: Insert immediately below a specific message
    const targetIdx = existing.findIndex((t) => t.turnId === opts.afterTurnId);
    if (targetIdx < 0) {
      throw new Error(`Target message not found: ${opts.afterTurnId}`);
    }
    const target = existing[targetIdx];
    const part = opts.afterPart ?? (target.userOnly ? 'user' : 'assistant');
    const newTurn: StoryTurn =
      opts.role === 'user'
        ? {
            turnId: makeId(targetIdx + 2),
            index: targetIdx + 2,
            userOnly: true,
            userMessage: trimmed,
            userName: opts.userName || 'User',
            narrative: '',
            createdAt: nowIso,
          }
        : {
            turnId: makeId(targetIdx + 2),
            index: targetIdx + 2,
            narrative: trimmed,
            ...(opts.displayNarrative !== undefined ? { displayNarrative: opts.displayNarrative } : {}),
            ...(opts.thought ? { thought: opts.thought } : {}),
            createdAt: nowIso,
          };

    const nextTurns = [...existing];
    if (part === 'user' && !target.userOnly && (target.userMessage ?? '').trim()) {
      // Split combined user+assistant turn so the inserted message sits strictly below the user message
      const userPart: StoryTurn = {
        turnId: makeId(targetIdx + 1),
        index: targetIdx + 1,
        userOnly: true,
        userMessage: target.userMessage,
        userName: target.userName,
        ...(target.userHidden ? { userHidden: true } : {}),
        narrative: '',
        createdAt: target.createdAt,
      };
      const aiPart: StoryTurn = {
        ...target,
        userMessage: undefined,
        userHidden: undefined,
      };
      delete aiPart.userMessage;
      delete aiPart.userHidden;
      nextTurns.splice(targetIdx, 1, userPart, newTurn, aiPart);
    } else if (target.userOnly && opts.role === 'assistant') {
      // Completing a userOnly turn right below it
      const completed: StoryTurn = {
        ...target,
        userOnly: undefined,
        turnId: makeId(targetIdx + 1),
        narrative: trimmed,
        ...(opts.displayNarrative !== undefined ? { displayNarrative: opts.displayNarrative } : {}),
        ...(opts.thought ? { thought: opts.thought } : {}),
        createdAt: nowIso,
      };
      delete completed.userOnly;
      nextTurns[targetIdx] = completed;
      const reindexed = nextTurns.map((t, i) => ({ ...t, index: i + 1 }));
      this.replaceTurns(storyKey, reindexed);
      return { turns: reindexed, insertedTurn: reindexed[targetIdx] };
    } else {
      nextTurns.splice(targetIdx + 1, 0, newTurn);
    }

    const reindexed = nextTurns.map((t, i) => ({ ...t, index: i + 1 }));
    this.replaceTurns(storyKey, reindexed);
    const inserted = reindexed.find((t) => t.turnId === newTurn.turnId) ?? newTurn;
    return { turns: reindexed, insertedTurn: inserted };
  }

  /**
   * Appends manually pasted text as a new swipe alternative on an existing Assistant turn
   * and switches active swipe to the newly added entry.
   */
  addManualSwipe(
    storyKey: string,
    turnId: string,
    opts: { text: string; displayNarrative?: string; thought?: string },
  ): { turns: StoryTurn[]; updatedTurn: StoryTurn } {
    const trimmed = opts.text.trim();
    if (!trimmed) throw new Error('Swipe content cannot be empty.');
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === turnId);
    if (idx < 0) throw new Error(`Message not found: ${turnId}`);
    const target = turns[idx];
    if (target.userOnly) throw new Error('Cannot add a swipe to a user-only message.');

    const existingSwipes = normalizedSwipes(target);
    const newSwipe: StorySwipe = {
      narrative: trimmed,
      ...(opts.displayNarrative !== undefined ? { displayNarrative: opts.displayNarrative } : {}),
      ...(opts.thought ? { thought: opts.thought } : {}),
      createdAt: new Date().toISOString(),
    };
    existingSwipes.push(newSwipe);
    turns[idx] = applySwipeList(target, existingSwipes, existingSwipes.length - 1);
    this.rewrite(storyKey, turns);
    return { turns, updatedTurn: turns[idx] };
  }

  /** Switches the live reply of a turn to another swipe (`< i/N >`). */
  selectSwipe(storyKey: string, turnId: string, swipeIndex: number): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === turnId);
    if (idx === -1) throw new Error(`Message not found: ${turnId}`);
    turns[idx] = applySwipe(turns[idx], swipeIndex);
    this.rewrite(storyKey, turns);
    return turns;
  }

  /** Deletes one swipe from a turn (keeps at least one). */
  deleteSwipe(storyKey: string, turnId: string, swipeIndex: number): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const idx = turns.findIndex((t) => t.turnId === turnId);
    if (idx === -1) throw new Error(`Message not found: ${turnId}`);
    const swipes = normalizedSwipes(turns[idx]);
    if (swipes.length <= 1) return turns;
    swipes.splice(Math.max(0, Math.min(swipes.length - 1, swipeIndex)), 1);
    turns[idx] = applySwipeList(turns[idx], swipes, Math.min(swipeIndex, swipes.length - 1));
    this.rewrite(storyKey, turns);
    return turns;
  }

  /**
   * Applies `/hide` / `/unhide` flags. `entries` addresses either the user half (`part: 'user'`)
   * or the assistant half (`part: 'assistant'`) of a turn.
   */
  setHidden(
    storyKey: string,
    entries: Array<{ turnId: string; part: 'user' | 'assistant'; hidden: boolean }>,
  ): StoryTurn[] {
    const turns = this.readTurns(storyKey);
    const byId = new Map(turns.map((t) => [t.turnId, t]));
    let changed = false;
    for (const e of entries) {
      const t = byId.get(e.turnId);
      if (!t) continue;
      const key = e.part === 'user' ? 'userHidden' : 'hidden';
      if (Boolean(t[key]) === e.hidden) continue;
      if (e.hidden) t[key] = true;
      else delete t[key];
      changed = true;
    }
    if (changed) this.rewrite(storyKey, turns);
    return turns;
  }

  formatForForkResume(
    turns: StoryTurn[],
    charName: string,
    userName: string,
    budgetOrMaxTurns: number | ResumeBudgetOptions = {},
    regexScripts: RegexScript[] = [],
  ): string {
    if (turns.length === 0) return '';
    const opts: ResumeBudgetOptions =
      typeof budgetOrMaxTurns === 'number'
        ? { maxTurns: budgetOrMaxTurns }
        : budgetOrMaxTurns;
    const maxContextTokens = opts.maxContextTokens ?? 150_000;
    const maxContextBytes = opts.maxContextBytes ?? Math.max(480_000, maxContextTokens * 4);
    // Hidden messages (`/hide`, ST is_system) never reach the AI context
    const visibleTurns = visibleTurnsForContext(turns);
    if (visibleTurns.length === 0) return '';
    const candidateTurns =
      opts.maxTurns && opts.maxTurns > 0 ? visibleTurns.slice(-opts.maxTurns) : visibleTurns;
    const namesBehavior = opts.namesBehavior ?? 0;
    // Character Names Behavior: header + body formatting for one message
    const fmt = (t: StoryTurn, speaker: 'user' | 'char', text: string): string => {
      const name = speaker === 'user' ? t.userName || userName : charName;
      const role = speaker === 'user' ? 'user' : 'assistant';
      if (namesBehavior === -1) return `\n### Turn ${t.index} [${role}]\n${text}`;
      if (namesBehavior === 2) return `\n### Turn ${t.index} [${role}]\n${name}: ${text}`;
      return `\n### Turn ${t.index} (${name})\n${text}`;
    };

    const memCfg = resolveMemoryPluginConfig(opts.memoryPlugin);
    const resumeMacroCtx = (turn: StoryTurn) => ({
      char: charName,
      user: turn.userName || userName,
      persona: '',
      scenario: '',
      vars: {} as Record<string, string>,
    });

    // Memory plugin mode: older floors are compressed to per-turn summaries, latest N floors stay in full prose.
    if (memCfg.enabled) {
      const split = splitTurnsByRecentFloors(candidateTurns, memCfg.recentFullFloors);

      // 1. Build full-prose blocks for the latest N floors first (highest priority in token budget)
      const fullBlocks: string[] = [];
      let usedTokens = 0;
      let usedBytes = 0;
      let msgDepth = 0;

      for (let i = split.fullEntries.length - 1; i >= 0; i--) {
        const { turn: t, includeUserFull } = split.fullEntries[i];
        const aiDepth = msgDepth;
        if (!t.userOnly) msgDepth++;
        const userDepth = t.userMessage && includeUserFull ? msgDepth++ : aiDepth + 1;
        const parts: string[] = [];
        if (t.userMessage && includeUserFull) {
          const userText =
            regexScripts.length > 0
              ? applyRegexScripts(t.userMessage, regexScripts, {
                  placement: 1,
                  target: 'prompt',
                  depth: userDepth,
                  macroCtx: resumeMacroCtx(t),
                })
              : t.userMessage;
          parts.push(fmt(t, 'user', userText));
        }
        if (!t.userOnly) {
          const strippedNarrative = stripMemorySummaryTags(t.narrative);
          const aiText =
            regexScripts.length > 0
              ? applyRegexScripts(strippedNarrative, regexScripts, {
                  placement: 2,
                  target: 'prompt',
                  depth: aiDepth,
                  macroCtx: resumeMacroCtx(t),
                })
              : strippedNarrative;
          parts.push(fmt(t, 'char', aiText));
        }

        const block = parts.join('\n');
        const blockTokens = estimateContextTokens(block);
        const blockBytes = Buffer.byteLength(block, 'utf8');

        if (
          fullBlocks.length > 0 &&
          (usedTokens + blockTokens > maxContextTokens || usedBytes + blockBytes > maxContextBytes)
        ) {
          break;
        }
        fullBlocks.push(block);
        usedTokens += blockTokens;
        usedBytes += blockBytes;
      }
      fullBlocks.reverse();

      // 2. Build compact summary lines for all earlier turns (newest-first budget check, emitted chronologically)
      // Also preserve boundary turn's userMessage when recentFullFloors is odd (includeUserFull === false)
      const boundaryEntry = split.fullEntries[0];
      const boundaryUserLine =
        boundaryEntry && !boundaryEntry.includeUserFull && boundaryEntry.turn.userMessage?.trim()
          ? `- [Turn #${boundaryEntry.turn.index} · ${boundaryEntry.turn.userName || userName}] ${boundaryEntry.turn.userMessage.trim()}`
          : '';

      const summaryLines: string[] = [];
      let consolidatedByDbCount = 0;
      const dbTakeover =
        Boolean(opts.tableDbTakeoverActive) &&
        Number.isFinite(opts.tableDbCoveredOrdinal) &&
        (opts.tableDbCoveredOrdinal ?? 0) > 0;
      const dbBoundary = dbTakeover ? Math.floor(opts.tableDbCoveredOrdinal!) : 0;
      const openingOffset = opts.hasOpeningGreeting ? 1 : 0;

      if (boundaryUserLine) {
        const bTokens = estimateContextTokens(boundaryUserLine);
        const bBytes = Buffer.byteLength(boundaryUserLine, 'utf8');
        if (usedTokens + bTokens <= maxContextTokens && usedBytes + bBytes <= maxContextBytes) {
          summaryLines.push(boundaryUserLine);
          usedTokens += bTokens;
          usedBytes += bBytes;
        }
      }
      for (let i = split.summarizedTurns.length - 1; i >= 0; i--) {
        const t = split.summarizedTurns[i];
        const turnOrd = t.index + openingOffset;
        // Skip older turns already consolidated into TableDB (zero duplicate token bloat);
        // unrecorded gap turns above dbBoundary still fall through cleanly!
        if (dbTakeover && turnOrd <= dbBoundary) {
          consolidatedByDbCount += 1;
          continue;
        }
        const text =
          (t.memorySummary && t.memorySummary.trim()) ||
          extractMemorySummary(t.narrative).summary ||
          buildFallbackSummary(t, Math.max(160, memCfg.summaryLengthHint));
        const line = `- [Turn #${t.index}${t.userOnly ? ` · ${t.userName || userName}` : ''}] ${text}`;
        const lineTokens = estimateContextTokens(line);
        const lineBytes = Buffer.byteLength(line, 'utf8');
        if (usedTokens + lineTokens > maxContextTokens || usedBytes + lineBytes > maxContextBytes) {
          break;
        }
        summaryLines.push(line);
        usedTokens += lineTokens;
        usedBytes += lineBytes;
      }
      summaryLines.reverse();

      const sections: string[] = [];
      if (consolidatedByDbCount > 0 && summaryLines.length === 0) {
        sections.push(
          `[Earlier Story Memory · ${consolidatedByDbCount} Earlier Turns Consolidated into Structured Memory Database]`,
        );
      } else if (summaryLines.length > 0) {
        const condensedCount = split.summarizedTurns.length - consolidatedByDbCount;
        const dbPrefix =
          consolidatedByDbCount > 0
            ? `[Earlier Story Memory · ${consolidatedByDbCount} Turns in Structured Memory Database + ${condensedCount} Unrecorded Gap Turns]\n`
            : '';
        const header =
          dbPrefix
            ? dbPrefix.trimEnd()
            : condensedCount > 0
              ? `[Earlier Story Memory · Turns #${split.summarizedTurns[0]?.index ?? 1}–#${split.summarizedTurns[split.summarizedTurns.length - 1]?.index ?? condensedCount} (${condensedCount} Turns Condensed)]`
              : '[Earlier Story Memory · Boundary User Input]';
        sections.push([header, ...summaryLines].join('\n'));
      }
      if (fullBlocks.length > 0) {
        sections.push(
          [
            `[Recent Story History · Latest ${split.fullFloorCount} Floors in Full Prose]`,
            'Continue seamlessly from the exact story state below:',
            ...fullBlocks,
          ].join('\n'),
        );
      }
      return sections.join('\n\n');
    }

    // Standard full-history mode (memory plugin disabled): walk backward from the latest turn within 150k budget.
    const selectedBlocks: string[] = [];
    let usedTokens = 0;
    let usedBytes = 0;
    let msgDepth = Math.max(0, Math.floor(opts.initialDepth ?? 0));

    for (let i = candidateTurns.length - 1; i >= 0; i--) {
      const t = candidateTurns[i];
      const aiDepth = msgDepth;
      if (!t.userOnly) msgDepth++;
      const userDepth = t.userMessage ? msgDepth++ : aiDepth + 1;
      const parts: string[] = [];
      if (t.userMessage) {
        const cleanUser = normalizePayloadText(t.userMessage);
        const userText =
          regexScripts.length > 0
            ? normalizePayloadText(
                applyRegexScripts(cleanUser, regexScripts, {
                  placement: 1,
                  target: 'prompt',
                  depth: userDepth,
                  macroCtx: resumeMacroCtx(t),
                }),
              )
            : cleanUser;
        parts.push(fmt(t, 'user', userText));
      }
      if (!t.userOnly) {
        // ALWAYS strip <think>...</think> & <scratchpad_update> blocks from historical turns
        const cleanNarrative = normalizePayloadText(stripScratchpadUpdateTags(stripThinkingBlocks(t.narrative)));
        const aiText =
          regexScripts.length > 0
            ? normalizePayloadText(
                applyRegexScripts(cleanNarrative, regexScripts, {
                  placement: 2,
                  target: 'prompt',
                  depth: aiDepth,
                  macroCtx: resumeMacroCtx(t),
                }),
              )
            : cleanNarrative;
        parts.push(fmt(t, 'char', aiText));
      }

      const block = parts.join('\n');
      const blockTokens = estimateContextTokens(block);
      const blockBytes = Buffer.byteLength(block, 'utf8');

      if (
        selectedBlocks.length > 0 &&
        (usedTokens + blockTokens > maxContextTokens || usedBytes + blockBytes > maxContextBytes)
      ) {
        break;
      }
      selectedBlocks.push(block);
      usedTokens += blockTokens;
      usedBytes += blockBytes;
    }

    if (selectedBlocks.length === 0) return '';
    selectedBlocks.reverse();
    // Static header (no per-turn turn-count number) so Chat History remains 100% append-only for KV prefix caching
    const header = [
      '[Resumed Story Branch]',
      'Continue seamlessly from the exact story state below:',
    ];
    return [...header, ...selectedBlocks].join('\n');
  }

  /**
   * Returns individual post-Prompt-Only-regex chat history items included within the Context Size
   * token budget (mirroring `formatForForkResume` in chronological order) for the SillyTavern
   * "Inspect -> Prompt List" drawer.
   */
  collectBudgetedHistoryItems(
    turns: StoryTurn[],
    charName: string,
    userName: string,
    opts: {
      maxContextTokens?: number;
      maxContextBytes?: number;
      namesBehavior?: number;
      hasOpening?: boolean;
      openingText?: string;
      greetingHidden?: boolean;
      initialDepth?: number;
    } = {},
    regexScripts: RegexScript[] = [],
  ): Array<{
    name: string;
    role: 'user' | 'assistant';
    messageId: number;
    tokens: number;
    content: string;
  }> {
    const maxContextTokens = opts.maxContextTokens ?? 150_000;
    const maxContextBytes = opts.maxContextBytes ?? Math.max(480_000, maxContextTokens * 4);
    const namesBehavior = opts.namesBehavior ?? 0;

    // Assign exact SillyTavern Message IDs (#0 greeting, then sequential per message)
    let nextId = opts.hasOpening ? 1 : 0;
    const annotated = turns.map((t) => {
      const userId = t.userMessage ? nextId++ : undefined;
      const aiId = !t.userOnly ? nextId++ : undefined;
      return { turn: t, userId, aiId };
    });

    const visibleAnnotated = annotated.filter(({ turn: t }) => {
      const userVis = Boolean(t.userMessage) && !t.userHidden;
      const aiVis = !t.userOnly && !t.hidden;
      return userVis || aiVis;
    });

    const resumeMacroCtx = (turn?: StoryTurn) => ({
      char: charName,
      user: turn?.userName || userName,
      persona: '',
      scenario: '',
      vars: {} as Record<string, string>,
    });

    const fmtBlock = (t: StoryTurn, speaker: 'user' | 'char', text: string): string => {
      const name = speaker === 'user' ? t.userName || userName : charName;
      const role = speaker === 'user' ? 'user' : 'assistant';
      if (namesBehavior === -1) return `\n### Turn ${t.index} [${role}]\n${text}`;
      if (namesBehavior === 2) return `\n### Turn ${t.index} [${role}]\n${name}: ${text}`;
      return `\n### Turn ${t.index} (${name})\n${text}`;
    };

    type Item = { role: 'user' | 'assistant'; messageId: number; tokens: number; content: string };
    const selectedTurnItems: Item[][] = [];
    let usedTokens = 0;
    let usedBytes = 0;
    let msgDepth = Math.max(0, Math.floor(opts.initialDepth ?? 0));
    let trimmedByBudget = false;

    for (let i = visibleAnnotated.length - 1; i >= 0; i--) {
      const { turn: t, userId, aiId } = visibleAnnotated[i];
      const userVisible = Boolean(t.userMessage) && !t.userHidden;
      const aiVisible = !t.userOnly && !t.hidden;
      const aiDepth = msgDepth;
      if (aiVisible) msgDepth++;
      const userDepth = userVisible ? msgDepth++ : aiDepth + 1;

      const blockParts: string[] = [];
      const turnItems: Item[] = [];

      if (userVisible && t.userMessage) {
        const cleanUser = normalizePayloadText(t.userMessage);
        const userText =
          regexScripts.length > 0
            ? normalizePayloadText(
                applyRegexScripts(cleanUser, regexScripts, {
                  placement: 1,
                  target: 'prompt',
                  depth: userDepth,
                  macroCtx: resumeMacroCtx(t),
                }),
              )
            : cleanUser;
        blockParts.push(fmtBlock(t, 'user', userText));
        turnItems.push({
          role: 'user',
          messageId: userId ?? t.index,
          tokens: estimateContextTokens(userText),
          content: userText,
        });
      }
      if (aiVisible) {
        // ALWAYS strip <think>...</think> & <scratchpad_update> blocks from historical turns
        const cleanNarrative = normalizePayloadText(stripScratchpadUpdateTags(stripThinkingBlocks(t.narrative)));
        const aiText =
          regexScripts.length > 0
            ? normalizePayloadText(
                applyRegexScripts(cleanNarrative, regexScripts, {
                  placement: 2,
                  target: 'prompt',
                  depth: aiDepth,
                  macroCtx: resumeMacroCtx(t),
                }),
              )
            : cleanNarrative;
        blockParts.push(fmtBlock(t, 'char', aiText));
        turnItems.push({
          role: 'assistant',
          messageId: aiId ?? t.index,
          tokens: estimateContextTokens(aiText),
          content: aiText,
        });
      }

      const block = blockParts.join('\n');
      const blockTokens = estimateContextTokens(block);
      const blockBytes = Buffer.byteLength(block, 'utf8');

      if (
        selectedTurnItems.length > 0 &&
        (usedTokens + blockTokens > maxContextTokens || usedBytes + blockBytes > maxContextBytes)
      ) {
        trimmedByBudget = true;
        break;
      }
      selectedTurnItems.push(turnItems);
      usedTokens += blockTokens;
      usedBytes += blockBytes;
    }

    selectedTurnItems.reverse();
    const out: Array<{ name: string; role: 'user' | 'assistant'; messageId: number; tokens: number; content: string }> = [];
    if (!trimmedByBudget && opts.hasOpening && !opts.greetingHidden && opts.openingText?.trim()) {
      const cleanOpening = normalizePayloadText(opts.openingText);
      const openingPromptText =
        regexScripts.length > 0
          ? normalizePayloadText(
              applyRegexScripts(cleanOpening, regexScripts, {
                placement: 2,
                target: 'prompt',
                depth: msgDepth,
                macroCtx: resumeMacroCtx(),
              }),
            )
          : cleanOpening;
      const openingTokens = estimateContextTokens(openingPromptText);
      const openingBytes = Buffer.byteLength(openingPromptText, 'utf8');
      if (
        selectedTurnItems.length === 0 ||
        (usedTokens + openingTokens <= maxContextTokens && usedBytes + openingBytes <= maxContextBytes)
      ) {
        out.push({
          name: 'chatHistory-0',
          role: 'assistant',
          messageId: 0,
          tokens: openingTokens,
          content: openingPromptText,
        });
      }
    }
    let seq = out.length;
    for (const group of selectedTurnItems) {
      for (const item of group) {
        out.push({
          name: `chatHistory-${seq++}`,
          ...item,
        });
      }
    }
    return out;
  }

  replaceTurns(storyKey: string, turns: StoryTurn[]): StoryTurn[] {
    const normalized = turns.map((t, i) => ({ ...t, index: i + 1 }));
    this.rewrite(storyKey, normalized);
    return normalized;
  }

  private rewrite(storyKey: string, turns: StoryTurn[]): void {
    const body = turns.map((t) => JSON.stringify(t)).join('\n') + (turns.length ? '\n' : '');
    this.replaceLogFile(this.filePath(storyKey), body);
  }

  private replaceLogFile(p: string, body: string | Buffer): void {
    const nonce = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
    const tmp = `${p}.${nonce}.tmp`;
    fs.writeFileSync(tmp, body);
    renameWithRetry(tmp, p);
  }
}
