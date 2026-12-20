import React, { useEffect, useId, useRef, useState } from 'react';
import type { RegexScript } from '../core/types';

export type RegexRulePatch = Partial<Omit<RegexScript, 'id' | 'strictPlacement'>>;

interface Props {
  index: number;
  revision: string;
  currentRevision?: string;
  title: string;
  disabled: boolean;
  loadRule: (index: number, revision: string) => Promise<RegexScript>;
  saveRule: (index: number, revision: string, patch: RegexRulePatch) => Promise<void>;
  onClose: () => void;
}

type Destination = 'both' | 'display' | 'prompt';

function toDraft(rule: RegexScript) {
  const destination: Destination = rule.markdownOnly && !rule.promptOnly ? 'display'
    : rule.promptOnly && !rule.markdownOnly ? 'prompt' : 'both';
  return {
    scriptName: rule.scriptName,
    findRegex: rule.findRegex,
    replaceString: rule.replaceString,
    disabled: rule.disabled,
    placement: rule.placement ?? [],
    trimStrings: rule.trimStrings ?? [],
    runOnEdit: Boolean(rule.runOnEdit),
    substituteRegex: rule.substituteRegex ?? 0,
    minDepth: rule.minDepth?.toString() ?? '',
    maxDepth: rule.maxDepth?.toString() ?? '',
    destination,
  };
}

type Draft = ReturnType<typeof toDraft>;

const plainFields = ['scriptName', 'findRegex', 'replaceString', 'disabled', 'runOnEdit', 'substituteRegex'] as const;
const placements = [[1, 'User Input'], [2, 'AI Output'], [3, 'Slash Commands (ST)'], [5, 'World Info (ST)'], [6, 'Reasoning (ST)']] as const;

function readDepth(value: string, label: string) {
  if (!value.trim()) return null;
  const depth = Number(value);
  if (!Number.isInteger(depth)) throw new Error(`${label} must be an integer or left empty.`);
  return depth;
}

function buildPatch(initial: Draft, draft: Draft): RegexRulePatch {
  const patch: RegexRulePatch = Object.fromEntries(
    plainFields.filter(field => initial[field] !== draft[field]).map(field => [field, draft[field]]),
  );
  if (draft.placement.length !== initial.placement.length || draft.placement.some((code, index) => code !== initial.placement[index])) {
    patch.placement = draft.placement;
  }
  if (draft.trimStrings.length !== initial.trimStrings.length || draft.trimStrings.some((text, index) => text !== initial.trimStrings[index])) {
    patch.trimStrings = draft.trimStrings;
  }
  if (draft.destination !== initial.destination) {
    patch.markdownOnly = draft.destination === 'display';
    patch.promptOnly = draft.destination === 'prompt';
  }
  if (draft.minDepth !== initial.minDepth) patch.minDepth = readDepth(draft.minDepth, 'Min Depth');
  if (draft.maxDepth !== initial.maxDepth) patch.maxDepth = readDepth(draft.maxDepth, 'Max Depth');
  if (patch.scriptName !== undefined && !patch.scriptName.trim()) throw new Error('Script Name cannot be empty.');
  return patch;
}

function isRevisionError(message: string) {
  return message.includes('正则列表已经变更');
}

