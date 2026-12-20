import React, { useId, useRef, useState } from 'react';
import { isHelperScriptImportJson, parseHelperScriptImportJson } from '../core/tavern-helper-compat';

interface GlobalHelper {
  id: string;
  index: number;
  name: string;
  enabled: boolean;
  contentHash: string;
}

interface Props {
  scripts: GlobalHelper[];
  busy: boolean;
  onImport: (file: File) => Promise<boolean>;
  onToggle: (script: GlobalHelper, enabled: boolean) => void;
  onDelete: (script: GlobalHelper) => void;
}

// A standalone file can contain folders or legacy tuples. Never activate new
// code merely because the author marked it enabled, even on an ID match.
export function prepareGlobalHelperImport(text: string, filename: string): string {
  const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!isHelperScriptImportJson(raw)) throw new Error('Please select a standalone helper script JSON, not a preset or regex file.');
  const items = parseHelperScriptImportJson(raw, filename.replace(/\.json$/i, ''), { preserveMissingId: true });
  return JSON.stringify(items.map(script => ({ ...script, enabled: false })));
}

export function GlobalHelperManager({ scripts, busy, onImport, onToggle, onDelete }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<File | GlobalHelper | null>(null);
  const deleting = pending && 'index' in pending ? pending : null;
  const stillCurrent = !deleting || scripts.some(s => s.id === deleting.id && s.contentHash === deleting.contentHash);
  return (
    <div className="regex-manager">
      <div className="regex-manager-header">
        <button type="button" className="section-header regex-manager-title" aria-expanded={open}
          aria-controls={listId} onClick={() => setOpen(!open)}>
          <span className="st-prompt-name">{open ? '▾' : '▸'} Global Helper Scripts</span>
          <span className="muted">{scripts.filter(s => s.enabled).length}/{scripts.length}</span>
        </button>
        <button type="button" className="btn btn-xs" disabled={busy} onClick={() => input.current?.click()}>
          + Import Helper JSON
        </button>
        <input ref={input} type="file" accept=".json,application/json" hidden disabled={busy}
          onChange={e => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) setPending(file);
          }} />
      </div>
      {pending && (
        <div className="regex-import-choice" role="group" aria-label="Confirm Global Helper Action">
          <div>{deleting
            ? stillCurrent ? `Remove "${deleting.name}" from all characters?` : 'Script list changed. Please select again.'
            : `Import "${pending.name}"? Matching IDs (or names when ID is absent) will be updated. Imported scripts are disabled by default.`}</div>
          <div className="regex-manager-actions">
            <button type="button" className="btn btn-xs" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
            <button type="button" className={`btn btn-xs${deleting ? ' btn-danger' : ''}`} disabled={busy || !stillCurrent}
              onClick={async () => {
                setPending(null);
                if ('index' in pending) onDelete(pending);
                else if (await onImport(pending)) setOpen(true);
              }}>
              {deleting ? 'Confirm Remove' : 'Confirm Import'}
            </button>
          </div>
        </div>
      )}
      <div id={listId} hidden={!open}>
        <div className="muted">Applies to all characters when enabled and can read/modify chat data. Only enable trusted scripts.</div>
        <div className="st-prompt-list">
          {scripts.map(script => (
            <div key={script.id} className={`st-prompt-row regex-rule-row${script.enabled ? '' : ' disabled'}`}>
              <div className="st-prompt-left">
                <span className="st-prompt-name" title={script.name}>{script.name}</span>
              </div>
              <div className="st-prompt-right">
                <label className="st-switch">
                  <input type="checkbox" disabled={busy || !!pending} checked={script.enabled}
                    aria-label={`Enable global helper ${script.name}`} onChange={e => onToggle(script, e.currentTarget.checked)} />
                  <span className="st-slider" />
                </label>
                <button type="button" className="btn btn-xs btn-danger" disabled={busy || !!pending}
                  aria-label={`Remove global helper ${script.name}`} onClick={() => setPending(script)}>Remove</button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
