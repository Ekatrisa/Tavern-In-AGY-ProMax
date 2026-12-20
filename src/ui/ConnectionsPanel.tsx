import React, { useState } from 'react';
import {
  ANTIGRAVITY_NATIVE_PROFILE_ID,
  type ConnectionBackendType,
  type ConnectionProfile,
  type ThinkingLevel,
} from '../core/types';

interface Props {
  profiles: ConnectionProfile[];
  activeProfileId: string;
  busy?: boolean;
  onSaveProfiles: (profiles: ConnectionProfile[], activeProfileId?: string) => Promise<void>;
  onSelectActive: (profileId: string) => Promise<void>;
  onFetchModels: (profile: ConnectionProfile) => Promise<string[]>;
  onTestConnection: (profile: ConnectionProfile) => Promise<{ ok: boolean; message: string; latencyMs?: number }>;
}

const BACKEND_LABELS: Record<ConnectionBackendType, string> = {
  antigravity_native: 'AGY Native',
  google_ai_studio: 'Google AI Studio',
  vertex_ai: 'Vertex AI',
  openai_compatible: 'OpenAI / LM Studio',
};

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
    };
  }
  return {
    id,
    name: 'Local LM Studio',
    type: 'openai_compatible',
    baseUrl: 'http://localhost:1234/v1',
    apiKey: '',
    modelId: '',
  };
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
  const [testingId, setTestingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  function startNew(type: ConnectionBackendType) {
    setEditing(makeEmptyProfile(type));
    setIsNew(true);
    setFetchedModels([]);
    setFeedback(null);
    setShowSecret(false);
  }

  function startEdit(p: ConnectionProfile) {
    setEditing({ ...p });
    setIsNew(false);
    setFetchedModels([]);
    setFeedback(null);
    setShowSecret(false);
  }

  async function handleFetchModels(target: ConnectionProfile) {
    setFetchingModels(true);
    setFeedback(null);
    try {
      const models = await onFetchModels(target);
      setFetchedModels(models);
      setFeedback({
        ok: true,
        text: models.length > 0 ? `Loaded ${models.length} model(s).` : 'Connected, but no models were returned.',
      });
      if (models.length > 0 && !target.modelId?.trim()) {
        setEditing((cur) => (cur ? { ...cur, modelId: models[0] } : cur));
      }
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setFetchingModels(false);
    }
  }

  async function handleTest(target: ConnectionProfile) {
    setTestingId(target.id);
    setFeedback(null);
    try {
      const res = await onTestConnection(target);
      const ms = res.latencyMs !== undefined ? ` (${res.latencyMs}ms)` : '';
      setFeedback({ ok: res.ok, text: `${res.message}${ms}` });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : String(err) });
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
        sendThoughtSignatures: Boolean(editing.sendThoughtSignatures),
      };
      const next = isNew
        ? [...profiles, cleaned]
        : profiles.map((p) => (p.id === cleaned.id ? cleaned : p));
      await onSaveProfiles(next);
      setEditing(null);
      setIsNew(false);
      setFeedback({ ok: true, text: `Saved profile "${cleaned.name}".` });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : String(err) });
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
    if (editing?.id === profile.id) setEditing(null);
  }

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
        <div
          className={`status-banner${feedback.ok ? '' : ' st-banner-err'}`}
          role="status"
        >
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
                      {(p.type === 'google_ai_studio' || p.type === 'vertex_ai') && p.thinkingLevel && p.thinkingLevel !== 'off'
                        ? ` · Think: ${p.thinkingLevel}`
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
                        onClick={() => void handleTest(p)}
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
            <button type="button" className="btn btn-xs" onClick={() => setEditing(null)}>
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
                <label
                  className="st-setting-check"
                  style={{ alignSelf: 'end', paddingBottom: 6 }}
                  title="Send Gemini thoughtSignature fields back on multi-turn calls (default OFF)"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(editing.sendThoughtSignatures)}
                    onChange={(e) =>
                      setEditing({ ...editing, sendThoughtSignatures: e.target.checked })
                    }
                  />
                  <span>Send Thought Signatures</span>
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
                <label
                  className="st-setting-check"
                  style={{ alignSelf: 'end', paddingBottom: 6 }}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(editing.sendThoughtSignatures)}
                    onChange={(e) =>
                      setEditing({ ...editing, sendThoughtSignatures: e.target.checked })
                    }
                  />
                  <span>Send Thought Signatures</span>
                </label>
              </>
            )}

            <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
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
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  className="input"
                  placeholder={editing.type === 'openai_compatible' ? 'e.g. qwen3-14b-instruct' : 'e.g. gemini-2.5-pro'}
                  value={editing.modelId ?? ''}
                  onChange={(e) => setEditing({ ...editing, modelId: e.target.value })}
                />
                {fetchedModels.length > 0 && (
                  <select
                    className="input"
                    style={{ maxWidth: '50%' }}
                    value={fetchedModels.includes(editing.modelId ?? '') ? editing.modelId : ''}
                    onChange={(e) => {
                      if (e.target.value) setEditing({ ...editing, modelId: e.target.value });
                    }}
                  >
                    <option value="">Pick fetched model…</option>
                    {fetchedModels.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                )}
              </div>
            </label>
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
            <button
              type="button"
              className="btn btn-xs"
              disabled={testingId === editing.id}
              onClick={() => void handleTest(editing)}
            >
              {testingId === editing.id ? 'Testing…' : 'Test Connection'}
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
        </div>
      )}
    </div>
  );
}
