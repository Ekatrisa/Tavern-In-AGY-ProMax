import { isDirectMain } from './is-direct-main.js';
import { commitStoryTurn } from './commit-turn.js';
import {
  extractAssistantReplyFromStopPayload,
  extractWaveOptions,
  hasParentMessageCallInLatestTurn,
  readLatestAssistantReplyFromTranscript,
  readLatestParentMessageFromTranscript,
} from './transcript-reader.js';
import { TavernStorage } from '../core/storage.js';

export interface StopHookInput {
  conversationId?: string;
  rootConversationId?: string;
  transcriptPath?: string;
  transcript_path?: string;
  executionNum?: number;
  terminationReason?: string;
  error?: string;
  fullyIdle?: boolean;
  continuationActive?: boolean;
  /** Optional native thought summary fields if exposed by the host Stop payload */
  thinking?: string;
  thought?: string;
  thoughtSummary?: string;
  thought_summary?: string;
  reasoning?: string;
  reasoning_content?: string;
  /** Optional direct assistant/tool output fields if exposed on Stop stdin payload */
  lastAssistantMessage?: string;
  content?: unknown;
  response?: string;
  text?: string;
  parts?: unknown;
  tool_calls?: unknown;
  toolCalls?: unknown;
}

function extractPayloadNativeThought(payload: StopHookInput): string | undefined {
  const candidates = [
    payload.thinking,
    payload.thought,
    payload.thoughtSummary,
    payload.thought_summary,
    payload.reasoning,
    payload.reasoning_content,
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  const unique = [...new Set(candidates)];
  return unique.length > 0 ? unique.join('\n\n') : undefined;
}

export interface StopHookOutput {
  decision?: 'continue';
  reason?: string;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function handleStopHook(
  payload: StopHookInput,
  storage = new TavernStorage(),
): Promise<StopHookOutput> {
  const config = storage.getConfig();
  const commitMode = config.writerCommitMode ?? 'plain_text_stop_hook';
  if (!config.enabled || commitMode !== 'plain_text_stop_hook') {
    return {};
  }

  const convId = payload.conversationId?.trim();
  if (!convId || convId === 'default') {
    return {};
  }

  const session = storage.getSession(convId);
  // Only intercept Director-spawned writer subagents; leave main chats, analyzers, and coding sessions untouched.
  if (!session.isWriterSubagent || session.isAnalyzerSubagent) {
    return {};
  }

  const boundTurnId = session.writerTurnBinding?.turnId ?? session.stopHookTurnId;

  // Second-round stop after the minimal receipt was emitted (or already committed for this turnId): allow stop cleanly.
  if (
    payload.continuationActive ||
    (boundTurnId && session.stopHookCommittedTurnId === boundTurnId) ||
    (!boundTurnId && Boolean(session.stopHookCommittedTurnId))
  ) {
    if (session.stopHookCommittedTurnId) {
      session.stopHookCommittedTurnId = undefined;
      storage.saveSession(session);
    }
    return {};
  }

  if (payload.terminationReason === 'ERROR') {
    return {};
  }

  const resolvedTranscriptPath = payload.transcriptPath ?? payload.transcript_path;
  // When the parent Director calls `kill_subagent` right after `story-writer` signals completion
  // via `send_message` (whether with `"Done."` after plain-text prose OR with prose inside `send_message`),
  // Antigravity logs `terminationReason === 'USER_CANCELED'`.
  // If `send_message` was invoked in this turn, recover the full plain-text/message story;
  // if NO `send_message` call occurred, ignore partial mid-stream user cancels cleanly.
  const isCanceledByKill = payload.terminationReason === 'USER_CANCELED';
  const transcriptReply = isCanceledByKill
    ? hasParentMessageCallInLatestTurn(resolvedTranscriptPath)
      ? readLatestAssistantReplyFromTranscript(resolvedTranscriptPath)
      : readLatestParentMessageFromTranscript(resolvedTranscriptPath)
    : readLatestAssistantReplyFromTranscript(resolvedTranscriptPath);
  const payloadReply = isCanceledByKill
    ? null
    : extractAssistantReplyFromStopPayload(payload as unknown as Record<string, unknown>);
  const reply =
    transcriptReply && payloadReply
      ? payloadReply.content.length > transcriptReply.content.length
        ? { content: payloadReply.content, thinking: payloadReply.thinking ?? transcriptReply.thinking }
        : { content: transcriptReply.content, thinking: transcriptReply.thinking ?? payloadReply.thinking }
      : (transcriptReply ?? payloadReply);
  if (!reply || !reply.content) {
    return {};
  }

  // Extract only real native model thoughts from the Stop payload or session transcript (zero extra prompt tokens)
  const payloadThought = extractPayloadNativeThought(payload);
  const nativeThought =
    [reply.thinking, payloadThought]
      .map((v) => v?.trim() ?? '')
      .filter((v, idx, arr) => v.length > 0 && arr.indexOf(v) === idx)
      .join('\n\n') || undefined;

  const parsedOptions = extractWaveOptions([reply.content]);
  const shared = storage.getSession('default');
  const targetTurnId = session.writerTargetTurnId ?? shared.activeTargetTurnId;
  const isSwipe = Boolean(session.writerIsSwipe ?? shared.activeIsSwipe);
  const committed = await commitStoryTurn(
    {
      turnId: boundTurnId,
      targetTurnId,
      isSwipe,
      narrative: reply.content,
      thought: nativeThought,
      options: parsedOptions.length > 0 ? parsedOptions : undefined,
    },
    storage,
  );
  if (!committed.ok) {
    // Either already committed via story_commit_turn or stale turn: allow stop without looping.
    return {};
  }

  session.stopHookCommittedTurnId = boundTurnId ?? committed.turn.turnId;
  storage.saveSession(session);

  // Commit succeeded — allow the story-writer subagent to terminate immediately
  // without wasting a 2nd LLM round-trip for a 1-line receipt.
  return {};
}

async function main(): Promise<void> {
  const raw = (await readStdin()).trim();
  const payload: StopHookInput = raw ? (JSON.parse(raw) as StopHookInput) : {};
  const result = await handleStopHook(payload);
  process.stdout.write(JSON.stringify(result));
}

if (isDirectMain(import.meta.url)) {
  main().catch(() => {
    // Fail open cleanly so the agent loop never crashes on a Stop hook error
    process.stdout.write(JSON.stringify({}));
  });
}
