/**
 * SillyTavern Chat Completion generation settings (Context Size, Max Response Length,
 * Streaming, Squash System Messages, Character Names Behavior and preset-stored samplers).
 *
 * Values live on the active preset's `samplingMeta` using SillyTavern's native JSON keys
 * (`openai_max_context`, `openai_max_tokens`, `stream_openai`, ...) so they round-trip through
 * preset JSON import/export. When no preset is active, `config.chatCompletion` is used.
 * Dependency-free so the UI can import it.
 */

/** SillyTavern `names_behavior` values. */
export const NAMES_BEHAVIOR = {
  NONE: -1,
  DEFAULT: 0,
  COMPLETION: 1,
  CONTENT: 2,
} as const;

export type NamesBehavior = (typeof NAMES_BEHAVIOR)[keyof typeof NAMES_BEHAVIOR];

/** SillyTavern-style Prompt Post-Processing for OpenAI-compatible / open-source Jinja chat templates. */
export type PromptPostProcessingMode = 'semi' | 'strict' | 'none';

export interface ChatCompletionSettings {
  /** Total prompt budget in tokens (SillyTavern "Context Size (tokens)") */
  contextSize: number;
  /** Tokens reserved for the reply (SillyTavern "Max Response Length (tokens)") */
  maxResponseTokens: number;
  /** Streaming delivery (plain-text stream + Stop hook commit) vs. single atomic tool commit */
  streaming: boolean;
  /** Merge consecutive system-role prompt blocks into one message */
  squashSystemMessages: boolean;
  /** How speaker names are attached to chat history messages */
  namesBehavior: NamesBehavior;
  /** Per-preset Web Search grounding toggle (default false) */
  enableWebSearch: boolean;
  /** Prompt post-processing mode for OpenAI-compatible endpoints ('semi' | 'strict' | 'none') */
  promptPostProcessing?: PromptPostProcessingMode;
  temperature?: number;
  topK?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  repetitionPenalty?: number;
  minP?: number;
  reasoningEffort?: string;
}

export const DEFAULT_CONTEXT_SIZE = 145_000;
export const MAX_CONTEXT_SIZE = 2_000_000;
export const DEFAULT_MAX_RESPONSE_TOKENS = 5_000;

export const DEFAULT_CHAT_COMPLETION_SETTINGS: ChatCompletionSettings = {
  contextSize: DEFAULT_CONTEXT_SIZE,
  maxResponseTokens: DEFAULT_MAX_RESPONSE_TOKENS,
  streaming: true,
  squashSystemMessages: true,
  namesBehavior: NAMES_BEHAVIOR.DEFAULT,
  enableWebSearch: false,
};

/** Mapping from settings fields to SillyTavern preset JSON keys (primary key first). */
export const ST_SETTING_KEYS: Record<keyof ChatCompletionSettings, string[]> = {
  contextSize: ['openai_max_context'],
  maxResponseTokens: ['openai_max_tokens'],
  streaming: ['stream_openai'],
  squashSystemMessages: ['squash_system_messages'],
  namesBehavior: ['names_behavior'],
  enableWebSearch: ['enable_web_search'],
  promptPostProcessing: ['prompt_post_processing'],
  temperature: ['temperature', 'temp_openai'],
  topK: ['top_k', 'top_k_openai'],
  topP: ['top_p', 'top_p_openai'],
  frequencyPenalty: ['frequency_penalty', 'freq_pen_openai'],
  presencePenalty: ['presence_penalty', 'pres_pen_openai'],
  repetitionPenalty: ['repetition_penalty', 'repetition_penalty_openai'],
  minP: ['min_p', 'min_p_openai'],
  reasoningEffort: ['reasoning_effort'],
};

/** Samplers stored in the preset for JSON round-trips; the AGY host model controls them at runtime. */
export const HOST_CONTROLLED_SAMPLERS: Array<keyof ChatCompletionSettings> = [
  'temperature',
  'topK',
  'topP',
  'frequencyPenalty',
  'presencePenalty',
  'repetitionPenalty',
  'minP',
  'reasoningEffort',
];

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