export function RegexRuleEditor({ index, revision, currentRevision, title, disabled, loadRule, saveRule, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const loadRef = useRef(loadRule);
  loadRef.current = loadRule;
  const headingId = useId();
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<RegexScript | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const savePending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const stale = currentRevision !== revision || isRevisionError(loadError) || isRevisionError(saveError);
  const initial = loaded ? toDraft(loaded) : null;

  let patch: RegexRulePatch | undefined;
  let validationError = '';
  if (initial && draft) {
    try {
      patch = buildPatch(initial, draft);
    } catch (error) {
      validationError = error instanceof Error ? error.message : String(error);
    }
  }
  const dirty = Boolean(validationError || (patch && Object.keys(patch).length));

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    void loadRef.current(index, revision).then(rule => {
      if (cancelled) return;
      setLoaded(rule);
      setDraft(toDraft(rule));
    }).catch(error => {
      if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [index, revision, retry]);

  useEffect(() => {
    if (loaded) nameInput.current?.focus();
  }, [loaded]);

  function update(changes: Partial<Draft>) {
    setDraft(current => current && { ...current, ...changes });
    if (!stale) setSaveError('');
  }

  function changePlacement(code: number, checked: boolean) {
    if (!draft || !initial) return;
    const selected = new Set(draft.placement);
    if (checked) selected.add(code);
    else selected.delete(code);
    update({ placement: [
      ...initial.placement.filter(value => selected.has(value)),
      ...Array.from(selected).filter(value => !initial.placement.includes(value)),
    ] });
  }

  async function save() {
    if (disabled || stale || !dirty || savePending.current) return;
    if (!patch) {
      setSaveError(validationError);
      return;
    }
    savePending.current = true;
    setSaving(true);
    setSaveError('');
    try {
      await saveRule(index, revision, patch);
      dialog.current?.close();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  }

  const extraPlacements = [...new Set(initial?.placement ?? [])].filter(value => !placements.some(([code]) => code === value));
  const sourceOptions: ReadonlyArray<readonly [number, string]> = [...placements, ...extraPlacements.map(code => [code, `Placement ${code}`] as const)];

  return (
    <dialog
      ref={dialog}
      aria-labelledby={headingId}
      className="helper-notice regex-confirm-dialog regex-rule-dialog"
      onClose={onClose}
      onCancel={event => { if (dirty || saving) event.preventDefault(); }}
    >
      <h2 id={headingId} title={title}>Edit Regex · {title}</h2>
      {loading && <div className="muted" role="status">Loading script…</div>}
      {loadError && !stale && (
        <div className="regex-rule-feedback" role="alert">
          Load failed: {loadError}
          <button type="button" className="btn btn-xs" disabled={loading} onClick={() => setRetry(value => value + 1)}>Retry</button>
        </div>
      )}
      {draft && initial && (
        <fieldset className="regex-rule-fields" disabled={saving}>
          <label>Script Name<input ref={nameInput} className="input" value={draft.scriptName} onChange={event => update({ scriptName: event.currentTarget.value })} /></label>
          <label>Find Regex<textarea className="textarea regex-find-field" rows={2} spellCheck={false} value={draft.findRegex} onChange={event => update({ findRegex: event.currentTarget.value })} /></label>
          {!draft.findRegex.trim() && <span className="muted">When Find Regex is empty, this entry acts as a section header.</span>}
          <label>Replace With<textarea className="textarea" rows={4} spellCheck={false} value={draft.replaceString} onChange={event => update({ replaceString: event.currentTarget.value })} /></label>
          <div className="regex-rule-options">
            <label className="regex-rule-check"><input type="checkbox" checked={!draft.disabled} onChange={event => update({ disabled: !event.currentTarget.checked })} /> Enabled</label>
            <label className="regex-rule-destination">
              Target
              <select className="input" value={draft.destination} onChange={event => update({ destination: event.currentTarget.value as Destination })}>
                <option value="both">Display &amp; Prompt</option>
                <option value="display">Alter Display Only</option>
                <option value="prompt">Alter Outgoing Prompt Only</option>
              </select>
            </label>
          </div>
          <fieldset className="regex-rule-group">
            <legend>Affects</legend>
            <div className="regex-rule-options">
              {sourceOptions.map(([code, label]) => (
                <label key={code} className="regex-rule-check">
                  <input type="checkbox" checked={draft.placement.includes(code)} onChange={event => changePlacement(code, event.currentTarget.checked)} /> {label}
                </label>
              ))}
            </div>
            {draft.placement.length === 0 && (
              <div className="muted">{!loaded?.strictPlacement && initial.placement.length === 0 ? 'Inherits legacy behavior and matches all sources.' : 'No source selected; this script will not run.'}</div>
            )}
          </fieldset>
          <details className="regex-rule-advanced">
            <summary>Depth, Trim Out &amp; Macros</summary>
            <div className="regex-rule-fields">
              <div className="regex-rule-depths">
                <label>Min Depth<input className="input" inputMode="numeric" value={draft.minDepth} placeholder="Unlimited" onChange={event => update({ minDepth: event.currentTarget.value })} /></label>
                <label>Max Depth<input className="input" inputMode="numeric" value={draft.maxDepth} placeholder="Unlimited" onChange={event => update({ maxDepth: event.currentTarget.value })} /></label>
              </div>
              <label>
                Macros in Find Regex
                <select className="input" value={draft.substituteRegex} onChange={event => update({ substituteRegex: Number(event.currentTarget.value) })}>
                  <option value={0}>Don&apos;t substitute</option>
                  <option value={1}>Substitute (raw)</option>
                  <option value={2}>Substitute (escaped)</option>
                  {![0, 1, 2].includes(initial.substituteRegex) && <option value={initial.substituteRegex}>Original value {initial.substituteRegex}</option>}
                </select>
              </label>
              <label className="regex-rule-check"><input type="checkbox" checked={draft.runOnEdit} onChange={event => update({ runOnEdit: event.currentTarget.checked })} /> Run on Edit (SillyTavern compat)</label>
              <fieldset className="regex-rule-group">
                <legend>Trim Out</legend>
                {draft.trimStrings.map((text, trimIndex) => (
                  <div className="regex-trim-row" key={trimIndex}>
                    <textarea className="textarea regex-trim-field" aria-label={`Trim string ${trimIndex + 1}`} rows={1} spellCheck={false} value={text} onChange={event => update({ trimStrings: draft.trimStrings.map((value, position) => position === trimIndex ? event.currentTarget.value : value) })} />
                    <button type="button" className="btn btn-xs btn-danger" aria-label={`Delete trim string ${trimIndex + 1}`} onClick={() => update({ trimStrings: draft.trimStrings.filter((_, position) => position !== trimIndex) })}>Delete</button>
                  </div>
                ))}
                <button type="button" className="btn btn-xs" onClick={() => update({ trimStrings: [...draft.trimStrings, ''] })}>Add Trim String</button>
              </fieldset>
            </div>
          </details>
        </fieldset>
      )}
      <div className="regex-rule-footer">
        {stale ? (
          <div className="regex-rule-feedback" role="alert">Regex list changed.{dirty && ' You can still copy your draft.'} Close, refresh the list, and reopen this script.</div>
        ) : saveError && <div className="regex-rule-feedback" role="alert">Save failed: {saveError}</div>}
        <div className="regex-rule-actions">
          <button type="button" className="btn" disabled={saving} onClick={() => dialog.current?.close()}>{dirty ? 'Discard' : 'Close'}</button>
          <button type="button" className="btn btn-primary" disabled={disabled || !dirty || loading || saving || stale} onClick={() => void save()}>{saving ? 'Saving…' : 'Save Regex'}</button>
        </div>
      </div>
    </dialog>
  );
}
