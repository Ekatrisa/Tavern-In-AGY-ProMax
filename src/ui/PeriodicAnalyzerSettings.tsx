import React, { useEffect, useState } from 'react';
import {
  resolvePeriodicAnalyzerConfig,
  type PeriodicAnalyzerConfig,
  type PeriodicAnalyzerExecutor,
  type PeriodicAnalyzerSubagentModel,
} from '../core/types';

export interface AnalyzerStatusSummary {
  config: PeriodicAnalyzerConfig;
  hasExternalApiKey: boolean;
  hasCardConfig: boolean;
  tableDbEnabled?: boolean;
  cardSummaryProvider?: string;
  storyKey: string;
  activePresetId: string;
  presets: Array<{ id: string; name: string; description: string; taskCount: number }>;
  cycleLength: number;
  currentOrdinal: number;
  currentPosition: number;
  pendingQueueCount: number;
  tasks: Array<{
    taskKey: string;
    id: number;
    displayName: string;
    enabled: boolean;
    manualOnly: boolean;
    cyclePositions: number[];
    outputKey: string;
    outputConstant: boolean;
    keywordScanEnabled: boolean;
    bookmark: number;
  }>;
  entries: Array<{
    uid: string;
    comment: string;
    keys: string[];
    constant: boolean;
    enabled: boolean;
    position: string;
    depth?: number;
    order: number;
    content: string;
  }>;
  lastSnapshot?: { outputKey: string; taskName: string; at: number };
  logs: Array<{
    at: number;
    taskKey: string;
    displayName: string;
    ok: boolean;
    executor: PeriodicAnalyzerExecutor;
    outputKey?: string;
    reason?: string;
    floorsRead?: string;
    sanitizedSummary?: string;
  }>;
}

interface PeriodicAnalyzerSettingsProps {
  status?: AnalyzerStatusSummary;
  onSaveConfig: (payload: Record<string, unknown>) => Promise<void>;
  onRunTasks: (params: { taskSpec?: string; runAll?: boolean }) => Promise<void>;
  onRollback: () => Promise<void>;
  onFetchModels: (params: { url?: string; apiKey?: string }) => Promise<string[]>;
  onUpdateEntry: (params: {
    uid: string;
    content?: string;
    enabled?: boolean;
    deleteEntry?: boolean;
  }) => Promise<void>;
  onRefresh: () => Promise<void>;
  onEnableTableDb?: () => Promise<void>;
}

function formatTime(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString();
  } catch {
    return '';
  }
}