function pick(meta: Record<string, unknown> | undefined, keys: string[]): unknown {
  if (!meta) return undefined;
  for (const k of keys) {
    if (k in meta && meta[k] !== undefined && meta[k] !== null && meta[k] !== '') return meta[k];
  }
  return undefined;
}

function normalizeNamesBehavior(v: unknown): NamesBehavior | undefined {
  const n = num(v);
  if (n === -1 || n === 0 || n === 1 || n === 2) return n as NamesBehavior;
  return undefined;
}

/**
 * Reads ST-native keys from a preset `samplingMeta` (or config fallback object) into typed settings.
 */
export function readChatCompletionMeta(meta: Record<string, unknown> | undefined): Partial<ChatCompletionSettings> {
  const out: Partial<ChatCompletionSettings> = {};
  const ctx = num(pick(meta, ST_SETTING_KEYS.contextSize));
  if (ctx !== undefined && ctx > 0) out.contextSize = Math.min(MAX_CONTEXT_SIZE, Math.floor(ctx));
  const maxTok = num(pick(meta, ST_SETTING_KEYS.maxResponseTokens));
  if (maxTok !== undefined && maxTok > 0) out.maxResponseTokens = Math.floor(maxTok);
  const stream = pick(meta, ST_SETTING_KEYS.streaming);
  if (typeof stream === 'boolean') out.streaming = stream;
  const squash = pick(meta, ST_SETTING_KEYS.squashSystemMessages);
  if (typeof squash === 'boolean') out.squashSystemMessages = squash;
  const names = normalizeNamesBehavior(pick(meta, ST_SETTING_KEYS.namesBehavior));
  if (names !== undefined) out.namesBehavior = names;
  const webSearch = pick(meta, ST_SETTING_KEYS.enableWebSearch);
  if (typeof webSearch === 'boolean') out.enableWebSearch = webSearch;
  const postProc = pick(meta, ST_SETTING_KEYS.promptPostProcessing);
  if (postProc === 'semi' || postProc === 'strict' || postProc === 'none') {
    out.promptPostProcessing = postProc;
  }
  for (const key of ['temperature', 'topK', 'topP', 'frequencyPenalty', 'presencePenalty', 'repetitionPenalty', 'minP'] as const) {
    const v = num(pick(meta, ST_SETTING_KEYS[key]));
    if (v !== undefined) out[key] = v;
  }
  const effort = pick(meta, ST_SETTING_KEYS.reasoningEffort);
  if (typeof effort === 'string') out.reasoningEffort = effort;
  return out;
}

/** Converts typed settings back into SillyTavern preset keys (only for fields present in `patch`). */
export function toChatCompletionMeta(patch: Partial<ChatCompletionSettings>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, keys] of Object.entries(ST_SETTING_KEYS) as Array<[keyof ChatCompletionSettings, string[]]>) {
    if (!(field in patch)) continue;
    const value = patch[field];
    out[keys[0]] = value === undefined ? null : value;
  }
  return out;
}

/**
 * Effective settings = defaults <- config.chatCompletion (ST keys) <- preset.samplingMeta (ST keys).
 */
export function resolveChatCompletionSettings(
  configMeta?: Record<string, unknown> | null,
  presetMeta?: Record<string, unknown> | null,
): ChatCompletionSettings {
  const merged: ChatCompletionSettings = {
    ...DEFAULT_CHAT_COMPLETION_SETTINGS,
    ...readChatCompletionMeta(configMeta ?? undefined),
    ...readChatCompletionMeta(presetMeta ?? undefined),
  };
  merged.contextSize = Math.max(1024, Math.min(MAX_CONTEXT_SIZE, merged.contextSize));
  merged.maxResponseTokens = Math.max(1, Math.min(merged.contextSize - 512, merged.maxResponseTokens));
  return merged;
}
