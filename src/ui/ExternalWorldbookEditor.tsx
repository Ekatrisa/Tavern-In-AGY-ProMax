import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { estimateTokens, formatTokenCount } from '../core/tokenizer';
import { recalculateOrdersAfterMove } from '../core/world-info-utils';
import type { NativeWorldInfo } from './world-info';
import {
  applyEntryDraft,
  entryDraft,
  formatPositionBadge,
  hasEntryChanges,
  WorldbookEntryEditor,
  type EntryDraft,
  type EntryEdit,
  type WorldbookSnapshot,
} from './WorldbookEntryEditor';

interface Props {
  bookName: string;
  summary: string;
  active: boolean;
  open: boolean;
  outletNames?: string[];
  onToggle: () => void;
  load: () => Promise<WorldbookSnapshot>;
  save: (document: NativeWorldInfo, revision: string) => Promise<string>;
  children: React.ReactNode;
}

function readEntryOrder(entry: NativeWorldInfo['entries'][string]): number {
  const n = Number(entry.order ?? entry.insertion_order ?? 100);
  return Number.isFinite(n) ? n : 100;
}

export function ExternalWorldbookEditor({
  bookName,
  summary,
  active,
  open,
  outletNames,
  onToggle,
  load,
  save,
  children,
}: Props) {
  const panelId = useId();
  const entryFormId = useId();
  const loadRef = useRef(load);
  loadRef.current = load;
  const loadRequest = useRef(0);
  const savePending = useRef(false);
  const [snapshot, setSnapshot] = useState<WorldbookSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState('');
  const [editing, setEditing] = useState<EntryEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const [entrySearch, setEntrySearch] = useState('');
  const dirty = hasEntryChanges(editing);
  const retainDraft = useRef(false);
  retainDraft.current = dirty || saving;

  // Always auto-sort World Info entries by numeric Insertion Order ascending,
  // with full-content search matching titles, primary/secondary keywords, outlets, AND body content!
  const sortedEntries = useMemo(() => {
    if (!snapshot) return [];
    const q = entrySearch.trim().toLowerCase();
    return Object.entries(snapshot.document.entries)
      .map(([key, entry], idx) => ({ key, entry, idx, order: readEntryOrder(entry) }))
      .filter(({ entry }) => {
        if (!q) return true;
        const keys = Array.isArray(entry.key) ? entry.key.join(' ') : '';
        const secKeys = Array.isArray(entry.keysecondary) ? entry.keysecondary.join(' ') : '';
        const hay = `${entry.comment ?? ''} ${keys} ${secKeys} ${entry.content ?? ''} ${entry.outletName ?? ''}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.idx - b.idx));
  }, [snapshot, entrySearch]);

  const loadEntries = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setReadError('');
    try {
      const next = await loadRef.current();
      if (request !== loadRequest.current) return;
      setSnapshot(next);
      setEditing(null);
      setConflict(false);
      setSaved(false);
      setSaveError('');
    } catch (error) {
      if (request === loadRequest.current) setReadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    if (!retainDraft.current) void loadEntries();
    else setLoading(false);
    return () => { loadRequest.current += 1; };
  }, [open, loadEntries]);

  function updateDraft(patch: Partial<EntryDraft>) {
    setEditing((current) => current && { ...current, draft: { ...current.draft, ...patch } });
    setSaved(false);
  }

  async function saveEntry() {
    if (!editing || !snapshot || !dirty || conflict || loading || savePending.current) return;
    const entry = applyEntryDraft(snapshot.document.entries[editing.key], editing);
    // Keep document entries sorted by numeric order immediately on edit
    const mergedEntries = Object.entries({ ...snapshot.document.entries, [editing.key]: entry })
      .map(([k, e], idx) => ({ k, e, idx, order: readEntryOrder(e) }))
      .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.idx - b.idx));
    const document: NativeWorldInfo = {
      ...snapshot.document,
      entries: Object.fromEntries(mergedEntries.map((x) => [x.k, x.e])),
    };
    savePending.current = true;
    setSaving(true);
    setSaveError('');
    try {
      const revision = await save(document, snapshot.revision);
      const draft = entryDraft(entry);
      setSnapshot({ document, revision });
      setEditing({ key: editing.key, initial: draft, draft });
      setSaved(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setConflict(message.includes('世界书已被其他操作修改'));
      setSaveError(message || 'Failed to save World Info');
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  }

  async function handleReorderDrop(targetKey: string) {
    if (!dragKey || dragKey === targetKey || !snapshot || dirty || saving || loading || savePending.current) {
      setDragKey(null);
      setDropKey(null);
      return;
    }
    const ordered = [...sortedEntries];
    const fromIdx = ordered.findIndex((x) => x.key === dragKey);
    const toIdx = ordered.findIndex((x) => x.key === targetKey);
    setDragKey(null);
    setDropKey(null);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

    const [moved] = ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, moved);

    // Recalculate numeric Insertion Order so sorting by Order keeps the exact dragged position
    const nextOrders = recalculateOrdersAfterMove(ordered, toIdx);
    const nextEntries: NativeWorldInfo['entries'] = {};
    ordered.forEach((item, i) => {
      const orderVal = nextOrders[i];
      nextEntries[item.key] = {
        ...item.entry,
        order: orderVal,
        ...(item.entry.insertion_order !== undefined ? { insertion_order: orderVal } : {}),
      };
    });

    const document: NativeWorldInfo = { ...snapshot.document, entries: nextEntries };
    savePending.current = true;
    setSaving(true);
    setSaveError('');
    try {
      const revision = await save(document, snapshot.revision);
      setSnapshot({ document, revision });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setConflict(message.includes('世界书已被其他操作修改'));
      setSaveError(message || 'Failed to reorder World Info');
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  }

  const retry = (
    <div className="worldbook-feedback">
      {readError && <span role="alert">Load failed: {readError}</span>}
      {conflict && <span role="alert">World Info was modified by another operation.{dirty && ' Your draft has been kept.'}</span>}
      <button type="button" className="btn btn-xs" disabled={loading} onClick={() => void loadEntries()}>
        {loading ? 'Loading…' : conflict && dirty ? 'Discard Draft & Reload' : 'Reload'}
      </button>
    </div>
  );

  const canDrag = !loading && !saving && !dirty && !editing && !entrySearch.trim();

  return (
    <div className="worldbook-editor">
      <div className={`st-prompt-row${active ? '' : ' disabled'}`}>
        <button type="button" className="st-prompt-left worldbook-disclosure" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
          <span className="st-star" aria-hidden="true">{open ? '▾' : '▸'}</span>
          <span className="worldbook-disclosure-text">
            <span className="st-prompt-name" title={bookName}>{bookName}</span>
            <span className="muted">{summary}</span>
          </span>
        </button>
        <div className="st-prompt-right">{children}</div>
      </div>
      <div id={panelId} hidden={!open}>
        {open && (
          <div className="st-prompt-list worldbook-entry-list">
            {loading && !editing && <span className="muted" role="status">Loading World Info…</span>}
            {!editing && (readError || conflict) && retry}
            {snapshot && !loading && Object.keys(snapshot.document.entries).length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <input
                  className="input"
                  style={{ flex: 1, fontSize: 12, padding: '3px 7px' }}
                  placeholder="🔍 Search entries by title, keywords, outlet, or full content…"
                  value={entrySearch}
                  onChange={(e) => setEntrySearch(e.target.value)}
                />
                {entrySearch && (
                  <button type="button" className="btn btn-xs" onClick={() => setEntrySearch('')}>
                    Clear
                  </button>
                )}
              </div>
            )}
            {!loading && !readError && snapshot && sortedEntries.length === 0 && (
              <span className="muted">
                {entrySearch.trim() ? 'No entries match your search.' : 'This lorebook has no entries.'}
              </span>
            )}
            {snapshot && (!loading || editing) && sortedEntries.map(({ key, entry, order }) => {
              const selected = editing?.key === key;
              const isDropTarget = dropKey === key && dragKey !== key;
              const title = typeof entry.comment === 'string' && entry.comment ? entry.comment : `Entry #${String(entry.uid ?? key)}`;
              const ext =
                entry.extensions && typeof entry.extensions === 'object' && !Array.isArray(entry.extensions)
                  ? (entry.extensions as Record<string, unknown>)
                  : {};
              const posBadge = formatPositionBadge(
                ext.position !== undefined && ext.position !== null ? ext.position : entry.position,
                ext.depth !== undefined ? ext.depth : entry.depth,
                ext.outlet_name ?? ext.outletName ?? entry.outletName ?? entry.outlet_name,
              );
              const tokens = estimateTokens(typeof entry.content === 'string' ? entry.content : '');
              const isDisabled = entry.disable === true;
              const isConstant = entry.constant === true;
              const dotClass = isDisabled ? 'wi-dot off' : isConstant ? 'wi-dot blue' : 'wi-dot green';
              return (
                <div
                  key={key}
                  draggable={canDrag}
                  onDragStart={(e) => {
                    if (!canDrag) return;
                    setDragKey(key);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragOver={(e) => {
                    if (!canDrag) return;
                    e.preventDefault();
                    setDropKey(key);
                  }}
                  onDragLeave={() => {
                    if (dropKey === key) setDropKey(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleReorderDrop(key);
                  }}
                  onDragEnd={() => {
                    setDragKey(null);
                    setDropKey(null);
                  }}
                >
                  <button
                    type="button"
                    className={`st-prompt-row worldbook-entry-toggle${isDisabled ? ' disabled' : ''}${isDropTarget ? ' st-drop-target' : ''}`}
                    aria-expanded={selected}
                    aria-controls={selected ? entryFormId : undefined}
                    disabled={loading || saving || dirty}
                    onClick={() => {
                      if (selected) {
                        setEditing(null);
                        return;
                      }
                      const draft = entryDraft(entry);
                      setEditing({ key, initial: draft, draft });
                      setSaved(false);
                      setSaveError('');
                    }}
                  >
                    <span className="st-prompt-left">
                      {canDrag && <span className="st-drag-handle" title="Drag to reorder">⋮⋮</span>}
                      <span className="st-star" aria-hidden="true">{selected ? '▾' : '▸'}</span>
                      <span className={dotClass} title={isDisabled ? 'Disabled' : isConstant ? 'Constant (Blue)' : 'Keyword (Green)'} />
                      <span className="st-prompt-name" title={title}>{title}</span>
                    </span>
                    <span className="st-prompt-right" style={{ gap: 5 }}>
                      <span className="badge">{posBadge}</span>
                      <span className="badge st-wi-tok">{formatTokenCount(tokens)}</span>
                      <span className="muted" style={{ fontSize: 11 }}>#{order}</span>
                    </span>
                  </button>
                  {selected && (
                    <WorldbookEntryEditor
                      id={entryFormId}
                      draft={editing.draft}
                      outletNames={outletNames}
                      dirty={dirty}
                      loading={loading}
                      saving={saving}
                      saved={saved}
                      conflict={conflict}
                      feedback={conflict ? retry : saveError && <div role="alert" className="worldbook-feedback">Save failed: {saveError}</div>}
                      onChange={updateDraft}
                      onSave={() => void saveEntry()}
                      onClose={() => setEditing(null)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
