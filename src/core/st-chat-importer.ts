import fs from 'node:fs';
import readline from 'node:readline';
import { extractMemorySummary } from './memory-engine.js';
import { normalizePayloadText } from './text-normalize.js';
import type { StoryTurn } from './types.js';

export interface StChatImportOptions {
  /** Opening greetings of the target card (`[firstMessage, ...alternateGreetings]`) for #0 deduplication */
  greetings?: string[];
  /** Name to use only when neither a message nor the file header specifies one. */
  fallbackUserName?: string;
  /** Hard UTF-8 byte cap for raw JSONL input (default: 20 MiB) */
  maxBytes?: number;
  /**
   * SillyTavern-faithful import: every ST message keeps its own Message ID (consecutive user messages
   * are NOT merged), `is_system` (hidden) messages are imported as hidden instead of skipped, and
   * assistant `swipes` / `swipe_id` are preserved as swipes.
   */
  preserveMessageIds?: boolean;
}

export interface ImportedStChatResult {
  turns: StoryTurn[];
  greetingIndex?: number;
  skippedSystemCount: number;
  /** Number of ST `is_system` messages imported as hidden (preserveMessageIds mode) */
  hiddenCount?: number;
  /** Whether the matched opening greeting (#0) was hidden in SillyTavern */
  greetingHidden?: boolean;
  /** Number of assistant messages that carried multiple swipes */
  swipeMessageCount?: number;
  skippedInvalidLines: number;
  statDataTurnCount: number;
  characterName?: string;
  userName?: string;
}

interface RawStMessage {
  name?: unknown;
  is_user?: unknown;
  is_system?: unknown;
  send_date?: unknown;
  mes?: unknown;
  swipe_id?: unknown;
  swipes?: unknown;
  variables?: unknown;
  extra?: unknown;
  chat_metadata?: unknown;
  user_name?: unknown;
  character_name?: unknown;
  create_date?: unknown;
}

function readUserName(value: unknown): string | undefined {
  const name = typeof value === 'string' ? value.trim() : '';
  return name || undefined;
}

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizePlainObject(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePlainObject(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (UNSAFE_KEYS.has(k)) continue;
      out[k] = sanitizePlainObject(v);
    }
    return out;
  }
  return value;
}

function normalizeGreetingText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

function greetingsMatch(a: string, b: string): boolean {
  const na = normalizeGreetingText(a);
  const nb = normalizeGreetingText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  // Tolerate minor macro / variable substitutions near the tail while requiring strong prefix match
  const prefixLen = Math.min(80, Math.min(na.length, nb.length));
  return prefixLen >= 24 && na.slice(0, prefixLen) === nb.slice(0, prefixLen);
}

function resolveOpeningGreetingIndex(
  msg: RawStMessage,
  greetings?: string[],
): number | undefined {
  if (!greetings || greetings.length === 0) return undefined;
  const mes = typeof msg.mes === 'string' ? msg.mes : '';
  const swipeId = typeof msg.swipe_id === 'number' && Number.isInteger(msg.swipe_id) ? msg.swipe_id : undefined;

  if (swipeId !== undefined && swipeId >= 0 && swipeId < greetings.length) {
    if (greetingsMatch(mes, greetings[swipeId])) {
      return swipeId;
    }
  }
  for (let i = 0; i < greetings.length; i += 1) {
    if (greetingsMatch(mes, greetings[i])) {
      return i;
    }
  }
  return undefined;
}

function extractStatData(msg: RawStMessage): Record<string, unknown> | undefined {
  const swipeId = typeof msg.swipe_id === 'number' && Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
  let candidate: unknown;

  if (Array.isArray(msg.variables)) {
    const slot = msg.variables[swipeId] ?? msg.variables[0];
    if (slot && typeof slot === 'object' && !Array.isArray(slot)) {
      candidate = (slot as Record<string, unknown>).stat_data;
    }
  } else if (msg.extra && typeof msg.extra === 'object' && !Array.isArray(msg.extra)) {
    const extraVars = (msg.extra as Record<string, unknown>).variables;
    if (extraVars && typeof extraVars === 'object' && !Array.isArray(extraVars)) {
      candidate = (extraVars as Record<string, unknown>).stat_data;
    }
  }

  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    const clean = sanitizePlainObject(candidate) as Record<string, unknown>;
    if (Object.keys(clean).length > 0) {
      return clean;
    }
  }
  return undefined;
}

