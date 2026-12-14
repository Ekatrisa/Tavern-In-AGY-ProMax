import { randomUUID } from 'node:crypto';
import type { SessionRuntime, TavernConfig } from './types.js';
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
  session.pendingDirectorInput = undefined;
  session.pendingDirectorInputAt = undefined;
  session.pendingDirectorScriptPrompts = undefined;
  session.stagedSidePaneInput = undefined;
  session.stagedSidePaneInputAt = undefined;
  session.stagedScriptPrompts = undefined;
  session.stagedScriptPromptsAt = undefined;
  session.lastTurnSource = undefined;
  session.lastTurnImTarget = undefined;
  session.directorTurnState = 'idle';
  session.directorCommittedAt = undefined;
}
