import { isDirectMain } from './is-direct-main.js';
import { TavernStorage } from '../core/storage.js';
import { isParentMessagingToolName } from './transcript-reader.js';
import {
  extractSendMessageStoryText,
  tryCommitWriterTurnSync,
} from './writer-auto-commit.js';

export interface PostToolUseInput {
  conversationId?: string;
  rootConversationId?: string;
  transcriptPath?: string;
  transcript_path?: string;
  toolCall?: { name?: string; args?: unknown };
  toolName?: string;
  tool_name?: string;
  toolInput?: unknown;
  tool_input?: unknown;
  toolResponse?: unknown;
  tool_response?: unknown;
  output?: unknown;
}

const STORY_WRITER_AGENT_TYPES = new Set([
  'story-writer',
  'story-writer-web',
  'story-writer-enhanced',
  'story-writer-enhanced-web',
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Extracts invoked subagent type names from BOTH Antigravity's `Subagents[]` / `subagents[]`
 * array schema AND legacy flat `{ TypeName }` args.
 */
function extractInvokedSubagentTypes(rawArgs: unknown): string[] {
  const args = asRecord(rawArgs);
  if (!args) return [];
  const arr = Array.isArray(args.Subagents)
    ? args.Subagents
    : Array.isArray(args.subagents)
      ? args.subagents
      : null;
  if (arr) {
    return arr
      .map((item) => {
        const rec = asRecord(item);
        return rec ? String(rec.TypeName ?? rec.typeName ?? '').trim() : '';
      })
      .filter(Boolean);
  }
  const single = String(args.TypeName ?? args.typeName ?? '').trim();
  return single ? [single] : [];
}

function extractConversationIdFromInvokeResponse(raw: unknown): string | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const found = extractConversationIdFromInvokeResponse(item);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return extractConversationIdFromInvokeResponse(JSON.parse(trimmed));
      } catch {
        // fall through to regex
      }
    }
    const m = trimmed.match(/conversationId["'\s:=]+([a-zA-Z0-9_-]{6,128})/i);
    return m?.[1];
  }
  const rec = asRecord(raw);
  if (!rec) return undefined;
  for (const k of ['conversationId', 'conversation_id', 'subagentConversationId', 'id']) {
    if (typeof rec[k] === 'string' && (rec[k] as string).trim()) {
      return (rec[k] as string).trim();
    }
  }
  for (const nestedKey of ['results', 'subagents', 'Subagents', 'result', 'content']) {
    if (rec[nestedKey]) {
      const found = extractConversationIdFromInvokeResponse(rec[nestedKey]);
      if (found) return found;
    }
  }
  return undefined;
}

export function handlePostToolUse(
  payload: PostToolUseInput,
  storage = new TavernStorage(),
): Record<string, unknown> {
  const toolName = (
    payload.toolCall?.name ??
    payload.toolName ??
    payload.tool_name ??
    ''
  ).trim();
  if (!toolName) return {};

  const rawArgs = payload.toolCall?.args ?? payload.toolInput ?? payload.tool_input;
  const resolvedTranscriptPath = payload.transcriptPath ?? payload.transcript_path;
  const convId = payload.conversationId?.trim();
  const rootConvId = payload.rootConversationId?.trim();

  // 1) Subagent (`story-writer`) finished `send_message`: ensure story is committed idempotently
  //    (even if PreToolUse didn't run or transcript thinking finished flushing on PostToolUse).
  if (convId && isParentMessagingToolName(toolName)) {
    const childSession = storage.getSession(convId);
    if (childSession.isWriterSubagent && !childSession.isAnalyzerSubagent) {
      const msgText = extractSendMessageStoryText(rawArgs);
      tryCommitWriterTurnSync(storage, {
        writerConversationId: convId,
        narrativeOverride: msgText || undefined,
        transcriptPath: resolvedTranscriptPath,
      });
    }
    return {};
  }

  // 2) Parent session (`story-director`) saw `invoke_subagent` return: capture the writer's
  //    conversationId and commit if the writer already produced a reply before termination.
  //    Inspects BOTH `Subagents[]` array args and legacy flat `TypeName` so non-writer subagents
  //    (e.g. story-analyzer) never overwrite `activeWriterConversationId`.
  if (toolName.toLowerCase() === 'invoke_subagent' && (!rootConvId || !convId || convId === rootConvId)) {
    const invokedTypes = extractInvokedSubagentTypes(rawArgs);
    if (invokedTypes.length > 0 && !invokedTypes.some((t) => STORY_WRITER_AGENT_TYPES.has(t))) {
      return {};
    }
    const shared = storage.getSession('default');
    const returnedConvId = extractConversationIdFromInvokeResponse(
      payload.toolResponse ?? payload.tool_response ?? payload.output,
    );
    const writerId = returnedConvId || shared.activeWriterConversationId;
    if (writerId) {
      if (returnedConvId && shared.activeWriterConversationId !== returnedConvId) {
        shared.activeWriterConversationId = returnedConvId;
        storage.saveSession(shared);
      }
      tryCommitWriterTurnSync(storage, {
        writerConversationId: writerId,
        parentTranscriptPath: resolvedTranscriptPath,
      });
    }
  }

  return {};
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  const out = handlePostToolUse(raw ? (JSON.parse(raw) as PostToolUseInput) : {});
  process.stdout.write(JSON.stringify(out));
}

if (isDirectMain(import.meta.url)) {
  main().catch(() => {
    process.stdout.write(JSON.stringify({}));
  });
}