function extractReasoning(msg: RawStMessage): string | undefined {
  if (!msg.extra || typeof msg.extra !== 'object' || Array.isArray(msg.extra)) {
    return undefined;
  }
  const reasoning = (msg.extra as Record<string, unknown>).reasoning;
  if (typeof reasoning === 'string' && reasoning.trim()) {
    return reasoning;
  }
  return undefined;
}

function parseIsoTimestamp(raw: unknown, fallbackMs: number): string {
  if (typeof raw === 'string' && raw.trim()) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  } else if (typeof raw === 'number' && Number.isFinite(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  }
  return new Date(fallbackMs).toISOString();
}

function isMetadataHeaderLine(obj: RawStMessage): boolean {
  if (typeof obj.mes === 'string') return false;
  return (
    'chat_metadata' in obj ||
    'user_name' in obj ||
    'character_name' in obj ||
    'create_date' in obj
  );
}

/**
 * Parses a SillyTavern `.jsonl` chat export into TavernInAGY `StoryTurn[]`,
 * deduplicating the opening greeting (#0) when it matches the active card's greetings
 * and preserving per-floor MVU `stat_data` snapshots and native reasoning blocks.
 */
export function parseSillyTavernChatJsonl(
  rawText: string,
  options: StChatImportOptions = {},
): ImportedStChatResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!rawText || !rawText.trim()) {
    throw new Error('Chat history file is empty.');
  }
  const byteLength = Buffer.byteLength(rawText, 'utf8');
  if (byteLength > maxBytes) {
    throw new Error(`Chat history file exceeds size limit (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
  }

  const rawLines = rawText.split(/\r?\n/);
  const parsedObjects: RawStMessage[] = [];
  let skippedInvalidLines = 0;

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsedObjects.push(obj as RawStMessage);
      } else {
        skippedInvalidLines += 1;
      }
    } catch {
      skippedInvalidLines += 1;
    }
  }

  if (parsedObjects.length === 0) {
    throw new Error('No valid JSONL records found. Please select a SillyTavern .jsonl chat export.');
  }

  let cursor = 0;
  let characterName: string | undefined;
  let userName: string | undefined;

  if (isMetadataHeaderLine(parsedObjects[0])) {
    const meta = parsedObjects[0];
    if (typeof meta.character_name === 'string' && meta.character_name && meta.character_name !== 'unused') {
      characterName = meta.character_name;
    }
    const headerName = readUserName(meta.user_name);
    userName = headerName === 'unused' ? undefined : headerName;
    cursor = 1;
  }

  const messages: RawStMessage[] = [];
  const preserve = Boolean(options.preserveMessageIds);
  let skippedSystemCount = 0;
  let hiddenCount = 0;
  let swipeMessageCount = 0;
  for (let i = cursor; i < parsedObjects.length; i += 1) {
    const item = parsedObjects[i];
    if (typeof item.mes !== 'string') {
      skippedInvalidLines += 1;
      continue;
    }
    if (item.is_system === true) {
      if (preserve) {
        hiddenCount += 1;
        messages.push(item);
        continue;
      }
      skippedSystemCount += 1;
      continue;
    }
    messages.push(item);
  }

  if (messages.length === 0) {
    throw new Error('No chat messages found in this SillyTavern JSONL file.');
  }

  let greetingIndex: number | undefined;
  let greetingHidden = false;
  let msgStart = 0;
  if (messages[0].is_user !== true) {
    const matchedGreeting = resolveOpeningGreetingIndex(messages[0], options.greetings);
    if (matchedGreeting !== undefined) {
      greetingIndex = matchedGreeting;
      greetingHidden = messages[0].is_system === true;
      msgStart = 1;
    }
  }

  const turns: StoryTurn[] = [];
  let statDataTurnCount = 0;
  let turnIndex = 1;
  const fallbackBaseMs = Date.now();
  let pendingUserParts: string[] = [];
  let pendingUserDate: unknown;
  let pendingUserName: string | undefined;
  let pendingUserHidden = false;
  const defaultUserName = userName ?? readUserName(options.fallbackUserName);

  const stripMemory = (raw: string): { text: string; summary?: string } => {
    const mem = extractMemorySummary(raw);
    return {
      text: mem.matchedTag === 'memory_summary' ? mem.strippedText : raw,
      summary: mem.summary || undefined,
    };
  };

  const commitTurn = (userMessage: string | undefined, aiMsg: RawStMessage | null) => {
    const cleanUserMessage = userMessage !== undefined ? normalizePayloadText(userMessage) : undefined;
    const rawNarrative = aiMsg && typeof aiMsg.mes === 'string' ? normalizePayloadText(aiMsg.mes) : '';
    const extractedMem = extractMemorySummary(rawNarrative);
    const persistedNarrative =
      extractedMem.matchedTag === 'memory_summary' ? extractedMem.strippedText : rawNarrative;
    const createdAt = parseIsoTimestamp(
      aiMsg?.send_date ?? pendingUserDate,
      fallbackBaseMs + turnIndex,
    );
    const ts = new Date(createdAt).getTime();

    const turn: StoryTurn = {
      turnId: `turn-${ts}-${turnIndex}`,
      index: turnIndex,
      ...(cleanUserMessage !== undefined ? { userMessage: cleanUserMessage } : {}),
      ...(pendingUserName ? { userName: pendingUserName } : {}),
      ...(aiMsg === null ? { userOnly: true } : {}),
      narrative: persistedNarrative,
      createdAt,
    };

    if (extractedMem.summary) {
      turn.memorySummary = extractedMem.summary;
    }
    if (aiMsg) {
      const thought = extractReasoning(aiMsg);
      if (thought) {
        turn.thought = normalizePayloadText(thought);
      }
      const statData = extractStatData(aiMsg);
      if (statData) {
        turn.statData = statData;
        statDataTurnCount += 1;
      }
      if (preserve) {
        if (aiMsg.is_system === true) turn.hidden = true;
        if (Array.isArray(aiMsg.swipes) && aiMsg.swipes.length > 1) {
          const rawSwipes = aiMsg.swipes.map((s) => (typeof s === 'string' ? normalizePayloadText(s) : ''));
          const swipeId =
            typeof aiMsg.swipe_id === 'number' && Number.isInteger(aiMsg.swipe_id)
              ? Math.max(0, Math.min(rawSwipes.length - 1, aiMsg.swipe_id))
              : rawSwipes.length - 1;
          turn.swipes = rawSwipes.map((s, i) => {
            if (i === swipeId) {
              return {
                narrative: turn.narrative,
                ...(turn.memorySummary ? { memorySummary: turn.memorySummary } : {}),
                ...(turn.thought ? { thought: turn.thought } : {}),
                ...(turn.statData ? { statData: turn.statData } : {}),
                createdAt,
              };
            }
            const m = stripMemory(s);
            const swipeStat = extractStatData({ ...aiMsg, swipe_id: i });
            return {
              narrative: m.text,
              ...(m.summary ? { memorySummary: m.summary } : {}),
              ...(swipeStat ? { statData: swipeStat } : {}),
            };
          });
          turn.swipeId = swipeId;
          swipeMessageCount += 1;
        }
      }
    }
    if (preserve && pendingUserHidden && userMessage !== undefined) {
      turn.userHidden = true;
    }

    turns.push(turn);
    turnIndex += 1;
  };

  const flushTurn = (aiMsg: RawStMessage | null) => {
    commitTurn(pendingUserParts.length > 0 ? pendingUserParts.join('\n\n') : undefined, aiMsg);
    pendingUserParts = [];
    pendingUserDate = undefined;
    pendingUserName = undefined;
    pendingUserHidden = false;
  };

  for (let i = msgStart; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.is_user === true) {
      const name = readUserName(msg.name) ?? defaultUserName;
      // preserveMessageIds: each ST user message keeps its own ID (no merging)
      if (pendingUserParts.length > 0 && (preserve || pendingUserName !== name)) flushTurn(null);
      pendingUserName = name;
      pendingUserHidden = msg.is_system === true;
      pendingUserParts.push(typeof msg.mes === 'string' ? msg.mes : '');
      if (pendingUserDate === undefined) {
        pendingUserDate = msg.send_date;
      }
    } else {
      flushTurn(msg);
    }
  }

  if (pendingUserParts.length > 0) flushTurn(null);

  return {
    turns,
    greetingIndex,
    skippedSystemCount,
    ...(preserve ? { hiddenCount, greetingHidden, swipeMessageCount } : {}),
    skippedInvalidLines,
    statDataTurnCount,
    characterName,
    userName,
  };
}

/**
 * Zero-byte-limit streaming parser for massive SillyTavern `.jsonl` chat exports (50MB–200MB+).
 * Reads and parses the file line-by-line via `fs.createReadStream` + `readline` so huge chats
 * never exceed Node string/V8 buffer limits or MCP payload limits.
 */
export async function parseSillyTavernChatJsonlStream(
  filePath: string,
  options: StChatImportOptions = {},
): Promise<ImportedStChatResult> {
  const preserve = Boolean(options.preserveMessageIds);
  const turns: StoryTurn[] = [];
  let seenFirstRecord = false;
  let seenFirstMessage = false;
  let validRecordCount = 0;
  let messageCount = 0;
  let skippedInvalidLines = 0;
  let skippedSystemCount = 0;
  let hiddenCount = 0;
  let swipeMessageCount = 0;
  let statDataTurnCount = 0;
  let greetingIndex: number | undefined;
  let greetingHidden = false;
  let characterName: string | undefined;
  let userName: string | undefined;

  let turnIndex = 1;
  const fallbackBaseMs = Date.now();
  let pendingUserParts: string[] = [];
  let pendingUserDate: unknown;
  let pendingUserName: string | undefined;
  let pendingUserHidden = false;

  const stripMemory = (raw: string): { text: string; summary?: string } => {
    const mem = extractMemorySummary(raw);
    return {
      text: mem.matchedTag === 'memory_summary' ? mem.strippedText : raw,
      summary: mem.summary || undefined,
    };
  };

  const commitTurn = (userMessage: string | undefined, aiMsg: RawStMessage | null) => {
    const cleanUserMessage = userMessage !== undefined ? normalizePayloadText(userMessage) : undefined;
    const rawNarrative = aiMsg && typeof aiMsg.mes === 'string' ? normalizePayloadText(aiMsg.mes) : '';
    const extractedMem = extractMemorySummary(rawNarrative);
    const persistedNarrative =
      extractedMem.matchedTag === 'memory_summary' ? extractedMem.strippedText : rawNarrative;
    const createdAt = parseIsoTimestamp(
      aiMsg?.send_date ?? pendingUserDate,
      fallbackBaseMs + turnIndex,
    );
    const ts = new Date(createdAt).getTime();

    const turn: StoryTurn = {
      turnId: `turn-${ts}-${turnIndex}`,
      index: turnIndex,
      ...(cleanUserMessage !== undefined ? { userMessage: cleanUserMessage } : {}),
      ...(pendingUserName ? { userName: pendingUserName } : {}),
      ...(aiMsg === null ? { userOnly: true } : {}),
      narrative: persistedNarrative,
      createdAt,
    };

    if (extractedMem.summary) {
      turn.memorySummary = extractedMem.summary;
    }
    if (aiMsg) {
      const thought = extractReasoning(aiMsg);
      if (thought) turn.thought = normalizePayloadText(thought);
      const statData = extractStatData(aiMsg);
      if (statData) {
        turn.statData = statData;
        statDataTurnCount += 1;
      }
      if (preserve) {
        if (aiMsg.is_system === true) turn.hidden = true;
        if (Array.isArray(aiMsg.swipes) && aiMsg.swipes.length > 1) {
          const rawSwipes = aiMsg.swipes.map((s) => (typeof s === 'string' ? normalizePayloadText(s) : ''));
          const swipeId =
            typeof aiMsg.swipe_id === 'number' && Number.isInteger(aiMsg.swipe_id)
              ? Math.max(0, Math.min(rawSwipes.length - 1, aiMsg.swipe_id))
              : rawSwipes.length - 1;
          turn.swipes = rawSwipes.map((s, i) => {
            if (i === swipeId) {
              return {
                narrative: turn.narrative,
                ...(turn.memorySummary ? { memorySummary: turn.memorySummary } : {}),
                ...(turn.thought ? { thought: turn.thought } : {}),
                ...(turn.statData ? { statData: turn.statData } : {}),
                createdAt,
              };
            }
            const m = stripMemory(s);
            const swipeStat = extractStatData({ ...aiMsg, swipe_id: i });
            return {
              narrative: m.text,
              ...(m.summary ? { memorySummary: m.summary } : {}),
              ...(swipeStat ? { statData: swipeStat } : {}),
            };
          });
          turn.swipeId = swipeId;
          swipeMessageCount += 1;
        }
      }
    }
    if (preserve && pendingUserHidden && userMessage !== undefined) {
      turn.userHidden = true;
    }

    turns.push(turn);
    turnIndex += 1;
  };

  const flushTurn = (aiMsg: RawStMessage | null) => {
    commitTurn(pendingUserParts.length > 0 ? pendingUserParts.join('\n\n') : undefined, aiMsg);
    pendingUserParts = [];
    pendingUserDate = undefined;
    pendingUserName = undefined;
    pendingUserHidden = false;
  };

  const stream = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 256 * 1024 });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const rawLine of rl) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      skippedInvalidLines += 1;
      continue;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      skippedInvalidLines += 1;
      continue;
    }
    const item = obj as RawStMessage;
    validRecordCount += 1;

    if (!seenFirstRecord) {
      seenFirstRecord = true;
      if (isMetadataHeaderLine(item)) {
        if (typeof item.character_name === 'string' && item.character_name && item.character_name !== 'unused') {
          characterName = item.character_name;
        }
        const headerName = readUserName(item.user_name);
        userName = headerName === 'unused' ? undefined : headerName;
        continue;
      }
    }

    if (typeof item.mes !== 'string') {
      skippedInvalidLines += 1;
      continue;
    }
    if (item.is_system === true) {
      if (!preserve) {
        skippedSystemCount += 1;
        continue;
      }
      hiddenCount += 1;
    }
    messageCount += 1;

    if (!seenFirstMessage) {
      seenFirstMessage = true;
      if (item.is_user !== true) {
        const matchedGreeting = resolveOpeningGreetingIndex(item, options.greetings);
        if (matchedGreeting !== undefined) {
          greetingIndex = matchedGreeting;
          greetingHidden = item.is_system === true;
          continue;
        }
      }
    }

    const defaultUserName = userName ?? readUserName(options.fallbackUserName);
    if (item.is_user === true) {
      const name = readUserName(item.name) ?? defaultUserName;
      if (pendingUserParts.length > 0 && (preserve || pendingUserName !== name)) flushTurn(null);
      pendingUserName = name;
      pendingUserHidden = item.is_system === true;
      pendingUserParts.push(item.mes);
      if (pendingUserDate === undefined) {
        pendingUserDate = item.send_date;
      }
    } else {
      flushTurn(item);
    }
  }

  if (validRecordCount === 0) {
    throw new Error('No valid JSONL records found. Please select a SillyTavern .jsonl chat export.');
  }
  if (messageCount === 0) {
    throw new Error('No chat messages found in this SillyTavern JSONL file.');
  }
  if (pendingUserParts.length > 0) flushTurn(null);

  return {
    turns,
    greetingIndex,
    skippedSystemCount,
    ...(preserve ? { hiddenCount, greetingHidden, swipeMessageCount } : {}),
    skippedInvalidLines,
    statDataTurnCount,
    characterName,
    userName,
  };
}
