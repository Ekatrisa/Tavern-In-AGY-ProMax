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
}

// This identifies the parent's invocation, not a secret or a user credential.
export function formatWriterDispatch(turnId: string, mode: WriterCommitMode = 'mcp_tool'): string {
  if (mode === 'plain_text_stop_hook') {
    return `[Tavern RP dispatch: ${turnId}] Begin the turn. Output the complete story prose directly as plain text without calling any tools (including story_commit_turn); the local Stop hook will commit it automatically.`;
  }
  return `[Tavern RP dispatch: ${turnId}] Begin the turn and submit the complete output via story_commit_turn.`;
}
