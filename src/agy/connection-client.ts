import type { ConnectionProfile, ThinkingLevel } from '../core/types.js';
import { extractThinkingBlocks } from '../core/thinking-utils.js';

export interface ProfileGenerationRequest {
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  /** Enable Google Search grounding (`tools: [{ googleSearch: {} }]`) on AI Studio & Vertex AI */
  enableWebSearch?: boolean;
  /** Request native model thought summaries (`thinkingConfig.includeThoughts` / `reasoning_content`) */
  includeThoughts?: boolean;
  timeoutMs?: number;
}

export interface ProfileGenerationResult {
  text: string;
  thought?: string;
  model: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
  };
}

export interface ProfileTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
  modelsCount?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;

const CURATED_VERTEX_MODELS = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-3-pro-preview',
  'gemini-3-flash-preview',
];

function normalizeOpenAiBaseUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://localhost:1234/v1';
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed.replace(/\/chat\/completions$/i, '');
  if (/\/models$/i.test(trimmed)) return trimmed.replace(/\/models$/i, '');
  return trimmed;
}

function buildGeminiThinkingConfig(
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
    if (includeThoughts && /gemini-(?:2\.5|3)/i.test(modelId)) {
      return { includeThoughts: true };
    }
    return undefined;
  }
  if (/gemini-3/i.test(modelId)) {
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

function extractGeminiResponse(data: Record<string, unknown>): {
  text: string;
  thought?: string;
  usage?: { promptTokens?: number; completionTokens?: number };
} {
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const first = candidates[0] as Record<string, unknown> | undefined;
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
  const rawText = textParts.join('').trim();
  const inline = extractThinkingBlocks(rawText);
  const combinedThoughts = [...thoughtParts.map((t) => t.trim()).filter(Boolean)];
  if (inline.thought) combinedThoughts.push(inline.thought);
  return {
    text: inline.cleaned || rawText,
    thought: combinedThoughts.length > 0 ? combinedThoughts.join('\n\n') : undefined,
    usage,
  };
}

function buildVertexGenerateUrl(profile: ConnectionProfile, model: string): string {
  const custom = (profile.endpoint ?? '').trim().replace(/\/+$/, '');
  if (custom) {
    if (/:generateContent$/i.test(custom)) return custom;
    if (/\/models\/[^/]+$/i.test(custom)) return `${custom}:generateContent`;
    if (/\/models$/i.test(custom)) return `${custom}/${encodeURIComponent(model)}:generateContent`;
    return `${custom}/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
  }
  const project = (profile.projectId ?? '').trim();
  const location = (profile.location ?? 'us-central1').trim() || 'us-central1';
  if (!project) {
    throw new Error('Vertex AI profile requires either a custom Endpoint URL or a GCP Project ID.');
  }
  const host =
    location === 'global'
      ? 'https://aiplatform.googleapis.com'
      : `https://${location}-aiplatform.googleapis.com`;
  return `${host}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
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
        const body = await res.text().catch(() => '');
        throw new Error(`Google AI Studio HTTP ${res.status}: ${body.slice(0, 240)}`);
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

    let lastErr = '';
    for (const url of candidates) {
      try {
        const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
        if (!res.ok) {
          lastErr = `HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`;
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
    throw new Error(`Failed to fetch models from ${base}: ${lastErr || 'unreachable'}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function generateWithProfile(
  profile: ConnectionProfile,
  req: ProfileGenerationRequest,
): Promise<ProfileGenerationResult> {
  if (profile.type === 'antigravity_native') {
    throw new Error('Antigravity Native uses the host subagent pipeline rather than direct HTTP fetch.');
  }

  const model = (profile.modelId ?? '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    if (profile.type === 'google_ai_studio') {
      const apiKey = (profile.apiKey ?? '').trim();
      if (!apiKey) throw new Error(`Connection profile "${profile.name}" is missing a Google AI Studio API Key.`);
      const resolvedModel = model || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(resolvedModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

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

      const rawBody: Record<string, unknown> = {
        contents: [{ role: 'user', parts: [{ text: req.userPrompt }] }],
        ...(req.systemPrompt.trim()
          ? { systemInstruction: { parts: [{ text: req.systemPrompt }] } }
          : {}),
        ...(req.enableWebSearch ? { tools: [{ googleSearch: {} }] } : {}),
        ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
      };
      const payload = profile.sendThoughtSignatures ? rawBody : stripThoughtSignatures(rawBody);

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Google AI Studio HTTP ${res.status}: ${errText.slice(0, 320)}`);
      }
      const data = (await res.json()) as Record<string, unknown>;
      const extracted = extractGeminiResponse(data);
      if (!extracted.text) {
        throw new Error('Google AI Studio returned an empty response (check safety filters or model ID).');
      }
      return { ...extracted, model: resolvedModel };
    }

    if (profile.type === 'vertex_ai') {
      const resolvedModel = model || 'gemini-2.5-flash';
      let url = buildVertexGenerateUrl(profile, resolvedModel);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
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

      const rawBody: Record<string, unknown> = {
        contents: [{ role: 'user', parts: [{ text: req.userPrompt }] }],
        ...(req.systemPrompt.trim()
          ? { systemInstruction: { role: 'system', parts: [{ text: req.systemPrompt }] } }
          : {}),
        ...(req.enableWebSearch ? { tools: [{ googleSearch: {} }] } : {}),
        ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
      };
      const payload = profile.sendThoughtSignatures ? rawBody : stripThoughtSignatures(rawBody);

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Vertex AI HTTP ${res.status}: ${errText.slice(0, 320)}`);
      }
      const data = (await res.json()) as Record<string, unknown>;
      const extracted = extractGeminiResponse(data);
      if (!extracted.text) {
        throw new Error('Vertex AI returned an empty response.');
      }
      return { ...extracted, model: resolvedModel };
    }

    // OpenAI-Compatible / Local LM Studio
    const base = normalizeOpenAiBaseUrl(profile.baseUrl);
    const url = `${base}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (profile.apiKey?.trim()) {
      headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
    }

    const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
    if (req.systemPrompt.trim()) {
      messages.push({ role: 'system', content: req.systemPrompt });
    }
    messages.push({ role: 'user', content: req.userPrompt });

    const body: Record<string, unknown> = {
      model: model || 'local-model',
      messages,
      stream: false,
    };
    if (req.maxTokens && req.maxTokens > 0) body.max_tokens = req.maxTokens;
    if (typeof req.temperature === 'number') body.temperature = req.temperature;
    if (typeof req.topP === 'number') body.top_p = req.topP;
    if (typeof req.frequencyPenalty === 'number') body.frequency_penalty = req.frequencyPenalty;
    if (typeof req.presencePenalty === 'number') body.presence_penalty = req.presencePenalty;

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenAI-Compatible HTTP ${res.status}: ${errText.slice(0, 320)}`);
    }
    const data = (await res.json()) as {
      model?: string;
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
      req.includeThoughts === false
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
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
          }
        : undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testConnectionProfile(profile: ConnectionProfile): Promise<ProfileTestResult> {
  const started = Date.now();
  if (profile.type === 'antigravity_native') {
    return {
      ok: true,
      message: 'Antigravity Native uses your active Antigravity chat & story-writer subagent.',
      latencyMs: Date.now() - started,
    };
  }
  try {
    if (profile.type === 'openai_compatible' || profile.type === 'google_ai_studio') {
      const models = await fetchProfileModels(profile);
      return {
        ok: true,
        message: `Connected (${models.length} model${models.length === 1 ? '' : 's'} available)`,
        latencyMs: Date.now() - started,
        modelsCount: models.length,
      };
    }
    // Vertex AI: run a tiny ping generation
    const res = await generateWithProfile(profile, {
      systemPrompt: 'Reply with OK.',
      userPrompt: 'Ping',
      maxTokens: 16,
      temperature: 0,
      timeoutMs: 25_000,
    });
    return {
      ok: true,
      message: `Connected (${res.model})`,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      latencyMs: Date.now() - started,
    };
  }
}
