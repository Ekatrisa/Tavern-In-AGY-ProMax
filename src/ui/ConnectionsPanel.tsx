import React, { useEffect, useRef, useState } from 'react';
import {
  ANTIGRAVITY_NATIVE_PROFILE_ID,
  type ConnectionBackendType,
  type ConnectionProfile,
  type GeminiServiceTier,
  type OpenAiReasoningEffort,
  type ThinkingLevel,
} from '../core/types';
import type { PromptPostProcessingMode } from '../core/chat-completion';

export interface ConnectionTestResponse {
  ok: boolean;
  message: string;
  latencyMs?: number;
  model?: string;
  serviceTier?: string;
  httpStatus?: number;
}

interface Props {
  profiles: ConnectionProfile[];
  activeProfileId: string;
  busy?: boolean;
  onSaveProfiles: (profiles: ConnectionProfile[], activeProfileId?: string) => Promise<void>;
  onSelectActive: (profileId: string) => Promise<void>;
  onFetchModels: (profile: ConnectionProfile) => Promise<string[]>;
  onTestConnection: (profile: ConnectionProfile) => Promise<ConnectionTestResponse>;
}

const BACKEND_LABELS: Record<ConnectionBackendType, string> = {
  antigravity_native: 'AGY Native',
  google_ai_studio: 'Google AI Studio',
  vertex_ai: 'Vertex AI',
  openai_compatible: 'OpenAI / LM Studio',
};

const TIER_LABELS: Record<GeminiServiceTier, string> = {
  standard: 'Standard',
  flex: 'Flex (50% Off)',
  priority: 'Priority',
};

const DEFAULT_GEMINI_MODELS = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-3-pro-preview',
  'gemini-3-flash-preview',
];

