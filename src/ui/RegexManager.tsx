import React, { useEffect, useId, useRef, useState } from 'react';
import type { RegexScript } from '../core/types';
import { RegexRuleEditor, type RegexRulePatch } from './RegexRuleEditor';

export interface RegexSummary {
  index: number;
  scriptName: string;
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  minDepth: number | null;
  maxDepth: number | null;
  isSectionHeader: boolean;
}

export type RegexImportMode = 'replace' | 'append';
export type RegexMutation =
  | { action: 'clear' }
  | { action: 'delete'; index: number }
  | { action: 'toggle'; index: number; disabled: boolean };

interface Props {
  title: string;
  rules: RegexSummary[];
  disabled: boolean;
  revision?: string;
  pendingImport?: { fileName: string; count: number };
  onPickFile: (file: File) => void;
  onImport: (mode: RegexImportMode) => void;
  onCancelImport: () => void;
  onManage: (mutation: RegexMutation) => void;
  loadRule: (index: number, revision: string) => Promise<RegexScript>;
  saveRule: (index: number, revision: string, patch: RegexRulePatch) => Promise<void>;
}

interface Confirmation {
  mutation: Extract<RegexMutation, { action: 'clear' | 'delete' }>;
  message: string;
  revision?: string;
}

export function RegexManager({
  title, rules, disabled, revision, pendingImport, onPickFile, onImport, onCancelImport, onManage, loadRule, saveRule,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [editing, setEditing] = useState<{ index: number; title: string; revision: string } | null>(null);

  useEffect(() => {
    if (confirmation && confirmation.revision === revision) dialog.current?.showModal();
    else dialog.current?.close();
  }, [confirmation, revision]);

  const enabledCount = rules.filter(rule => !rule.disabled && !rule.isSectionHeader).length;

  return (
    <div className="regex-manager">
      <div className="regex-manager-header">
        <button
          type="button"
          className="section-header regex-manager-title"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(value => !value)}
        >
          <span className="st-prompt-name" title={title}>{open ? '▾' : '▸'} {title}</span>
          <span className="muted" title="Enabled / Total (including sections)">{enabledCount}/{rules.length}</span>
        </button>
        <div className="regex-manager-actions">
          <button type="button" className="btn btn-xs" disabled={disabled} onClick={() => fileInput.current?.click()}>
            + Import Regex JSON
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            disabled={disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) onPickFile(file);
            }}
          />
          <button
            type="button"
            className="btn btn-xs btn-danger"
            disabled={disabled || rules.length === 0}
            onClick={() => setConfirmation({
              mutation: { action: 'clear' },
              message: `Clear all ${rules.length} regex scripts in "${title}"?`,
              revision,
            })}
          >
            Clear
          </button>
        </div>
      </div>

      {pendingImport && (
        <div className="regex-import-choice" role="group" aria-label="Import Mode">
          <div>Detected regex file <strong>{pendingImport.fileName}</strong> ({pendingImport.count} scripts). Currently {rules.length} scripts here.</div>
          <div className="regex-manager-actions">
            <button type="button" className="btn btn-xs" disabled={disabled} onClick={() => { setOpen(true); onImport('append'); }}>
              Append
            </button>
            <button type="button" className="btn btn-xs btn-danger" disabled={disabled} onClick={() => { setOpen(true); onImport('replace'); }}>
              Replace
            </button>
            <button type="button" className="btn btn-xs" disabled={disabled} onClick={onCancelImport}>Cancel</button>
          </div>
        </div>
      )}

      <div id={listId} hidden={!open}>
        {rules.length === 0 ? (
          <div className="muted">No regex scripts yet.</div>
        ) : (
          <div className="st-prompt-list">
            {rules.map(rule => {
              const mode = rule.markdownOnly && !rule.promptOnly ? 'Display Only'
                : rule.promptOnly && !rule.markdownOnly ? 'Prompt Only' : 'Both';
              const hasDepth = rule.minDepth !== null || rule.maxDepth !== null;
              return (
                <div key={rule.index} className={`st-prompt-row regex-rule-row${rule.isSectionHeader ? ' regex-section-row' : rule.disabled ? ' disabled' : ''}`}>
                  <div className="st-prompt-left">
                    {!rule.isSectionHeader && <span className="st-star" aria-hidden="true">⌘</span>}
                    <span className="st-prompt-name" title={rule.scriptName}>{rule.scriptName}</span>
                    {!rule.isSectionHeader && (
                      <>
                        <span className="badge">{mode}</span>
                        {hasDepth && <span className="badge">Depth {rule.minDepth ?? 0}–{rule.maxDepth ?? '∞'}</span>}
                      </>
                    )}
                  </div>
                  <div className="st-prompt-right">
                    {!rule.isSectionHeader && (
                      <label className="st-switch">
                        <input
                          type="checkbox"
                          aria-label={`Enable ${rule.scriptName}`}
                          checked={!rule.disabled}
                          disabled={disabled}
                          onChange={event => onManage({ action: 'toggle', index: rule.index, disabled: !event.currentTarget.checked })}
                        />
                        <span className="st-slider" />
                      </label>
                    )}
                    <button
                      type="button"
                      className="btn btn-xs"
                      aria-label={`Edit ${rule.scriptName || `Regex #${rule.index + 1}`}`}
                      aria-haspopup="dialog"
                      disabled={disabled || !revision}
                      onClick={() => {
                        if (revision) setEditing({ index: rule.index, title: rule.scriptName || `Regex #${rule.index + 1}`, revision });
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      aria-label={`Delete ${rule.scriptName}`}
                      disabled={disabled}
                      onClick={() => setConfirmation({
                        mutation: { action: 'delete', index: rule.index },
                        message: `Delete "${rule.scriptName}"?`,
                        revision,
                      })}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {editing && (
        <RegexRuleEditor
          {...editing}
          currentRevision={revision}
          disabled={disabled}
          loadRule={loadRule}
          saveRule={saveRule}
          onClose={() => setEditing(null)}
        />
      )}

      <dialog ref={dialog} aria-label="Confirm Regex Action" className="helper-notice regex-confirm-dialog" onClose={() => setConfirmation(null)}>
        <p>{confirmation?.message}</p>
        <div className="regex-manager-actions">
          <button type="button" className="btn" autoFocus onClick={() => dialog.current?.close()}>Cancel</button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={disabled || confirmation?.revision !== revision}
            onClick={() => {
              dialog.current?.close();
              if (confirmation && confirmation.revision === revision) onManage(confirmation.mutation);
            }}
          >
            {confirmation?.mutation.action === 'clear' ? 'Confirm Clear' : 'Confirm Delete'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
