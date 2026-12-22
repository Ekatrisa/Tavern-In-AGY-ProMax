import type { ConnectionProfile, GeminiServiceTier, ThinkingLevel } from '../core/types.js';
import type { PromptPostProcessingMode } from '../core/chat-completion.js';
import type {
  ChatCompletionMessage,
  StructuredChatCompletionPayload,
} from '../core/prompt-assembler.js';
import { extractThinkingBlocks } from '../core/thinking-utils.js';
import { normalizePayloadText } from '../core/text-normalize.js';

export interface ProfileStreamDelta {
  proseDelta?: string;
  thoughtDelta?: string;
  fullProse: string;
  fullThought: string;
}

export interface ProfileGenerationRequest {
  systemPrompt: string;
  userPrompt: string;
  /** True SillyTavern structured multi-turn payload (`systemInstruction` + alternating `contents[]` / `messages[]`) */
  structuredPayload?: StructuredChatCompletionPayload;
  /** Optional extra trailing user/system instruction appended after structured messages (e.g. Impersonate / Continue) */
  appendUserPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  repetitionPenalty?: number;
  minP?: number;
  topA?: number;
  /** Enable Google Search grounding (`tools: [{ googleSearch: {} }]`) on AI Studio & Vertex AI */
  enableWebSearch?: boolean;
  /** Request native model thought summaries (`thinkingConfig.includeThoughts` / `reasoning_content`) */
  includeThoughts?: boolean;
  /** Enable real token-by-token SSE streaming (default false for backward compat; set true when Preset Streaming is ON) */
  stream?: boolean;
  /** Invoked live on every streamed thought or prose delta */
  onDelta?: (delta: ProfileStreamDelta) => void;
  /** Optional external AbortSignal (e.g. user clicked Stop during streaming) */
  abortSignal?: AbortSignal;
  /** Prompt post-processing mode for OpenAI-compatible providers ('semi' | 'strict' | 'none'; default 'semi') */
  promptPostProcessing?: PromptPostProcessingMode;
  timeoutMs?: number;
}

export interface ProfileGenerationResult {
  text: string;
  thought?: string;
  model: string;
  serviceTier?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

export interface ProfileTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
  model?: string;
  serviceTier?: string;
  httpStatus?: number;
  modelsCount?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;
export const FLEX_MODE_TIMEOUT_MS = 900_000; // 15 minutes for queued Gemini Flex turns

const CURATED_VERTEX_MODELS = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-3-pro-preview',
  'gemini-3-flash-preview',
];

