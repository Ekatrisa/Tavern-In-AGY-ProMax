import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { estimateTokens, formatTokenCount } from '../core/tokenizer';
import { formatKeywordList, parseKeywordList } from '../core/world-info-utils';
import type { NativeWorldInfo } from './world-info';

export interface WorldbookSnapshot {
  document: NativeWorldInfo;
  revision: string;
}

type NativeEntry = NativeWorldInfo['entries'][string];

export const WI_POSITION_OPTIONS: Array<{ value: number; label: string; short: string }> = [
  { value: 0, label: 'Before Char Defs (↑Char)', short: '↑Char' },
  { value: 1, label: 'After Char Defs (↓Char)', short: '↓Char' },
  { value: 5, label: 'Before Example Messages (↑EM)', short: '↑EM' },
  { value: 6, label: 'After Example Messages (↓EM)', short: '↓EM' },
  { value: 2, label: "Before Author's Note (↑AN)", short: '↑AN' },
  { value: 3, label: "After Author's Note (↓AN)", short: '↓AN' },
  { value: 4, label: 'At Depth (@ Depth)', short: '@D' },
  { value: 7, label: 'Outlet ({{outlet::Name}})', short: 'Outlet' },
];

const SELECTIVE_LOGIC_OPTIONS: Array<{ value: 0 | 1 | 2 | 3; label: string }> = [
  { value: 0, label: 'AND ANY' },
  { value: 3, label: 'AND ALL' },
  { value: 2, label: 'NOT ANY' },
  { value: 1, label: 'NOT ALL' },
];

const POSITION_NAME_TO_CODE: Record<string, number> = {
  before_char: 0,
  after_char: 1,
  before_an: 2,
  after_an: 3,
  in_chat: 4,
  at_depth: 4,
  before_example: 5,
  after_example: 6,
  outlet: 7,
};

function readPositionCode(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 7) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (/^[0-7]$/.test(trimmed)) return Number(trimmed);
    if (trimmed in POSITION_NAME_TO_CODE) return POSITION_NAME_TO_CODE[trimmed];
  }
  return 1;
}

function readRoleCode(raw: unknown): 0 | 1 | 2 {
  if (raw === 1 || raw === '1' || raw === 'user') return 1;
  if (raw === 2 || raw === '2' || raw === 'assistant') return 2;
  return 0;
}

export function formatPositionBadge(
  position: unknown,
  depth?: unknown,
  outletName?: unknown,
): string {
  const code = readPositionCode(position);
  if (code === 4) {
    const d = typeof depth === 'number' && Number.isFinite(depth) ? depth : 4;
    return `@D${d}`;
  }
  if (code === 7) {
    const name = typeof outletName === 'string' && outletName.trim() ? outletName.trim() : 'Outlet';
    return `➡️ ${name}`;
  }
  return WI_POSITION_OPTIONS.find((o) => o.value === code)?.short ?? '↓Char';
}

