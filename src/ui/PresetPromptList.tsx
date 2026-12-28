import React, { useState } from 'react';
import { estimateTokens } from '../core/tokenizer';

export interface PresetPromptRowItem {
  identifier: string;
  name: string;
  role: string;
  enabled: boolean;
  marker: boolean;
  isSectionHeader: boolean;
  charLength: number;
  injectionPosition?: number;
  injectionDepth?: number;
  injectionOrder?: number;
  tokens?: number;
}

export interface PresetPromptFullItem {
  identifier: string;
  name: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  marker: boolean;
  injectionPosition: number;
  injectionDepth: number;
  injectionOrder: number;
}

export interface InspectPromptItem {
  name: string;
  role: 'system' | 'user' | 'assistant';
  tokens: number;
  content: string;
  messageId?: number;
}

export interface InspectPromptMarkerResult {
  identifier: string;
  title: string;
  totalTokens: number;
  items: InspectPromptItem[];
}

const DEFAULT_MARKER_LABELS: Record<string, string> = {
  worldInfoBefore: 'Lorebook Before',
  personaDescription: 'Persona Description',
  charDescription: 'Char Description',
  charPersonality: 'Char Personality',
  scenario: 'Scenario',
  worldInfoAfter: 'Lorebook After',
  dialogueExamples: 'Chat Examples',
  chatHistory: 'Chat History',
  aiLoreNotebook: 'AI Lore Notebook',
};

interface Props {
  presetId: string;
  prompts: PresetPromptRowItem[];
  search: string;
  /** Live post-macro / post-regex token counts per prompt identifier from the token report */
  livePromptTokens?: Record<string, number>;
  busy?: boolean;
  onToggle: (identifier: string, enabled: boolean) => void;
  onReorder: (identifiers: string[]) => void;
  onFetchFull: (identifier: string) => Promise<PresetPromptFullItem | null>;
  onSaveEdit: (payload: {
    identifier: string;
    name?: string;
    content?: string;
    role: 'system' | 'user' | 'assistant';
    injectionPosition: number;
    injectionDepth: number;
    injectionOrder: number;
  }) => Promise<boolean>;
  onAddPrompt: (payload: {
    name: string;
    role: 'system' | 'user' | 'assistant';
    content: string;
    injectionPosition: number;
    injectionDepth: number;
    injectionOrder: number;
  }) => Promise<boolean>;
  onDeletePrompt: (identifier: string) => Promise<boolean>;
  onInspectMarker: (identifier: string) => Promise<InspectPromptMarkerResult | null>;
}