/** Keys rejected by Google's native `generateContent` REST API (400 Invalid Argument). */
const UNSUPPORTED_GEMINI_KEYS = new Set([
  'frequencyPenalty',
  'frequency_penalty',
  'presencePenalty',
  'presence_penalty',
  'repetitionPenalty',
  'repetition_penalty',
  'minP',
  'min_p',
  'topA',
  'top_a',
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function parseYamlScalar(raw: string): unknown {
  const s = raw.trim();
  if (!s) return '';
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith('[') && s.endsWith(']')) ||
    (s.startsWith('{') && s.endsWith('}'))
  ) {
    try {
      return JSON.parse(s);
    } catch {
      // fall through
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

/**
 * Parses SillyTavern-style Extra Body input accepting either valid JSON objects
 * or simple YAML `key: value` blocks (including indented nested objects and `#` comments).
 */
export function parseExtraBody(raw?: string): Record<string, unknown> {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(`Invalid Extra Body JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error('Extra Body JSON must be an object (e.g. { "service_tier": "flex" }).');
    }
    return parsed;
  }

  // Lightweight YAML `key: value` parser supporting nested maps via indentation
  const root: Record<string, unknown> = {};
  const stack: Array<{ indent: number; obj: Record<string, unknown> }> = [{ indent: -1, obj: root }];
  const lines = trimmed.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const withoutComment = rawLine.replace(/(^|\s)#.*$/, '');
    if (!withoutComment.trim()) continue;
    const indent = withoutComment.length - withoutComment.trimStart().length;
    const content = withoutComment.trim();
    const colonIdx = content.indexOf(':');
    if (colonIdx <= 0) {
      throw new Error(`Invalid Extra Body syntax on line ${i + 1}: expected "key: value" or valid JSON.`);
    }
    const rawKey = content.slice(0, colonIdx).trim();
    const key =
      (rawKey.startsWith('"') && rawKey.endsWith('"')) || (rawKey.startsWith("'") && rawKey.endsWith("'"))
        ? rawKey.slice(1, -1)
        : rawKey;
    const valRaw = content.slice(colonIdx + 1).trim();

    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].obj;
    if (!valRaw) {
      const child: Record<string, unknown> = {};
      parent[key] = child;
      stack.push({ indent, obj: child });
    } else {
      parent[key] = parseYamlScalar(valRaw);
    }
  }
  return root;
}

/** Deep-merges `extra` into `target` without mutating either input object. */
export function deepMergeBody(
  target: Record<string, unknown>,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(extra)) {
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMergeBody(out[k] as Record<string, unknown>, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Normalizes snake_case `service_tier` -> camelCase `serviceTier` for native Gemini REST endpoints. */
export function normalizeExtraBodyForGemini(extra: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(extra)) {
    if (k === 'service_tier') {
      if (!('serviceTier' in extra)) {
        out.serviceTier = v;
      }
      continue;
    }
    out[k] = v;
  }
  return out;
}

const EXCLUDE_KEY_ALIASES: Record<string, string[]> = {
  frequency_penalty: ['frequency_penalty', 'frequencyPenalty'],
  frequencypenalty: ['frequency_penalty', 'frequencyPenalty'],
  presence_penalty: ['presence_penalty', 'presencePenalty'],
  presencepenalty: ['presence_penalty', 'presencePenalty'],
  repetition_penalty: ['repetition_penalty', 'repetitionPenalty'],
  repetitionpenalty: ['repetition_penalty', 'repetitionPenalty'],
  top_k: ['top_k', 'topK'],
  topk: ['top_k', 'topK'],
  top_p: ['top_p', 'topP'],
  topp: ['top_p', 'topP'],
  min_p: ['min_p', 'minP'],
  minp: ['min_p', 'minP'],
  top_a: ['top_a', 'topA'],
  topa: ['top_a', 'topA'],
  max_tokens: ['max_tokens', 'maxOutputTokens'],
  maxoutputtokens: ['max_tokens', 'maxOutputTokens'],
  service_tier: ['service_tier', 'serviceTier'],
  servicetier: ['service_tier', 'serviceTier'],
};

function expandExcludedKeySet(excludeKeysRaw?: string): Set<string> {
  const keys = new Set<string>();
  const parts = (excludeKeysRaw ?? '')
    .split(/[,\r\n]+/)
    .map((k) => k.trim())
    .filter(Boolean);
  for (const raw of parts) {
    keys.add(raw);
    const aliases = EXCLUDE_KEY_ALIASES[raw.toLowerCase()];
    if (aliases) {
      for (const a of aliases) keys.add(a);
    }
  }
  return keys;
}

function stripKeysRecursive(obj: unknown, keysToStrip: Set<string>): unknown {
  if (keysToStrip.size === 0) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => stripKeysRecursive(item, keysToStrip));
  }
  if (isPlainObject(obj)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (keysToStrip.has(k)) continue;
      out[k] = stripKeysRecursive(v, keysToStrip);
    }
    return out;
  }
  return obj;
}

/** Strips comma-separated excluded keys from top-level and nested objects (including `generationConfig`). */
export function stripExcludedBodyKeys(
  body: Record<string, unknown>,
  excludeKeysRaw?: string,
): Record<string, unknown> {
  const keySet = expandExcludedKeySet(excludeKeysRaw);
  if (keySet.size === 0) return body;
  return stripKeysRecursive(body, keySet) as Record<string, unknown>;
}

/** Strips unsupported penalty/sampler keys from native Gemini payloads so Google API never 400s. */
export function sanitizeGeminiPayload(body: Record<string, unknown>): Record<string, unknown> {
  return stripKeysRecursive(body, UNSUPPORTED_GEMINI_KEYS) as Record<string, unknown>;
}

/**
 * Converts a `StructuredChatCompletionPayload` into Gemini's native `systemInstruction`
 * (strictly top-level static pre-history system prompts — emitted as distinct `{ text }` parts
 * when `squashSystemMessages` is OFF, or joined with clean `\n\n` when ON) + alternating `contents[]`
 * (real `user` / `model` turns, cleanly merging only adjacent same-role entries).
 */
export function buildGeminiStructuredContents(
  structured: StructuredChatCompletionPayload,
  appendUserPrompt?: string,
): {
  systemInstructionText: string;
  systemInstructionParts: Array<{ text: string }>;
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
} {
  const rawSystemSegments =
    Array.isArray(structured.systemInstructionParts) && structured.systemInstructionParts.length > 0
      ? structured.systemInstructionParts.map((s) => normalizePayloadText(s).trim()).filter(Boolean)
      : structured.preHistoryMessages
          .filter((m) => m.role === 'system')
          .map((m) => normalizePayloadText(m.content).trim())
          .filter(Boolean);
  const fallbackSystem = normalizePayloadText(structured.systemInstruction).trim();
  const effectiveSystemSegments =
    rawSystemSegments.length > 0 ? rawSystemSegments : fallbackSystem ? [fallbackSystem] : [];

  const systemInstructionText = effectiveSystemSegments.join('\n\n');
  const systemInstructionParts: Array<{ text: string }> =
    effectiveSystemSegments.length === 0
      ? []
      : structured.squashSystemMessages
        ? [{ text: systemInstructionText }]
        : effectiveSystemSegments.map((text) => ({ text }));

  const nonSystemPre = structured.preHistoryMessages.filter((m) => m.role !== 'system');
  const rawTurns: ChatCompletionMessage[] = [
    ...nonSystemPre,
    ...structured.messages,
    ...(appendUserPrompt?.trim()
      ? [{ role: 'user' as const, content: normalizePayloadText(appendUserPrompt).trim() }]
      : []),
  ];

  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
  for (const msg of rawTurns) {
    const text = normalizePayloadText(msg.content).trim();
    if (!text) continue;
    // Gemini `contents[]` strictly uses 'user' and 'model' roles (in-chat system blocks map to 'user').
    // Gemini natively supports consecutive `{ role: 'user' }` entries (matching SillyTavern's wire format),
    // so keep each 'user' entry distinct (Depth-1 lore, player turn, Depth-0 directives stay cleanly separated)
    // and only merge consecutive 'model' entries if adjacent.
    const geminiRole: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user';
    const prev = contents[contents.length - 1];
    if (geminiRole === 'model' && prev && prev.role === 'model') {
      prev.parts[0].text = `${prev.parts[0].text}\n\n${text}`;
    } else {
      contents.push({ role: geminiRole, parts: [{ text }] });
    }
  }
  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Continue.' }] });
  }
  return { systemInstructionText, systemInstructionParts, contents };
}

/**
 * Converts a `StructuredChatCompletionPayload` into OpenAI-Compatible `messages[]`
 * with SillyTavern-style Prompt Post-Processing (`semi` | `strict` | `none`, default `semi`):
 * - Leading pre-history `system` prompts honor `squashSystemMessages` (or always squash in `strict`).
 * - In `semi` and `strict` modes, mid-chat (`@ Depth >= 1`) and trailing (`@ Depth 0` / post-history)
 *   `system` messages occurring after chat history starts are converted to `role: "user"`, so
 *   open-source Jinja chat templates never hoist mid-chat system prompts or end on `role: "system"`.
 * - In `semi` mode (default), consecutive `role: "user"` messages remain separate entries.
 * - In `strict` mode, prepends `{ role: "user", content: "[Start Roleplay]" }` if history starts with
 *   `assistant`, merges consecutive same-role entries for strict alternation, and fences the actual
 *   latest player input with `<current_user_input>...</current_user_input>` when merging `user` turns.
 */
export function buildOpenAiStructuredMessages(
  structured: StructuredChatCompletionPayload,
  appendUserPrompt?: string,
  mode: PromptPostProcessingMode = 'semi',
): ChatCompletionMessage[] {
  // 1. Split leading pre-history `system` messages from everything after chat history begins
  const leadingSystemTexts: string[] = [];
  const remainingPre: ChatCompletionMessage[] = [];
  let seenNonSystemPre = false;
  for (const msg of structured.preHistoryMessages) {
    const text = normalizePayloadText(msg.content).trim();
    if (!text) continue;
    if (!seenNonSystemPre && msg.role === 'system') {
      leadingSystemTexts.push(text);
    } else {
      seenNonSystemPre = true;
      remainingPre.push({ ...msg, content: text });
    }
  }

  const out: ChatCompletionMessage[] = [];
  if (leadingSystemTexts.length > 0) {
    if (mode === 'strict' || structured.squashSystemMessages) {
      out.push({ role: 'system', content: leadingSystemTexts.join('\n\n') });
    } else {
      for (const text of leadingSystemTexts) {
        out.push({ role: 'system', content: text });
      }
    }
  }

  // 2. Collect post-prefix messages (any non-system pre-history + chat history / @ Depth / post-history tail)
  const postPrefix: ChatCompletionMessage[] = [
    ...remainingPre,
    ...structured.messages
      .map((m) => ({ ...m, content: normalizePayloadText(m.content).trim() }))
      .filter((m) => m.content.length > 0),
    ...(appendUserPrompt?.trim()
      ? [{ role: 'user' as const, content: normalizePayloadText(appendUserPrompt).trim() }]
      : []),
  ];

  if (mode === 'none') {
    for (const msg of postPrefix) {
      const prev = out[out.length - 1];
      if (structured.squashSystemMessages && msg.role === 'system' && prev && prev.role === 'system') {
        prev.content = `${prev.content}\n\n${msg.content}`;
      } else {
        out.push({ role: msg.role, content: msg.content });
      }
    }
    if (out.length === 0) {
      out.push({ role: 'user', content: 'Continue.' });
    }
    return out;
  }

  // In `semi` and `strict`, convert all mid-chat and trailing `system` prompts into `role: 'user'`
  const converted: Array<{ role: 'user' | 'assistant'; content: string; isCurrentUserInput?: boolean }> =
    postPrefix.map((msg) => ({
      role: msg.role === 'assistant' ? 'assistant' : 'user',
      content: msg.content,
      ...(msg.isCurrentUserInput ? { isCurrentUserInput: true } : {}),
    }));

  if (mode === 'semi') {
    for (const msg of converted) {
      out.push({ role: msg.role, content: msg.content });
    }
    if (out.length === 0) {
      out.push({ role: 'user', content: 'Continue.' });
    }
    return out;
  }

  // `strict` mode: enforce strict user/assistant alternation after leading system
  if (converted.length > 0 && converted[0].role === 'assistant') {
    converted.unshift({ role: 'user', content: '[Start Roleplay]' });
  }

  const wrapCurrentUser = (text: string): string =>
    /<current_user_input\b/i.test(text) ? text : `<current_user_input>\n${text}\n</current_user_input>`;

  // Group consecutive same-role entries so we know whether a `user` run is actually being merged
  const runs: Array<{
    role: 'user' | 'assistant';
    items: Array<{ content: string; isCurrentUserInput?: boolean }>;
  }> = [];
  for (const msg of converted) {
    const prevRun = runs[runs.length - 1];
    if (prevRun && prevRun.role === msg.role) {
      prevRun.items.push({ content: msg.content, isCurrentUserInput: msg.isCurrentUserInput });
    } else {
      runs.push({
        role: msg.role,
        items: [{ content: msg.content, isCurrentUserInput: msg.isCurrentUserInput }],
      });
    }
  }

  for (const run of runs) {
    if (run.items.length === 1) {
      out.push({ role: run.role, content: run.items[0].content });
    } else {
      const merged = run.items
        .map((it) => (run.role === 'user' && it.isCurrentUserInput ? wrapCurrentUser(it.content) : it.content))
        .join('\n\n');
      out.push({ role: run.role, content: merged });
    }
  }

  if (out.length === 0) {
    out.push({ role: 'user', content: 'Continue.' });
  }
  return out;
}

function resolveEffectiveGeminiServiceTier(
  profile: ConnectionProfile,
  normalizedExtra: Record<string, unknown>,
): GeminiServiceTier | string | undefined {
  const fromExtra = typeof normalizedExtra.serviceTier === 'string' ? normalizedExtra.serviceTier.trim().toLowerCase() : '';
  if (fromExtra) return fromExtra;
  if (profile.serviceTier && profile.serviceTier !== 'standard') return profile.serviceTier;
  return undefined;
}

function extractApiErrorMessage(status: number, rawBody: string): string {
  const trimmed = rawBody.trim();
  if (!trimmed) return `HTTP ${status} (empty error body)`;
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: string; status?: string; code?: number } | string;
      message?: string;
    };
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim();
    }
    if (parsed.error && typeof parsed.error === 'object') {
      const msg = parsed.error.message?.trim();
      const st = parsed.error.status?.trim();
      if (msg) return st ? `${st}: ${msg}` : msg;
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // Plain text error body
  }
  return trimmed.slice(0, 320);
}

function normalizeOpenAiBaseUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://localhost:1234/v1';
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed.replace(/\/chat\/completions$/i, '');
  if (/\/models$/i.test(trimmed)) return trimmed.replace(/\/models$/i, '');
  return trimmed;
}

export function buildGeminiThinkingConfig(
  modelId: string,
  level?: ThinkingLevel,
  includeThoughts = true,
): Record<string, unknown> | undefined {
  if (level === 'off') {
    if (/gemini-2\.5-flash/i.test(modelId)) {
      return { thinkingBudget: 0 };
    }
    return undefined;
  }
  if (!level) {
    if (includeThoughts && /gemini-(?:2\.5|[3-9]|\d{2,})/i.test(modelId)) {
      return { includeThoughts: true };
    }
    return undefined;
  }
  if (/gemini-(?:[3-9]|\d{2,})/i.test(modelId)) {
    const mapped = level === 'low' ? 'LOW' : level === 'medium' ? 'MEDIUM' : 'HIGH';
    return { thinkingLevel: mapped, includeThoughts };
  }
  const budget = level === 'low' ? 2048 : level === 'medium' ? 8192 : 24576;
  return { thinkingBudget: budget, includeThoughts };
}

function stripThoughtSignatures(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(stripThoughtSignatures);
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (k === 'thoughtSignature' || k === 'thought_signature') continue;
      out[k] = stripThoughtSignatures(v);
    }
    return out;
  }
  return obj;
}

function extractGeminiResponse(
  data: Record<string, unknown>,
  responseHeaders?: Headers,
  fallbackTier?: string,
): {
  text: string;
  thought?: string;
  serviceTier?: string;
  finishReason?: string;
  blockReason?: string;
  usage?: { promptTokens?: number; completionTokens?: number };
} {
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const first = candidates[0] as Record<string, unknown> | undefined;
  const finishReason =
    typeof first?.finishReason === 'string' && first.finishReason.trim()
      ? first.finishReason.trim()
      : undefined;
  const promptFeedback = data.promptFeedback as Record<string, unknown> | undefined;
  const blockReason =
    typeof promptFeedback?.blockReason === 'string' && promptFeedback.blockReason.trim()
      ? promptFeedback.blockReason.trim()
      : undefined;
  const content = first?.content as { parts?: Array<Record<string, unknown>> } | undefined;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const textParts: string[] = [];
  const thoughtParts: string[] = [];
  for (const part of parts) {
    if (typeof part.text !== 'string') continue;
    if (part.thought === true) thoughtParts.push(part.text);
    else textParts.push(part.text);
  }
  const usageMeta = data.usageMetadata as Record<string, unknown> | undefined;
  const usage = usageMeta
    ? {
        promptTokens: typeof usageMeta.promptTokenCount === 'number' ? usageMeta.promptTokenCount : undefined,
        completionTokens:
          typeof usageMeta.candidatesTokenCount === 'number' ? usageMeta.candidatesTokenCount : undefined,
      }
    : undefined;
  const returnedTier =
    (typeof data.serviceTier === 'string' && data.serviceTier.trim()) ||
    (typeof data.service_tier === 'string' && data.service_tier.trim()) ||
    (typeof usageMeta?.serviceTier === 'string' && usageMeta.serviceTier.trim()) ||
    responseHeaders?.get?.('x-gemini-service-tier')?.trim() ||
    fallbackTier ||
    'standard';
  const rawText = textParts.join('').trim();
  const inline = extractThinkingBlocks(rawText);
  const combinedThoughts = [...thoughtParts.map((t) => t.trim()).filter(Boolean)];
  if (inline.thought) combinedThoughts.push(inline.thought);
  return {
    text: inline.cleaned || rawText,
    thought: combinedThoughts.length > 0 ? combinedThoughts.join('\n\n') : undefined,
    serviceTier: returnedTier.toLowerCase(),
    finishReason,
    blockReason,
    usage,
  };
}

function formatGeminiEmptyError(
  providerLabel: string,
  extracted: { finishReason?: string; blockReason?: string },
): string {
  const details = [
    extracted.blockReason ? `blockReason: ${extracted.blockReason}` : '',
    extracted.finishReason ? `finishReason: ${extracted.finishReason}` : '',
  ].filter(Boolean);
  return details.length > 0
    ? `${providerLabel} returned an empty response (${details.join(', ')})`
    : `${providerLabel} returned an empty response (no text candidates returned)`;
}

function buildVertexGenerateUrl(profile: ConnectionProfile, model: string, stream = false): string {
  const action = stream ? 'streamGenerateContent' : 'generateContent';
  const custom = (profile.endpoint ?? '').trim().replace(/\/+$/, '');
  let base: string;
  if (custom) {
    if (/:(?:streamGenerateContent|generateContent)$/i.test(custom)) {
      base = custom.replace(/:(?:streamGenerateContent|generateContent)$/i, `:${action}`);
    } else if (/\/models\/[^/]+$/i.test(custom)) {
      base = `${custom}:${action}`;
    } else if (/\/models$/i.test(custom)) {
      base = `${custom}/${encodeURIComponent(model)}:${action}`;
    } else {
      base = `${custom}/publishers/google/models/${encodeURIComponent(model)}:${action}`;
    }
  } else {
    const project = (profile.projectId ?? '').trim();
    const location = (profile.location ?? 'us-central1').trim() || 'us-central1';
    if (!project) {
      throw new Error('Vertex AI profile requires either a custom Endpoint URL or a GCP Project ID.');
    }
    const host =
      location === 'global'
        ? 'https://aiplatform.googleapis.com'
        : `https://${location}-aiplatform.googleapis.com`;
    base = `${host}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/publishers/google/models/${encodeURIComponent(model)}:${action}`;
  }
  if (stream && !/[?&]alt=sse(?:&|$)/i.test(base)) {
    base += (base.includes('?') ? '&' : '?') + 'alt=sse';
  }
  return base;
}

export class ProfileHttpError extends Error {
  readonly httpStatus: number;
  readonly apiErrorMessage: string;

  constructor(providerLabel: string, httpStatus: number, apiErrorMessage: string) {
    super(`${providerLabel} HTTP ${httpStatus}: ${apiErrorMessage}`);
    this.name = 'ProfileHttpError';
    this.httpStatus = httpStatus;
    this.apiErrorMessage = apiErrorMessage;
  }
}

/**
 * Helper to create a combined AbortController that cancels on either timeout OR external `abortSignal`.
 */
function createTimedAbortController(timeoutMs: number, externalSignal?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/**
 * Streams SSE `data: ...` payloads from a Fetch Response body safely across arbitrary UTF-8 chunk boundaries.
 */
async function readSseDataFrames(
  res: Response,
  onData: (payload: string) => void,
): Promise<void> {
  const body = res.body;
  if (!body || typeof body.getReader !== 'function') {
    const full = await res.text();
    for (const line of full.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (payload && payload !== '[DONE]') onData(payload);
      }
    }
    return;
  }

  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        onData(payload);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        onData(payload);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

/**
 * Splits a live stream containing optional inline `<think>...</think>` tags cleanly into
 * live `thought` and `prose` views so local models streaming `<think>` update both panels live.
 */
function splitLiveInlineThink(rawProseStream: string, nativeThought: string): {
  liveProse: string;
  liveThought: string;
} {
  const openRe = /<(think|thinking|thought)\b[^>]*>/i;
  const openMatch = openRe.exec(rawProseStream);
  if (!openMatch) {
    return { liveProse: rawProseStream, liveThought: nativeThought };
  }
  const tagName = openMatch[1];
  const closeRe = new RegExp(`</${tagName}>`, 'i');
  const afterOpenIdx = openMatch.index + openMatch[0].length;
  const closeMatch = closeRe.exec(rawProseStream.slice(afterOpenIdx));
  if (!closeMatch) {
    // Still inside open <think> block
    const before = rawProseStream.slice(0, openMatch.index);
    const inThought = rawProseStream.slice(afterOpenIdx);
    const mergedThought = [nativeThought, inThought].filter(Boolean).join('\n\n');
    return { liveProse: before, liveThought: mergedThought };
  }
  // Closed <think>...</think> block(s) — use full extractor
  const extracted = extractThinkingBlocks(rawProseStream);
  const mergedThought = [nativeThought, extracted.thought ?? ''].filter(Boolean).join('\n\n');
  return { liveProse: extracted.cleaned, liveThought: mergedThought };
}

async function consumeGeminiSseStream(
  res: Response,
  fallbackTier: string | undefined,
  includeThoughts: boolean,
  onDelta?: (delta: ProfileStreamDelta) => void,
): Promise<{
  text: string;
  thought?: string;
  serviceTier?: string;
  finishReason?: string;
  blockReason?: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}> {
  let rawProse = '';
  let nativeThought = '';
  let finishReason: string | undefined;
  let blockReason: string | undefined;
  let serviceTier: string | undefined =
    res.headers?.get?.('x-gemini-service-tier')?.trim()?.toLowerCase() || fallbackTier;
  let usage: { promptTokens?: number; completionTokens?: number } | undefined;

  await readSseDataFrames(res, (payload) => {
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }
    const pf = chunk.promptFeedback as Record<string, unknown> | undefined;
    if (typeof pf?.blockReason === 'string' && pf.blockReason.trim()) {
      blockReason = pf.blockReason.trim();
    }
    const um = chunk.usageMetadata as Record<string, unknown> | undefined;
    if (um) {
      usage = {
        promptTokens: typeof um.promptTokenCount === 'number' ? um.promptTokenCount : usage?.promptTokens,
        completionTokens:
          typeof um.candidatesTokenCount === 'number' ? um.candidatesTokenCount : usage?.completionTokens,
      };
      if (typeof um.serviceTier === 'string' && um.serviceTier.trim()) {
        serviceTier = um.serviceTier.trim().toLowerCase();
      }
    }
    if (typeof chunk.serviceTier === 'string' && chunk.serviceTier.trim()) {
      serviceTier = chunk.serviceTier.trim().toLowerCase();
    } else if (typeof chunk.service_tier === 'string' && chunk.service_tier.trim()) {
      serviceTier = chunk.service_tier.trim().toLowerCase();
    }

    const candidates = Array.isArray(chunk.candidates) ? chunk.candidates : [];
    const first = candidates[0] as Record<string, unknown> | undefined;
    if (typeof first?.finishReason === 'string' && first.finishReason.trim()) {
      finishReason = first.finishReason.trim();
    }
    const content = first?.content as { parts?: Array<Record<string, unknown>> } | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    let proseDelta = '';
    let thoughtDelta = '';
    for (const part of parts) {
      if (typeof part.text !== 'string' || !part.text) continue;
      if (part.thought === true) {
        nativeThought += part.text;
        thoughtDelta += part.text;
      } else {
        rawProse += part.text;
        proseDelta += part.text;
      }
    }
    if (onDelta && (proseDelta || thoughtDelta)) {
      const split = splitLiveInlineThink(rawProse, nativeThought);
      onDelta({
        ...(proseDelta ? { proseDelta } : {}),
        ...(thoughtDelta && includeThoughts ? { thoughtDelta } : {}),
        fullProse: split.liveProse,
        fullThought: includeThoughts ? split.liveThought : '',
      });
    }
  });

  const inline = extractThinkingBlocks(rawProse.trim());
  const combinedThought =
    [nativeThought.trim(), inline.thought?.trim() ?? ''].filter(Boolean).join('\n\n') || undefined;
  return {
    text: (inline.cleaned || rawProse).trim(),
    thought: includeThoughts ? combinedThought : undefined,
    serviceTier: serviceTier || 'standard',
    finishReason,
    blockReason,
    usage,
  };
}

async function consumeOpenAiSseStream(
  res: Response,
  fallbackModel: string,
  isFlexOpenAi: boolean,
  includeThoughts: boolean,
  onDelta?: (delta: ProfileStreamDelta) => void,
): Promise<ProfileGenerationResult> {
  let rawProse = '';
  let nativeThought = '';
  let resolvedModel = fallbackModel;
  let serviceTier: string | undefined;
  let usage: { promptTokens?: number; completionTokens?: number } | undefined;

  await readSseDataFrames(res, (payload) => {
    let chunk: {
      model?: string;
      service_tier?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      choices?: Array<{
        delta?: {
          content?: string;
          reasoning_content?: string;
          reasoning?: string;
          thought?: string;
        };
        text?: string;
      }>;
    };
    try {
      chunk = JSON.parse(payload);
    } catch {
      return;
    }
    if (chunk.model) resolvedModel = chunk.model;
    if (chunk.service_tier) serviceTier = chunk.service_tier;
    if (chunk.usage) {
      usage = {
        promptTokens: chunk.usage.prompt_tokens,
        completionTokens: chunk.usage.completion_tokens,
      };
    }
    const delta = chunk.choices?.[0]?.delta;
    const thoughtPart = delta?.reasoning_content ?? delta?.reasoning ?? delta?.thought ?? '';
    const prosePart = delta?.content ?? chunk.choices?.[0]?.text ?? '';
    if (thoughtPart) nativeThought += thoughtPart;
    if (prosePart) rawProse += prosePart;
    if (onDelta && (prosePart || thoughtPart)) {
      const split = splitLiveInlineThink(rawProse, nativeThought);
      onDelta({
        ...(prosePart ? { proseDelta: prosePart } : {}),
        ...(thoughtPart && includeThoughts ? { thoughtDelta: thoughtPart } : {}),
        fullProse: split.liveProse,
        fullThought: includeThoughts ? split.liveThought : '',
      });
    }
  });

  const inline = extractThinkingBlocks(rawProse.trim());
  const combinedThought = includeThoughts
    ? [nativeThought.trim(), inline.thought?.trim() ?? ''].filter(Boolean).join('\n\n') || undefined
    : undefined;
  return {
    text: (inline.cleaned || rawProse).trim(),
    thought: combinedThought,
    model: resolvedModel,
    serviceTier: serviceTier || (isFlexOpenAi ? 'flex' : 'standard'),
    usage,
  };
}

export async function fetchProfileModels(profile: ConnectionProfile): Promise<string[]> {
  if (profile.type === 'antigravity_native') {
    return ['story-writer', 'story-writer-enhanced', 'self'];
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  try {
    if (profile.type === 'google_ai_studio') {
      const apiKey = (profile.apiKey ?? '').trim();
      if (!apiKey) throw new Error('Google AI Studio API key is required to fetch models.');
      const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, { method: 'GET', signal: controller.signal });
      if (!res.ok) {
        const errMsg = extractApiErrorMessage(res.status, await res.text().catch(() => ''));
        throw new ProfileHttpError('Google AI Studio', res.status, errMsg);
      }
      const json = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const models = (json.models ?? [])
        .filter((m) =>
          !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'),
        )
        .map((m) => String(m.name ?? '').replace(/^models\//, '').trim())
        .filter(Boolean);
      return [...new Set(models)].sort((a, b) => a.localeCompare(b));
    }

    if (profile.type === 'vertex_ai') {
      return [...CURATED_VERTEX_MODELS];
    }

    // OpenAI-Compatible / Local LM Studio
    const base = normalizeOpenAiBaseUrl(profile.baseUrl);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (profile.apiKey?.trim()) {
      headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
    }
    const candidates = [`${base}/models`];
    if (!/\/v1$/i.test(base)) candidates.push(`${base}/v1/models`);

    let lastStatus: number | undefined;
    let lastErr = '';
    for (const url of candidates) {
      try {
        const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
        if (!res.ok) {
          lastStatus = res.status;
          lastErr = extractApiErrorMessage(res.status, await res.text().catch(() => ''));
          continue;
        }
        const json = (await res.json()) as {
          data?: Array<{ id?: string }>;
          models?: Array<{ id?: string; name?: string }>;
        };
        const ids = Array.isArray(json.data)
          ? json.data.map((m) => String(m.id ?? '').trim()).filter(Boolean)
          : Array.isArray(json.models)
            ? json.models.map((m) => String(m.id ?? m.name ?? '').trim()).filter(Boolean)
            : [];
        return [...new Set(ids)];
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
    if (lastStatus !== undefined) {
      throw new ProfileHttpError('OpenAI-Compatible', lastStatus, lastErr || 'unreachable');
    }
    throw new Error(`Failed to fetch models from ${base}: ${lastErr || 'unreachable'}`);
  } finally {
    clearTimeout(timer);
  }
}

function buildFinalGeminiRequest(
  profile: ConnectionProfile,
  req: ProfileGenerationRequest,
  resolvedModel: string,
  includeSystemRole: boolean,
): {
  body: Record<string, unknown>;
  extraHeaders: Record<string, string>;
  effectiveTier?: string;
  isFlex: boolean;
} {
  const parsedExtra = normalizeExtraBodyForGemini(parseExtraBody(profile.extraBody));
  const effectiveTier = resolveEffectiveGeminiServiceTier(profile, parsedExtra);
  const isFlex = effectiveTier === 'flex';

  const generationConfig: Record<string, unknown> = {};
  if (req.maxTokens && req.maxTokens > 0) generationConfig.maxOutputTokens = req.maxTokens;
  if (typeof req.temperature === 'number') generationConfig.temperature = req.temperature;
  if (typeof req.topP === 'number') generationConfig.topP = req.topP;
  if (typeof req.topK === 'number' && req.topK > 0) generationConfig.topK = req.topK;
  const thinkingConfig = buildGeminiThinkingConfig(
    resolvedModel,
    profile.thinkingLevel,
    req.includeThoughts !== false,
  );
  if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

  let systemParts: Array<{ text: string }>;
  let contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  if (req.structuredPayload) {
    const builtStruct = buildGeminiStructuredContents(req.structuredPayload, req.appendUserPrompt);
    systemParts = builtStruct.systemInstructionParts;
    contents = builtStruct.contents;
  } else {
    const cleanSys = normalizePayloadText(req.systemPrompt).trim();
    systemParts = cleanSys ? [{ text: cleanSys }] : [];
    contents = [{ role: 'user', parts: [{ text: normalizePayloadText(req.userPrompt) }] }];
  }

  let body: Record<string, unknown> = {
    contents,
    ...(systemParts.length > 0
      ? {
          systemInstruction: includeSystemRole
            ? { role: 'system', parts: systemParts }
            : { parts: systemParts },
        }
      : {}),
    ...(req.enableWebSearch ? { tools: [{ googleSearch: {} }] } : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
  };

  if (effectiveTier && effectiveTier !== 'standard') {
    body.serviceTier = effectiveTier;
  }

  if (Object.keys(parsedExtra).length > 0) {
    body = deepMergeBody(body, parsedExtra);
  }

  // Always strip unsupported Google sampler/penalty keys AND user-configured Exclude Body keys
  body = sanitizeGeminiPayload(body);
  body = stripExcludedBodyKeys(body, profile.excludeBodyKeys);
  if (!profile.sendThoughtSignatures) {
    body = stripThoughtSignatures(body) as Record<string, unknown>;
  }

  // Drop empty generationConfig object if all keys were excluded
  if (isPlainObject(body.generationConfig) && Object.keys(body.generationConfig).length === 0) {
    delete body.generationConfig;
  }

  const extraHeaders: Record<string, string> = {};
  const finalTier = typeof body.serviceTier === 'string' ? body.serviceTier.trim().toLowerCase() : '';
  if (finalTier === 'flex' || finalTier === 'priority') {
    extraHeaders['x-gemini-service-tier'] = finalTier;
  }

  return {
    body,
    extraHeaders,
    effectiveTier: finalTier || undefined,
    isFlex: finalTier === 'flex' || isFlex,
  };
}

function isSseResponse(res: Response, requestedStream: boolean): boolean {
  if (!requestedStream) return false;
  const ct = res.headers?.get?.('content-type')?.toLowerCase() ?? '';
  if (ct.includes('text/event-stream')) return true;
  if (ct.includes('application/json')) return false;
  // If header omitted in mocks/proxies, check if a ReadableStream body exists
  return Boolean(res.body && typeof res.body.getReader === 'function');
}

export async function generateWithProfile(
  profile: ConnectionProfile,
  req: ProfileGenerationRequest,
): Promise<ProfileGenerationResult> {
  if (profile.type === 'antigravity_native') {
    throw new Error('Antigravity Native uses the host subagent pipeline rather than direct HTTP fetch.');
  }

  const model = (profile.modelId ?? '').trim();
  const wantStream = Boolean(req.stream);
  const includeThoughts = req.includeThoughts !== false;

  if (profile.type === 'google_ai_studio') {
    const apiKey = (profile.apiKey ?? '').trim();
    if (!apiKey) throw new Error(`Connection profile "${profile.name}" is missing a Google AI Studio API Key.`);
    const resolvedModel = model || 'gemini-2.5-flash';
    const action = wantStream ? 'streamGenerateContent' : 'generateContent';
    const sseQuery = wantStream ? 'alt=sse&' : '';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(resolvedModel)}:${action}?${sseQuery}key=${encodeURIComponent(apiKey)}`;

    const built = buildFinalGeminiRequest(profile, req, resolvedModel, false);
    const timeoutMs = req.timeoutMs ?? (built.isFlex ? FLEX_MODE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    const { controller, cleanup } = createTimedAbortController(timeoutMs, req.abortSignal);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(wantStream ? { Accept: 'text/event-stream' } : {}),
          ...built.extraHeaders,
        },
        body: JSON.stringify(built.body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errMsg = extractApiErrorMessage(res.status, await res.text().catch(() => ''));
        throw new ProfileHttpError('Google AI Studio', res.status, errMsg);
      }
      const extracted = isSseResponse(res, wantStream)
        ? await consumeGeminiSseStream(res, built.effectiveTier, includeThoughts, req.onDelta)
        : extractGeminiResponse((await res.json()) as Record<string, unknown>, res.headers, built.effectiveTier);
      if (!extracted.text) {
        throw new Error(formatGeminiEmptyError('Google AI Studio', extracted));
      }
      return { ...extracted, model: resolvedModel };
    } finally {
      cleanup();
    }
  }

  if (profile.type === 'vertex_ai') {
    const resolvedModel = model || 'gemini-2.5-flash';
    let url = buildVertexGenerateUrl(profile, resolvedModel, wantStream);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(wantStream ? { Accept: 'text/event-stream' } : {}),
    };
    const bearer = (profile.bearerToken ?? '').trim();
    const apiKey = (profile.apiKey ?? '').trim();
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    } else if (apiKey) {
      headers['x-goog-api-key'] = apiKey;
      if (!url.includes('key=')) {
        url += (url.includes('?') ? '&' : '?') + `key=${encodeURIComponent(apiKey)}`;
      }
    } else {
      throw new Error(`Vertex AI profile "${profile.name}" requires either an API Key or Bearer Token.`);
    }

    const built = buildFinalGeminiRequest(profile, req, resolvedModel, true);
    Object.assign(headers, built.extraHeaders);

    const timeoutMs = req.timeoutMs ?? (built.isFlex ? FLEX_MODE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    const { controller, cleanup } = createTimedAbortController(timeoutMs, req.abortSignal);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(built.body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errMsg = extractApiErrorMessage(res.status, await res.text().catch(() => ''));
        throw new ProfileHttpError('Vertex AI', res.status, errMsg);
      }
      const extracted = isSseResponse(res, wantStream)
        ? await consumeGeminiSseStream(res, built.effectiveTier, includeThoughts, req.onDelta)
        : extractGeminiResponse((await res.json()) as Record<string, unknown>, res.headers, built.effectiveTier);
      if (!extracted.text) {
        throw new Error(formatGeminiEmptyError('Vertex AI', extracted));
      }
      return { ...extracted, model: resolvedModel };
    } finally {
      cleanup();
    }
  }

  // OpenAI-Compatible / Local LM Studio / NanoGPT / OpenRouter
  const base = normalizeOpenAiBaseUrl(profile.baseUrl);
  const url = `${base}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(wantStream ? { Accept: 'text/event-stream' } : {}),
  };
  if (profile.apiKey?.trim()) {
    headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
  }

  const postProcessingMode: PromptPostProcessingMode =
    req.promptPostProcessing ?? profile.promptPostProcessing ?? 'semi';
  const messages: ChatCompletionMessage[] = req.structuredPayload
    ? buildOpenAiStructuredMessages(req.structuredPayload, req.appendUserPrompt, postProcessingMode)
    : [
        ...(req.systemPrompt.trim() ? [{ role: 'system' as const, content: req.systemPrompt }] : []),
        { role: 'user' as const, content: req.userPrompt },
      ];

  let body: Record<string, unknown> = {
    model: model || 'local-model',
    messages,
    stream: wantStream,
  };
  if (req.maxTokens && req.maxTokens > 0) body.max_tokens = req.maxTokens;
  if (typeof req.temperature === 'number') body.temperature = req.temperature;
  if (typeof req.topP === 'number') body.top_p = req.topP;
  if (typeof req.frequencyPenalty === 'number') body.frequency_penalty = req.frequencyPenalty;
  if (typeof req.presencePenalty === 'number') body.presence_penalty = req.presencePenalty;
  const effectiveReasoningEffort =
    profile.reasoningEffort ||
    (profile.thinkingLevel && profile.thinkingLevel !== 'off' ? profile.thinkingLevel : undefined);
  if (effectiveReasoningEffort) {
    body.reasoning_effort = effectiveReasoningEffort;
  }

  const parsedExtra = parseExtraBody(profile.extraBody);
  if (Object.keys(parsedExtra).length > 0) {
    body = deepMergeBody(body, parsedExtra);
  }
  body = stripExcludedBodyKeys(body, profile.excludeBodyKeys);

  const isFlexOpenAi =
    typeof body.service_tier === 'string' && body.service_tier.trim().toLowerCase() === 'flex';
  const timeoutMs = req.timeoutMs ?? (isFlexOpenAi ? FLEX_MODE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
  const { controller, cleanup } = createTimedAbortController(timeoutMs, req.abortSignal);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errMsg = extractApiErrorMessage(res.status, await res.text().catch(() => ''));
      throw new ProfileHttpError('OpenAI-Compatible', res.status, errMsg);
    }
    if (isSseResponse(res, Boolean(body.stream))) {
      const streamed = await consumeOpenAiSseStream(
        res,
        model || 'local-model',
        isFlexOpenAi,
        includeThoughts,
        req.onDelta,
      );
      if (!streamed.text) {
        throw new Error(`Endpoint ${base} returned an empty streamed completion.`);
      }
      return streamed;
    }

    const data = (await res.json()) as {
      model?: string;
      service_tier?: string;
      choices?: Array<{
        message?: {
          content?: string;
          reasoning_content?: string;
          reasoning?: string;
          thought?: string;
        };
        text?: string;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const msg = data.choices?.[0]?.message;
    const rawContent = (msg?.content ?? data.choices?.[0]?.text ?? '').trim();
    const inline = extractThinkingBlocks(rawContent);
    const nativeThought = (msg?.reasoning_content ?? msg?.reasoning ?? msg?.thought ?? '').trim();
    const combinedThought =
      !includeThoughts
        ? undefined
        : [nativeThought, inline.thought ?? ''].filter(Boolean).join('\n\n') || undefined;
    const text = inline.cleaned || rawContent;
    if (!text) {
      throw new Error(`Endpoint ${base} returned an empty completion.`);
    }
    return {
      text,
      thought: combinedThought,
      model: data.model || model || 'local-model',
      serviceTier: data.service_tier || (isFlexOpenAi ? 'flex' : 'standard'),
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
          }
        : undefined,
    };
  } finally {
    cleanup();
  }
}

export async function testConnectionProfile(profile: ConnectionProfile): Promise<ProfileTestResult> {
  const started = Date.now();
  if (profile.type === 'antigravity_native') {
    const latencyMs = Date.now() - started;
    return {
      ok: true,
      model: 'story-writer',
      serviceTier: 'native',
      httpStatus: 200,
      message: `Connected! (story-writer, ${latencyMs}ms, tier: native)`,
      latencyMs,
    };
  }
  try {
    if (profile.type === 'google_ai_studio' || profile.type === 'vertex_ai') {
      // Run a real minimal generateContent call to validate key/auth, model ID, Extra Body & Service Tier!
      const isFlexTest =
        profile.serviceTier === 'flex' ||
        /\bservice_?tier\b["']?\s*[:=]\s*["']?flex\b/i.test(profile.extraBody ?? '');
      const res = await generateWithProfile(profile, {
        systemPrompt: 'Reply with OK.',
        userPrompt: 'Ping',
        maxTokens: 1024,
        temperature: 0,
        includeThoughts: false,
        timeoutMs: isFlexTest ? 90_000 : 30_000,
      });
      const latencyMs = Date.now() - started;
      const tier = res.serviceTier || profile.serviceTier || 'standard';
      return {
        ok: true,
        model: res.model,
        serviceTier: tier,
        httpStatus: 200,
        message: `Connected! (${res.model}, ${latencyMs}ms, tier: ${tier})`,
        latencyMs,
      };
    }

    // OpenAI-Compatible / Local LM Studio: ping chat/completions if a modelId is set, else fetch /models
    if (profile.modelId?.trim()) {
      const res = await generateWithProfile(profile, {
        systemPrompt: 'Reply with OK.',
        userPrompt: 'Ping',
        maxTokens: 1024,
        temperature: 0,
        includeThoughts: false,
        timeoutMs: 25_000,
      });
      const latencyMs = Date.now() - started;
      const tier = res.serviceTier || 'standard';
      return {
        ok: true,
        model: res.model,
        serviceTier: tier,
        httpStatus: 200,
        message: `Connected! (${res.model}, ${latencyMs}ms, tier: ${tier})`,
        latencyMs,
      };
    }

    const models = await fetchProfileModels(profile);
    const latencyMs = Date.now() - started;
    const firstModel = models[0] || 'endpoint';
    return {
      ok: true,
      model: firstModel,
      serviceTier: 'standard',
      httpStatus: 200,
      modelsCount: models.length,
      message: `Connected! (${firstModel}, ${latencyMs}ms, tier: standard · ${models.length} model${models.length === 1 ? '' : 's'})`,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    if (err instanceof ProfileHttpError) {
      return {
        ok: false,
        httpStatus: err.httpStatus,
        message: `${err.httpStatus}: ${err.apiErrorMessage}`,
        latencyMs,
      };
    }
    const rawMsg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Request timed out'
        : err instanceof Error
          ? err.message
          : String(err);
    return {
      ok: false,
      message: rawMsg,
      latencyMs,
    };
  }
}
