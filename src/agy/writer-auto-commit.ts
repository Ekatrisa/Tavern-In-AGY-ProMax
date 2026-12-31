import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commitStoryTurnSync } from './commit-turn.js';
import {
  extractMessageTextFromToolArgs,
  extractWaveOptions,
  isShortDeliveryReceipt,
  readLatestAssistantReplyFromTranscript,
  readLatestThinkingFromTranscript,
} from './transcript-reader.js';
import { TavernStorage } from '../core/storage.js';

export interface WriterCommitAttemptResult {
  committed: boolean;
  alreadyCommitted?: boolean;
  turnId?: string;
}

/**
 * Resolves a writer subagent's Antigravity transcript path using:
 * 1) Explicit path passed by hook payload
 * 2) Recorded `writerTranscriptPath` on the writer session or `activeWriterTranscriptPath` on shared session
 * 3) Sibling Antigravity brain directory derived from `parentTranscriptPath` (e.g. `.../brain/<childId>/.system_generated/logs/transcript_full.jsonl`)
 * 4) Default Antigravity brain directory under `~/.gemini/antigravity/brain/<childId>/.system_generated/logs/`
 */
export function resolveWriterTranscriptPath(opts: {
  writerConversationId?: string;
  explicitTranscriptPath?: string;
  sessionTranscriptPath?: string;
  sharedTranscriptPath?: string;
  parentTranscriptPath?: string;
}): string | undefined {
  const directCandidates = [
    opts.explicitTranscriptPath,
    opts.sessionTranscriptPath,
    opts.sharedTranscriptPath,
  ].filter((p): p is string => typeof p === 'string' && p.trim().length > 0);

  for (const cand of directCandidates) {
    if (fs.existsSync(cand)) return cand;
  }

  const childId = opts.writerConversationId?.trim();
  if (childId && /^[a-zA-Z0-9_-]{4,128}$/.test(childId)) {
    const brainRoots: string[] = [];
    if (opts.parentTranscriptPath) {
      // .../brain/<parentId>/.system_generated/logs/transcript.jsonl -> .../brain
      const parentDir = path.dirname(opts.parentTranscriptPath);
      const maybeLogs = path.basename(parentDir);
      if (maybeLogs === 'logs') {
        const maybeSysGen = path.dirname(parentDir);
        const maybeParentConv = path.dirname(maybeSysGen);
        const maybeBrain = path.dirname(maybeParentConv);
        if (maybeBrain && fs.existsSync(maybeBrain)) {
          brainRoots.push(maybeBrain);
        }
      }
    }
    const defaultBrain = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    if (fs.existsSync(defaultBrain) && !brainRoots.includes(defaultBrain)) {
      brainRoots.push(defaultBrain);
    }

    for (const brainRoot of brainRoots) {
      const full = path.join(brainRoot, childId, '.system_generated', 'logs', 'transcript_full.jsonl');
      if (fs.existsSync(full)) return full;
      const compact = path.join(brainRoot, childId, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(compact)) return compact;
    }
  }

  return directCandidates[0];
}

function isAlreadyCommittedForWriter(
  session: { stopHookTurnId?: string; stopHookCommittedTurnId?: string; writerTurnBinding?: { turnId: string } },
  shared: { lastIssuedCommitId?: string; directorTurnState?: string },
): boolean {
  const boundTurnId = session.writerTurnBinding?.turnId ?? session.stopHookTurnId;
  if (boundTurnId && session.stopHookCommittedTurnId === boundTurnId) return true;
  if (!boundTurnId && Boolean(session.stopHookCommittedTurnId)) return true;
  if (boundTurnId && shared.lastIssuedCommitId && shared.lastIssuedCommitId !== boundTurnId) {
    // Turn has moved on or already closed
    return true;
  }
  if (shared.directorTurnState === 'committed' && !shared.lastIssuedCommitId) {
    return true;
  }
  return false;
}

/**
 * Synchronously and idempotently commits a `story-writer` reply (from `send_message` args,
 * writer transcript, or tool response) to the JSONL story log and transitions `directorTurnState`
 * from `'dispatched'` -> `'committed'` immediately.
 *
 * Safe to invoke from `PreToolUse(send_message)`, `PostToolUse(send_message)`,
 * `PreToolUse(kill_subagent | manage_subagents)`, `PostToolUse(invoke_subagent)`, and `Stop`.
 */
function sleepSyncMs(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      // bounded fallback
    }
  }
}