export function entryDraft(entry: NativeEntry) {
  const keywords = (value: unknown) => {
    if (Array.isArray(value)) return formatKeywordList(value.map(String));
    if (typeof value === 'string') return formatKeywordList(parseKeywordList(value));
    return '';
  };
  const ext =
    entry.extensions && typeof entry.extensions === 'object' && !Array.isArray(entry.extensions)
      ? (entry.extensions as Record<string, unknown>)
      : {};
  const position = readPositionCode(
    ext.position !== undefined && ext.position !== null ? ext.position : entry.position,
  );
  const depthRaw =
    typeof ext.depth === 'number'
      ? ext.depth
      : typeof entry.depth === 'number'
        ? entry.depth
        : 4;
  const role = readRoleCode(ext.role !== undefined && ext.role !== null ? ext.role : entry.role);
  const orderRaw = Number(entry.order ?? entry.insertion_order ?? 100);
  const scanRaw = ext.scan_depth ?? ext.scanDepth ?? entry.scanDepth ?? entry.scan_depth;
  const scanDepth =
    typeof scanRaw === 'number' && Number.isFinite(scanRaw) && scanRaw > 0 ? String(scanRaw) : '';
  const logicRaw = Number(
    ext.selectiveLogic ?? ext.selective_logic ?? entry.selectiveLogic ?? entry.selective_logic ?? 0,
  );
  const selectiveLogic: 0 | 1 | 2 | 3 =
    logicRaw === 1 || logicRaw === 2 || logicRaw === 3 ? logicRaw : 0;
  const outletRaw =
    (typeof ext.outlet_name === 'string' && ext.outlet_name.trim() ? ext.outlet_name : undefined) ??
    (typeof ext.outletName === 'string' && ext.outletName.trim() ? ext.outletName : undefined) ??
    (typeof entry.outletName === 'string' && entry.outletName.trim() ? entry.outletName : undefined) ??
    (typeof entry.outlet_name === 'string' && entry.outlet_name.trim() ? entry.outlet_name : undefined);
  const outletName = typeof outletRaw === 'string' ? outletRaw : '';
  const readTriBool = (...vals: unknown[]): 'global' | 'true' | 'false' => {
    for (const v of vals) {
      if (typeof v === 'boolean') return v ? 'true' : 'false';
    }
    return 'global';
  };
  const readNonNegInt = (...vals: unknown[]): number => {
    for (const v of vals) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v);
    }
    return 0;
  };
  const probRaw = ext.probability ?? entry.probability;
  const probability =
    typeof probRaw === 'number' && Number.isFinite(probRaw)
      ? Math.max(0, Math.min(100, Math.round(probRaw)))
      : 100;

  return {
    comment: typeof entry.comment === 'string' ? entry.comment : '',
    content: typeof entry.content === 'string' ? entry.content : '',
    key: keywords(entry.key),
    keysecondary: keywords(entry.keysecondary),
    disable: entry.disable === true,
    constant: entry.constant === true,
    selective: entry.selective === true,
    selectiveLogic,
    position,
    depth: Number.isFinite(depthRaw) ? depthRaw : 4,
    role,
    order: Number.isFinite(orderRaw) ? orderRaw : 100,
    scanDepth,
    outletName,
    caseSensitive: readTriBool(ext.case_sensitive, ext.caseSensitive, entry.caseSensitive, entry.case_sensitive),
    matchWholeWords: readTriBool(ext.match_whole_words, ext.matchWholeWords, entry.matchWholeWords, entry.match_whole_words),
    sticky: readNonNegInt(ext.sticky, entry.sticky),
    cooldown: readNonNegInt(ext.cooldown, entry.cooldown),
    delay: readNonNegInt(ext.delay, entry.delay),
    probability,
  };
}

export type EntryDraft = ReturnType<typeof entryDraft>;

export interface EntryEdit {
  key: string;
  initial: EntryDraft;
  draft: EntryDraft;
}

const entryFields = [
  'comment',
  'content',
  'key',
  'keysecondary',
  'disable',
  'constant',
  'selective',
  'selectiveLogic',
  'position',
  'depth',
  'role',
  'order',
  'scanDepth',
  'outletName',
  'caseSensitive',
  'matchWholeWords',
  'sticky',
  'cooldown',
  'delay',
  'probability',
] as const;

export function hasEntryChanges(edit: EntryEdit | null) {
  return edit !== null && entryFields.some((field) => edit.draft[field] !== edit.initial[field]);
}

