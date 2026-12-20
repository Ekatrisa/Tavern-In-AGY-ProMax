import React, { useMemo, useState } from 'react';
import type { PromptSnapshot, PromptSnapshotSegment } from '../core/types';

export interface PromptItemizationModalProps {
  loading: boolean;
  error?: string | null;
  snapshot: PromptSnapshot | null;
  titleHint?: string;
  onClose: () => void;
}

export function formatRawPromptTranscript(
  segments: ReadonlyArray<PromptSnapshotSegment>,
  includeRoleHeaders: boolean,
): string {
  const nonEmpty = segments.filter((s) => s.content.trim().length > 0);
  if (!includeRoleHeaders) {
    return nonEmpty.map((s) => s.content).join('\n\n');
  }
  return nonEmpty
    .map((s) => `[${s.role.toUpperCase()}]\n${s.content}`)
    .join('\n\n');
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand for sandboxed iframes without Clipboard API permission
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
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

const CATEGORY_COLORS = {
  system_preset: '#4e9af1',
  character: '#a78bfa',
  world_info: '#34d399',
  chat_history: '#f59e0b',
  depth_an: '#f472b6',
} as const;

function fmtNum(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString('en-US');
}

export function PromptItemizationModal({
  loading,
  error,
  snapshot,
  titleHint,
  onClose,
}: PromptItemizationModalProps) {
  const [viewMode, setViewMode] = useState<'itemization' | 'transcript'>('itemization');
  const [includeRoleHeaders, setIncludeRoleHeaders] = useState(true);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const fullTranscriptText = useMemo(() => {
    if (!snapshot) return '';
    return formatRawPromptTranscript(snapshot.segments, includeRoleHeaders);
  }, [snapshot, includeRoleHeaders]);

  const handleCopyFullPrompt = async () => {
    if (!fullTranscriptText) return;
    const ok = await copyTextToClipboard(fullTranscriptText);
    if (ok) {
      setCopiedNotice(true);
      window.setTimeout(() => setCopiedNotice(false), 1800);
    }
  };

  const summary = snapshot?.summary;
  const total = summary?.totalTokens ?? 0;
  const effectiveCtx =
    summary
      ? (summary.effectiveContextSize ?? Math.max(0, summary.contextSize - summary.maxResponseTokens))
      : 0;
  const pct = (value: number) => (total > 0 ? ((value / total) * 100).toFixed(1) : '0.0');
  const contextPct =
    summary && effectiveCtx > 0
      ? Math.min(100, (summary.totalTokens / effectiveCtx) * 100)
      : 0;
  const fmtK = (n: number) => (n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n));

  const barSlices = useMemo(() => {
    if (!summary || summary.totalTokens <= 0) return [];
    const raw = [
      { key: 'system_preset', label: 'System / Preset Prompts', tokens: summary.systemPresetTokens, color: CATEGORY_COLORS.system_preset },
      { key: 'character', label: 'Character Tokens', tokens: summary.characterTokens.total, color: CATEGORY_COLORS.character },
      { key: 'world_info', label: 'World Info', tokens: summary.worldInfoTokens.total, color: CATEGORY_COLORS.world_info },
      { key: 'chat_history', label: 'Chat History', tokens: summary.chatHistoryTokens, color: CATEGORY_COLORS.chat_history },
      { key: 'depth_an', label: "Depth Injections / Author's Note", tokens: summary.depthAndAnTokens, color: CATEGORY_COLORS.depth_an },
    ];
    return raw.filter((s) => s.tokens > 0);
  }, [summary]);

  const subtitle = useMemo(() => {
    if (!snapshot) return titleHint || '';
    const bits: string[] = [];
    if (snapshot.preview) {
      bits.push('Live Preview (Before Sending)');
    } else if (typeof snapshot.targetMessageId === 'number') {
      bits.push(`Message #${snapshot.targetMessageId}`);
      bits.push(snapshot.reconstructed ? 'Reconstructed' : 'Saved Snapshot');
    } else {
      bits.push(snapshot.reconstructed ? 'Reconstructed' : 'Saved Snapshot');
    }
    if (snapshot.model) bits.push(snapshot.model);
    return bits.join(' · ');
  }, [snapshot, titleHint]);

  return (
    <div className="st-modal-backdrop" onClick={onClose}>
      <div
        className={`st-modal-card${viewMode === 'transcript' ? ' st-modal-wide' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="st-modal-header">
          <div className="st-modal-title-wrap">
            <strong>Prompt Itemization</strong>
            {subtitle && <span className="muted st-modal-subtitle">{subtitle}</span>}
          </div>
          <div className="st-modal-header-actions">
            <button
              type="button"
              className={`btn btn-xs st-icon-action${viewMode === 'transcript' ? ' btn-primary' : ''}`}
              disabled={!snapshot}
              title={viewMode === 'transcript' ? 'Back to Prompt Itemization breakdown' : 'View Raw Prompt Transcript (exact sent order)'}
              onClick={() => setViewMode((m) => (m === 'transcript' ? 'itemization' : 'transcript'))}
            >
              ≡
            </button>
            <button
              type="button"
              className={`btn btn-xs st-icon-action${copiedNotice ? ' btn-primary' : ''}`}
              disabled={!snapshot}
              title={
                includeRoleHeaders
                  ? 'Copy Full Prompt (with [SYSTEM]/[USER]/[ASSISTANT] role headers)'
                  : 'Copy Full Prompt (clean concatenated text)'
              }
              onClick={() => void handleCopyFullPrompt()}
            >
              {copiedNotice ? '✓' : '📋'}
            </button>
            <button
              type="button"
              className={`btn btn-xs st-icon-action${includeRoleHeaders ? ' is-toggled' : ''}`}
              disabled={!snapshot}
              title={
                includeRoleHeaders
                  ? 'Role Headers: ON ([SYSTEM] / [USER] / [ASSISTANT]) — click for clean concatenated text'
                  : 'Role Headers: OFF (clean concatenated text) — click to show [SYSTEM] / [USER] / [ASSISTANT]'
              }
              onClick={() => setIncludeRoleHeaders((v) => !v)}
            >
              ⇄
            </button>
            <button
              type="button"
              className="btn btn-xs"
              title="Close"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>

        <div className="st-modal-body">
          {loading && <div className="muted">Assembling prompt itemization…</div>}
          {!loading && error && (
            <div className="status-banner" style={{ color: 'var(--ink-danger)' }}>
              {error}
            </div>
          )}
          {!loading && !error && !snapshot && (
            <div className="muted">No prompt snapshot available for this message.</div>
          )}

          {!loading && !error && snapshot && summary && viewMode === 'itemization' && (
            <div className="pi-layout">
              <div className="pi-chart-col">
                <div
                  className="pi-stacked-bar"
                  title={`Total: ${fmtNum(summary.totalTokens)} / ${fmtNum(effectiveCtx)} available (${fmtK(summary.contextSize)} Context − ${fmtK(summary.maxResponseTokens)} Response = ${fmtK(effectiveCtx)} Available)`}
                >
                  {barSlices.length === 0 ? (
                    <div className="pi-bar-empty" />
                  ) : (
                    barSlices.map((slice) => {
                      const ratio = (slice.tokens / summary.totalTokens) * 100;
                      return (
                        <div
                          key={slice.key}
                          className="pi-bar-slice"
                          style={{
                            flexGrow: slice.tokens,
                            background: slice.color,
                          }}
                          title={`${slice.label}: ${fmtNum(slice.tokens)} tokens (${ratio.toFixed(1)}%)`}
                        />
                      );
                    })
                  )}
                </div>
                <div className="pi-chart-foot">
                  <div className="pi-chart-pct">{contextPct.toFixed(0)}%</div>
                  <div className="muted" style={{ fontSize: 10 }}>of Avail</div>
                </div>
              </div>

              <div className="pi-breakdown-col">
                <div className="pi-row pi-row-major">
                  <span className="pi-label">
                    <span className="pi-swatch" style={{ background: CATEGORY_COLORS.system_preset }} />
                    System / Preset Prompts
                  </span>
                  <span className="pi-val">
                    {fmtNum(summary.systemPresetTokens)} <span className="muted">({pct(summary.systemPresetTokens)}%)</span>
                  </span>
                </div>

                <div className="pi-row pi-row-major">
                  <span className="pi-label">
                    <span className="pi-swatch" style={{ background: CATEGORY_COLORS.character }} />
                    Character Tokens
                  </span>
                  <span className="pi-val">
                    {fmtNum(summary.characterTokens.total)} <span className="muted">({pct(summary.characterTokens.total)}%)</span>
                  </span>
                </div>
                <div className="pi-sublist">
                  <div className="pi-subrow"><span>Description</span><span>{fmtNum(summary.characterTokens.description)}</span></div>
                  <div className="pi-subrow"><span>Personality</span><span>{fmtNum(summary.characterTokens.personality)}</span></div>
                  <div className="pi-subrow"><span>Scenario</span><span>{fmtNum(summary.characterTokens.scenario)}</span></div>
                  <div className="pi-subrow"><span>Examples</span><span>{fmtNum(summary.characterTokens.examples)}</span></div>
                  <div className="pi-subrow"><span>User Persona</span><span>{fmtNum(summary.characterTokens.persona)}</span></div>
                </div>

                <div className="pi-row pi-row-major">
                  <span className="pi-label">
                    <span className="pi-swatch" style={{ background: CATEGORY_COLORS.world_info }} />
                    World Info
                  </span>
                  <span className="pi-val">
                    {fmtNum(summary.worldInfoTokens.total)} <span className="muted">({pct(summary.worldInfoTokens.total)}%)</span>
                  </span>
                </div>
                <div className="pi-sublist">
                  <div className="pi-subrow"><span>Before Char</span><span>{fmtNum(summary.worldInfoTokens.before)}</span></div>
                  <div className="pi-subrow"><span>After Char</span><span>{fmtNum(summary.worldInfoTokens.after)}</span></div>
                  <div className="pi-subrow">
                    <span>
                      Outlets
                      {Object.keys(summary.worldInfoTokens.outletBreakdown).length > 0 && (
                        <span className="muted">
                          {' '}({Object.entries(summary.worldInfoTokens.outletBreakdown)
                            .map(([k, v]) => `${k}: ${fmtNum(v)}`)
                            .join(', ')})
                        </span>
                      )}
                    </span>
                    <span>{fmtNum(summary.worldInfoTokens.outlets)}</span>
                  </div>
                  {summary.worldInfoTokens.inChat > 0 && (
                    <div className="pi-subrow"><span>In-Chat @ Depth</span><span>{fmtNum(summary.worldInfoTokens.inChat)}</span></div>
                  )}
                </div>

                <div className="pi-row pi-row-major">
                  <span className="pi-label">
                    <span className="pi-swatch" style={{ background: CATEGORY_COLORS.chat_history }} />
                    Chat History <span className="muted">({summary.chatHistoryCount} {summary.chatHistoryCount === 1 ? 'msg' : 'msgs'})</span>
                  </span>
                  <span className="pi-val">
                    {fmtNum(summary.chatHistoryTokens)} <span className="muted">({pct(summary.chatHistoryTokens)}%)</span>
                  </span>
                </div>

                <div className="pi-row pi-row-major">
                  <span className="pi-label">
                    <span className="pi-swatch" style={{ background: CATEGORY_COLORS.depth_an }} />
                    Depth Injections / Author&apos;s Note
                  </span>
                  <span className="pi-val">
                    {fmtNum(summary.depthAndAnTokens)} <span className="muted">({pct(summary.depthAndAnTokens)}%)</span>
                  </span>
                </div>
                <div className="pi-sublist">
                  <div className="pi-subrow"><span>Depth Prompts &amp; State</span><span>{fmtNum(summary.depthPromptTokens)}</span></div>
                  <div className="pi-subrow"><span>Author&apos;s Note</span><span>{fmtNum(summary.authorsNoteTokens)}</span></div>
                </div>

                <div className="pi-total-bar">
                  <div className="pi-row pi-row-total">
                    <span>Total Prompt Tokens</span>
                    <span>
                      {fmtNum(summary.totalTokens)} / {fmtNum(effectiveCtx)}
                    </span>
                  </div>
                  <div className="pi-subrow muted" style={{ paddingLeft: 0 }}>
                    <span>Budget Formula</span>
                    <span>
                      {fmtK(summary.contextSize)} Context − {fmtK(summary.maxResponseTokens)} Response = {fmtK(effectiveCtx)} Available
                    </span>
                  </div>
                </div>

                <div className="pi-footer-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    onClick={() => setViewMode('transcript')}
                  >
                    ≡ View Raw Prompt Transcript ({snapshot.segments.length} blocks)
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => void handleCopyFullPrompt()}
                  >
                    {copiedNotice ? '✓ Copied Full Prompt' : '📋 Copy Full Prompt'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {!loading && !error && snapshot && summary && viewMode === 'transcript' && (
            <div className="pi-transcript-wrap">
              <div className="pi-transcript-toolbar">
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => setViewMode('itemization')}
                >
                  ← Itemization
                </button>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {snapshot.segments.length} ordered blocks · {fmtNum(summary.totalTokens)} tokens
                </span>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 5, alignItems: 'center' }}>
                  <button
                    type="button"
                    className={`btn btn-xs${includeRoleHeaders ? ' is-toggled' : ''}`}
                    onClick={() => setIncludeRoleHeaders((v) => !v)}
                    title="Switch between role-labeled blocks ([SYSTEM]/[USER]/[ASSISTANT]) and pure concatenated text"
                  >
                    ⇄ Role Headers: {includeRoleHeaders ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    className={`btn btn-xs${copiedNotice ? ' btn-primary' : ''}`}
                    onClick={() => void handleCopyFullPrompt()}
                  >
                    {copiedNotice ? '✓ Copied!' : '📋 Copy Full Prompt'}
                  </button>
                </div>
              </div>

              {includeRoleHeaders ? (
                <div className="pi-transcript-blocks">
                  {snapshot.segments.map((seg, idx) => (
                    <div key={`${seg.label}-${idx}`} className="pi-seg-card">
                      <div className="pi-seg-head">
                        <span className={`pi-role-tag pi-role-${seg.role}`}>
                          [{seg.role.toUpperCase()}]
                        </span>
                        <span className="pi-seg-label">{seg.label}</span>
                        <span
                          className="pi-seg-cat-dot"
                          style={{ background: CATEGORY_COLORS[seg.category] }}
                          title={seg.category}
                        />
                        <span className="muted pi-seg-tokens">{fmtNum(seg.tokens)}t</span>
                      </div>
                      <pre className="pi-seg-pre">{seg.content}</pre>
                    </div>
                  ))}
                </div>
              ) : (
                <pre className="pi-raw-pre">{fullTranscriptText}</pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
