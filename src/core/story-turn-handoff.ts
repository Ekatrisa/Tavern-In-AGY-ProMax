import { randomUUID } from 'node:crypto';
import type { SessionRuntime, TavernConfig, WriterCommitMode } from './types.js';
import { captureTurnPersona } from './user-personas.js';

export function beginTurnHandoff(session: SessionRuntime, config: TavernConfig, storyKey: string, input: string): string {
  session.lastUserInputForCommit = input;
  session.lastTurnPersona = captureTurnPersona(config, storyKey);
  return (session.lastIssuedCommitId = randomUUID());
}

export function formatTurnHandoff(turnId: string): string {
  return `[Current Story Turn] Copy the following exact value as the "turnId" argument of story_commit_turn. Do not reuse an older value, and do not retry if the turn is stale. turnId: ${turnId}`;
}

export function clearTurnHandoff(session: SessionRuntime): void {
  session.lastUserInputForCommit = undefined;
  session.lastTurnPersona = undefined;
  session.directorOriginConversationId = undefined;
  session.pendingDirectorInput = undefined;
  session.pendingDirectorInputAt = undefined;
  session.stagedTargetTurnId = undefined;
  session.stagedIsSwipe = undefined;
  session.pendingDirectorTargetTurnId = undefined;
  session.pendingDirectorIsSwipe = undefined;
  session.activeTargetTurnId = undefined;
  session.activeIsSwipe = undefined;
  session.writerTargetTurnId = undefined;
  session.writerIsSwipe = undefined;
  session.pendingDirectorScriptPrompts = undefined;
  session.stagedSidePaneInput = undefined;
  session.stagedSidePaneInputAt = undefined;
  session.stagedSubmissionId = undefined;
  session.activeSubmissionId = undefined;
  session.stagedScriptPrompts = undefined;
  session.stagedScriptPromptsAt = undefined;
  session.lastTurnSource = undefined;
  session.lastTurnImTarget = undefined;
  session.directorTurnState = 'idle';
  session.directorCommittedAt = undefined;
  session.activeWriterConversationId = undefined;
  session.activeWriterTranscriptPath = undefined;
}

export const STATIC_WRITER_ROLE = 'Narrator';

export const STATIC_WRITER_DISPATCH_STOP_HOOK =
  'Enter internal reasoning directly inside the live scene following the active system and cognitive-flow prompts (<system_identity>, <defeating_dementia>), inhabiting the immediate world state and characters before writing the next narrative turn directly in prose.';

export const STATIC_WRITER_DISPATCH_MCP =
  'Begin the turn and submit the complete output via story_commit_turn.';

export const WRITER_DISPATCH_MARKER_RE = /\[Tavern RP dispatch:\s*([0-9a-f-]{36})\]/i;

/**
 * 100% static writer dispatch prompt (ZERO per-turn UUID, turn number, or timestamp at Token #0)
 * so Gemini's KV Prefix Cache stays 95%+ hot from Token #0 through the end of Chat History.
 */
export function formatStaticWriterDispatch(mode: WriterCommitMode = 'plain_text_stop_hook'): string {
  return mode === 'plain_text_stop_hook' ? STATIC_WRITER_DISPATCH_STOP_HOOK : STATIC_WRITER_DISPATCH_MCP;
}

export function isStaticWriterDispatch(text?: string): boolean {
  const trimmed = (text ?? '').trim();
  return (
    trimmed === STATIC_WRITER_DISPATCH_STOP_HOOK ||
    trimmed === 'Continue.' ||
    trimmed === 'Continue the story.' ||
    trimmed === STATIC_WRITER_DISPATCH_MCP
  );
}

export function extractWriterDispatchTurnId(text?: string): string | undefined {
  const m = WRITER_DISPATCH_MARKER_RE.exec((text ?? '').trim());
  return m?.[1];
}

// Legacy/explicit turn-tagged variant: keeps the static instruction first and places
// the per-turn dispatch tag strictly at the END (never at Token #0).
export function formatWriterDispatch(turnId: string, mode: WriterCommitMode = 'mcp_tool'): string {
  return `${formatStaticWriterDispatch(mode)}\n[Tavern RP dispatch: ${turnId}]`;
}