export function applyEntryDraft(entry: NativeEntry, { draft, initial }: EntryEdit): NativeEntry {
  const next: NativeEntry = { ...entry };
  const extOrig =
    entry.extensions && typeof entry.extensions === 'object' && !Array.isArray(entry.extensions)
      ? { ...(entry.extensions as Record<string, unknown>) }
      : undefined;
  let extTouched = false;
  const ensureExt = () => {
    extTouched = true;
    return extOrig ?? ((next.extensions as Record<string, unknown> | undefined) ?? {});
  };

  for (const field of entryFields) {
    if (draft[field] === initial[field]) continue;
    if (field === 'key') {
      next.key = parseKeywordList(draft.key);
    } else if (field === 'keysecondary') {
      const parsed = parseKeywordList(draft.keysecondary);
      next.keysecondary = parsed;
      // SillyTavern auto-enables selective filtering whenever Optional Filter has keywords
      next.selective = parsed.length > 0;
    } else if (field === 'scanDepth') {
      const parsed = parseInt(draft.scanDepth.trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        next.scanDepth = parsed;
        if (extOrig) {
          extOrig.scan_depth = parsed;
          extTouched = true;
        }
      } else {
        delete next.scanDepth;
        delete next.scan_depth;
        if (extOrig) {
          delete extOrig.scan_depth;
          delete extOrig.scanDepth;
          extTouched = true;
        }
      }
    } else if (field === 'outletName') {
      const trimmed = draft.outletName.trim();
      if (trimmed) {
        next.outletName = trimmed;
        const ext = ensureExt();
        ext.outlet_name = trimmed;
        next.extensions = ext;
      } else {
        delete next.outletName;
        delete next.outlet_name;
        if (extOrig) {
          delete extOrig.outlet_name;
          delete extOrig.outletName;
          extTouched = true;
        }
      }
    } else if (field === 'order') {
      next.order = draft.order;
      if (next.insertion_order !== undefined) next.insertion_order = draft.order;
    } else if (field === 'caseSensitive') {
      const val = draft.caseSensitive === 'global' ? null : draft.caseSensitive === 'true';
      next.caseSensitive = val;
      if (extOrig) {
        extOrig.case_sensitive = val;
        extTouched = true;
      }
    } else if (field === 'matchWholeWords') {
      const val = draft.matchWholeWords === 'global' ? null : draft.matchWholeWords === 'true';
      next.matchWholeWords = val;
      if (extOrig) {
        extOrig.match_whole_words = val;
        extTouched = true;
      }
    } else if (field === 'sticky' || field === 'cooldown' || field === 'delay') {
      next[field] = Math.max(0, Math.floor(draft[field]));
      if (extOrig) {
        extOrig[field] = next[field];
        extTouched = true;
      }
    } else if (field === 'probability') {
      const prob = Math.max(0, Math.min(100, Math.round(draft.probability)));
      next.probability = prob;
      next.useProbability = prob < 100;
      if (extOrig) {
        extOrig.probability = prob;
        extOrig.useProbability = prob < 100;
        extTouched = true;
      }
    } else if (field === 'position' || field === 'depth' || field === 'role' || field === 'selectiveLogic') {
      next[field] = draft[field];
      if (extOrig) {
        extOrig[field] = draft[field];
        extTouched = true;
      }
    } else {
      next[field] = draft[field];
    }
  }
  if (extOrig && extTouched) {
    next.extensions = extOrig;
  }
  return next;
}

interface EntryEditorProps {
  id?: string;
  draft: EntryDraft;
  outletNames?: string[];
  dirty: boolean;
  loading: boolean;
  saving: boolean;
  saved: boolean;
  conflict: boolean;
  feedback?: React.ReactNode;
  autoFocus?: boolean;
  onChange: (patch: Partial<EntryDraft>) => void;
  onSave: () => void;
  onClose: () => void;
}

