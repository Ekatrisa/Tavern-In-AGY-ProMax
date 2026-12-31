import fs from 'node:fs';
import path from 'node:path';

export interface ParsedWaveOption {
  label: string;
  category: string;
  text: string;
}

const DEFAULT_TAIL_BYTES = 1024 * 1024; // 1 MiB
const EXTENDED_STAMP_TAIL_BYTES = 4 * 1024 * 1024; // 4 MiB

/**
 * Reads up to `maxBytes` from the tail of a UTF-8 JSONL file in O(1) time/memory.
 * When reading from a non-zero offset, drops the first partial line to avoid malformed JSON/UTF-8.
 */
function readTailLines(filePath: string, maxBytes = DEFAULT_TAIL_BYTES): { lines: string[]; truncated: boolean } {
  const fd = fs.openSync(filePath, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    if (size === 0) return { lines: [], truncated: false };
    const startOffset = Math.max(0, size - maxBytes);
    const readLen = size - startOffset;
    const buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const n = fs.readSync(fd, buf, totalRead, readLen - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    const raw = buf.subarray(0, totalRead).toString('utf8');
    let lines = raw.split(/\r?\n/);
    const truncated = startOffset > 0;
    if (truncated && lines.length > 0) {
      // Drop potentially sliced first line when seeking mid-file
      lines = lines.slice(1);
    }
    return { lines: lines.filter(Boolean), truncated };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Defensively reads recent text snippets from an Antigravity transcript.jsonl file.
 * Never throws if the file is missing or its internal schema changes in future AGY versions.
 */
export function readRecentTranscriptTexts(
  transcriptPath: string | undefined,
  maxLines = 40,
): string[] {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return [];
  }
  try {
    const { lines: tailLines } = readTailLines(transcriptPath, DEFAULT_TAIL_BYTES);
    const lines = tailLines.slice(-maxLines);
    const texts: string[] = [];

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const extracted = extractTextFromRecord(obj);
        if (extracted) texts.push(extracted);
      } catch {
        // Ignore malformed lines
      }
    }
    return texts;
  } catch {
    return [];
  }
}

function extractTextFromRecord(obj: Record<string, unknown>, depth = 0): string {
  if (depth > 4) return '';
  const candidates = ['text', 'content', 'userMessage', 'assistantMessage', 'response', 'message'];
  for (const key of candidates) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const nested = extractTextFromRecord(val as Record<string, unknown>, depth + 1);
      if (nested) return nested;
    }
  }
  return '';
}

function findLastUserInputStampInLines(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(lines[i]) as Record<string, unknown>;
      if (obj.type === 'USER_INPUT' || obj.source === 'USER_EXPLICIT') {
        const step = obj.step_index !== undefined ? String(obj.step_index) : '';
        const ts = typeof obj.created_at === 'string' ? obj.created_at : '';
        if (step || ts) {
          return `${step}|${ts}`;
        }
      }
    } catch {
      // Ignore malformed lines
    }
  }
  return null;
}

/**
 * Reads a stable stamp (`step_index|created_at`) for the most recent USER_INPUT record
 * in an Antigravity transcript.jsonl file so PreInvocation can deduplicate all follow-up
 * LLM calls within the same user turn (e.g. after invoke_subagent or manage_subagents).
 */
export function readLastUserInputStamp(transcriptPath: string | undefined): string | null {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return null;
  }
  try {
    const first = readTailLines(transcriptPath, DEFAULT_TAIL_BYTES);
    const stamp = findLastUserInputStampInLines(first.lines);
    if (stamp || !first.truncated) {
      return stamp;
    }
    const extended = readTailLines(transcriptPath, EXTENDED_STAMP_TAIL_BYTES);
    return findLastUserInputStampInLines(extended.lines);
  } catch {
    return null;
  }
}

/**
 * Extracts `<wave_options>...</wave_options>` style numbered action choices
 * from the most recent assistant message for clickable side-pane buttons.
 */
export function extractWaveOptions(texts: string[]): ParsedWaveOption[] {
  for (let i = texts.length - 1; i >= 0; i--) {
    const t = texts[i];
    const match = t.match(/<wave_options>([\s\S]*?)<\/wave_options>/i);
    if (!match) continue;

    const body = match[1].trim();
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const options: ParsedWaveOption[] = [];
    for (const line of lines) {
      // Matches patterns like: "1. **稳步推进**：行动文本" or "1. 稳步推进: 行动文本"
      const m = line.match(/^(\d+)[\.、]\s*\*?\*?([^：:*]+)\*?\*?[：:]\s*(.+)$/);
      if (m) {
        options.push({
          label: `${m[1]}. ${m[2].trim()}`,
          category: m[2].trim(),
          text: m[3].trim(),
        });
      }
    }
    if (options.length > 0) return options;
  }
  return [];
}