function makeEmptyProfile(type: ConnectionBackendType): ConnectionProfile {
  const id = `conn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  if (type === 'google_ai_studio') {
    return {
      id,
      name: 'Google AI Studio (Gemini)',
      type,
      apiKey: '',
      modelId: 'gemini-2.5-flash',
      thinkingLevel: 'off',
      sendThoughtSignatures: false,
      serviceTier: 'standard',
      extraBody: '',
      excludeBodyKeys: '',
    };
  }
  if (type === 'vertex_ai') {
    return {
      id,
      name: 'Vertex AI (Gemini)',
      type,
      projectId: '',
      location: 'us-central1',
      endpoint: '',
      apiKey: '',
      bearerToken: '',
      modelId: 'gemini-2.5-flash',
      thinkingLevel: 'off',
      sendThoughtSignatures: false,
      serviceTier: 'standard',
      extraBody: '',
      excludeBodyKeys: '',
    };
  }
  return {
    id,
    name: 'Local LM Studio',
    type: 'openai_compatible',
    baseUrl: 'http://localhost:1234/v1',
    apiKey: '',
    modelId: '',
    extraBody: '',
    excludeBodyKeys: '',
  };
}

function formatTestBannerText(res: ConnectionTestResponse, fallbackModel?: string): string {
  if (res.ok) {
    const model = res.model || fallbackModel || 'model';
    const ms = res.latencyMs !== undefined ? `${res.latencyMs}ms` : 'ok';
    const tier = res.serviceTier || 'standard';
    return `✅ Connected! (${model}, ${ms}, tier: ${tier})`;
  }
  const detail = res.httpStatus && !res.message.startsWith(`${res.httpStatus}:`)
    ? `${res.httpStatus}: ${res.message}`
    : res.message;
  return `❌ Connection failed (${detail})`;
}

export function ConnectionsPanel({
  profiles,
  activeProfileId,
  busy,
  onSaveProfiles,
  onSelectActive,
  onFetchModels,
  onTestConnection,
}: Props) {
  const [editing, setEditing] = useState<ConnectionProfile | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ status: 'testing' | 'ok' | 'error'; text: string } | null>(null);
  const [editorTestStatus, setEditorTestStatus] = useState<{
    status: 'testing' | 'ok' | 'error';
    text: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const comboRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (comboRef.current && !comboRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [modelMenuOpen]);

  function startNew(type: ConnectionBackendType) {
    setEditing(makeEmptyProfile(type));
    setIsNew(true);
    setFetchedModels([]);
    setModelMenuOpen(false);
    setFeedback(null);
    setEditorTestStatus(null);
    setShowSecret(false);
  }

  function startEdit(p: ConnectionProfile) {
    setEditing({
      ...p,
      sendThoughtSignatures: p.sendThoughtSignatures === true,
      serviceTier: p.serviceTier ?? 'standard',
      reasoningEffort: p.reasoningEffort,
      promptPostProcessing: p.promptPostProcessing,
      extraBody: p.extraBody ?? '',
      excludeBodyKeys: p.excludeBodyKeys ?? '',
    });
    setIsNew(false);
    setFetchedModels([]);
    setModelMenuOpen(false);
    setFeedback(null);
    setEditorTestStatus(null);
    setShowSecret(false);
  }

  async function handleFetchModels(target: ConnectionProfile) {
    setFetchingModels(true);
    setEditorTestStatus({ status: 'testing', text: '⏳ Fetching models...' });
    try {
      const models = await onFetchModels(target);
      setFetchedModels(models);
      if (models.length > 0) {
        setEditorTestStatus({
          status: 'ok',
          text: `✅ Loaded ${models.length} model${models.length === 1 ? '' : 's'}. Pick one from the Model ID dropdown or type a custom ID.`,
        });
        setModelMenuOpen(true);
        if (!target.modelId?.trim()) {
          setEditing((cur) => (cur ? { ...cur, modelId: models[0] } : cur));
        }
      } else {
        setEditorTestStatus({
          status: 'ok',
          text: 'Connected, but no models were returned — type a Model ID manually.',
        });
      }
    } catch (err) {
      setEditorTestStatus({
        status: 'error',
        text: `❌ Failed to fetch models (${err instanceof Error ? err.message : String(err)})`,
      });
    } finally {
      setFetchingModels(false);
    }
  }

  async function handleTest(target: ConnectionProfile, fromEditor = false) {
    setTestingId(target.id);
    const pendingBanner = { status: 'testing' as const, text: '⏳ Testing connection...' };
    if (fromEditor) {
      setEditorTestStatus(pendingBanner);
    } else {
      setFeedback(pendingBanner);
    }
    try {
      const res = await onTestConnection(target);
      const resultBanner = {
        status: res.ok ? ('ok' as const) : ('error' as const),
        text: formatTestBannerText(res, target.modelId),
      };
      if (fromEditor) {
        setEditorTestStatus(resultBanner);
      } else {
        setFeedback(resultBanner);
      }
    } catch (err) {
      const errBanner = {
        status: 'error' as const,
        text: `❌ Connection failed (${err instanceof Error ? err.message : String(err)})`,
      };
      if (fromEditor) {
        setEditorTestStatus(errBanner);
      } else {
        setFeedback(errBanner);
      }
    } finally {
      setTestingId(null);
    }
  }

  async function handleSaveDraft() {
    if (!editing || !editing.name.trim()) return;
    setSaving(true);
    setFeedback(null);
    try {
      const cleaned: ConnectionProfile = {
        ...editing,
        name: editing.name.trim(),
        sendThoughtSignatures: editing.sendThoughtSignatures === true,
        ...(editing.type === 'google_ai_studio' || editing.type === 'vertex_ai'
          ? { serviceTier: editing.serviceTier ?? 'standard', reasoningEffort: undefined, promptPostProcessing: undefined }
          : {
              serviceTier: undefined,
              reasoningEffort: editing.reasoningEffort || undefined,
              promptPostProcessing: editing.promptPostProcessing || undefined,
            }),
        extraBody: editing.extraBody?.trim() ? editing.extraBody : undefined,
        excludeBodyKeys: editing.excludeBodyKeys?.trim() ? editing.excludeBodyKeys.trim() : undefined,
      };
      const next = isNew
        ? [...profiles, cleaned]
        : profiles.map((p) => (p.id === cleaned.id ? cleaned : p));
      await onSaveProfiles(next);
      setEditing(null);
      setIsNew(false);
      setEditorTestStatus(null);
      setModelMenuOpen(false);
      setFeedback({ status: 'ok', text: `Saved profile "${cleaned.name}".` });
    } catch (err) {
      setEditorTestStatus({
        status: 'error',
        text: `❌ Save failed (${err instanceof Error ? err.message : String(err)})`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(profile: ConnectionProfile) {
    if (profile.id === ANTIGRAVITY_NATIVE_PROFILE_ID) return;
    const next = profiles.filter((p) => p.id !== profile.id);
    const nextActive =
      activeProfileId === profile.id ? ANTIGRAVITY_NATIVE_PROFILE_ID : activeProfileId;
    await onSaveProfiles(next, nextActive);
    if (editing?.id === profile.id) {
      setEditing(null);
      setEditorTestStatus(null);
    }
  }

  // Unified candidate list for the searchable Model ID combobox
  const allModelCandidates = editing
    ? fetchedModels.length > 0
      ? fetchedModels
      : editing.type === 'google_ai_studio' || editing.type === 'vertex_ai'
        ? DEFAULT_GEMINI_MODELS
        : []
    : [];
  const modelQuery = (editing?.modelId ?? '').trim().toLowerCase();
  const filteredModels =
    !modelQuery || allModelCandidates.some((m) => m.toLowerCase() === modelQuery)
      ? allModelCandidates
      : allModelCandidates.filter((m) => m.toLowerCase().includes(modelQuery));

  return (
    <div className="card-box">
      <div className="row">
        <strong>Connections &amp; API Profiles</strong>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-xs" disabled={busy} onClick={() => startNew('google_ai_studio')}>
            + Gemini Studio
          </button>
          <button type="button" className="btn btn-xs" disabled={busy} onClick={() => startNew('vertex_ai')}>
            + Vertex AI
          </button>
          <button type="button" className="btn btn-xs btn-primary" disabled={busy} onClick={() => startNew('openai_compatible')}>
            + OpenAI / LM Studio
          </button>
        </div>
      </div>

      <div className="muted" style={{ fontSize: 11.5 }}>
        Select which Connection Profile drives the <strong>Main RP Generator</strong>. External &amp; Local profiles call your endpoint directly from the Node backend without consuming Antigravity quota. Profiles can also be assigned to Quick Reply buttons.
      </div>

      {feedback && (
        <div className={`conn-test-banner ${feedback.status}`} role="status">
          {feedback.text}
        </div>
      )}

      <div className="st-prompt-list">
        {profiles.map((p) => {
          const isActive = p.id === activeProfileId;
          const isNative = p.id === ANTIGRAVITY_NATIVE_PROFILE_ID;
          const isEditingThis = editing?.id === p.id && !isNew;
          return (
            <div key={p.id}>
              <div className={`st-prompt-row${isActive ? ' st-conn-active' : ''}`}>
                <div className="st-prompt-left" style={{ minWidth: 0 }}>
                  <span
                    className={`wi-dot ${isActive ? 'green' : 'off'}`}
                    title={isActive ? 'Active Main RP Generator' : 'Inactive'}
                  />
                  <div className="worldbook-disclosure-text">
                    <span className="st-prompt-name" title={p.name}>
                      {p.name}
                    </span>
                    <span className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {BACKEND_LABELS[p.type]}
                      {p.modelId ? ` · ${p.modelId}` : ''}
                      {p.type === 'openai_compatible' && p.baseUrl ? ` · ${p.baseUrl}` : ''}
                      {(p.type === 'google_ai_studio' || p.type === 'vertex_ai') && p.serviceTier && p.serviceTier !== 'standard'
                        ? ` · ${TIER_LABELS[p.serviceTier]}`
                        : ''}
                      {(p.type === 'google_ai_studio' || p.type === 'vertex_ai') && p.thinkingLevel && p.thinkingLevel !== 'off'
                        ? ` · Think: ${p.thinkingLevel}`
                        : ''}
                      {p.type === 'openai_compatible' && p.reasoningEffort
                        ? ` · Effort: ${p.reasoningEffort}`
                        : ''}
                      {p.type === 'openai_compatible' && p.promptPostProcessing
                        ? ` · Post: ${p.promptPostProcessing}`
                        : ''}
                    </span>
                  </div>
                </div>
                <div className="st-prompt-right" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className={`btn btn-xs ${isActive ? 'btn-primary' : ''}`}
                    disabled={busy || isActive}
                    onClick={() => void onSelectActive(p.id)}
                    title="Use this profile as the Main RP Generator"
                  >
                    {isActive ? 'Active RP' : 'Use for RP'}
                  </button>
                  {!isNative && (
                    <>
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={testingId === p.id}
                        onClick={() => void handleTest(p, false)}
                      >
                        {testingId === p.id ? '…' : 'Test'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => (isEditingThis ? setEditing(null) : startEdit(p))}
                      >
                        {isEditingThis ? 'Close' : 'Edit'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        disabled={busy}
                        onClick={() => void handleDelete(p)}
                      >
                        Del
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {editing && (
        <div className="st-settings-panel" style={{ marginTop: 4 }}>
          <div className="row">
            <strong style={{ fontSize: 12.5 }}>
              {isNew ? `New ${BACKEND_LABELS[editing.type]} Profile` : `Edit Profile: ${editing.name}`}
            </strong>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setEditing(null);
                setEditorTestStatus(null);
                setModelMenuOpen(false);
              }}
            >
              Cancel
            </button>
          </div>

          <div className="st-settings-grid">
            <label className="st-setting-field">
              <span>Profile Name</span>
              <input
                className="input"
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </label>
            <label className="st-setting-field">
              <span>Backend Type</span>
              <select
                className="input"
                value={editing.type}
                onChange={(e) => {
                  const nextType = e.target.value as ConnectionBackendType;
                  setEditing({
                    ...makeEmptyProfile(nextType),
                    id: editing.id,
                    name: editing.name,
                  });
                  setFetchedModels([]);
                  setEditorTestStatus(null);
                  setModelMenuOpen(false);
                }}
              >
                <option value="google_ai_studio">Google AI Studio (Gemini)</option>
                <option value="vertex_ai">Vertex AI (Google Cloud)</option>
                <option value="openai_compatible">OpenAI-Compatible / Local LM Studio</option>
              </select>
            </label>

            {editing.type === 'openai_compatible' && (
              <>
                <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
                  <span>Base URL (e.g. http://localhost:1234/v1)</span>
                  <input
                    className="input"
                    placeholder="http://localhost:1234/v1"
                    value={editing.baseUrl ?? ''}
                    onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })}
                  />
                </label>
                <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
                  <span className="row">
                    <span>API Key (optional for local LM Studio / Ollama)</span>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setShowSecret((s) => !s)}
                    >
                      {showSecret ? 'Hide' : 'Show'}
                    </button>
                  </span>
                  <input
                    type={showSecret ? 'text' : 'password'}
                    className="input"
                    placeholder="Optional Bearer token"
                    value={editing.apiKey ?? ''}
                    onChange={(e) => setEditing({ ...editing, apiKey: e.target.value })}
                  />
                </label>
                <label
                  className="st-setting-field"
                  title="Sends reasoning_effort only when explicitly set; Default/Auto omits the field so non-reasoning servers never reject unknown parameters."
                >
                  <span>Reasoning / Thinking Effort</span>
                  <select
                    className="input"
                    value={editing.reasoningEffort ?? ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        reasoningEffort: (e.target.value || undefined) as OpenAiReasoningEffort | undefined,
                      })
                    }
                  >
                    <option value="">Default / Auto (Omit)</option>
                    <option value="minimal">Minimal</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="xhigh">XHigh</option>
                  </select>
                </label>
                <label
                  className="st-setting-field"
                  title="Override Preset Prompt Post-Processing for this OpenAI-compatible connection (semi avoids mid-chat/trailing system; strict enforces alternating user/assistant)."
                >
                  <span>Prompt Post-Processing</span>
                  <select
                    className="input"
                    value={editing.promptPostProcessing ?? ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        promptPostProcessing: (e.target.value || undefined) as PromptPostProcessingMode | undefined,
                      })
                    }
                  >
                    <option value="">Inherit Preset</option>
                    <option value="semi">Semi-strict (no mid-chat/trailing system)</option>
                    <option value="strict">Strict (alternating roles + fenced user input)</option>
                    <option value="none">None (raw roles)</option>
                  </select>
                </label>
              </>
            )}

            {editing.type === 'google_ai_studio' && (
              <>
                <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
                  <span className="row">
                    <span>Gemini API Key</span>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setShowSecret((s) => !s)}
                    >
                      {showSecret ? 'Hide' : 'Show'}
                    </button>
                  </span>
                  <input
                    type={showSecret ? 'text' : 'password'}
                    className="input"
                    placeholder="AIza..."
                    value={editing.apiKey ?? ''}
                    onChange={(e) => setEditing({ ...editing, apiKey: e.target.value })}
                  />
                </label>
                <label className="st-setting-field">
                  <span>Thinking Level</span>
                  <select
                    className="input"
                    value={editing.thinkingLevel ?? 'off'}
                    onChange={(e) =>
                      setEditing({ ...editing, thinkingLevel: e.target.value as ThinkingLevel })
                    }
                  >
                    <option value="off">Off</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </label>
                <label className="st-setting-field">
                  <span>Service Tier</span>
                  <select
                    className="input"
                    value={editing.serviceTier ?? 'standard'}
                    onChange={(e) =>
                      setEditing({ ...editing, serviceTier: e.target.value as GeminiServiceTier })
                    }
                  >
                    <option value="standard">Standard</option>
                    <option value="flex">Flex (50% Off)</option>
                    <option value="priority">Priority</option>
                  </select>
                </label>
                {editing.serviceTier === 'flex' && (
                  <div className="muted" style={{ gridColumn: '1 / -1', fontSize: 11 }}>
                    Flex Mode sends <code>serviceTier: &quot;flex&quot;</code> + header <code>x-gemini-service-tier: flex</code> and extends the timeout to 15 minutes for queued Flex turns.
                  </div>
                )}
                <label
                  className="st-setting-check"
                  style={{ gridColumn: '1 / -1', paddingTop: 2 }}
                  title="Send Gemini thoughtSignature fields back on multi-turn calls (default OFF)"
                >
                  <input
                    type="checkbox"
                    checked={editing.sendThoughtSignatures === true}
                    onChange={(e) =>
                      setEditing({ ...editing, sendThoughtSignatures: e.target.checked })
                    }
                  />
                  <span>Send Thought Signatures (default OFF)</span>
                </label>
              </>
            )}

            {editing.type === 'vertex_ai' && (
              <>
                <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
                  <span>Custom Endpoint URL (optional — leave blank to use Project + Location)</span>
                  <input
                    className="input"
                    placeholder="https://us-central1-aiplatform.googleapis.com/v1/projects/.../publishers/google/models/..."
                    value={editing.endpoint ?? ''}
                    onChange={(e) => setEditing({ ...editing, endpoint: e.target.value })}
                  />
                </label>
                <label className="st-setting-field">
                  <span>GCP Project ID</span>
                  <input
                    className="input"
                    placeholder="my-gcp-project"
                    value={editing.projectId ?? ''}
                    onChange={(e) => setEditing({ ...editing, projectId: e.target.value })}
                  />
                </label>
                <label className="st-setting-field">
                  <span>Location</span>
                  <input
                    className="input"
                    placeholder="us-central1 or global"
                    value={editing.location ?? 'us-central1'}
                    onChange={(e) => setEditing({ ...editing, location: e.target.value })}
                  />
                </label>
                <label className="st-setting-field">
                  <span>API Key (Vertex Express)</span>
                  <input
                    type={showSecret ? 'text' : 'password'}
                    className="input"
                    placeholder="Optional if Bearer Token set"
                    value={editing.apiKey ?? ''}
                    onChange={(e) => setEditing({ ...editing, apiKey: e.target.value })}
                  />
                </label>
                <label className="st-setting-field">
                  <span className="row">
                    <span>Bearer Token (OAuth2)</span>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setShowSecret((s) => !s)}
                    >
                      {showSecret ? 'Hide' : 'Show'}
                    </button>
                  </span>
                  <input
                    type={showSecret ? 'text' : 'password'}
                    className="input"
                    placeholder="ya29...."
                    value={editing.bearerToken ?? ''}
                    onChange={(e) => setEditing({ ...editing, bearerToken: e.target.value })}
                  />
                </label>
                <label className="st-setting-field">
                  <span>Thinking Level</span>
                  <select
                    className="input"
                    value={editing.thinkingLevel ?? 'off'}
                    onChange={(e) =>
                      setEditing({ ...editing, thinkingLevel: e.target.value as ThinkingLevel })
                    }
                  >
                    <option value="off">Off</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                </label>
                <label className="st-setting-field">
                  <span>Service Tier</span>
                  <select
                    className="input"
                    value={editing.serviceTier ?? 'standard'}
                    onChange={(e) =>
                      setEditing({ ...editing, serviceTier: e.target.value as GeminiServiceTier })
                    }
                  >
                    <option value="standard">Standard</option>
                    <option value="flex">Flex (50% Off)</option>
                    <option value="priority">Priority</option>
                  </select>
                </label>
                {editing.serviceTier === 'flex' && (
                  <div className="muted" style={{ gridColumn: '1 / -1', fontSize: 11 }}>
                    Flex Mode sends <code>serviceTier: &quot;flex&quot;</code> + header <code>x-gemini-service-tier: flex</code> and extends the timeout to 15 minutes for queued Flex turns.
                  </div>
                )}
                <label
                  className="st-setting-check"
                  style={{ gridColumn: '1 / -1', paddingTop: 2 }}
                  title="Send Gemini thoughtSignature fields back on multi-turn calls (default OFF)"
                >
                  <input
                    type="checkbox"
                    checked={editing.sendThoughtSignatures === true}
                    onChange={(e) =>
                      setEditing({ ...editing, sendThoughtSignatures: e.target.checked })
                    }
                  />
                  <span>Send Thought Signatures (default OFF)</span>
                </label>
              </>
            )}

            {/* Unified searchable Model ID combobox */}
            <div className="st-setting-field" style={{ gridColumn: '1 / -1' }} ref={comboRef}>
              <span className="row">
                <span>Model ID</span>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={fetchingModels}
                  onClick={() => void handleFetchModels(editing)}
                >
                  {fetchingModels ? 'Fetching…' : '↻ Fetch Models'}
                </button>
              </span>
              <div className="conn-model-combo">
                <input
                  className="input conn-model-combo-input"
                  role="combobox"
                  aria-expanded={modelMenuOpen}
                  aria-autocomplete="list"
                  placeholder={
                    editing.type === 'openai_compatible'
                      ? 'Type or pick a model ID (e.g. qwen3-14b-instruct)'
                      : 'Type or pick a model ID (e.g. gemini-2.5-pro)'
                  }
                  value={editing.modelId ?? ''}
                  onFocus={() => {
                    if (allModelCandidates.length > 0) setModelMenuOpen(true);
                  }}
                  onChange={(e) => {
                    setEditing({ ...editing, modelId: e.target.value });
                    if (allModelCandidates.length > 0) setModelMenuOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setModelMenuOpen(false);
                    if (e.key === 'ArrowDown' && allModelCandidates.length > 0) {
                      setModelMenuOpen(true);
                    }
                  }}
                />
                {allModelCandidates.length > 0 && (
                  <button
                    type="button"
                    className="conn-model-combo-toggle"
                    title="Browse models"
                    aria-label="Toggle model list"
                    onClick={() => setModelMenuOpen((v) => !v)}
                  >
                    {modelMenuOpen ? '▴' : '▾'}
                  </button>
                )}
                {modelMenuOpen && allModelCandidates.length > 0 && (
                  <div className="conn-model-dropdown" role="listbox">
                    {filteredModels.length === 0 ? (
                      <div className="conn-model-empty">
                        No fetched models match &quot;{editing.modelId}&quot; — press Save to use this custom Model ID directly.
                      </div>
                    ) : (
                      filteredModels.map((m) => (
                        <button
                          key={m}
                          type="button"
                          role="option"
                          aria-selected={editing.modelId === m}
                          className={`conn-model-option${editing.modelId === m ? ' selected' : ''}`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setEditing({ ...editing, modelId: m });
                            setModelMenuOpen(false);
                          }}
                        >
                          {m}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* SillyTavern-style Additional Parameters (Extra Body & Exclude Keys) */}
            <details
              className="conn-extra-details"
              style={{ gridColumn: '1 / -1' }}
              open={Boolean(editing.extraBody?.trim() || editing.excludeBodyKeys?.trim())}
            >
              <summary className="conn-extra-summary">
                Additional Parameters (Extra Body &amp; Exclude Keys)
              </summary>
              <div className="conn-extra-body">
                <label className="st-setting-field">
                  <span>Extra Body (JSON or YAML <code>key: value</code>)</span>
                  <textarea
                    className="textarea"
                    rows={4}
                    style={{ fontFamily: 'Consolas, monospace', fontSize: 11.5 }}
                    placeholder={
                      editing.type === 'openai_compatible'
                        ? 'top_k: 40\nrepetition_penalty: 1.05\n# or JSON: { "reasoning_effort": "medium" }'
                        : 'service_tier: flex\n# or JSON: { "generationConfig": { "seed": 42 } }'
                    }
                    value={editing.extraBody ?? ''}
                    onChange={(e) => setEditing({ ...editing, extraBody: e.target.value })}
                  />
                  <span className="muted" style={{ fontSize: 10.5 }}>
                    Deep-merged into the outgoing JSON body before sending.{' '}
                    {editing.type !== 'openai_compatible'
                      ? 'Automatically normalizes snake_case service_tier to serviceTier for native Gemini REST.'
                      : 'Keys are passed verbatim to OpenAI-compatible endpoints.'}
                  </span>
                </label>
                <label className="st-setting-field">
                  <span>Exclude Body Parameters (comma-separated keys)</span>
                  <input
                    className="input"
                    placeholder="frequency_penalty, presence_penalty, top_k, temperature"
                    value={editing.excludeBodyKeys ?? ''}
                    onChange={(e) => setEditing({ ...editing, excludeBodyKeys: e.target.value })}
                  />
                  <span className="muted" style={{ fontSize: 10.5 }}>
                    Stripped from both top-level and nested <code>generationConfig</code> before sending.
                  </span>
                </label>
              </div>
            </details>
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
            <button
              type="button"
              className="btn btn-xs"
              disabled={testingId === editing.id}
              onClick={() => void handleTest(editing, true)}
            >
              {testingId === editing.id ? '⏳ Testing…' : 'Test Connection'}
            </button>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={saving || !editing.name.trim()}
              onClick={() => void handleSaveDraft()}
            >
              {saving ? 'Saving…' : 'Save Profile'}
            </button>
          </div>

          {editorTestStatus && (
            <div className={`conn-test-banner ${editorTestStatus.status}`} role="status" style={{ marginTop: 6 }}>
              {editorTestStatus.text}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
