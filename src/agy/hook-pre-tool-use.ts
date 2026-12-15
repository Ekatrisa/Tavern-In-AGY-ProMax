import { isDirectMain } from './is-direct-main.js';
import { TavernStorage } from '../core/storage.js';
import { resolveStoryKey } from '../core/story-log.js';
import { readTurnPersona } from '../core/user-personas.js';

interface PreToolUseInput {
  conversationId?: string;
  rootConversationId?: string;
  toolCall?: { name?: string; args?: unknown };
}

type Result = { decision: 'allow' | 'deny'; overwrite?: Record<string, unknown>; reason?: string };

const ALLOW: Result = { decision: 'allow' };

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function handlePreToolUse(payload: PreToolUseInput, storage = new TavernStorage()): Result {
  const { toolCall, conversationId, rootConversationId } = payload;
  if (!toolCall || !conversationId || !rootConversationId || conversationId === rootConversationId) return ALLOW;
  const args = asRecord(toolCall.args);
  if (!args) return ALLOW;

  const eager = toolCall.name === 'mcp_tavern-in-agy_tavern-in-agy_story_commit_turn';
  const lazy = toolCall.name === 'call_mcp_tool' &&
    args.ServerName === 'tavern-in-agy_tavern-in-agy' && args.ToolName === 'story_commit_turn';
  if (!eager && !lazy) return ALLOW;
  const target = eager ? args : asRecord(args.Arguments);
  if (!target) return ALLOW;

  // Never mint an ID from the active turn. Look up this specific child, bound once at spawn.
  const binding = storage.getSession(conversationId).writerTurnBinding;
  if (!binding || binding.rootConversationId !== rootConversationId) return ALLOW;
  const config = storage.getConfig();
  const shared = storage.getSession('default');
  const storyKey = resolveStoryKey(config.activeCardId || 'default', config.activeChatSlots?.[config.activeCardId ?? '']);
  if (!config.enabled || binding.turnId !== shared.lastIssuedCommitId || !readTurnPersona(shared, storyKey) ||
      (target.turnId != null && target.turnId !== binding.turnId)) {
    return { decision: 'deny', reason: 'This writer belongs to a story turn that has ended. Do not retry this reply.' };
  }
  if (target.turnId === binding.turnId) return ALLOW;
  // AGY overwrite uses a shallow merge, so pass through all contents of the lazy Arguments object.
  return {
    decision: 'allow',
    overwrite: eager ? { turnId: binding.turnId } : { Arguments: { ...target, turnId: binding.turnId } },
  };
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf8');
  process.stdout.write(JSON.stringify(handlePreToolUse(raw ? JSON.parse(raw) : {})));
}

if (isDirectMain(import.meta.url)) {
  // The MCP server still rejects missing/stale turn IDs if an old host or a failing hook doesn't add one.
  main().catch(() => process.stdout.write(JSON.stringify(ALLOW)));
}