export interface LatestAssistantReply {
  content: string;
  thinking?: string;
}

function resolveFullTranscriptPath(transcriptPath: string): string {
  if (path.basename(transcriptPath) === 'transcript.jsonl') {
    const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }
  return transcriptPath;
}

function extractNativeThoughtFromRecord(obj: Record<string, unknown>): string | undefined {
  const thoughtParts: string[] = [];
  const directKeys = [
    'thinking',
    'thought',
    'thought_summary',
    'thoughtSummary',
    'reasoning',
    'reasoning_content',
    'reasoningContent',
  ];
  for (const key of directKeys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      thoughtParts.push(val.trim());
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim().length > 0) {
          thoughtParts.push(item.trim());
        } else if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          const txt = rec.text ?? rec.summary ?? rec.content;
          if (typeof txt === 'string' && txt.trim().length > 0) thoughtParts.push(txt.trim());
        }
      }
    }
  }
  const structuredArrays = [obj.parts, obj.content, obj.blocks];
  for (const arr of structuredArrays) {
    if (!Array.isArray(arr)) continue;
    for (const part of arr) {
      if (!part || typeof part !== 'object') continue;
      const rec = part as Record<string, unknown>;
      const isThoughtPart =
        rec.thought === true ||
        rec.type === 'thinking' ||
        rec.type === 'thought' ||
        rec.type === 'reasoning';
      if (!isThoughtPart) continue;
      const txt = rec.text ?? rec.thinking ?? rec.thought ?? rec.content;
      if (typeof txt === 'string' && txt.trim().length > 0) {
        thoughtParts.push(txt.trim());
      }
    }
  }
  const unique = [...new Set(thoughtParts)];
  return unique.length > 0 ? unique.join('\n\n') : undefined;
}

function extractTextFromPartsArray(arr: unknown): string {
  if (!Array.isArray(arr)) return '';
  const chunks: string[] = [];
  for (const part of arr) {
    if (typeof part === 'string') {
      chunks.push(part);
    } else if (part && typeof part === 'object') {
      const rec = part as Record<string, unknown>;
      if (
        rec.thought === true ||
        rec.type === 'thinking' ||
        rec.type === 'thought' ||
        rec.type === 'reasoning'
      ) {
        continue;
      }
      const txt = rec.text ?? rec.content;
      if (typeof txt === 'string' && txt.length > 0) chunks.push(txt);
    }
  }
  return chunks.join('');
}

const PARENT_MESSAGE_TOOL_EXACT = new Set([
  'send_message',
  'message_parent',
  'send_parent_message',
  'notify_parent',
  'reply_to_parent',
  'report_to_parent',
  'parent_message',
  'message_agent',
  'send_to_parent',
]);

export function isParentMessagingToolName(rawName: unknown): boolean {
  if (typeof rawName !== 'string') return false;
  const name = rawName.trim().toLowerCase();
  if (!name) return false;
  if (PARENT_MESSAGE_TOOL_EXACT.has(name)) return true;
  if (name.includes('story_commit_turn') || name.includes('search_web') || name.includes('web_search')) {
    return false;
  }
  return /(?:^|[_-])(?:send_message|message_parent|parent_message|notify_parent|reply_to_parent|send_to_parent)(?:$|[_-])/.test(
    name,
  );
}

function parseMaybeJsonRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Not valid JSON
      }
    }
  }
  return null;
}

export function extractMessageTextFromToolArgs(rawArgs: unknown): string {
  const args = parseMaybeJsonRecord(rawArgs);
  if (!args) return '';
  const keys = ['Message', 'message', 'content', 'Content', 'text', 'Text', 'body', 'Body', 'response', 'narrative'];
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
    if (Array.isArray(val)) {
      const joined = extractTextFromPartsArray(val).trim();
      if (joined) return joined;
    }
  }
  // Handle wrapper shapes like { Arguments: { Message: "..." } }
  const nested = parseMaybeJsonRecord(args.Arguments ?? args.arguments ?? args.payload ?? args.data);
  if (nested) {
    return extractMessageTextFromToolArgs(nested);
  }
  return '';
}

