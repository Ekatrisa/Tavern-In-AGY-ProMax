import React, { useEffect, useState } from 'react';
import { estimateTokens, formatTokenCount } from '../core/tokenizer';
import type { AiLoreNotebookConfig, BranchLoreNotebook } from '../core/types';

interface Props {
  config: AiLoreNotebookConfig;
  notebook: BranchLoreNotebook;
  webSearchEnabled: boolean;
  busy?: boolean;
  onUpdateConfig: (patch: Partial<AiLoreNotebookConfig>) => Promise<void>;
  onSaveContent: (content: string) => Promise<void>;
}

export function AiLoreNotebookPanel({
  config,
  notebook,
  webSearchEnabled,
  busy,
  onUpdateConfig,
  onSaveContent,
}: Props) {
  const [draft, setDraft] = useState(notebook.content);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(notebook.content);
  }, [notebook.content]);

  const tokens = estimateTokens(draft);
  const dirty = draft !== notebook.content;
  const overTarget = tokens > config.targetTokenBudget;

  return (
    <div className="st-settings-panel" style={{ gap: 10 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 13 }}>📓 AI Lore Notebook</strong>
          <span className={`badge${overTarget ? ' st-token-over' : ''}`}>
            {formatTokenCount(tokens)} / {formatTokenCount(config.targetTokenBudget)} target
          </span>
          {notebook.lastUpdatedMessageId !== undefined && (
            <span className="badge">Last updated at Message #{notebook.lastUpdatedMessageId}</span>
          )}
        </div>
        <span className="muted" style={{ fontSize: 11 }}>
          Placed below 📌 Chat History (KV-cache friendly) · Macro: <code>{'{{scratchpad}}'}</code>
        </span>
      </div>

      <div className="st-settings-toggles">
        <label
          className="st-setting-check"
          title="Inject this branch's AI Lore Notebook below Chat History via the 📌 AI Lore Notebook marker"
        >
          <input
            type="checkbox"
            disabled={busy}
            checked={config.enabled}
            onChange={(e) => void onUpdateConfig({ enabled: e.target.checked })}
          />
          <span>Enable AI Lore Notebook</span>
        </label>
        <label
          className="st-setting-check"
          title="Allow the writer model to self-curate via <scratchpad_update> (OFF = Read-Only manual mode)"
        >
          <input
            type="checkbox"
            disabled={busy || !config.enabled}
            checked={config.allowAiSelfUpdates}
            onChange={(e) => void onUpdateConfig({ allowAiSelfUpdates: e.target.checked })}
          />
          <span>Allow AI Self-Updates {config.allowAiSelfUpdates ? '(Auto-Curate)' : '(Read-Only Manual)'}</span>
        </label>
        <label className="st-setting-inline" title="Target token budget guidance for AI self-curation">
          <span>Target Budget (tokens)</span>
          <input
            type="number"
            className="input"
            style={{ width: 88, padding: '2px 6px', fontSize: 11.5 }}
            min={200}
            max={32000}
            step={250}
            disabled={busy}
            value={config.targetTokenBudget}
            onChange={(e) =>
              void onUpdateConfig({
                targetTokenBudget: Math.max(200, Math.min(32000, parseInt(e.target.value, 10) || 2000)),
              })
            }
          />
        </label>
      </div>

      <div className="muted" style={{ fontSize: 11, lineHeight: 1.55 }}>
        {config.enabled && config.allowAiSelfUpdates ? (
          webSearchEnabled ? (
            <>
              🌐 <strong>Web Search + Self-Curation active:</strong> When an upcoming volume/arc feels uncertain, the AI searches broadly once, saves a dense cheat-sheet inside <code>&lt;scratchpad_update&gt;</code> (auto-stripped from chat prose), prunes completed arcs, and leaves the notebook untouched on 90%+ of routine turns to protect the Chat History KV prefix cache.
            </>
          ) : (
            <>
              ✨ <strong>Self-Curation active:</strong> The AI may emit <code>&lt;scratchpad_update&gt;</code> on milestone arc turns (auto-stripped from chat prose) and prune resolved facts, while leaving the notebook untouched on 90%+ of routine turns to protect KV cache.
            </>
          )
        ) : config.enabled ? (
          <>
            🔒 <strong>Read-Only Manual Mode:</strong> Your manual notes below are injected below Chat History via <code>📌 AI Lore Notebook</code> / <code>{'{{scratchpad}}'}</code>; the AI will not overwrite them.
          </>
        ) : (
          <>
            Enable the AI Lore Notebook to inject branch-scoped arc notes directly below Chat History without invalidating your Chat History KV prefix cache.
          </>
        )}
      </div>

      <textarea
        className="textarea"
        rows={10}
        placeholder="Branch-scoped AI Lore Notebook (canon facts, volume/arc cheat-sheet, upcoming abilities, continuity notes)..."
        value={draft}
        disabled={busy || saving}
        onChange={(e) => setDraft(e.target.value)}
      />

      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <span className="muted" style={{ fontSize: 11 }}>
          {notebook.updatedAt ? `Saved ${new Date(notebook.updatedAt).toLocaleString()}` : 'Empty notebook'}
        </span>
        <div style={{ display: 'flex', gap: 5 }}>
          {draft.trim().length > 0 && (
            <button
              type="button"
              className="btn btn-xs btn-danger"
              disabled={busy || saving}
              onClick={async () => {
                setSaving(true);
                try {
                  setDraft('');
                  await onSaveContent('');
                } finally {
                  setSaving(false);
                }
              }}
            >
              Clear Notebook
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-primary"
            disabled={!dirty || busy || saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSaveContent(draft);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? 'Saving…' : 'Save Notebook'}
          </button>
        </div>
      </div>
    </div>
  );
}
