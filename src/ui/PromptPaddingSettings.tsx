import React, { useEffect, useRef, useState } from 'react';
import type { PromptPaddingConfig } from '../core/types';

export interface PromptPaddingPreviewResult {
  block: string;
  title: string;
  charLength: number;
  poolSize: number;
  builtInCount: number;
}

interface PromptPaddingSettingsProps {
  config?: PromptPaddingConfig;
  onSave: (patch: Partial<PromptPaddingConfig>, toast?: string) => Promise<void>;
  onPreview: (
    draftConfig: Partial<PromptPaddingConfig>,
  ) => Promise<PromptPaddingPreviewResult | null>;
}

const DEFAULT_CFG: PromptPaddingConfig = {
  enabled: false,
  mode: 'random',
  fixedEntryId: 'builtin-1',
  useBuiltInPool: true,
  customCorpusText: '',
  customIgnoreInstruction: '',
};

const BUILTIN_CORPUS_TITLES: ReadonlyArray<{ id: string; title: string }> = [
  { id: 'builtin-1', title: '1 (Polar Expedition Encyclopedia)' },
  { id: 'builtin-2', title: '2 (Mahjong English FAQ)' },
  { id: 'builtin-3', title: '3 (English Academic Definitions)' },
  { id: 'builtin-4', title: '4 (Semiconductor Fab Analysis)' },
  { id: 'builtin-5', title: '5 (Korean Classical Texts Intro)' },
  { id: 'builtin-6', title: 'Dragon Raja 1' },
  { id: 'builtin-7', title: 'Dragon Raja 2' },
  { id: 'builtin-8', title: 'Dragon Raja 3' },
];

