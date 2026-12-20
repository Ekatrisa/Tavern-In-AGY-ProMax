import React, { useState } from 'react';
import type { WorldInfoGlobalSettings, WorldInfoInsertionStrategy } from '../core/types';

export interface LorebookSummaryLite {
  id: string;
  name: string;
  entryCount: number;
  constantCount: number;
  scanDepth: number;
  tokenBudget: number;
}

interface Props {
  settings: WorldInfoGlobalSettings;
  lorebooks: LorebookSummaryLite[];
  activeGlobalIds: string[];
  activeChatIds: string[];
  hasActiveChat: boolean;
  wiBudgetOverflow?: boolean;
  busy?: boolean;
  onUpdateSettings: (patch: Partial<WorldInfoGlobalSettings>) => void;
  onUpdateGlobalBooks: (ids: string[]) => void;
  onUpdateChatBooks: (ids: string[]) => void;
  onMergeBooks: (bookIds: string[], name: string, activate: boolean) => Promise<boolean>;
}

export function WorldInfoGlobalPanel({
  settings,
  lorebooks,
  activeGlobalIds,
  activeChatIds,
  hasActiveChat,
  wiBudgetOverflow,
  busy,
  onUpdateSettings,
  onUpdateGlobalBooks,
  onUpdateChatBooks,
  onMergeBooks,
}: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeIds, setMergeIds] = useState<string[]>([]);
  const [mergeName, setMergeName] = useState('');
  const [mergeActivate, setMergeActivate] = useState(true);
  const [merging, setMerging] = useState(false);

  const toggleGlobal = (id: string) => {
    const next = activeGlobalIds.includes(id)
      ? activeGlobalIds.filter((x) => x !== id)
      : [...activeGlobalIds, id];
    onUpdateGlobalBooks(next);
  };

  const toggleChat = (id: string) => {
    const next = activeChatIds.includes(id)
      ? activeChatIds.filter((x) => x !== id)
      : [...activeChatIds, id];
    onUpdateChatBooks(next);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {settings.alertOnOverflow && wiBudgetOverflow && (
        <div className="status-banner" style={{ borderColor: '#f59e0b', color: '#fcd34d' }}>
          ⚠️ World Info budget overflow: one or more triggered entries were skipped due to Context % / Budget Cap.
        </div>
      )}

      {/* Collapsible Global World Info / Lorebook Activation Settings */}
      <div className="st-settings-panel" style={{ padding: '6px 8px' }}>
        <button
          type="button"
          className="section-header"
          style={{ width: '100%', padding: '4px 6px', fontSize: 12 }}
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((v) => !v)}
        >
          <span>{settingsOpen ? '▾' : '▸'} Global World Info / Lorebook Activation Settings</span>
          <span className="muted" style={{ fontSize: 11 }}>
            Depth {settings.scanDepth} · {settings.contextPercent}% Ctx
            {settings.budgetCap > 0 ? ` · Cap ${settings.budgetCap}t` : ''}
          </span>
        </button>

        {settingsOpen && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
            <div className="wi-global-num-grid">
              <label className="st-setting-field">
                <span>Scan Depth</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={1000}
                  disabled={busy}
                  value={settings.scanDepth}
                  onChange={(e) =>
                    onUpdateSettings({ scanDepth: Math.max(0, parseInt(e.target.value, 10) || 0) })
                  }
                />
              </label>
              <label className="st-setting-field">
                <span>Context %</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={100}
                  disabled={busy}
                  value={settings.contextPercent}
                  onChange={(e) =>
                    onUpdateSettings({
                      contextPercent: Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0)),
                    })
                  }
                />
              </label>
              <label className="st-setting-field" title="Hard token cap (0 = unlimited, use Context % only)">
                <span>Budget Cap (0=∞)</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={2_000_000}
                  step={256}
                  disabled={busy}
                  value={settings.budgetCap}
                  onChange={(e) =>
                    onUpdateSettings({ budgetCap: Math.max(0, parseInt(e.target.value, 10) || 0) })
                  }
                />
              </label>
              <label className="st-setting-field" title="Minimum keyword activations (scans deeper if fewer match)">
                <span>Min Activations</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={1000}
                  disabled={busy}
                  value={settings.minActivations}
                  onChange={(e) =>
                    onUpdateSettings({ minActivations: Math.max(0, parseInt(e.target.value, 10) || 0) })
                  }
                />
              </label>
              <label className="st-setting-field" title="Max fallback depth for Min Activations (0 = unlimited)">
                <span>Max Depth (0=∞)</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={10_000}
                  disabled={busy}
                  value={settings.maxDepth}
                  onChange={(e) =>
                    onUpdateSettings({ maxDepth: Math.max(0, parseInt(e.target.value, 10) || 0) })
                  }
                />
              </label>
              <label className="st-setting-field" title="Max recursive scan depth (0 = default)">
                <span>Max Recursion</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={20}
                  disabled={busy}
                  value={settings.maxRecursionSteps}
                  onChange={(e) =>
                    onUpdateSettings({
                      maxRecursionSteps: Math.max(0, Math.min(20, parseInt(e.target.value, 10) || 0)),
                    })
                  }
                />
              </label>
            </div>

            <label className="st-setting-inline">
              <span>Insertion Strategy</span>
              <select
                className="input"
                style={{ width: 'auto', padding: '3px 6px', fontSize: 11.5 }}
                disabled={busy}
                value={settings.insertionStrategy}
                onChange={(e) =>
                  onUpdateSettings({
                    insertionStrategy: e.target.value as WorldInfoInsertionStrategy,
                  })
                }
              >
                <option value="character_first">Character Lore First</option>
                <option value="sorted_evenly">Sorted Evenly (by Order)</option>
                <option value="global_first">Global Lore First</option>
              </select>
            </label>

            <div className="st-settings-toggles">
              <label className="st-setting-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={settings.includeNames}
                  onChange={(e) => onUpdateSettings({ includeNames: e.target.checked })}
                />
                <span>Include Names</span>
              </label>
              <label className="st-setting-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={settings.recursiveScan}
                  onChange={(e) => onUpdateSettings({ recursiveScan: e.target.checked })}
                />
                <span>Recursive Scan</span>
              </label>
              <label className="st-setting-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={settings.caseSensitive}
                  onChange={(e) => onUpdateSettings({ caseSensitive: e.target.checked })}
                />
                <span>Case-Sensitive</span>
              </label>
              <label className="st-setting-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={settings.matchWholeWords}
                  onChange={(e) => onUpdateSettings({ matchWholeWords: e.target.checked })}
                />
                <span>Match Whole Words</span>
              </label>
              <label className="st-setting-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={settings.useGroupScoring}
                  onChange={(e) => onUpdateSettings({ useGroupScoring: e.target.checked })}
                />
                <span>Use Group Scoring</span>
              </label>
              <label className="st-setting-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={settings.alertOnOverflow}
                  onChange={(e) => onUpdateSettings({ alertOnOverflow: e.target.checked })}
                />
                <span>Alert On Overflow</span>
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Active World(s) for all chats (Multi-Select) + Merge Lorebooks */}
      {lorebooks.length > 0 && (
        <div className="st-settings-panel" style={{ padding: '7px 9px', gap: 6 }}>
          <div className="row">
            <strong style={{ fontSize: 12 }}>
              Active World(s) for all chats ({activeGlobalIds.length}/{lorebooks.length})
            </strong>
            <div style={{ display: 'flex', gap: 4 }}>
              {lorebooks.length >= 2 && (
                <button
                  type="button"
                  className={`btn btn-xs${mergeOpen ? ' btn-primary' : ''}`}
                  disabled={busy}
                  onClick={() => {
                    setMergeOpen((v) => !v);
                    if (!mergeOpen) {
                      setMergeIds(activeGlobalIds.length >= 2 ? [...activeGlobalIds] : []);
                      setMergeName('Merged World Info');
                    }
                  }}
                >
                  🔀 Merge Lorebooks
                </button>
              )}
              {activeGlobalIds.length > 0 && (
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={busy}
                  onClick={() => onUpdateGlobalBooks([])}
                >
                  Clear All
                </button>
              )}
            </div>
          </div>
          <div className="wi-multiselect-chips">
            {lorebooks.map((book) => {
              const selected = activeGlobalIds.includes(book.id);
              return (
                <button
                  key={book.id}
                  type="button"
                  className={`card-tag-chip${selected ? ' active' : ''}`}
                  disabled={busy}
                  title={`${book.name} (${book.entryCount} entries) — click to toggle globally`}
                  onClick={() => toggleGlobal(book.id)}
                >
                  {selected ? '✓ ' : '+ '}
                  {book.name} <span className="muted">({book.entryCount})</span>
                </button>
              );
            })}
          </div>

          {hasActiveChat && (
            <div style={{ marginTop: 4, paddingTop: 6, borderTop: '1px solid var(--ink-border)' }}>
              <div className="row" style={{ marginBottom: 4 }}>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  Chat-Linked Extra World(s) ({activeChatIds.length} active for this branch)
                </span>
                {activeChatIds.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={busy}
                    onClick={() => onUpdateChatBooks([])}
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="wi-multiselect-chips">
                {lorebooks.map((book) => {
                  const selected = activeChatIds.includes(book.id);
                  return (
                    <button
                      key={`chat-${book.id}`}
                      type="button"
                      className={`card-tag-chip${selected ? ' active' : ''}`}
                      disabled={busy}
                      title={`Link "${book.name}" to the current chat branch only`}
                      onClick={() => toggleChat(book.id)}
                    >
                      {selected ? '✓ ' : '+ '}
                      {book.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {mergeOpen && (
            <div className="wi-merge-box">
              <strong style={{ fontSize: 12 }}>Merge Selected Lorebooks into One</strong>
              <div className="wi-multiselect-chips">
                {lorebooks.map((book) => {
                  const checked = mergeIds.includes(book.id);
                  return (
                    <label key={`m-${book.id}`} className="st-setting-check">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setMergeIds((prev) =>
                            e.target.checked ? [...prev, book.id] : prev.filter((x) => x !== book.id),
                          );
                        }}
                      />
                      <span>
                        {book.name} ({book.entryCount})
                      </span>
                    </label>
                  );
                })}
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 160 }}
                  placeholder="Merged lorebook name..."
                  value={mergeName}
                  onChange={(e) => setMergeName(e.target.value)}
                />
                <label className="st-setting-check">
                  <input
                    type="checkbox"
                    checked={mergeActivate}
                    onChange={(e) => setMergeActivate(e.target.checked)}
                  />
                  <span>Activate globally</span>
                </label>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  disabled={merging || mergeIds.length < 2 || !mergeName.trim()}
                  onClick={async () => {
                    setMerging(true);
                    try {
                      const ok = await onMergeBooks(mergeIds, mergeName.trim(), mergeActivate);
                      if (ok) {
                        setMergeOpen(false);
                        setMergeIds([]);
                      }
                    } finally {
                      setMerging(false);
                    }
                  }}
                >
                  {merging ? 'Merging…' : `Merge ${mergeIds.length} Books`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
