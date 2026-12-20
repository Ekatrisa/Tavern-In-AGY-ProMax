import React, { useEffect, useRef, useState } from 'react';
import type { SensitiveWordFilterConfig } from '../core/types';

export interface SensitiveFilterPreviewResult {
  filteredText: string;
  hitCount: number;
  matchedWords: string[];
  activeWordCount: number;
  builtInCount: number;
}

interface SensitiveFilterSettingsProps {
  config?: SensitiveWordFilterConfig;
  onSave: (patch: Partial<SensitiveWordFilterConfig>, toast?: string) => Promise<void>;
  onPreview: (
    text: string,
    draftConfig: Partial<SensitiveWordFilterConfig>,
  ) => Promise<SensitiveFilterPreviewResult | null>;
}

const DEFAULT_CFG: SensitiveWordFilterConfig = {
  enabled: false,
  useBuiltInWords: true,
  customWordsText: '',
  excludeWordsText: '',
  injectHint: true,
};

export function SensitiveFilterSettings({
  config: rawConfig,
  onSave,
  onPreview,
}: SensitiveFilterSettingsProps) {
  const cfg: SensitiveWordFilterConfig = {
    enabled: rawConfig?.enabled ?? DEFAULT_CFG.enabled,
    useBuiltInWords: rawConfig?.useBuiltInWords ?? DEFAULT_CFG.useBuiltInWords,
    customWordsText: rawConfig?.customWordsText ?? DEFAULT_CFG.customWordsText,
    excludeWordsText: rawConfig?.excludeWordsText ?? DEFAULT_CFG.excludeWordsText,
    injectHint: rawConfig?.injectHint ?? DEFAULT_CFG.injectHint,
  };

  const [expanded, setExpanded] = useState(cfg.enabled);
  const [busy, setBusy] = useState(false);
  const [customDraft, setCustomDraft] = useState(cfg.customWordsText);
  const [excludeDraft, setExcludeDraft] = useState(cfg.excludeWordsText);
  const [previewInput, setPreviewInput] = useState('Sample text with 高潮 and test terms for Bopomofo preview.');
  const [previewRes, setPreviewRes] = useState<SensitiveFilterPreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setCustomDraft(cfg.customWordsText);
  }, [cfg.customWordsText]);

  useEffect(() => {
    setExcludeDraft(cfg.excludeWordsText);
  }, [cfg.excludeWordsText]);

  const applyPatch = async (patch: Partial<SensitiveWordFilterConfig>, toast?: string) => {
    setBusy(true);
    try {
      await onSave(patch, toast);
    } finally {
      setBusy(false);
    }
  };

  const runPreview = async () => {
    setPreviewing(true);
    try {
      const res = await onPreview(previewInput, {
        ...cfg,
        customWordsText: customDraft,
        excludeWordsText: excludeDraft,
      });
      if (res) setPreviewRes(res);
    } finally {
      setPreviewing(false);
    }
  };

  const handleImportTxt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const merged = customDraft.trim() ? `${customDraft.trim()}\n${text.trim()}` : text.trim();
    setCustomDraft(merged);
    await applyPatch({ customWordsText: merged }, `Imported word list: ${file.name}`);
  };

  const handleExportTxt = () => {
    const content = customDraft.trim();
    if (!content) return;
    const blob = new Blob([content + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bopomofo-custom-words.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const hasUnsavedText =
    customDraft !== cfg.customWordsText || excludeDraft !== cfg.excludeWordsText;

  return (
    <div className="card-box">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong>Bopomofo Sensitive Word Filter</strong>
          <span
            className="muted"
            style={{
              fontSize: 11,
              padding: '1px 6px',
              borderRadius: 4,
              border: '1px solid var(--border)',
              color: cfg.enabled ? 'var(--accent)' : undefined,
            }}
          >
            {cfg.enabled ? 'Enabled' : 'Disabled'}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-xs"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Collapse' : 'Configure'}
        </button>
      </div>

      <p className="muted" style={{ margin: '6px 0 0', fontSize: 12, lineHeight: 1.5 }}>
        After prompt assembly, converts matched Chinese sensitive terms across the prompt (user input, history, character card, World Info, and preset) into Taiwan Bopomofo (e.g. <code>ㄍㄠ ㄔㄠˊ</code>), while preserving <code>&lt;update&gt;</code> and HTML/XML tags. Local chat logs and side-pane display remain unchanged.
      </p>

      {expanded && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={cfg.enabled}
              disabled={busy}
              onChange={(e) => {
                const enabled = e.currentTarget.checked;
                void applyPatch(
                  { enabled },
                  enabled ? 'Bopomofo sensitive word filter enabled' : 'Bopomofo sensitive word filter disabled',
                );
              }}
            />
            <span>Enable Bopomofo sensitive word filter (applied to full assembled prompt)</span>
          </label>

          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={cfg.useBuiltInWords}
              disabled={busy}
              onChange={(e) => {
                const useBuiltInWords = e.currentTarget.checked;
                void applyPatch({ useBuiltInWords }, 'Updated built-in word list toggle');
              }}
            />
            <span>Use built-in compact word list (single-char &amp; select two-char terms)</span>
          </label>

          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={cfg.injectHint}
              disabled={busy}
              onChange={(e) => {
                const injectHint = e.currentTarget.checked;
                void applyPatch({ injectHint }, 'Updated Bopomofo reading hint toggle');
              }}
            />
            <span>Attach lightweight Bopomofo reading hint when triggered (helps the model understand naturally)</span>
          </label>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                Custom word list (one per line; supports <code>term=custom_bopomofo</code> overrides, <code>#</code> for comments)
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.csv,text/plain"
                  style={{ display: 'none' }}
                  onChange={handleImportTxt}
                />
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Import .txt
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={!customDraft.trim()}
                  onClick={handleExportTxt}
                >
                  Export .txt
                </button>
              </div>
            </div>
            <textarea
              rows={4}
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              placeholder={'# One term per line; use term=bopomofo for polyphone overrides:\ncustom_term\n重逢=ㄔㄨㄥˊ ㄈㄥˊ'}
              style={{ width: '100%', boxSizing: 'border-box', fontFamily: 'monospace', fontSize: 12 }}
            />
          </div>

          <div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
              Exclude allowlist (exempt terms from the built-in list, one per line)
            </div>
            <textarea
              rows={2}
              value={excludeDraft}
              onChange={(e) => setExcludeDraft(e.target.value)}
              placeholder={'# One term per line to exempt'}
              style={{ width: '100%', boxSizing: 'border-box', fontFamily: 'monospace', fontSize: 12 }}
            />
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy || !hasUnsavedText}
              onClick={() =>
                void applyPatch(
                  { customWordsText: customDraft, excludeWordsText: excludeDraft },
                  'Sensitive word list and allowlist saved',
                )
              }
            >
              {busy ? 'Saving…' : hasUnsavedText ? 'Save Word Lists' : 'Saved'}
            </button>
          </div>

          <div
            style={{
              borderTop: '1px solid var(--border)',
              paddingTop: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="muted" style={{ fontSize: 12 }}>Live Conversion Preview</span>
              <button
                type="button"
                className="btn btn-xs"
                disabled={previewing || !previewInput.trim()}
                onClick={() => void runPreview()}
              >
                {previewing ? 'Converting…' : 'Test Conversion'}
              </button>
            </div>
            <textarea
              rows={2}
              value={previewInput}
              onChange={(e) => setPreviewInput(e.target.value)}
              placeholder="Enter sample text to preview Bopomofo conversion…"
              style={{ width: '100%', boxSizing: 'border-box', fontSize: 12 }}
            />
            {previewRes && (
              <div
                style={{
                  background: 'var(--bg-elevated, rgba(0,0,0,0.04))',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: '8px 10px',
                  fontSize: 12,
                  lineHeight: 1.6,
                }}
              >
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {previewRes.filteredText}
                </div>
                <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                  Active entries: {previewRes.activeWordCount} (built-in {previewRes.builtInCount}) · Hits: {' '}
                  {previewRes.hitCount}
                  {previewRes.matchedWords.length > 0
                    ? ` (${previewRes.matchedWords.join(', ')})`
                    : ''}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
