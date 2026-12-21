import React, { useState } from 'react';
import {
  ANTIGRAVITY_NATIVE_PROFILE_ID,
  type ConnectionProfile,
  type QuickReplyButton,
} from '../core/types';

interface Props {
  buttons: QuickReplyButton[];
  profiles: ConnectionProfile[];
  runningId: string | null;
  hasInputText: boolean;
  canUndo: boolean;
  disabled?: boolean;
  onRun: (button: QuickReplyButton) => void;
  onUndo: () => void;
  onSaveButtons: (next: QuickReplyButton[]) => Promise<void>;
}

export function QuickReplyBar({
  buttons,
  profiles,
  runningId,
  hasInputText,
  canUndo,
  disabled,
  onRun,
  onUndo,
  onSaveButtons,
}: Props) {
  const [manageOpen, setManageOpen] = useState(false);
  const [editing, setEditing] = useState<QuickReplyButton | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);

  const externalProfiles = profiles.filter((p) => p.id !== ANTIGRAVITY_NATIVE_PROFILE_ID);
  const defaultTargetId = externalProfiles[0]?.id ?? profiles[0]?.id ?? 'local-lm-studio';
  const profileNameMap = new Map(profiles.map((p) => [p.id, p.name]));

  const activeButtons = buttons.filter((b) => b.enabled !== false);

  function openNew() {
    setManageOpen(true);
    setIsNew(true);
    setEditing({
      id: `qr-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      label: '✨ New Quick Reply',
      systemPrompt: 'Rewrite the user input clearly while preserving intent. Output ONLY the rewritten text.',
      profileId: defaultTargetId,
      enabled: true,
    });
  }

  async function saveDraft() {
    if (!editing || !editing.label.trim()) return;
    setSaving(true);
    try {
      const cleaned: QuickReplyButton = {
        ...editing,
        label: editing.label.trim(),
        systemPrompt: editing.systemPrompt.trim(),
      };
      const next = isNew
        ? [...buttons, cleaned]
        : buttons.map((b) => (b.id === cleaned.id ? cleaned : b));
      await onSaveButtons(next);
      setEditing(null);
      setIsNew(false);
    } finally {
      setSaving(false);
    }
  }

  async function deleteButton(id: string) {
    const next = buttons.filter((b) => b.id !== id);
    await onSaveButtons(next);
    if (editing?.id === id) setEditing(null);
  }

  return (
    <div className="qr-bar-wrap">
      <div className="qr-bar qr-bar-scroll">
        {activeButtons.map((btn) => {
          const isRunning = runningId === btn.id;
          const targetName = profileNameMap.get(btn.profileId) ?? btn.profileId;
          return (
            <button
              key={btn.id}
              type="button"
              className={`btn btn-xs qr-pill${isRunning ? ' is-running' : ''}`}
              disabled={disabled || Boolean(runningId) || !hasInputText}
              title={`Send ONLY the current input box text to "${targetName}" and replace in-place`}
              onClick={() => onRun(btn)}
            >
              {isRunning ? '… ' : ''}
              {btn.label}
            </button>
          );
        })}

        {canUndo && (
          <button
            type="button"
            className="btn btn-xs qr-pill"
            disabled={Boolean(runningId)}
            title="Restore input box text before last Quick Reply transform"
            onClick={onUndo}
          >
            ↩ Undo
          </button>
        )}

        <div className="qr-bar-controls">
          <button
            type="button"
            className="btn btn-xs"
            title="Add a new Quick Reply / Vibe translator button"
            onClick={openNew}
          >
            +
          </button>
          <button
            type="button"
            className={`btn btn-xs${manageOpen ? ' btn-primary' : ''}`}
            title="Edit Quick Reply buttons, system prompts, and target Connection Profiles"
            onClick={() => {
              setManageOpen((v) => !v);
              setEditing(null);
            }}
          >
            ✎
          </button>
        </div>
      </div>

      {manageOpen && (
        <div className="qr-manager">
          <div className="row">
            <strong style={{ fontSize: 12 }}>Quick Replies (Input Transforms)</strong>
            <div style={{ display: 'flex', gap: 4 }}>
              <button type="button" className="btn btn-xs btn-primary" onClick={openNew}>
                + Add Button
              </button>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  setManageOpen(false);
                  setEditing(null);
                }}
              >
                Done
              </button>
            </div>
          </div>

          <div className="st-prompt-list">
            {buttons.map((btn) => (
              <div key={btn.id} className="st-prompt-row" style={{ padding: '4px 8px' }}>
                <div className="st-prompt-left">
                  <span className="st-prompt-name" style={{ fontSize: 12 }}>{btn.label}</span>
                  <span className="badge" title="Target Connection Profile">
                    {profileNameMap.get(btn.profileId) ?? btn.profileId}
                  </span>
                </div>
                <div className="st-prompt-right" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      setIsNew(false);
                      setEditing({ ...btn });
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs btn-danger"
                    onClick={() => void deleteButton(btn.id)}
                  >
                    Del
                  </button>
                </div>
              </div>
            ))}
          </div>

          {editing && (
            <div className="st-settings-panel">
              <div className="st-settings-grid">
                <label className="st-setting-field">
                  <span>Button Label</span>
                  <input
                    className="input"
                    value={editing.label}
                    onChange={(e) => setEditing({ ...editing, label: e.target.value })}
                  />
                </label>
                <label className="st-setting-field">
                  <span>Target Connection Profile</span>
                  <select
                    className="input"
                    value={editing.profileId}
                    onChange={(e) => setEditing({ ...editing, profileId: e.target.value })}
                  >
                    {externalProfiles.length === 0 && (
                      <option value={editing.profileId}>Add an external/local profile in Connections tab</option>
                    )}
                    {externalProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.modelId || p.type})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="st-setting-field" style={{ gridColumn: '1 / -1' }}>
                  <span>System Prompt (sent ONLY with the current chat input box text)</span>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 74 }}
                    value={editing.systemPrompt}
                    onChange={(e) => setEditing({ ...editing, systemPrompt: e.target.value })}
                  />
                </label>
              </div>
              <div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
                <button type="button" className="btn btn-xs" onClick={() => setEditing(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  disabled={saving || !editing.label.trim()}
                  onClick={() => void saveDraft()}
                >
                  {saving ? 'Saving…' : 'Save Button'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