function extractParentMessagePayloadsFromRecord(obj: Record<string, unknown>): string[] {
  const out: string[] = [];
  const toolCalls: unknown[] = [];
  if (Array.isArray(obj.tool_calls)) toolCalls.push(...obj.tool_calls);
  if (Array.isArray(obj.toolCalls)) toolCalls.push(...obj.toolCalls);
  if (Array.isArray(obj.calls)) toolCalls.push(...obj.calls);
  if (obj.toolCall && typeof obj.toolCall === 'object') toolCalls.push(obj.toolCall);
  if (obj.tool_call && typeof obj.tool_call === 'object') toolCalls.push(obj.tool_call);

  // Also check structured parts arrays (e.g. Gemini functionCall / tool_use blocks)
  for (const arr of [obj.parts, obj.content, obj.blocks]) {
    if (!Array.isArray(arr)) continue;
    for (const part of arr) {
      if (!part || typeof part !== 'object') continue;
      const rec = part as Record<string, unknown>;
      if (rec.functionCall && typeof rec.functionCall === 'object') toolCalls.push(rec.functionCall);
      if (rec.function_call && typeof rec.function_call === 'object') toolCalls.push(rec.function_call);
      if (rec.type === 'tool_use' || rec.type === 'tool_call' || rec.type === 'function_call') {
        toolCalls.push(rec);
      }
    }
  }

  for (const rawCall of toolCalls) {
    if (!rawCall || typeof rawCall !== 'object') continue;
    const call = rawCall as Record<string, unknown>;
    const fn = call.function && typeof call.function === 'object'
      ? (call.function as Record<string, unknown>)
      : undefined;
    const name = call.name ?? call.tool_name ?? call.toolName ?? fn?.name;
    if (!isParentMessagingToolName(name)) continue;
    const rawArgs =
      call.args ?? call.arguments ?? call.input ?? call.params ?? call.tool_input ?? fn?.arguments ?? fn?.args;
    const msg = extractMessageTextFromToolArgs(rawArgs);
    if (msg) out.push(msg);
  }

  // Standalone tool-call JSONL record (e.g. { type: 'TOOL_CALL', name: 'send_message', args: { Message: '...' } })
  const topName = obj.name ?? obj.tool_name ?? obj.toolName;
  if (isParentMessagingToolName(topName)) {
    const msg = extractMessageTextFromToolArgs(obj.args ?? obj.arguments ?? obj.input ?? obj.params ?? obj.tool_input);
    if (msg) out.push(msg);
  }

  return out;
}

/**
 * Detects short (< 120 char) delivery-status receipts or completion pings emitted alongside
 * Antigravity's built-in parent-messaging tool (e.g., "Done.", "Turn 81 delivered to parent.").
 */