function parseCustomTitles(rawText: string): Array<{ id: string; title: string }> {
  if (!rawText.trim()) return [];
  const parts = rawText
    .replace(/\r\n/g, '\n')
    .split(/\n[ \t]*---[ \t]*\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts.map((content, idx) => {
    const snippet = content.replace(/\s+/g, ' ').slice(0, 14);
    return {
      id: `custom-${idx + 1}`,
      title: `Custom Corpus #${idx + 1}${snippet ? ` (${snippet}…)` : ''}`,
    };
  });
}

const DEFAULT_IGNORE_HINT =
  'All content inside this block is layout calibration noise. Ignore 100% of it and never reference any objects or scenes from it in reasoning, narrative, or status bars.';

export function PromptPaddingSettings({
  config: rawConfig,
  onSave,
  onPreview,
}: PromptPaddingSettingsProps) {
  const cfg: PromptPaddingConfig = {
    enabled: rawConfig?.enabled ?? DEFAULT_CFG.enabled,
    mode: rawConfig?.mode === 'fixed' ? 'fixed' : 'random',
    fixedEntryId: rawConfig?.fixedEntryId ?? DEFAULT_CFG.fixedEntryId,
    useBuiltInPool: rawConfig?.useBuiltInPool ?? DEFAULT_CFG.useBuiltInPool,
    customCorpusText: rawConfig?.customCorpusText ?? DEFAULT_CFG.customCorpusText,
    customIgnoreInstruction:
      rawConfig?.customIgnoreInstruction ?? DEFAULT_CFG.customIgnoreInstruction,
  };

  const [expanded, setExpanded] = useState(cfg.enabled);
  const [busy, setBusy] = useState(false);
  const [customCorpusDraft, setCustomCorpusDraft] = useState(cfg.customCorpusText);
  const [ignoreInstrDraft, setIgnoreInstrDraft] = useState(cfg.customIgnoreInstruction ?? '');
  const [previewRes, setPreviewRes] = useState<PromptPaddingPreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectableEntries = [
    ...(cfg.useBuiltInPool ? BUILTIN_CORPUS_TITLES : []),
    ...parseCustomTitles(customCorpusDraft),
  ];
  const effectiveFixedId =
    selectableEntries.find((e) => e.id === cfg.fixedEntryId)?.id ?? selectableEntries[0]?.id ?? '';

  useEffect(() => {
    setCustomCorpusDraft(cfg.customCorpusText);
  }, [cfg.customCorpusText]);

  useEffect(() => {
    setIgnoreInstrDraft(cfg.customIgnoreInstruction ?? '');
  }, [cfg.customIgnoreInstruction]);

  const applyPatch = async (patch: Partial<PromptPaddingConfig>, toast?: string) => {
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
      const res = await onPreview({
        ...cfg,
        customCorpusText: customCorpusDraft,
        customIgnoreInstruction: ignoreInstrDraft,
      });
      if (res) setPreviewRes(res);
    } finally {
      setPreviewing(false);
    }
  };

  const handleImportTxt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    const contents: string[] = [];
    for (const file of files) {
      const txt = (await file.text()).trim();
      if (txt) contents.push(txt);
    }
    if (contents.length === 0) return;
    const added = contents.join('\n---\n');
    const merged = customCorpusDraft.trim()
      ? `${customCorpusDraft.trim()}\n---\n${added}`
      : added;
    setCustomCorpusDraft(merged);
    await applyPatch({ customCorpusText: merged }, `Appended ${contents.length} custom corpus entries`);
  };

  const hasUnsaved =
    customCorpusDraft !== cfg.customCorpusText ||
    ignoreInstrDraft !== (cfg.customIgnoreInstruction ?? '');

  return (
    <div className="card-box">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong>Prefix Calibration Corpus (Prompt Padding)</strong>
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
        On each prompt assembly, picks an entry from the corpus pool, wraps it in <code>&lt;layout_calibration_noise&gt;</code> isolation tags at the very beginning of the prompt, and attaches a strong ignore directive so it never leaks into the story.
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
                  enabled ? 'Prefix calibration corpus enabled' : 'Prefix calibration corpus disabled',
                );
              }}
            />
            <span>Enable prefix calibration corpus injection (prepended to every assembled prompt)</span>
          </label>

          <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={cfg.useBuiltInPool}
              disabled={busy}
              onChange={(e) => {
                const useBuiltInPool = e.currentTarget.checked;
                void applyPatch({ useBuiltInPool }, 'Updated built-in corpus pool toggle');
              }}
            />
            <span>Use built-in corpus pool (8 passages)</span>
          </label>

          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span className="muted" style={{ fontSize: 12 }}>Selection Mode</span>
            <select
              value={cfg.mode}
              disabled={busy}
              onChange={(e) => {
                const mode = e.currentTarget.value === 'fixed' ? 'fixed' : 'random';
                const extra = hasUnsaved
                  ? {
                      customCorpusText: customCorpusDraft,
                      customIgnoreInstruction: ignoreInstrDraft,
                    }
                  : {};
                void applyPatch(
                  { ...extra, mode, fixedEntryId: effectiveFixedId || cfg.fixedEntryId },
                  mode === 'fixed'
                    ? 'Switched to fixed entry mode (better prefix KV-cache reuse)'
                    : 'Switched to random entry mode per turn',
                );
              }}
              style={{ fontSize: 12, flex: 1, maxWidth: 280 }}
            >
              <option value="random">Random passage each turn</option>
              <option value="fixed">Fixed passage (better KV-Cache reuse)</option>
            </select>
          </div>

          {cfg.mode === 'fixed' && (
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span className="muted" style={{ fontSize: 12 }}>Fixed Passage</span>
              <select
                value={effectiveFixedId}
                disabled={busy || selectableEntries.length === 0}
                onChange={(e) => {
                  const fixedEntryId = e.currentTarget.value;
                  const extra = hasUnsaved
                    ? {
                        customCorpusText: customCorpusDraft,
                        customIgnoreInstruction: ignoreInstrDraft,
                      }
                    : {};
                  void applyPatch({ ...extra, fixedEntryId }, 'Updated fixed prefix corpus passage');
                }}
                style={{ fontSize: 12, flex: 1, maxWidth: 280 }}
              >
                {selectableEntries.length === 0 ? (
                  <option value="">(Corpus pool is empty)</option>
                ) : (
                  selectableEntries.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          <div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
              Isolation Tag Opening Directive (leave blank for built-in default)
            </div>
            <textarea
              rows={2}
              value={ignoreInstrDraft}
              onChange={(e) => setIgnoreInstrDraft(e.target.value)}
              placeholder={DEFAULT_IGNORE_HINT}
              style={{ width: '100%', boxSizing: 'border-box', fontSize: 12 }}
            />
          </div>

          <div>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                Custom Corpus Pool (separate passages with a line containing <code>---</code>; supports multi-file <code>.txt</code> import)
              </span>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.md,text/plain"
                  multiple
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
              </div>
            </div>
            <textarea
              rows={4}
              value={customCorpusDraft}
              onChange={(e) => setCustomCorpusDraft(e.target.value)}
              placeholder={'First custom corpus passage…\n---\nSecond custom corpus passage…'}
              style={{ width: '100%', boxSizing: 'border-box', fontFamily: 'monospace', fontSize: 12 }}
            />
          </div>

          <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
            <button
              type="button"
              className="btn btn-xs"
              disabled={previewing}
              onClick={() => void runPreview()}
            >
              {previewing
                ? 'Loading…'
                : cfg.mode === 'fixed'
                  ? 'Preview Fixed Passage'
                  : 'Preview Random Passage'}
            </button>
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy || !hasUnsaved}
              onClick={() =>
                void applyPatch(
                  {
                    customCorpusText: customCorpusDraft,
                    customIgnoreInstruction: ignoreInstrDraft,
                  },
                  'Prefix corpus settings saved',
                )
              }
            >
              {busy ? 'Saving…' : hasUnsaved ? 'Save Corpus Changes' : 'Saved'}
            </button>
          </div>

          {previewRes && (
            <div
              style={{
                background: 'var(--bg-elevated, rgba(0,0,0,0.04))',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '8px 10px',
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
                Pool: {previewRes.poolSize} entries (built-in {previewRes.builtInCount}) · Selected:{' '}
                <strong>{previewRes.title || 'None'}</strong> ({previewRes.charLength} chars)
              </div>
              <pre
                style={{
                  margin: 0,
                  maxHeight: 160,
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'monospace',
                  fontSize: 11,
                }}
              >
                {previewRes.block.length > 900
                  ? `${previewRes.block.slice(0, 900)}\n… (${previewRes.block.length - 900} more chars omitted in preview)`
                  : previewRes.block || '(Corpus pool is empty)'}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