export function PresetPromptList({
  prompts,
  search,
  livePromptTokens,
  busy,
  onToggle,
  onReorder,
  onFetchFull,
  onSaveEdit,
  onAddPrompt,
  onDeletePrompt,
  onInspectMarker,
}: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editRole, setEditRole] = useState<'system' | 'user' | 'assistant'>('system');
  const [editPosition, setEditPosition] = useState<number>(0);
  const [editDepth, setEditDepth] = useState<number>(4);
  const [editOrder, setEditOrder] = useState<number>(100);
  const [saving, setSaving] = useState(false);

  // Create new custom prompt form
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<'system' | 'user' | 'assistant'>('system');
  const [newPosition, setNewPosition] = useState<number>(0);
  const [newDepth, setNewDepth] = useState<number>(4);
  const [newOrder, setNewOrder] = useState<number>(100);
  const [newContent, setNewContent] = useState('');

  // Inline delete confirmation (safe in webviews where window.confirm can be blocked)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // SillyTavern-style "Inspect -> Prompt List" modal for pinned 📌 markers
  const [inspectOpen, setInspectOpen] = useState(false);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectData, setInspectData] = useState<InspectPromptMarkerResult | null>(null);
  const [inspectError, setInspectError] = useState('');
  const [expandedInspectIdx, setExpandedInspectIdx] = useState<number | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const query = search.trim().toLowerCase();
  const canDrag = !query && !busy;
  const visiblePrompts = query
    ? prompts.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          p.identifier.toLowerCase().includes(query) ||
          (DEFAULT_MARKER_LABELS[p.identifier] ?? '').toLowerCase().includes(query),
      )
    : prompts;

  async function openInspectModal(item: PresetPromptRowItem) {
    setInspectOpen(true);
    setInspectLoading(true);
    setInspectError('');
    setInspectData(null);
    setExpandedInspectIdx(null);
    try {
      const result = await onInspectMarker(item.identifier);
      if (!result) {
        setInspectError('Select an active Character Card to inspect live assembled prompts.');
      } else {
        setInspectData(result);
        if (result.items.length === 1) setExpandedInspectIdx(0);
      }
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : String(err));
    } finally {
      setInspectLoading(false);
    }
  }

  async function openEditor(item: PresetPromptRowItem, forceSettings = false) {
    if (item.marker && !forceSettings) {
      await openInspectModal(item);
      return;
    }
    if (editingId === item.identifier) {
      setEditingId(null);
      return;
    }
    const full = await onFetchFull(item.identifier);
    if (!full) return;
    setEditingId(full.identifier);
    setEditName(full.name);
    setEditContent(full.content);
    setEditRole(full.role);
    setEditPosition(full.injectionPosition ?? 0);
    setEditDepth(full.injectionDepth ?? (full.identifier === 'aiLoreNotebook' ? 1 : 4));
    setEditOrder(full.injectionOrder ?? 100);
  }

  function handleDrop(targetId: string) {
    if (!dragId || dragId === targetId) {
      setDragId(null);
      setDropTargetId(null);
      return;
    }
    const ids = prompts.map((p) => p.identifier);
    const fromIdx = ids.indexOf(dragId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...ids];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setDragId(null);
    setDropTargetId(null);
    onReorder(next);
  }

  function movePrompt(identifier: string, delta: -1 | 1) {
    const ids = prompts.map((p) => p.identifier);
    const idx = ids.indexOf(identifier);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= ids.length) return;
    const next = [...ids];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    onReorder(next);
  }

  const enabledCount = prompts.filter((p) => p.enabled && !p.isSectionHeader).length;
  const nonHeaderCount = prompts.filter((p) => !p.isSectionHeader).length;

  return (
    <div className="st-prompt-manager">
      <div className="row" style={{ marginBottom: 4 }}>
        <div>
          <strong style={{ fontSize: 12.5 }}>
            Prompts ({enabledCount}/{nonHeaderCount} active)
          </strong>
          <span className="muted" style={{ fontSize: 11, marginLeft: 8 }}>
            {canDrag ? 'Drag to reorder · Click 📌 to inspect' : 'Clear search to drag-reorder'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-xs btn-primary"
          disabled={busy || creating}
          onClick={() => {
            setCreating(true);
            setEditingId(null);
            setNewName('');
            setNewRole('system');
            setNewPosition(0);
            setNewDepth(4);
            setNewOrder(100);
            setNewContent('');
          }}
        >
          + New Prompt
        </button>
      </div>

      {creating && (
        <div className="prompt-inline-editor" style={{ marginBottom: 6, borderTop: '1px solid var(--ink-border-strong)' }}>
          <div className="row">
            <strong style={{ fontSize: 12 }}>New Custom Prompt</strong>
            <button type="button" className="btn btn-xs" onClick={() => setCreating(false)}>
              Cancel
            </button>
          </div>
          <div className="st-prompt-meta-grid">
            <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
              <span>Name</span>
              <input
                className="input"
                autoFocus
                placeholder="e.g. Lorebook Dynamic, Style Guidelines"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <label className="st-setting-field">
              <span>Role</span>
              <select
                className="input"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as 'system' | 'user' | 'assistant')}
              >
                <option value="system">system</option>
                <option value="user">user</option>
                <option value="assistant">assistant</option>
              </select>
            </label>
            <label className="st-setting-field">
              <span>Injection Position</span>
              <select
                className="input"
                value={newPosition}
                onChange={(e) => setNewPosition(Number(e.target.value))}
              >
                <option value={0}>Relative</option>
                <option value={1}>In-Chat @ Depth</option>
              </select>
            </label>
            {newPosition === 1 && (
              <>
                <label className="st-setting-field">
                  <span>Depth</span>
                  <input
                    type="number"
                    className="input"
                    min={0}
                    max={10000}
                    value={newDepth}
                    onChange={(e) => setNewDepth(Math.max(0, parseInt(e.target.value, 10) || 0))}
                  />
                </label>
                <label className="st-setting-field">
                  <span>Order</span>
                  <input
                    type="number"
                    className="input"
                    value={newOrder}
                    onChange={(e) => setNewOrder(parseInt(e.target.value, 10) || 0)}
                  />
                </label>
              </>
            )}
          </div>
          <div className="row">
            <span className="muted">Content (supports macros &amp; <code>{'{{outlet::Name}}'}</code>)</span>
            <span className="muted">~{estimateTokens(newContent)}t</span>
          </div>
          <textarea
            className="textarea"
            style={{ minHeight: 100 }}
            placeholder="Enter prompt text or {{outlet::Dynamic}}..."
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
          />
          <div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
            <button type="button" className="btn btn-xs" disabled={saving} onClick={() => setCreating(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={saving || !newName.trim()}
              onClick={async () => {
                setSaving(true);
                try {
                  const ok = await onAddPrompt({
                    name: newName.trim(),
                    role: newRole,
                    content: newContent,
                    injectionPosition: newPosition,
                    injectionDepth: newDepth,
                    injectionOrder: newOrder,
                  });
                  if (ok) setCreating(false);
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? 'Creating…' : 'Create Prompt'}
            </button>
          </div>
        </div>
      )}

      <div className="st-prompt-list">
        {visiblePrompts.map((item) => {
          const isEditing = editingId === item.identifier;
          const isConfirmingDel = confirmDeleteId === item.identifier;
          const isDropTarget = dropTargetId === item.identifier && dragId !== item.identifier;
          const liveTok =
            livePromptTokens && Object.hasOwn(livePromptTokens, item.identifier)
              ? livePromptTokens[item.identifier]
              : undefined;
          const tok = item.marker
            ? (liveTok ?? 0)
            : liveTok !== undefined
              ? liveTok
              : item.tokens !== undefined
                ? item.tokens
                : item.charLength > 0
                  ? Math.max(1, Math.round(item.charLength / 3.8))
                  : 0;
          const isEditableMarker = item.marker && item.identifier !== 'chatHistory';
          const isInChat = item.identifier !== 'chatHistory' && item.injectionPosition === 1;
          const displayName = item.marker
            ? (item.name?.trim() || DEFAULT_MARKER_LABELS[item.identifier] || item.identifier)
            : item.name;

          if (item.isSectionHeader) {
            return (
              <div
                key={item.identifier}
                draggable={canDrag}
                onDragStart={(e) => {
                  if (!canDrag) return;
                  setDragId(item.identifier);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  if (!canDrag) return;
                  e.preventDefault();
                  setDropTargetId(item.identifier);
                }}
                onDragLeave={() => {
                  if (dropTargetId === item.identifier) setDropTargetId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDrop(item.identifier);
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setDropTargetId(null);
                }}
                className={`st-prompt-row regex-section-row${isDropTarget ? ' st-drop-target' : ''}`}
              >
                <div className="st-prompt-left">
                  {canDrag && <span className="st-drag-handle" title="Drag to reorder">⋮⋮</span>}
                  <span className="st-prompt-name" style={{ fontWeight: 600 }} title={item.identifier}>
                    {item.name}
                  </span>
                </div>
                <div className="st-prompt-right" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 11 }}>Section</span>
                  {isConfirmingDel ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        onClick={async () => {
                          await onDeletePrompt(item.identifier);
                          setConfirmDeleteId(null);
                        }}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        No
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="pencil-btn"
                      title="Delete section header"
                      onClick={() => setConfirmDeleteId(item.identifier)}
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            );
          }

          return (
            <div
              key={item.identifier}
              draggable={canDrag && !isEditing}
              onDragStart={(e) => {
                if (!canDrag || isEditing) return;
                setDragId(item.identifier);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(e) => {
                if (!canDrag) return;
                e.preventDefault();
                setDropTargetId(item.identifier);
              }}
              onDragLeave={() => {
                if (dropTargetId === item.identifier) setDropTargetId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(item.identifier);
              }}
              onDragEnd={() => {
                setDragId(null);
                setDropTargetId(null);
              }}
            >
              <div
                className={`st-prompt-row${item.enabled ? '' : ' disabled'}${isDropTarget ? ' st-drop-target' : ''}`}
              >
                <div
                  className="st-prompt-left"
                  style={{ cursor: 'pointer' }}
                  title={
                    item.marker
                      ? `Click to Inspect active items inside ${displayName}`
                      : `Click to edit "${displayName}" (${item.identifier})`
                  }
                  onClick={() => void openEditor(item)}
                >
                  {canDrag && (
                    <span
                      className="st-drag-handle"
                      title="Drag to reorder"
                      onClick={(e) => e.stopPropagation()}
                    >
                      ⋮⋮
                    </span>
                  )}
                  <span
                    className="st-star"
                    title={
                      item.marker
                        ? isInChat
                          ? `Pinned Marker · In-Chat @ Depth (${item.role} @ ${item.injectionDepth ?? 1}, Order ${item.injectionOrder ?? 100})`
                          : 'Pinned System Marker (click 🔍 to Inspect or ⚙ to set Role / Depth / Order)'
                        : isInChat
                          ? `In-Chat @ Depth (${item.role} @ ${item.injectionDepth ?? 4})`
                          : 'Relative Prompt'
                    }
                  >
                    {item.marker ? (isInChat ? '💉' : '📌') : isInChat ? '💉' : '✳'}
                  </span>
                  <span className="st-prompt-name">
                    {displayName}
                  </span>
                  {isInChat && (
                    <span
                      className="badge st-depth-badge"
                      title={`In-Chat injection: ${item.role} @ Depth ${item.injectionDepth ?? 4}, Order ${item.injectionOrder ?? 100}`}
                    >
                      {item.role} @ {item.injectionDepth ?? 4}
                    </span>
                  )}
                  {item.identifier !== 'chatHistory' && !isInChat && item.role !== 'system' && (
                    <span className="badge">{item.role}</span>
                  )}
                </div>
                <div className="st-prompt-right" style={{ gap: 6 }}>
                  {item.marker ? (
                    <>
                      {isEditableMarker && (
                        <button
                          type="button"
                          className="pencil-btn"
                          title={`Configure Role, Injection Position (Relative vs In-Chat @ Depth), Depth & Order for ${displayName}`}
                          onClick={() => void openEditor(item, true)}
                        >
                          ⚙
                        </button>
                      )}
                      <button
                        type="button"
                        className="pencil-btn"
                        title={`Inspect active ${displayName} prompt list`}
                        onClick={() => void openInspectModal(item)}
                      >
                        🔍
                      </button>
                    </>
                  ) : isConfirmingDel ? (
                    <span className="st-del-confirm">
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        disabled={busy}
                        onClick={async () => {
                          await onDeletePrompt(item.identifier);
                          if (editingId === item.identifier) setEditingId(null);
                          setConfirmDeleteId(null);
                        }}
                      >
                        Del
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        No
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="pencil-btn"
                      disabled={busy}
                      title={`Delete prompt "${displayName}"`}
                      onClick={() => setConfirmDeleteId(item.identifier)}
                    >
                      ✕
                    </button>
                  )}
                  <label className="st-switch">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={item.enabled}
                      onChange={(e) => onToggle(item.identifier, e.target.checked)}
                    />
                    <span className="st-slider" />
                  </label>
                  <span
                    className="st-token-num"
                    title={
                      liveTok !== undefined
                        ? `Active prompt tokens: ${tok.toLocaleString()}`
                        : `Estimated raw tokens: ${tok.toLocaleString()}`
                    }
                  >
                    {tok > 0 ? tok : '-'}
                  </span>
                </div>
              </div>

              {isEditing && (!item.marker || isEditableMarker) && (
                <div className="prompt-inline-editor">
                  <div className="st-prompt-meta-grid">
                    {!item.marker && (
                      <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
                        <span>Name</span>
                        <input
                          className="input"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                        />
                      </label>
                    )}
                    <label className="st-setting-field">
                      <span>Role</span>
                      <select
                        className="input"
                        value={editRole}
                        onChange={(e) =>
                          setEditRole(e.target.value as 'system' | 'user' | 'assistant')
                        }
                      >
                        <option value="system">system</option>
                        <option value="user">user</option>
                        <option value="assistant">assistant</option>
                      </select>
                    </label>
                    <label className="st-setting-field">
                      <span>Injection Position</span>
                      <select
                        className="input"
                        value={editPosition}
                        onChange={(e) => setEditPosition(Number(e.target.value))}
                      >
                        <option value={0}>Relative</option>
                        <option value={1}>In-Chat @ Depth</option>
                      </select>
                    </label>
                    {editPosition === 1 && (
                      <>
                        <label className="st-setting-field">
                          <span>Depth</span>
                          <input
                            type="number"
                            className="input"
                            min={0}
                            max={10000}
                            value={editDepth}
                            onChange={(e) => setEditDepth(Math.max(0, parseInt(e.target.value, 10) || 0))}
                          />
                        </label>
                        <label className="st-setting-field">
                          <span>Order</span>
                          <input
                            type="number"
                            className="input"
                            value={editOrder}
                            onChange={(e) => setEditOrder(parseInt(e.target.value, 10) || 0)}
                          />
                        </label>
                      </>
                    )}
                  </div>
                  {item.marker ? (
                    <div className="muted" style={{ fontSize: 11, lineHeight: 1.45 }}>
                      <strong>Placement tip:</strong> <em>Relative</em> items placed below <code>📌 Chat History</code> append at the very bottom after all Depth-0 prompts. Switch to <strong>In-Chat @ Depth</strong> to place <strong>{displayName}</strong> at an exact Role, Depth (e.g. <code>Depth 1</code> right before the latest user message, or <code>Depth 0</code> right after it), and Order.
                    </div>
                  ) : (
                    <>
                      <div className="row">
                        <span className="muted">
                          Prompt Content (supports <code>{'{{user}}'}</code>, <code>{'{{char}}'}</code>, <code>{'{{persona}}'}</code>, <code>{'{{outlet::Name}}'}</code>, <code>{'{{setvar::k::v}}'}</code>, <code>{'{{getvar::k}}'}</code>)
                        </span>
                        <span className="muted" style={{ flexShrink: 0 }}>
                          ~{estimateTokens(editContent)}t
                        </span>
                      </div>
                      <textarea
                        className="textarea"
                        style={{ minHeight: 130 }}
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                      />
                    </>
                  )}
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {canDrag && (
                        <>
                          <button
                            type="button"
                            className="btn btn-xs"
                            title="Move up in prompt order"
                            onClick={() => movePrompt(item.identifier, -1)}
                          >
                            ↑ Up
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs"
                            title="Move down in prompt order"
                            onClick={() => movePrompt(item.identifier, 1)}
                          >
                            ↓ Down
                          </button>
                        </>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={saving}
                        onClick={() => setEditingId(null)}
                      >
                        Close
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-primary"
                        disabled={saving}
                        onClick={async () => {
                          setSaving(true);
                          try {
                            const ok = await onSaveEdit({
                              identifier: item.identifier,
                              ...(item.marker ? {} : { name: editName, content: editContent }),
                              role: editRole,
                              injectionPosition: editPosition,
                              injectionDepth: editDepth,
                              injectionOrder: editOrder,
                            });
                            if (ok) setEditingId(null);
                          } finally {
                            setSaving(false);
                          }
                        }}
                      >
                        {saving ? 'Saving…' : item.marker ? 'Save Placement' : 'Save Prompt'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* SillyTavern-style "Inspect -> Prompt List" modal for 📌 system markers */}
      {inspectOpen && (
        <div
          className="st-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Inspect Prompt List"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInspectOpen(false);
          }}
        >
          <div className="st-drawer">
            <div className="st-drawer-header">
              <div style={{ minWidth: 0 }}>
                <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Inspect → {inspectData?.title ?? 'Prompt List'}
                </strong>
                {inspectData && (
                  <span className="muted" style={{ fontSize: 11 }}>
                    {inspectData.items.length} active item{inspectData.items.length === 1 ? '' : 's'} · {inspectData.totalTokens.toLocaleString()} tokens (post-regex)
                  </span>
                )}
              </div>
              <button type="button" className="btn btn-xs" onClick={() => setInspectOpen(false)}>
                Close
              </button>
            </div>
            <div className="st-drawer-body">
              {inspectLoading && <div className="muted">Inspecting assembled prompt items…</div>}
              {inspectError && <div className="worldbook-feedback" role="alert">{inspectError}</div>}
              {!inspectLoading && !inspectError && inspectData && inspectData.items.length === 0 && (
                <div className="muted">
                  No active content currently injected for this marker (0 tokens).
                </div>
              )}
              {!inspectLoading && inspectData && inspectData.items.length > 0 && (
                <div className="st-prompt-list">
                  {inspectData.items.map((entry, idx) => {
                    const isExpanded = expandedInspectIdx === idx;
                    return (
                      <div key={`${entry.name}-${idx}`} className="st-inspect-item">
                        <button
                          type="button"
                          className="st-prompt-row worldbook-entry-toggle"
                          aria-expanded={isExpanded}
                          onClick={() => setExpandedInspectIdx(isExpanded ? null : idx)}
                        >
                          <span className="st-prompt-left">
                            <span className="st-star">{isExpanded ? '▾' : '▸'}</span>
                            <span className="st-prompt-name" title={entry.name}>
                              Name: <strong>{entry.name}</strong>
                              {entry.messageId !== undefined ? ` (#${entry.messageId})` : ''}
                            </span>
                          </span>
                          <span className="st-prompt-right" style={{ gap: 6 }}>
                            <span className="badge">Role: {entry.role}</span>
                            <span className="st-token-num">Tokens: {entry.tokens}</span>
                          </span>
                        </button>
                        {isExpanded && (
                          <div className="st-inspect-body">
                            <div className="row" style={{ marginBottom: 4 }}>
                              <span className="muted" style={{ fontSize: 11 }}>
                                Exact post-regex prompt text sent to AI ({entry.content.length} chars · {entry.tokens}t)
                              </span>
                              <button
                                type="button"
                                className="btn btn-xs"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(entry.content);
                                  setCopiedIdx(idx);
                                  window.setTimeout(() => setCopiedIdx((c) => (c === idx ? null : c)), 1500);
                                }}
                              >
                                {copiedIdx === idx ? 'Copied' : 'Copy'}
                              </button>
                            </div>
                            <pre className="st-inspect-pre">{entry.content}</pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
