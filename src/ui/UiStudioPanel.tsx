import React, { useEffect, useState } from 'react';
import {
  BUILT_IN_UI_THEMES,
  UI_SELECTOR_GUIDE_MD,
} from '../core/ui-studio-themes';
import type { UiStudioConfig } from '../core/types';

interface Props {
  config: UiStudioConfig;
  busy?: boolean;
  onUpdate: (patch: Partial<UiStudioConfig>) => Promise<void>;
}

async function copyGuideToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback for sandboxed webview
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function UiStudioPanel({ config, busy, onUpdate }: Props) {
  const [cssDraft, setCssDraft] = useState(config.customCss);
  const [newPresetName, setNewPresetName] = useState('');
  const [copiedGuide, setCopiedGuide] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setCssDraft(config.customCss);
  }, [config.customCss]);

  const activeBuiltIn = BUILT_IN_UI_THEMES.find((t) => t.id === config.activeThemeId);
  const activeCustom = config.savedPresets.find((p) => p.id === config.activeThemeId);
  const cssDirty = cssDraft !== config.customCss;

  return (
    <div className="st-settings-panel" style={{ gap: 8, marginTop: 8 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <strong style={{ fontSize: 12.5 }}>🎨 Custom UI &amp; HTML Template Studio</strong>
        <button
          type="button"
          className={`btn btn-xs${copiedGuide ? ' btn-primary' : ''}`}
          title="Copy complete Markdown cheat-sheet of all .tis-* classes, data-section attributes, and prose selectors to paste into any AI chat"
          onClick={async () => {
            const ok = await copyGuideToClipboard(UI_SELECTOR_GUIDE_MD);
            if (ok) {
              setCopiedGuide(true);
              window.setTimeout(() => setCopiedGuide(false), 2000);
            }
          }}
        >
          {copiedGuide ? '✓ Copied UI Selector Guide!' : '📋 Copy UI Selector Guide for AI'}
        </button>
      </div>

      {/* Theme Preset Switcher */}
      <label className="st-setting-field">
        <span>Active Frontend Theme Preset</span>
        <div className="row" style={{ gap: 5 }}>
          <select
            className="input"
            style={{ flex: 1 }}
            disabled={busy || saving}
            value={config.activeThemeId}
            onChange={(e) => void onUpdate({ activeThemeId: e.target.value })}
          >
            <optgroup label="Built-In Themes">
              {BUILT_IN_UI_THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </optgroup>
            {config.savedPresets.length > 0 && (
              <optgroup label="Saved Custom Themes">
                {config.savedPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    ★ {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          {activeCustom && (
            <button
              type="button"
              className="btn btn-xs btn-danger"
              disabled={busy || saving}
              title={`Delete custom theme "${activeCustom.name}"`}
              onClick={() =>
                void onUpdate({
                  activeThemeId: BUILT_IN_UI_THEMES[0].id,
                  savedPresets: config.savedPresets.filter((p) => p.id !== activeCustom.id),
                })
              }
            >
              Delete
            </button>
          )}
        </div>
      </label>

      {activeBuiltIn && (
        <div className="muted" style={{ fontSize: 11 }}>
          {activeBuiltIn.description}
        </div>
      )}

      {/* Normalize Legacy Inline Styles toggle */}
      <label
        className="st-setting-check"
        title="Strips old regex inline style='...' attributes inside <internal_states> so older messages adopt the active frontend theme while preserving Pop-in Graphics"
      >
        <input
          type="checkbox"
          disabled={busy || saving}
          checked={config.normalizeLegacyInlineStyles}
          onChange={(e) => void onUpdate({ normalizeLegacyInlineStyles: e.target.checked })}
        />
        <span>Normalize Legacy Inline Styles in &lt;internal_states&gt;</span>
      </label>

      {/* Live Custom CSS Editor */}
      <label className="st-setting-field">
        <span>Live Custom CSS (applies instantly — no rebuild required)</span>
        <textarea
          className="textarea"
          style={{
            fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
            fontSize: 11.5,
            minHeight: 110,
          }}
          placeholder="/* Paste custom CSS from an AI assistant here to reskin .tis-internal-states, .tis-section[data-section='npc'], .story-paper, etc. */"
          value={cssDraft}
          disabled={busy || saving}
          onChange={(e) => setCssDraft(e.target.value)}
        />
      </label>

      <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>
        <button
          type="button"
          className="btn btn-xs btn-primary"
          disabled={!cssDirty || busy || saving}
          onClick={async () => {
            setSaving(true);
            try {
              await onUpdate({ customCss: cssDraft });
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? 'Applying…' : 'Apply CSS'}
        </button>
        {config.customCss.trim() && (
          <button
            type="button"
            className="btn btn-xs"
            disabled={busy || saving}
            onClick={async () => {
              setCssDraft('');
              await onUpdate({ customCss: '' });
            }}
          >
            Reset Custom CSS
          </button>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 4, alignItems: 'center' }}>
          <input
            type="text"
            className="input"
            style={{ width: 145, padding: '2px 6px', fontSize: 11.5 }}
            placeholder="Custom preset name..."
            value={newPresetName}
            disabled={busy || saving}
            onChange={(e) => setNewPresetName(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-xs"
            disabled={!newPresetName.trim() || !cssDraft.trim() || busy || saving}
            title="Save current Custom CSS as a reusable theme preset"
            onClick={async () => {
              const name = newPresetName.trim();
              if (!name || !cssDraft.trim()) return;
              const id = `custom-${Date.now().toString(36)}`;
              const nextPresets = [...config.savedPresets, { id, name, css: cssDraft }];
              setSaving(true);
              try {
                await onUpdate({
                  savedPresets: nextPresets,
                  activeThemeId: id,
                  customCss: '',
                });
                setNewPresetName('');
                setCssDraft('');
              } finally {
                setSaving(false);
              }
            }}
          >
            + Save Preset
          </button>
        </div>
      </div>
    </div>
  );
}