export function isShortDeliveryReceipt(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length >= 120) return false;
  if (
    /^(?:✦\s*)?(?:done|completed|finished|complete|ready|ok|okay|all\s+done|all\s+set|acknowledged|confirmed|sent|delivered|committed)[.!?\s✓✔]*$/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (
    /^(?:✦\s*)?(?:turn|message|reply|response|story|chapter|scene|floor|prose|narrative|output|update)\s*#?\d*\s*(?:is\s+)?(?:has\s+been\s+)?(?:done|finished|complete|completed|ready|delivered|sent|transmitted|submitted|committed|passed|forwarded|relayed|written)\b/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (
    /^(?:delivered|sent|transmitted|submitted|committed|messaged|forwarded|relayed)\s+(?:to\s+)?(?:the\s+)?(?:parent|coordinator|director|tavern|user|side[- ]?pane)\b/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (/\b(?:delivered|sent|forwarded|relayed|messaged)\s+to\s+(?:the\s+)?parent(?:\s+agent)?\b/i.test(trimmed)) {
    return true;
  }
  if (/^✦\s*(?:message|第)\s*#?\d+/i.test(trimmed)) {
    return true;
  }
  return false;
}

interface ReplyCandidate {
  content: string;
  thinking?: string;
  source: 'plain' | 'parent_message';
  isReceipt: boolean;
  order: number;
}

function pickBestReplyCandidate(
  candidates: ReplyCandidate[],
  fallbackThinking?: string,
): LatestAssistantReply | null {
  if (candidates.length === 0) return null;
  const nonReceipts = candidates.filter((c) => !c.isReceipt);
  if (nonReceipts.length === 0) return null;

  // Prefer the actual full story prose payload (longest substantive non-receipt text,
  // breaking near-ties by the most recent plain-text response).
  let best = nonReceipts[0];
  for (const cand of nonReceipts.slice(1)) {
    if (cand.content.length > best.content.length) {
      best = cand;
    } else if (
      cand.content.length === best.content.length &&
      (cand.order > best.order || (cand.order === best.order && cand.source === 'plain'))
    ) {
      best = cand;
    }
  }
  return {
    content: best.content,
    thinking: best.thinking ?? fallbackThinking,
  };
}

/**
 * Fallback extractor for Stop hook stdin JSON payloads that carry assistant output
 * or parent-messaging tool calls directly without (or in addition to) a transcript file.
 */
export function extractAssistantReplyFromStopPayload(
  payload: Record<string, unknown> | undefined,
): LatestAssistantReply | null {
  if (!payload) return null;
  const candidates: ReplyCandidate[] = [];
  const thought = extractNativeThoughtFromRecord(payload);

  const parentMsgs = extractParentMessagePayloadsFromRecord(payload);
  for (let i = 0; i < parentMsgs.length; i++) {
    const content = parentMsgs[i];
    candidates.push({
      content,
      thinking: thought,
      source: 'parent_message',
      isReceipt: isShortDeliveryReceipt(content),
      order: i,
    });
  }

  const rawPlain =
    typeof payload.lastAssistantMessage === 'string'
      ? payload.lastAssistantMessage
      : typeof payload.content === 'string'
        ? payload.content
        : Array.isArray(payload.content)
          ? extractTextFromPartsArray(payload.content)
          : typeof payload.response === 'string'
            ? payload.response
            : typeof payload.text === 'string'
              ? payload.text
              : Array.isArray(payload.parts)
                ? extractTextFromPartsArray(payload.parts)
                : '';
  const plain = rawPlain.trim();
  if (plain) {
    candidates.push({
      content: plain,
      thinking: thought,
      source: 'plain',
      isReceipt: isShortDeliveryReceipt(plain),
      order: parentMsgs.length + 1,
    });
  }

  return pickBestReplyCandidate(candidates, thought);
}

/**
 * Reads the full story prose reply for the latest turn from an Antigravity transcript file,
 * preferring sibling `transcript_full.jsonl` when present so long narrative turns are never
 * truncated by `truncated_fields`.
 *
 * Inspects BOTH plain-text assistant responses AND any built-in parent-messaging tool-call
 * payloads (e.g., `send_message`), selecting the actual story prose and ignoring short
 * delivery-status receipts like "Turn 81 delivered to parent.".
 */
function readLatestAssistantReplyFromSingleFile(targetPath: string): LatestAssistantReply | null {
  if (!fs.existsSync(targetPath)) return null;
  try {
    const { lines } = readTailLines(targetPath, EXTENDED_STAMP_TAIL_BYTES);
    // Collect candidates from the current turn (everything after the most recent USER_INPUT)
    const turnRecords: Record<string, unknown>[] = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(lines[i]) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (obj.type === 'USER_INPUT' || obj.source === 'USER_EXPLICIT') {
        break;
      }
      turnRecords.push(obj);
    }
    turnRecords.reverse();

    const candidates: ReplyCandidate[] = [];
    let latestThinking: string | undefined;
    let order = 0;

    for (const obj of turnRecords) {
      const isPlanner = obj.type === 'PLANNER_RESPONSE' || obj.source === 'MODEL';
      const recordThinking = isPlanner ? extractNativeThoughtFromRecord(obj) : undefined;
      if (recordThinking) latestThinking = recordThinking;

      // 1) Inspect parent-messaging tool calls (e.g., send_message / Messaged Parent Agent)
      const parentMsgs = extractParentMessagePayloadsFromRecord(obj);
      for (const msg of parentMsgs) {
        candidates.push({
          content: msg,
          thinking: recordThinking,
          source: 'parent_message',
          isReceipt: isShortDeliveryReceipt(msg),
          order: order++,
        });
      }

      // 2) Inspect plain-text assistant content on model/planner records
      if (!isPlanner) continue;
      const rawContent =
        typeof obj.content === 'string'
          ? obj.content
          : Array.isArray(obj.content)
            ? extractTextFromPartsArray(obj.content)
            : typeof obj.response === 'string'
              ? obj.response
              : typeof obj.text === 'string'
                ? obj.text
                : Array.isArray(obj.parts)
                  ? extractTextFromPartsArray(obj.parts)
                  : '';
      const content = rawContent.trim();
      if (!content) continue;

      candidates.push({
        content,
        thinking: recordThinking,
        source: 'plain',
        isReceipt: isShortDeliveryReceipt(content),
        order: order++,
      });
    }

    return pickBestReplyCandidate(candidates, latestThinking);
  } catch {
    return null;
  }
}