export function WorldbookEntryEditor({
  id,
  draft,
  outletNames = [],
  dirty,
  loading,
  saving,
  saved,
  conflict,
  feedback,
  autoFocus,
  onChange,
  onSave,
  onClose,
}: EntryEditorProps) {
  const outletListId = useId();
  const strategy: 'constant' | 'keyword' | 'disabled' = draft.disable
    ? 'disabled'
    : draft.constant
      ? 'constant'
      : 'keyword';

  const setStrategy = (next: 'constant' | 'keyword' | 'disabled') => {
    if (next === 'disabled') onChange({ disable: true });
    else if (next === 'constant') onChange({ disable: false, constant: true });
    else onChange({ disable: false, constant: false });
  };

  return (
    <div id={id} className="prompt-inline-editor worldbook-editor">
      <fieldset className="worldbook-entry-fields" disabled={loading || saving}>
        <label>
          <span>Title / Memo</span>
          <input
            className="input"
            autoFocus={autoFocus}
            value={draft.comment}
            onChange={(event) => onChange({ comment: event.currentTarget.value })}
          />
        </label>

        {/* SillyTavern Strategy Toggle: Constant (Blue) / Keyword (Green) / Disabled */}
        <div className="wi-strategy-row">
          <span className="muted" style={{ fontSize: 11.5 }}>Strategy</span>
          <div className="wi-strategy-group" role="group" aria-label="Trigger Strategy">
            <button
              type="button"
              className={`btn btn-xs wi-strategy-btn${strategy === 'constant' ? ' active-blue' : ''}`}
              onClick={() => setStrategy('constant')}
              title="Constant (Blue): Always active regardless of keywords"
            >
              <span className="wi-dot blue" /> Constant
            </button>
            <button
              type="button"
              className={`btn btn-xs wi-strategy-btn${strategy === 'keyword' ? ' active-green' : ''}`}
              onClick={() => setStrategy('keyword')}
              title="Keyword (Green): Activated when Primary Keywords (and Optional Filter) match"
            >
              <span className="wi-dot green" /> Keyword
            </button>
            <button
              type="button"
              className={`btn btn-xs wi-strategy-btn${strategy === 'disabled' ? ' active-off' : ''}`}
              onClick={() => setStrategy('disabled')}
              title="Disabled: Entry is ignored during World Info scanning"
            >
              <span className="wi-dot off" /> Disabled
            </button>
          </div>
        </div>

        {/* Position, Order, Scan Depth */}
        <div className="st-settings-grid">
          <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
            <span>Position</span>
            <select
              className="input"
              value={draft.position}
              onChange={(event) => onChange({ position: Number(event.currentTarget.value) })}
            >
              {WI_POSITION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>

          {draft.position === 4 && (
            <>
              <label className="st-setting-field">
                <span>Role (@ Depth)</span>
                <select
                  className="input"
                  value={draft.role}
                  onChange={(event) => onChange({ role: Number(event.currentTarget.value) as 0 | 1 | 2 })}
                >
                  <option value={0}>System</option>
                  <option value={1}>User</option>
                  <option value={2}>Assistant</option>
                </select>
              </label>
              <label className="st-setting-field">
                <span>Depth</span>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={10000}
                  value={draft.depth}
                  onChange={(event) =>
                    onChange({ depth: Math.max(0, parseInt(event.currentTarget.value, 10) || 0) })
                  }
                />
              </label>
            </>
          )}

          {draft.position === 7 && (
            <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
              <span>Outlet Name (<code>{`{{outlet::${draft.outletName.trim() || 'Name'}}}`}</code>)</span>
              <input
                className="input"
                list={outletListId}
                placeholder="e.g. Dynamic, WorldState, CharacterNotes"
                value={draft.outletName}
                onChange={(event) => onChange({ outletName: event.currentTarget.value })}
              />
              <datalist id={outletListId}>
                {outletNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </label>
          )}

          <label className="st-setting-field">
            <span>Order</span>
            <input
              type="number"
              className="input"
              value={draft.order}
              onChange={(event) => onChange({ order: parseInt(event.currentTarget.value, 10) || 0 })}
            />
          </label>

          <label className="st-setting-field">
            <span>Scan Depth</span>
            <input
              type="number"
              className="input"
              min={1}
              max={1000}
              placeholder="Book default"
              value={draft.scanDepth}
              onChange={(event) => onChange({ scanDepth: event.currentTarget.value })}
            />
          </label>
        </div>

        {/* SillyTavern 3-Column Comma-Separated Keywords Row: [Primary Keywords] | [Logic] | [Optional Filter] */}
        <div className="wi-keywords-grid">
          <label className="st-setting-field">
            <span>Primary Keywords</span>
            <input
              className="input"
              placeholder="Comma-separated list (supports /regex/i)"
              value={draft.key}
              onChange={(event) => onChange({ key: event.currentTarget.value })}
            />
          </label>
          <label className="st-setting-field">
            <span>Logic</span>
            <select
              className="input"
              aria-label="Secondary keyword logic"
              value={draft.selectiveLogic}
              onChange={(event) =>
                onChange({ selectiveLogic: Number(event.currentTarget.value) as 0 | 1 | 2 | 3 })
              }
            >
              {SELECTIVE_LOGIC_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="st-setting-field">
            <span>Optional Filter</span>
            <input
              className="input"
              placeholder="Comma-separated list (ignored if empty)"
              value={draft.keysecondary}
              onChange={(event) => {
                const val = event.currentTarget.value;
                onChange({ keysecondary: val, selective: parseKeywordList(val).length > 0 });
              }}
            />
          </label>
        </div>

        {/* Use Global overrides & Timed Effects (Sticky / Cooldown / Delay / Trigger %) */}
        <div className="wi-timed-grid">
          <label className="st-setting-field" title="Case-Sensitive matching (Use global inherits Global World Info settings)">
            <span>Case-Sensitive</span>
            <select
              className="input"
              value={draft.caseSensitive}
              onChange={(e) =>
                onChange({ caseSensitive: e.currentTarget.value as 'global' | 'true' | 'false' })
              }
            >
              <option value="global">Use global</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </select>
          </label>
          <label className="st-setting-field" title="Match Whole Words (Use global inherits Global World Info settings)">
            <span>Whole Words</span>
            <select
              className="input"
              value={draft.matchWholeWords}
              onChange={(e) =>
                onChange({ matchWholeWords: e.currentTarget.value as 'global' | 'true' | 'false' })
              }
            >
              <option value="global">Use global</option>
              <option value="true">Yes</option>
              <option value="false">No</option>
            </select>
          </label>
          <label className="st-setting-field" title="Keep active in context for N turns after trigger (0 = off)">
            <span>Sticky (turns)</span>
            <input
              type="number"
              className="input"
              min={0}
              max={999}
              value={draft.sticky}
              onChange={(e) => onChange({ sticky: Math.max(0, parseInt(e.currentTarget.value, 10) || 0) })}
            />
          </label>
          <label className="st-setting-field" title="Block re-trigger for N turns after Sticky expires (0 = off)">
            <span>Cooldown</span>
            <input
              type="number"
              className="input"
              min={0}
              max={999}
              value={draft.cooldown}
              onChange={(e) => onChange({ cooldown: Math.max(0, parseInt(e.currentTarget.value, 10) || 0) })}
            />
          </label>
          <label className="st-setting-field" title="Only allow activation after chat turn N (0 = off)">
            <span>Delay</span>
            <input
              type="number"
              className="input"
              min={0}
              max={9999}
              value={draft.delay}
              onChange={(e) => onChange({ delay: Math.max(0, parseInt(e.currentTarget.value, 10) || 0) })}
            />
          </label>
          <label className="st-setting-field" title="Trigger probability percentage (1–100%)">
            <span>Trigger %</span>
            <input
              type="number"
              className="input"
              min={1}
              max={100}
              value={draft.probability}
              onChange={(e) =>
                onChange({ probability: Math.max(1, Math.min(100, parseInt(e.currentTarget.value, 10) || 100)) })
              }
            />
          </label>
        </div>

        <label>
          <span className="row">
            <span>Content</span>
            <span className="muted">{formatTokenCount(estimateTokens(draft.content))}</span>
          </span>
          <textarea
            className="textarea"
            rows={5}
            value={draft.content}
            onChange={(event) => onChange({ content: event.currentTarget.value })}
          />
        </label>
      </fieldset>
      {feedback}
      {saved && <span className="muted" role="status">Entry saved.</span>}
      <div className="worldbook-entry-actions">
        <button type="button" className="btn btn-xs" disabled={loading || saving} onClick={onClose}>
          {dirty ? 'Cancel' : 'Close'}
        </button>
        <button
          type="button"
          className="btn btn-xs btn-primary"
          disabled={!dirty || loading || saving || conflict}
          onClick={onSave}
        >
          {saving ? 'Saving…' : 'Save Entry'}
        </button>
      </div>
    </div>
  );
}

interface EmbeddedEditorProps {
  id?: string;
  entryKey: string;
  outletNames?: string[];
  load: () => Promise<WorldbookSnapshot>;
  save: (document: NativeWorldInfo, revision: string) => Promise<string>;
  onClose: () => void;
  onDraftStateChange?: (dirtyOrSaving: boolean) => void;
}

export function EmbeddedWorldbookEntryEditor({
  id,
  entryKey,
  outletNames,
  load,
  save,
  onClose,
  onDraftStateChange,
}: EmbeddedEditorProps) {
  const loadRef = useRef(load);
  loadRef.current = load;
  const onDraftStateChangeRef = useRef(onDraftStateChange);
  onDraftStateChangeRef.current = onDraftStateChange;
  const loadRequest = useRef(0);
  const savePending = useRef(false);
  const [snapshot, setSnapshot] = useState<WorldbookSnapshot | null>(null);
  const [editing, setEditing] = useState<EntryEdit | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [conflict, setConflict] = useState(false);
  const dirty = hasEntryChanges(editing);

  const loadEntry = useCallback(async () => {
    const request = ++loadRequest.current;
    setLoading(true);
    setReadError('');
    try {
      const next = await loadRef.current();
      if (request !== loadRequest.current) return;
      if (!Object.hasOwn(next.document.entries, entryKey) || Object.keys(next.document.entries).length !== 1) {
        throw new Error('Loaded data does not match the selected embedded lorebook entry');
      }
      const draft = entryDraft(next.document.entries[entryKey]);
      setSnapshot(next);
      setEditing({ key: entryKey, initial: draft, draft });
      setSaved(false);
      setConflict(false);
      setSaveError('');
    } catch (error) {
      if (request === loadRequest.current) setReadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [entryKey]);

  useEffect(() => {
    void loadEntry();
    return () => { loadRequest.current += 1; };
  }, [loadEntry]);

  useEffect(() => {
    onDraftStateChangeRef.current?.(dirty || saving);
  }, [dirty, saving]);

  useEffect(() => () => { onDraftStateChangeRef.current?.(false); }, []);

  async function saveEntry() {
    if (!editing || editing.key !== entryKey || !snapshot || !dirty || conflict || loading || savePending.current) return;
    const entry = applyEntryDraft(snapshot.document.entries[entryKey], editing);
    const document = { ...snapshot.document, entries: { [entryKey]: entry } };
    savePending.current = true;
    setSaving(true);
    setSaveError('');
    try {
      const revision = await save(document, snapshot.revision);
      const draft = entryDraft(entry);
      setSnapshot({ document, revision });
      setEditing({ key: entryKey, initial: draft, draft });
      setSaved(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setConflict(message.includes('已被其他操作修改'));
      setSaveError(message || 'Failed to save World Info entry');
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <div id={id} className="prompt-inline-editor worldbook-editor">
        {loading && <span className="muted" role="status">Loading entry…</span>}
        {readError && <div className="worldbook-feedback" role="alert">Load failed: {readError}</div>}
        <div className="worldbook-entry-actions">
          <button type="button" className="btn btn-xs" onClick={onClose}>Close</button>
          {readError && <button type="button" className="btn btn-xs" onClick={() => void loadEntry()}>Reload</button>}
        </div>
      </div>
    );
  }

  const feedback = conflict ? (
    <div className="worldbook-feedback">
      <span role="alert">Entry was modified by another operation. Your draft has been kept.</span>
      {readError && <span role="alert">Load failed: {readError}</span>}
      <button type="button" className="btn btn-xs" disabled={loading} onClick={() => void loadEntry()}>
        {loading ? 'Loading…' : 'Discard Draft & Reload'}
      </button>
    </div>
  ) : saveError && <div role="alert" className="worldbook-feedback">Save failed: {saveError}</div>;

  return (
    <WorldbookEntryEditor
      id={id}
      draft={editing.draft}
      outletNames={outletNames}
      dirty={dirty}
      loading={loading}
      saving={saving}
      saved={saved}
      conflict={conflict}
      feedback={feedback}
      autoFocus
      onChange={(patch) => {
        setEditing((current) => current && { ...current, draft: { ...current.draft, ...patch } });
        setSaved(false);
      }}
      onSave={() => void saveEntry()}
      onClose={onClose}
    />
  );
}
