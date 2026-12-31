import { isDirectMain } from './is-direct-main.js';
import { resolveChatCompletionSettings } from '../core/chat-completion.js';
import { TavernStorage } from '../core/storage.js';
import { resolveStoryKey } from '../core/story-log.js';
import { formatStaticWriterDispatch, STATIC_WRITER_ROLE } from '../core/story-turn-handoff.js';
import { readTurnPersona } from '../core/user-personas.js';
import { isParentMessagingToolName } from './transcript-reader.js';
import {
  extractKillTargetConversationIds,
  extractSendMessageStoryText,
  tryCommitWriterTurnSync,
} from './writer-auto-commit.js';

const STORY_WRITER_AGENT_TYPES = new Set([
  'story-writer',
  'story-writer-web',
  'story-writer-enhanced',
  'story-writer-enhanced-web',
]);
const WEB_SEARCH_TOOL_NAMES = new Set(['search_web', 'web_search']);
const FORBIDDEN_WRITER_TOOLS = new Set([
  'read_file',
  'write_file',
  'edit_file',
  'multi_replace_file_content',
  'replace_file_content',
  'write_to_file',
  'view_file',
  'run_command',
  'find_by_name',
  'grep_search',
  'list_dir',
  'delete_file',
]);

export interface PreToolUseInput {
  conversationId?: string;
  rootConversationId?: string;
  transcriptPath?: string;
  transcript_path?: string;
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
  if (!toolCall) return ALLOW;
  const toolName = toolCall.name ?? '';
  const args = asRecord(toolCall.args) ?? {};
  const resolvedTranscriptPath = payload.transcriptPath ?? payload.transcript_path;

  // 1) Parent-session hooks:
  //    (a) Sanitize `invoke_subagent` targeting `story-writer` / `story-writer-web` (and enhanced variants)
  //        so the Parent Director can NEVER ad-lib turn numbers, session IDs, or state-sync jargon
  //        into Role or Prompt (keeps KV prefix 100% static and writer thinking 100% pure RP).
  //    (b) Pre-kill safeguard: RIGHT BEFORE `kill_subagent` or `manage_subagents(kill/kill_all)`
  //        terminates `story-writer`, commit any unsaved story turn + native thoughts to disk FIRST.
  const isParentContext = !rootConversationId || !conversationId || conversationId === rootConversationId;
  if (isParentContext) {
    if (toolName === 'invoke_subagent') {
      const cfg = storage.getConfig();
      const canonicalPrompt = formatStaticWriterDispatch(cfg.writerCommitMode ?? 'plain_text_stop_hook');

      // 1) Antigravity array/batch schema: `{ Subagents: [{ TypeName, Role, Prompt, Workspace?, Model? }] }`
      //    (or lowercase `subagents`). Antigravity's `overwrite` is a shallow top-level merge into `toolCall.args`,
      //    so we MUST return `{ [subagentsKey]: rewrittenArray }` with every matching writer entry sanitized.
      const subagentsKey = Array.isArray(args.Subagents)
        ? 'Subagents'
        : Array.isArray(args.subagents)
          ? 'subagents'
          : null;
      if (subagentsKey) {
        const rawList = args[subagentsKey] as unknown[];
        let changed = false;
        const rewritten = rawList.map((item) => {
          const rec = asRecord(item);
          if (!rec) return item;
          const entryType = String(rec.TypeName ?? rec.typeName ?? '').trim();
          if (!STORY_WRITER_AGENT_TYPES.has(entryType)) return item;
          const currentRole = typeof rec.Role === 'string' ? rec.Role : typeof rec.role === 'string' ? rec.role : undefined;
          const currentPrompt =
            typeof rec.Prompt === 'string' ? rec.Prompt : typeof rec.prompt === 'string' ? rec.prompt : undefined;
          const hasLowercaseDup =
            ('role' in rec && rec.role !== STATIC_WRITER_ROLE) ||
            ('prompt' in rec && rec.prompt !== canonicalPrompt);
          if (currentRole === STATIC_WRITER_ROLE && currentPrompt === canonicalPrompt && !hasLowercaseDup) {
            return item;
          }
          changed = true;
          const nextEntry: Record<string, unknown> = { ...rec };
          // Preserve TypeName, Workspace, Model, and other fields; sanitize Role & Prompt cleanly
          if ('role' in nextEntry && !('Role' in nextEntry)) {
            nextEntry.role = STATIC_WRITER_ROLE;
          } else {
            delete nextEntry.role;
            nextEntry.Role = STATIC_WRITER_ROLE;
          }
          if ('prompt' in nextEntry && !('Prompt' in nextEntry)) {
            nextEntry.prompt = canonicalPrompt;
          } else {
            delete nextEntry.prompt;
            nextEntry.Prompt = canonicalPrompt;
          }
          return nextEntry;
        });
        if (changed) {
          return {
            decision: 'allow',
            overwrite: {
              [subagentsKey]: rewritten,
            },
          };
        }
        return ALLOW;
      }

      // 2) Legacy flat schema fallback: `{ TypeName, Role, Prompt }`
      const targetType = String(args.TypeName ?? args.typeName ?? '').trim();
      if (STORY_WRITER_AGENT_TYPES.has(targetType)) {
        const currentRole = typeof args.Role === 'string' ? args.Role : undefined;
        const currentPrompt = typeof args.Prompt === 'string' ? args.Prompt : undefined;
        if (currentRole !== STATIC_WRITER_ROLE || currentPrompt !== canonicalPrompt) {
          return {
            decision: 'allow',
            overwrite: {
              Role: STATIC_WRITER_ROLE,
              Prompt: canonicalPrompt,
            },
          };
        }
      }
      return ALLOW;
    }

    const shared = storage.getSession('default');
    const killTargets = extractKillTargetConversationIds(
      toolName,
      args,
      shared.activeWriterConversationId,
    );
    for (const targetConvId of killTargets) {
      tryCommitWriterTurnSync(storage, {
        writerConversationId: targetConvId,
        parentTranscriptPath: resolvedTranscriptPath,
        waitForTranscriptFlush: true,
      });
    }
    return ALLOW;
  }