export function tryCommitWriterTurnSync(
  storage: TavernStorage,
  opts: {
    writerConversationId: string;
    narrativeOverride?: string;
    thoughtOverride?: string;
    transcriptPath?: string;
    parentTranscriptPath?: string;
    /** When true, briefly waits (up to 150ms) if transcript_full.jsonl is still flushing plain-text prose */
    waitForTranscriptFlush?: boolean;
  },
): WriterCommitAttemptResult {
  const config = storage.getConfig();
  const commitMode = config.writerCommitMode ?? 'plain_text_stop_hook';
  if (!config.enabled || commitMode !== 'plain_text_stop_hook') {
    return { committed: false };
  }

  const writerId = opts.writerConversationId?.trim();
  if (!writerId || writerId === 'default') {
    return { committed: false };
  }

  const writerSession = storage.getSession(writerId);
  if (!writerSession.isWriterSubagent || writerSession.isAnalyzerSubagent) {
    return { committed: false };
  }

  const shared = storage.getSession('default');
  if (isAlreadyCommittedForWriter(writerSession, shared)) {
    return { committed: false, alreadyCommitted: true };
  }

  const boundTurnId = writerSession.writerTurnBinding?.turnId ?? writerSession.stopHookTurnId;
  const resolvedTranscript = resolveWriterTranscriptPath({
    writerConversationId: writerId,
    explicitTranscriptPath: opts.transcriptPath,
    sessionTranscriptPath: writerSession.writerTranscriptPath,
    sharedTranscriptPath:
      shared.activeWriterConversationId === writerId ? shared.activeWriterTranscriptPath : undefined,
    parentTranscriptPath: opts.parentTranscriptPath,
  });

  // Persist discovered transcriptPath on the writer session for later safety hooks
  if (resolvedTranscript && writerSession.writerTranscriptPath !== resolvedTranscript) {
    writerSession.writerTranscriptPath = resolvedTranscript;
    storage.saveSession(writerSession);
  }

  const overrideText = (opts.narrativeOverride ?? '').trim();
  const validOverride = overrideText && !isShortDeliveryReceipt(overrideText) ? overrideText : '';

  let narrative = validOverride;
  let nativeThought = opts.thoughtOverride?.trim() || undefined;

  if (resolvedTranscript) {
    // Always inspect the transcript even when `validOverride` is non-empty so a short casual
    // `send_message` notification can NEVER shadow a longer plain-text story already written to disk.
    let fromTranscript = readLatestAssistantReplyFromTranscript(resolvedTranscript);
    if (!fromTranscript?.content && !narrative && opts.waitForTranscriptFlush) {
      // Bounded flush-wait (up to 3 × 50ms = 150ms) when `PreToolUse(send_message)` or parent `kill`
      // fires milliseconds before Antigravity finishes flushing `transcript_full.jsonl` to disk.
      for (let attempt = 0; attempt < 3 && !fromTranscript?.content; attempt++) {
        sleepSyncMs(50);
        fromTranscript = readLatestAssistantReplyFromTranscript(resolvedTranscript);
      }
    }
    const transcriptProse =
      fromTranscript?.content && !isShortDeliveryReceipt(fromTranscript.content)
        ? fromTranscript.content.trim()
        : '';
    if (transcriptProse && transcriptProse.length >= narrative.length) {
      narrative = transcriptProse;
    }
    if (!nativeThought && fromTranscript?.thinking) {
      nativeThought = fromTranscript.thinking;
    } else if (!nativeThought) {
      nativeThought = readLatestThinkingFromTranscript(resolvedTranscript);
    }
  }

  if (!narrative) {
    return { committed: false };
  }

  const parsedOptions = extractWaveOptions([narrative]);
  const targetTurnId = writerSession.writerTargetTurnId ?? shared.activeTargetTurnId;
  const isSwipe = Boolean(writerSession.writerIsSwipe ?? shared.activeIsSwipe);
  const committed = commitStoryTurnSync(
    {
      turnId: boundTurnId,
      targetTurnId,
      isSwipe,
      narrative,
      thought: nativeThought,
      options: parsedOptions.length > 0 ? parsedOptions : undefined,
    },
    storage,
  );

  if (!committed.ok) {
    return { committed: false };
  }

  writerSession.stopHookCommittedTurnId = boundTurnId ?? committed.turn.turnId;
  storage.saveSession(writerSession);
  return { committed: true, turnId: committed.turn.turnId };
}

/**
 * Extracts target subagent conversation IDs from a parent `kill_subagent` or `manage_subagents` tool call.
 */
export function extractKillTargetConversationIds(
  toolName: string,
  args: Record<string, unknown>,
  sharedActiveWriterId?: string,
): string[] {
  const lower = toolName.trim().toLowerCase();
  const isKillTool =
    lower === 'kill_subagent' ||
    lower === 'terminate_subagent' ||
    (lower === 'manage_subagents' &&
      (String(args.Action ?? args.action ?? '').toLowerCase() === 'kill' ||
        String(args.Action ?? args.action ?? '').toLowerCase() === 'kill_all'));
  if (!isKillTool) return [];

  const ids = new Set<string>();
  const arrayFields = [args.ConversationIds, args.conversationIds, args.ids];
  for (const field of arrayFields) {
    if (Array.isArray(field)) {
      for (const item of field) {
        if (typeof item === 'string' && item.trim()) ids.add(item.trim());
      }
    }
  }
  const singleFields = [args.ConversationId, args.conversationId, args.subagentId, args.id];
  for (const field of singleFields) {
    if (typeof field === 'string' && field.trim()) ids.add(field.trim());
  }

  const actionLower = String(args.Action ?? args.action ?? '').toLowerCase();
  if ((actionLower === 'kill_all' || ids.size === 0) && sharedActiveWriterId?.trim()) {
    ids.add(sharedActiveWriterId.trim());
  }

  return Array.from(ids);
}

/**
 * Extracts any direct story prose payload from `send_message` tool-call arguments.
 */
export function extractSendMessageStoryText(rawArgs: unknown): string {
  const msg = extractMessageTextFromToolArgs(rawArgs).trim();
  if (!msg || isShortDeliveryReceipt(msg)) return '';
  return msg;
}