export function readLatestAssistantReplyFromTranscript(
  transcriptPath: string | undefined,
): LatestAssistantReply | null {
  if (!transcriptPath) return null;
  const targetPath = resolveFullTranscriptPath(transcriptPath);
  const primary = readLatestAssistantReplyFromSingleFile(targetPath);
  if (primary) return primary;
  // Fallback to compact transcript.jsonl if transcript_full.jsonl hasn't flushed the latest line yet
  if (targetPath !== transcriptPath && fs.existsSync(transcriptPath)) {
    return readLatestAssistantReplyFromSingleFile(transcriptPath);
  }
  return null;
}

/**
 * Returns true if the latest turn in `transcriptPath` contains at least one parent-messaging
 * (`send_message`) tool call—even a short `"Done."` completion ping—proving the writer finished
 * its plain-text story before the parent Director invoked `kill_subagent`.
 */
export function hasParentMessageCallInLatestTurn(transcriptPath: string | undefined): boolean {
  if (!transcriptPath) return false;
  const candidates = [resolveFullTranscriptPath(transcriptPath), transcriptPath];
  const seen = new Set<string>();
  for (const targetPath of candidates) {
    if (!targetPath || seen.has(targetPath) || !fs.existsSync(targetPath)) continue;
    seen.add(targetPath);
    try {
      const { lines } = readTailLines(targetPath, EXTENDED_STAMP_TAIL_BYTES);
      for (let i = lines.length - 1; i >= 0; i--) {
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(lines[i]) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (obj.type === 'USER_INPUT' || obj.source === 'USER_EXPLICIT') {
          break;
        }
        if (extractParentMessagePayloadsFromRecord(obj).length > 0) {
          return true;
        }
      }
    } catch {
      // ignore
    }
  }
  return false;
}

/**
 * Extracts ONLY substantive parent-messaging (`send_message`) story payloads (and native thinking)
 * from the latest turn in a transcript. Used by the `Stop` hook when `kill_subagent` causes
 * `terminationReason === 'USER_CANCELED'` AFTER the writer already sent its completed story to parent.
 */
export function readLatestParentMessageFromTranscript(
  transcriptPath: string | undefined,
): LatestAssistantReply | null {
  if (!transcriptPath) return null;
  const targetPath = resolveFullTranscriptPath(transcriptPath);
  if (!fs.existsSync(targetPath)) return null;
  try {
    const { lines } = readTailLines(targetPath, EXTENDED_STAMP_TAIL_BYTES);
    const turnRecords: Record<string, unknown>[] = [];
    for (let i = lines.length - 1; i >= 0; i--) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(lines[i]) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (obj.type === 'USER_INPUT' || obj.source === 'USER_EXPLICIT') {
        break;
      }
      turnRecords.push(obj);
    }
    turnRecords.reverse();

    const candidates: ReplyCandidate[] = [];
    let latestThinking: string | undefined;
    let order = 0;

    for (const obj of turnRecords) {
      const isPlanner = obj.type === 'PLANNER_RESPONSE' || obj.source === 'MODEL';
      const recordThinking = isPlanner ? extractNativeThoughtFromRecord(obj) : undefined;
      if (recordThinking) latestThinking = recordThinking;

      const parentMsgs = extractParentMessagePayloadsFromRecord(obj);
      for (const msg of parentMsgs) {
        candidates.push({
          content: msg,
          thinking: recordThinking,
          source: 'parent_message',
          isReceipt: isShortDeliveryReceipt(msg),
          order: order++,
        });
      }
    }

    return pickBestReplyCandidate(candidates, latestThinking);
  } catch {
    return null;
  }
}

/**
 * Extracts only the latest native model thought summary from a transcript file (no prose needed),
 * used when `PreToolUse(send_message)` already has the story text in `toolCall.args.Message`
 * and wants to attach any native thinking recorded in `transcript_path`.
 */
export function readLatestThinkingFromTranscript(transcriptPath: string | undefined): string | undefined {
  if (!transcriptPath) return undefined;
  const targetPath = resolveFullTranscriptPath(transcriptPath);
  if (!fs.existsSync(targetPath)) return undefined;
  try {
    const { lines } = readTailLines(targetPath, EXTENDED_STAMP_TAIL_BYTES);
    for (let i = lines.length - 1; i >= 0; i--) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(lines[i]) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (obj.type === 'USER_INPUT' || obj.source === 'USER_EXPLICIT') {
        break;
      }
      const isPlanner = obj.type === 'PLANNER_RESPONSE' || obj.source === 'MODEL';
      if (!isPlanner) continue;
      const thinking = extractNativeThoughtFromRecord(obj);
      if (thinking) return thinking;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