  if (!conversationId) return ALLOW;
  const childSession = storage.getSession(conversationId);

  // 2) Immediate commit on `story-writer` calling `send_message` ("Messaged Parent Agent"):
  //    commit the full story prose + native thoughts atomically to disk BEFORE the message even
  //    wakes up the parent Director (which immediately triggers `kill_subagent`), transitioning
  //    `directorTurnState` to `'committed'` (`Ready`) right away and idempotently.
  if (childSession.isWriterSubagent && !childSession.isAnalyzerSubagent && isParentMessagingToolName(toolName)) {
    const storyText = extractSendMessageStoryText(toolCall.args);
    tryCommitWriterTurnSync(storage, {
      writerConversationId: conversationId,
      narrativeOverride: storyText || undefined,
      transcriptPath: resolvedTranscriptPath,
      waitForTranscriptFlush: true,
    });
    return ALLOW;
  }

  const eager = toolName === 'mcp_tavern-in-agy_tavern-in-agy_story_commit_turn';
  const lazy = toolName === 'call_mcp_tool' &&
    args.ServerName === 'tavern-in-agy_tavern-in-agy' && args.ToolName === 'story_commit_turn';

  // Strict tool firewall for story-writer subagents:
  // - Never allow PC file, edit, or terminal tools.
  // - Allow `search_web` ONLY when the active preset's "Enable Web Search" toggle is ON.
  if (childSession.isWriterSubagent && !childSession.isAnalyzerSubagent && !eager && !lazy) {
    if (FORBIDDEN_WRITER_TOOLS.has(toolName)) {
      return {
        decision: 'deny',
        reason: `Tool "${toolName}" is strictly forbidden in RP story-writer mode (no PC file, edit, or terminal access).`,
      };
    }
    if (WEB_SEARCH_TOOL_NAMES.has(toolName)) {
      const cfg = storage.getConfig();
      const preset = cfg.activePresetId ? storage.getPreset(cfg.activePresetId) : null;
      const cc = resolveChatCompletionSettings(cfg.chatCompletion, preset?.samplingMeta);
      if (!cc.enableWebSearch) {
        return {
          decision: 'deny',
          reason: 'Web Search is disabled in the active Preset. Do not call search_web; write the RP reply directly.',
        };
      }
      return ALLOW;
    }
  }

  if (!eager && !lazy) return ALLOW;
  const target = eager ? args : asRecord(args.Arguments);
  if (!target) return ALLOW;

  // Never mint an ID from the active turn. Look up this specific child, bound once at spawn.
  const binding = childSession.writerTurnBinding;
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