export function PeriodicAnalyzerSettings({
  status,
  onSaveConfig,
  onRunTasks,
  onRollback,
  onFetchModels,
  onUpdateEntry,
  onRefresh,
  onEnableTableDb,
}: PeriodicAnalyzerSettingsProps) {
  const cfg = resolvePeriodicAnalyzerConfig(status?.config);
  const [busy, setBusy] = useState(false);
  const [runningSpec, setRunningSpec] = useState<string | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelOptions, setModelOptions] = useState<string[]>([]);

  const [extUrl, setExtUrl] = useState(cfg.externalApi.url);
  const [extModel, setExtModel] = useState(cfg.externalApi.model);
  const [extKeyDraft, setExtKeyDraft] = useState('');
  const [extTempDraft, setExtTempDraft] = useState(
    cfg.externalApi.temperature !== undefined ? String(cfg.externalApi.temperature) : '',
  );
  const [extMaxTokensDraft, setExtMaxTokensDraft] = useState(
    cfg.externalApi.maxTokens !== undefined ? String(cfg.externalApi.maxTokens) : '',
  );

  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [editingContent, setEditingContent] = useState('');

  useEffect(() => {
    setExtUrl(cfg.externalApi.url);
    setExtModel(cfg.externalApi.model);
    setExtTempDraft(cfg.externalApi.temperature !== undefined ? String(cfg.externalApi.temperature) : '');
    setExtMaxTokensDraft(cfg.externalApi.maxTokens !== undefined ? String(cfg.externalApi.maxTokens) : '');
  }, [
    cfg.externalApi.url,
    cfg.externalApi.model,
    cfg.externalApi.temperature,
    cfg.externalApi.maxTokens,
  ]);

  const savePatch = async (patch: Record<string, unknown>) => {
    setBusy(true);
    try {
      await onSaveConfig(patch);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveExternalApi = async () => {
    const parsedTemp = extTempDraft.trim() ? Number(extTempDraft.trim()) : null;
    const parsedMax = extMaxTokensDraft.trim() ? Number(extMaxTokensDraft.trim()) : null;
    await savePatch({
      externalApi: {
        url: extUrl.trim(),
        model: extModel.trim(),
        temperature: parsedTemp !== null && Number.isFinite(parsedTemp) ? parsedTemp : null,
        maxTokens: parsedMax !== null && Number.isFinite(parsedMax) ? parsedMax : null,
      },
      ...(extKeyDraft.trim() ? { externalApiKey: extKeyDraft.trim() } : {}),
    });
    setExtKeyDraft('');
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    try {
      const list = await onFetchModels({
        url: extUrl.trim() || undefined,
        apiKey: extKeyDraft.trim() || undefined,
      });
      setModelOptions(list);
    } finally {
      setFetchingModels(false);
    }
  };

  const handleRun = async (spec?: string, runAll = false) => {
    setRunningSpec(runAll ? '__all__' : spec ?? '__all__');
    try {
      await onRunTasks({ taskSpec: spec, runAll });
    } finally {
      setRunningSpec(null);
    }
  };

  const hasCardConfig = Boolean(status?.hasCardConfig);
  const entries = status?.entries ?? [];
  const tasks = status?.tasks ?? [];
  const logs = status?.logs ?? [];

  return (
    <div className="card-box">
      <div className="row">
        <strong>Periodic Archive Analyzer (RUBY v3 Compatible)</strong>
        <div className="row" style={{ gap: 6 }}>
          <button
            className="btn btn-xs"
            disabled={busy}
            onClick={() => void onRefresh()}
            title="Refresh analyzer status and dynamic archive entries"
          >
            Refresh
          </button>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            <input
              type="checkbox"
              checked={cfg.enabled}
              disabled={busy}
              onChange={(e) => void savePatch({ enabled: e.currentTarget.checked })}
            />
            Enabled
          </label>
        </div>
      </div>

      <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
        {hasCardConfig ? (
          <>
            Embedded card config detected · Cycle:{' '}
            <strong>
              {status?.currentPosition || 0}/{status?.cycleLength || 0}
            </strong>{' '}
            (Ordinal {status?.currentOrdinal || 0}) · {entries.length} dynamic entries
            {(status?.pendingQueueCount ?? 0) > 0 && ` · ${status?.pendingQueueCount} queued`}
          </>
        ) : (
          <>Active character card has no RUBY periodic analyzer config (activates automatically when a card embeds RubyAnalyzer config).</>
        )}
      </div>

      {/* Preset selector when card carries multiple analyzer presets */}
      {hasCardConfig && (status?.presets?.length ?? 0) > 1 && (
        <div className="row" style={{ marginTop: 8 }}>
          <span className="muted" style={{ fontSize: 12 }}>Analyzer Preset</span>
          <select
            className="input"
            style={{ maxWidth: 240 }}
            value={status?.activePresetId || ''}
            disabled={busy}
            onChange={(e) => void savePatch({ activePresetId: e.currentTarget.value })}
          >
            {status?.presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.taskCount} tasks)
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Executor selector */}
      <div className="row" style={{ marginTop: 8 }}>
        <span className="muted" style={{ fontSize: 12 }}>Executor</span>
        <select
          className="input"
          style={{ maxWidth: 240 }}
          value={cfg.executor}
          disabled={busy}
          onChange={(e) =>
            void savePatch({ executor: e.currentTarget.value as PeriodicAnalyzerExecutor })
          }
        >
          <option value="subagent">AGY Subagent (No External API Key)</option>
          <option value="external_api">External Aux Model API (Async Background)</option>
        </select>
      </div>

      {cfg.executor === 'subagent' ? (
        <div style={{ marginTop: 8 }}>
          <div className="row">
            <span className="muted" style={{ fontSize: 12 }}>Subagent Tier</span>
            <select
              className="input"
              style={{ maxWidth: 200 }}
              value={cfg.subagentModel}
              disabled={busy}
              onChange={(e) =>
                void savePatch({
                  subagentModel: e.currentTarget.value as PeriodicAnalyzerSubagentModel,
                })
              }
            >
              <option value="flash">flash (Recommended · Fast)</option>
              <option value="flash_lite">flash_lite (Ultra-Light)</option>
              <option value="pro">pro (Strong Reasoning)</option>
              <option value="inherit">inherit (Match Main Writer)</option>
            </select>
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
            In Single-Window Director Mode, when a turn completes and triggers scheduled tasks, the director spawns a disposable analyzer subagent (default{' '}
            <code>story-analyzer</code>, or enhanced variant when Enhanced writer is selected) to update dynamic archives and clean up immediately.
          </div>
        </div>
      ) : (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div className="row">
            <span className="muted" style={{ fontSize: 12, minWidth: 72 }}>API URL</span>
            <input
              className="input"
              placeholder="e.g. https://api.deepseek.com or http://127.0.0.1:11434/v1"
              value={extUrl}
              onChange={(e) => setExtUrl(e.currentTarget.value)}
            />
          </div>
          <div className="row">
            <span className="muted" style={{ fontSize: 12, minWidth: 72 }}>API Key</span>
            <input
              className="input"
              type="password"
              placeholder={status?.hasExternalApiKey ? 'Saved locally (leave blank to keep)' : 'sk-... (stored locally in analyzer-secrets.json)'}
              value={extKeyDraft}
              onChange={(e) => setExtKeyDraft(e.currentTarget.value)}
            />
            {status?.hasExternalApiKey && (
              <button
                className="btn btn-xs"
                disabled={busy}
                onClick={() => void savePatch({ clearExternalApiKey: true })}
              >
                Clear
              </button>
            )}
          </div>
          <div className="row">
            <span className="muted" style={{ fontSize: 12, minWidth: 72 }}>Model</span>
            <input
              className="input"
              placeholder="e.g. deepseek-chat / gemini-2.5-flash"
              value={extModel}
              onChange={(e) => setExtModel(e.currentTarget.value)}
            />
            <button
              className="btn btn-xs"
              disabled={fetchingModels || !extUrl.trim()}
              onClick={() => void handleFetchModels()}
            >
              {fetchingModels ? 'Fetching…' : 'Fetch Models'}
            </button>
          </div>
          {modelOptions.length > 0 && (
            <div className="row">
              <span className="muted" style={{ fontSize: 12, minWidth: 72 }}>Quick Pick</span>
              <select
                className="input"
                value=""
                onChange={(e) => {
                  if (e.currentTarget.value) setExtModel(e.currentTarget.value);
                }}
              >
                <option value="">— Select from fetched models ({modelOptions.length}) —</option>
                {modelOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="row" style={{ gap: 8 }}>
            <input
              className="input"
              style={{ maxWidth: 110 }}
              placeholder="Temperature"
              value={extTempDraft}
              onChange={(e) => setExtTempDraft(e.currentTarget.value)}
            />
            <input
              className="input"
              style={{ maxWidth: 110 }}
              placeholder="Max Tokens"
              value={extMaxTokensDraft}
              onChange={(e) => setExtMaxTokensDraft(e.currentTarget.value)}
            />
            <select
              className="input"
              style={{ maxWidth: 130 }}
              value={cfg.externalApi.reasoningEffort || ''}
              disabled={busy}
              onChange={(e) =>
                void savePatch({
                  externalApi: { reasoningEffort: e.currentTarget.value },
                })
              }
            >
              <option value="">Reasoning: Default</option>
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
            </select>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={Boolean(cfg.externalApi.thinkingEnabled)}
                disabled={busy}
                onChange={(e) =>
                  void savePatch({
                    externalApi: { thinkingEnabled: e.currentTarget.checked },
                  })
                }
              />
              DeepSeek Thinking
            </label>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              className="btn btn-xs btn-primary"
              disabled={busy}
              onClick={() => void handleSaveExternalApi()}
            >
              Save External API Settings
            </button>
          </div>
        </div>
      )}

      {/* Common pipeline switches & unified summary data source */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 8, fontSize: 12, alignItems: 'center' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={cfg.enableSanitizer}
            disabled={busy}
            onChange={(e) => void savePatch({ enableSanitizer: e.currentTarget.checked })}
          />
          Anti-Cliché Sanitizer
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={cfg.respectCardFraming}
            disabled={busy}
            onChange={(e) => void savePatch({ respectCardFraming: e.currentTarget.checked })}
          />
          Respect Card Task Format
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={cfg.unlimitedInputChars}
            disabled={busy}
            onChange={(e) => void savePatch({ unlimitedInputChars: e.currentTarget.checked })}
          />
          Unlimited Input Length
        </label>
      </div>

      <div className="row" style={{ marginTop: 8, gap: 6, alignItems: 'center' }}>
        <span className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>Summary Data Source</span>
        <select
          className="input"
          value={cfg.summarySource ?? (cfg.useMemorySummary ? 'memory_summary' : 'auto')}
          disabled={busy}
          onChange={(e) => {
            const v = e.currentTarget.value as 'auto' | 'off' | 'memory_summary' | 'table_db';
            void savePatch({
              summarySource: v,
              useMemorySummary: v === 'memory_summary',
            });
          }}
        >
          <option value="auto">Auto (Prefer Table DB / Card Declaration)</option>
          <option value="table_db">Table Database (shujuku boundary replacement)</option>
          <option value="memory_summary">Lightweight Summary (memorySummary)</option>
          <option value="off">Off (Raw incremental text, 20-message window)</option>
        </select>
      </div>

      {!status?.tableDbEnabled &&
        ((cfg.summarySource === 'table_db') ||
          (cfg.summarySource === 'auto' && status?.cardSummaryProvider === 'shujuku')) && (
          <div
            className="muted"
            style={{
              marginTop: 6,
              padding: '5px 8px',
              borderRadius: 6,
              background: 'rgba(184, 134, 11, 0.14)',
              fontSize: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span>⚠ Table Database is currently disabled; falling back to static card entries or raw text.</span>
            {onEnableTableDb && (
              <button
                className="btn btn-xs btn-primary"
                disabled={busy}
                onClick={() => void onEnableTableDb()}
              >
                Enable Table Database
              </button>
            )}
          </div>
        )}

      {/* Tasks & manual triggers */}
      {hasCardConfig && tasks.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
            Analyzer Tasks &amp; Manual Triggers ({tasks.length})
          </summary>
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="row">
              <button
                className="btn btn-xs btn-primary"
                disabled={runningSpec !== null}
                onClick={() => void handleRun(undefined, true)}
              >
                {runningSpec === '__all__' ? 'Running…' : '▶ Run All Enabled Tasks'}
              </button>
              {status?.lastSnapshot && (
                <button
                  className="btn btn-xs"
                  disabled={busy}
                  onClick={() => void onRollback()}
                  title={`Restore ${status.lastSnapshot.outputKey} to state before ${formatTime(status.lastSnapshot.at)}`}
                >
                  ⏪ Rollback Last Snapshot
                </button>
              )}
            </div>
            {tasks.map((t) => (
              <div
                key={t.taskKey}
                className="row"
                style={{
                  padding: '4px 6px',
                  borderRadius: 4,
                  background: 'rgba(255,255,255,0.03)',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span>
                    <strong>{t.displayName}</strong>{' '}
                    <span className="muted">
                      Pos[{t.cyclePositions.join(',')}] · {t.outputConstant ? 'Constant (Blue)' : 'Keyword (Green)'}
                      {t.keywordScanEnabled ? ' · Keyword Scan' : ''} · Bookmark #{t.bookmark}
                    </span>
                  </span>
                </div>
                <button
                  className="btn btn-xs"
                  disabled={runningSpec !== null || !t.enabled}
                  onClick={() => void handleRun(t.taskKey === 'startup' ? 'startup' : String(t.id), false)}
                >
                  {runningSpec === (t.taskKey === 'startup' ? 'startup' : String(t.id)) ? 'Running…' : 'Run'}
                </button>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Dynamic archive entries viewer / editor */}
      {entries.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
            Dynamic Archive Entries ({entries.length} · Auto-injected into next turn)
          </summary>
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {entries.map((entry) => (
              <div
                key={entry.uid}
                style={{
                  padding: 6,
                  borderRadius: 4,
                  border: '1px solid rgba(255,255,255,0.08)',
                  fontSize: 12,
                }}
              >
                <div className="row">
                  <span>
                    <strong>{entry.comment || entry.keys[0]}</strong>{' '}
                    <span className="muted">
                      ({entry.constant ? 'Constant' : 'Keyword'} · {entry.position}
                      {entry.position === 'in_chat' ? `@D${entry.depth ?? 4}` : ''} · {entry.content.length} chars)
                    </span>
                  </span>
                  <div className="row" style={{ gap: 4 }}>
                    <button
                      className="btn btn-xs"
                      onClick={() =>
                        void onUpdateEntry({ uid: entry.uid, enabled: !entry.enabled })
                      }
                    >
                      {entry.enabled ? 'On' : 'Off'}
                    </button>
                    <button
                      className="btn btn-xs"
                      onClick={() => {
                        if (editingUid === entry.uid) {
                          setEditingUid(null);
                        } else {
                          setEditingUid(entry.uid);
                          setEditingContent(entry.content);
                        }
                      }}
                    >
                      {editingUid === entry.uid ? 'Cancel' : 'Edit'}
                    </button>
                    <button
                      className="btn btn-xs"
                      onClick={() => void onUpdateEntry({ uid: entry.uid, deleteEntry: true })}
                    >
                      Delete
                    </button>
                  </div>
                </div>
                {editingUid === entry.uid ? (
                  <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <textarea
                      className="input"
                      rows={8}
                      style={{ fontFamily: 'monospace', fontSize: 11 }}
                      value={editingContent}
                      onChange={(e) => setEditingContent(e.currentTarget.value)}
                    />
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      <button
                        className="btn btn-xs btn-primary"
                        onClick={async () => {
                          await onUpdateEntry({ uid: entry.uid, content: editingContent });
                          setEditingUid(null);
                        }}
                      >
                        Save Entry
                      </button>
                    </div>
                  </div>
                ) : (
                  <pre
                    style={{
                      margin: '4px 0 0',
                      whiteSpace: 'pre-wrap',
                      maxHeight: 140,
                      overflow: 'auto',
                      fontSize: 11,
                      opacity: entry.enabled ? 0.88 : 0.45,
                    }}
                  >
                    {entry.content}
                  </pre>
                )}
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Recent run logs */}
      {logs.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
            Recent Analyzer Logs ({logs.length})
          </summary>
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
            {logs.slice(0, 12).map((l, i) => (
              <div key={`${l.at}-${i}`} className="muted">
                [{formatTime(l.at)}] {l.ok ? '✓' : '✗'} {l.displayName} ({l.executor === 'subagent' ? 'Subagent' : 'External API'})
                {l.floorsRead ? ` · Messages ${l.floorsRead}` : ''}
                {l.sanitizedSummary ? ` · Sanitized: ${l.sanitizedSummary}` : ''}
                {l.reason ? ` · ${l.reason}` : ''}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
