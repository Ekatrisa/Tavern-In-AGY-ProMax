import React, { useEffect, useState } from 'react';
import {
  DEFAULT_CONTEXT_SIZE,
  DEFAULT_MAX_RESPONSE_TOKENS,
  MAX_CONTEXT_SIZE,
  NAMES_BEHAVIOR,
  type ChatCompletionSettings,
  type NamesBehavior,
  type PromptPostProcessingMode,
} from '../core/chat-completion';
import { formatTokenCount } from '../core/tokenizer';
import type { ActiveWorldInfoItem } from '../core/types';

export interface TokenReport {
  totalTokens: number;
  contextSize: number;
  effectiveContextSize: number;
  maxResponseTokens: number;
  historyTokens: number;
  historyBudget: number;
  promptTokens: Record<string, number>;
  outlets: Record<string, number>;
  worldInfoTokens: number;
  activeWorldInfo: ActiveWorldInfoItem[];
  wiBudgetOverflow?: boolean;
  wiEffectiveBudget?: number;
  turnCount: number;
  hiddenMessageCount: number;
  contextCutoffMessageId?: number | null;
  trimmedHistoryCount?: number;
  settings: ChatCompletionSettings;
}

interface Props {
  settings: ChatCompletionSettings;
  tokenReport: TokenReport | null;
  tokenLoading: boolean;
  hasActivePreset: boolean;
  showModelThinking: boolean;
  busy?: boolean;
  onUpdate: (patch: Partial<ChatCompletionSettings>) => void;
  onToggleShowThinking: (enabled: boolean) => void;
  onRefreshTokens: () => void;
  onExportPreset?: () => void;
}

const REASONING_OPTIONS = [
  { value: '', label: '(Preset default)' },
  { value: 'auto', label: 'Auto' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'max', label: 'Max' },
];

export function PresetSettingsPanel({
  settings,
  tokenReport,
  tokenLoading,
  hasActivePreset,
  showModelThinking,
  busy,
  onUpdate,
  onToggleShowThinking,
  onRefreshTokens,
  onExportPreset,
}: Props) {
  const [showSamplers, setShowSamplers] = useState(false);
  const [ctxDraft, setCtxDraft] = useState(String(settings.contextSize));
  const [maxRespDraft, setMaxRespDraft] = useState(String(settings.maxResponseTokens));
  const [samplers, setSamplers] = useState({
    temperature: settings.temperature !== undefined ? String(settings.temperature) : '',
    topK: settings.topK !== undefined ? String(settings.topK) : '',
    topP: settings.topP !== undefined ? String(settings.topP) : '',
    frequencyPenalty: settings.frequencyPenalty !== undefined ? String(settings.frequencyPenalty) : '',
    presencePenalty: settings.presencePenalty !== undefined ? String(settings.presencePenalty) : '',
    repetitionPenalty: settings.repetitionPenalty !== undefined ? String(settings.repetitionPenalty) : '',
    minP: settings.minP !== undefined ? String(settings.minP) : '',
  });

  useEffect(() => {
    setCtxDraft(String(settings.contextSize));
  }, [settings.contextSize]);

  useEffect(() => {
    setMaxRespDraft(String(settings.maxResponseTokens));
  }, [settings.maxResponseTokens]);

  useEffect(() => {
    setSamplers({
      temperature: settings.temperature !== undefined ? String(settings.temperature) : '',
      topK: settings.topK !== undefined ? String(settings.topK) : '',
      topP: settings.topP !== undefined ? String(settings.topP) : '',
      frequencyPenalty: settings.frequencyPenalty !== undefined ? String(settings.frequencyPenalty) : '',
      presencePenalty: settings.presencePenalty !== undefined ? String(settings.presencePenalty) : '',
      repetitionPenalty: settings.repetitionPenalty !== undefined ? String(settings.repetitionPenalty) : '',
      minP: settings.minP !== undefined ? String(settings.minP) : '',
    });
  }, [
    settings.temperature,
    settings.topK,
    settings.topP,
    settings.frequencyPenalty,
    settings.presencePenalty,
    settings.repetitionPenalty,
    settings.minP,
  ]);

  const totalTokens = tokenReport?.totalTokens ?? 0;
  const ctxSize = tokenReport?.contextSize ?? settings.contextSize;
  const maxResp = tokenReport?.maxResponseTokens ?? settings.maxResponseTokens;
  const availCtx = tokenReport?.effectiveContextSize ?? Math.max(0, ctxSize - maxResp);
  const pct = availCtx > 0 ? Math.min(100, Math.round((totalTokens / availCtx) * 100)) : 0;
  const overBudget = totalTokens > availCtx;
  const outletEntries = Object.entries(tokenReport?.outlets ?? {});
  const fmtK = (n: number) => (n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n));
  const budgetSubtitle = `${fmtK(ctxSize)} Context − ${fmtK(maxResp)} Response = ${fmtK(availCtx)} Available`;

  const commitContextSize = () => {
    const n = parseInt(ctxDraft, 10);
    const clamped = Number.isFinite(n)
      ? Math.max(512, Math.min(MAX_CONTEXT_SIZE, n))
      : DEFAULT_CONTEXT_SIZE;
    setCtxDraft(String(clamped));
    if (clamped !== settings.contextSize) onUpdate({ contextSize: clamped });
  };

  const commitMaxResponse = () => {
    const n = parseInt(maxRespDraft, 10);
    const clamped = Number.isFinite(n)
      ? Math.max(1, Math.min(1_000_000, n))
      : DEFAULT_MAX_RESPONSE_TOKENS;
    setMaxRespDraft(String(clamped));
    if (clamped !== settings.maxResponseTokens) onUpdate({ maxResponseTokens: clamped });
  };

  const commitSampler = (
    key: keyof typeof samplers,
    min: number,
    max: number,
    integer = false,
  ) => {
    const raw = samplers[key].trim();
    if (!raw) return;
    const parsed = integer ? parseInt(raw, 10) : Number(raw);
    if (!Number.isFinite(parsed)) {
      const prev = settings[key];
      setSamplers((s) => ({ ...s, [key]: prev !== undefined ? String(prev) : '' }));
      return;
    }
    const clamped = Math.max(min, Math.min(max, parsed));
    setSamplers((s) => ({ ...s, [key]: String(clamped) }));
    if (clamped !== settings[key]) {
      onUpdate({ [key]: clamped } as Partial<ChatCompletionSettings>);
    }
  };

  return (
    <div className="st-settings-panel">
      {/* Live Effective Context Budget Meter (Used / Available) */}
      <div className="st-token-meter" title={budgetSubtitle}>
        <div className="row">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <strong style={{ fontSize: 12.5 }}>
              Total Tokens:{' '}
              <span className={overBudget ? 'st-token-over' : ''}>
                {tokenReport ? totalTokens.toLocaleString() : '—'}
              </span>{' '}
              / {availCtx.toLocaleString()}t
            </strong>
            <span className="muted" style={{ fontSize: 10.5 }}>
              {budgetSubtitle}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            {hasActivePreset && onExportPreset && (
              <button
                type="button"
                className="btn btn-xs"
                disabled={busy}
                onClick={onExportPreset}
                title="Export active preset as SillyTavern Chat Completion JSON"
              >
                Export JSON
              </button>
            )}
            <button
              type="button"
              className="btn btn-xs"
              disabled={tokenLoading}
              onClick={onRefreshTokens}
              title="Recalculate exact prompt token count (after Prompt-Only regex and Outlet World Info)"
            >
              {tokenLoading ? '…' : '↻'}
            </button>
          </div>
        </div>
        <div className="st-token-bar">
          <div
            className={`st-token-bar-fill${overBudget ? ' over' : pct >= 85 ? ' warn' : ''}`}
            style={{ width: `${pct}%` }}
          />
        </div>
        {tokenReport && (
          <div className="muted" style={{ fontSize: 11, display: 'flex', flexWrap: 'wrap', gap: '4px 10px' }}>
            <span>Chat History: {formatTokenCount(tokenReport.historyTokens)} / {formatTokenCount(tokenReport.historyBudget)} budget</span>
            <span>World Info: {formatTokenCount(tokenReport.worldInfoTokens)}</span>
            {tokenReport.hiddenMessageCount > 0 && (
              <span>{tokenReport.hiddenMessageCount} hidden excluded</span>
            )}
            {outletEntries.length > 0 && (
              <span>
                Outlets: {outletEntries.map(([k, v]) => `${k} (${formatTokenCount(v)})`).join(', ')}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Context Size & Max Response Length */}
      <div className="st-settings-grid">
        <label className="st-setting-field">
          <span>Context Size (tokens)</span>
          <input
            type="number"
            className="input"
            min={512}
            max={MAX_CONTEXT_SIZE}
            step={1000}
            disabled={busy}
            value={ctxDraft}
            onChange={(e) => setCtxDraft(e.target.value)}
            onBlur={commitContextSize}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </label>
        <label className="st-setting-field">
          <span>Max Response Length (tokens)</span>
          <input
            type="number"
            className="input"
            min={1}
            max={1_000_000}
            step={256}
            disabled={busy}
            value={maxRespDraft}
            onChange={(e) => setMaxRespDraft(e.target.value)}
            onBlur={commitMaxResponse}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </label>
      </div>

      {/* Behavior Toggles */}
      <div className="st-settings-toggles">
        <label
          className="st-setting-check"
          title="Streaming (plain-text Stop hook) vs Tool-call commit (story_commit_turn)"
        >
          <input
            type="checkbox"
            disabled={busy}
            checked={settings.streaming}
            onChange={(e) => onUpdate({ streaming: e.target.checked })}
          />
          <span>Streaming</span>
        </label>
        <label
          className="st-setting-check"
          title="Merge consecutive relative system prompt blocks into a single system message"
        >
          <input
            type="checkbox"
            disabled={busy}
            checked={settings.squashSystemMessages}
            onChange={(e) => onUpdate({ squashSystemMessages: e.target.checked })}
          />
          <span>Squash System Messages</span>
        </label>
        <label
          className="st-setting-check"
          title="When ON: permits ONLY search_web on AGY Native story-writer (all PC file/edit/terminal tools remain strictly forbidden) and enables Google Search grounding on Google AI Studio & Vertex AI. When OFF: strict zero-tool single-pass mode."
        >
          <input
            type="checkbox"
            disabled={busy}
            checked={Boolean(settings.enableWebSearch)}
            onChange={(e) => onUpdate({ enableWebSearch: e.target.checked })}
          />
          <span>🌐 Enable Web Search</span>
        </label>
        <label
          className="st-setting-check"
          title="Show collapsible '💭 Thought Process' bar on assistant messages & capture reasoning across all backends"
        >
          <input
            type="checkbox"
            disabled={busy}
            checked={showModelThinking}
            onChange={(e) => onToggleShowThinking(e.target.checked)}
          />
          <span>Show Model Thinking</span>
        </label>
        <label className="st-setting-inline" title="How speaker names are formatted in assembled chat history">
          <span>Character Names Behavior</span>
          <select
            className="input"
            style={{ width: 'auto', padding: '3px 6px', fontSize: 11.5 }}
            disabled={busy}
            value={settings.namesBehavior}
            onChange={(e) => onUpdate({ namesBehavior: Number(e.target.value) as NamesBehavior })}
          >
            <option value={NAMES_BEHAVIOR.NONE}>None</option>
            <option value={NAMES_BEHAVIOR.DEFAULT}>Default</option>
            <option value={NAMES_BEHAVIOR.COMPLETION}>Completion Object</option>
            <option value={NAMES_BEHAVIOR.CONTENT}>Message Content (Name: ...)</option>
          </select>
        </label>
        <label
          className="st-setting-inline"
          title="SillyTavern Prompt Post-Processing for OpenAI-compatible & open-source Jinja chat templates (DeepSeek, Qwen, Llama, GLM, Mistral, LM Studio, OpenRouter)"
        >
          <span>Prompt Post-Processing</span>
          <select
            className="input"
            style={{ width: 'auto', padding: '3px 6px', fontSize: 11.5 }}
            disabled={busy}
            value={settings.promptPostProcessing ?? 'semi'}
            onChange={(e) =>
              onUpdate({ promptPostProcessing: e.target.value as PromptPostProcessingMode })
            }
          >
            <option value="semi">Semi-strict (default — no mid-chat/trailing system)</option>
            <option value="strict">Strict (alternating roles + fenced user input)</option>
            <option value="none">None (raw roles)</option>
          </select>
        </label>
      </div>

      {/* Preset-Stored Samplers (collapsible) */}
      <div>
        <button
          type="button"
          className="section-header"
          style={{ width: '100%', padding: '5px 8px', fontSize: 12 }}
          aria-expanded={showSamplers}
          onClick={() => setShowSamplers((v) => !v)}
        >
          <span>{showSamplers ? '▾' : '▸'} Sampling Parameters (Preset-Stored)</span>
          <span className="muted" style={{ fontSize: 11 }}>
            {settings.temperature !== undefined ? `T=${settings.temperature}` : 'Default'}
            {settings.topP !== undefined ? ` · P=${settings.topP}` : ''}
            {settings.reasoningEffort ? ` · ${settings.reasoningEffort}` : ''}
          </span>
        </button>
        {showSamplers && (
          <div className="st-sampler-box">
            <div className="muted" style={{ fontSize: 11 }}>
              Preserved on SillyTavern JSON import/export. Note: runtime Temperature, Top K, Top P, Penalties, Min P, and Reasoning Effort are controlled by the AGY host model runtime.
            </div>
            <div className="st-settings-grid">
              <label className="st-setting-field">
                <span>Temperature</span>
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  max={5}
                  placeholder="1.0"
                  className="input"
                  disabled={busy}
                  value={samplers.temperature}
                  onChange={(e) => setSamplers((s) => ({ ...s, temperature: e.target.value }))}
                  onBlur={() => commitSampler('temperature', 0, 5)}
                />
              </label>
              <label className="st-setting-field">
                <span>Top K</span>
                <input
                  type="number"
                  step={1}
                  min={0}
                  max={10000}
                  placeholder="0"
                  className="input"
                  disabled={busy}
                  value={samplers.topK}
                  onChange={(e) => setSamplers((s) => ({ ...s, topK: e.target.value }))}
                  onBlur={() => commitSampler('topK', 0, 10000, true)}
                />
              </label>
              <label className="st-setting-field">
                <span>Top P</span>
                <input
                  type="number"
                  step={0.01}
                  min={0}
                  max={1}
                  placeholder="1.0"
                  className="input"
                  disabled={busy}
                  value={samplers.topP}
                  onChange={(e) => setSamplers((s) => ({ ...s, topP: e.target.value }))}
                  onBlur={() => commitSampler('topP', 0, 1)}
                />
              </label>
              <label className="st-setting-field">
                <span>Min P</span>
                <input
                  type="number"
                  step={0.01}
                  min={0}
                  max={1}
                  placeholder="0.0"
                  className="input"
                  disabled={busy}
                  value={samplers.minP}
                  onChange={(e) => setSamplers((s) => ({ ...s, minP: e.target.value }))}
                  onBlur={() => commitSampler('minP', 0, 1)}
                />
              </label>
              <label className="st-setting-field">
                <span>Frequency Penalty</span>
                <input
                  type="number"
                  step={0.05}
                  min={-2}
                  max={2}
                  placeholder="0.0"
                  className="input"
                  disabled={busy}
                  value={samplers.frequencyPenalty}
                  onChange={(e) => setSamplers((s) => ({ ...s, frequencyPenalty: e.target.value }))}
                  onBlur={() => commitSampler('frequencyPenalty', -2, 2)}
                />
              </label>
              <label className="st-setting-field">
                <span>Presence Penalty</span>
                <input
                  type="number"
                  step={0.05}
                  min={-2}
                  max={2}
                  placeholder="0.0"
                  className="input"
                  disabled={busy}
                  value={samplers.presencePenalty}
                  onChange={(e) => setSamplers((s) => ({ ...s, presencePenalty: e.target.value }))}
                  onBlur={() => commitSampler('presencePenalty', -2, 2)}
                />
              </label>
              <label className="st-setting-field">
                <span>Repetition Penalty</span>
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  max={5}
                  placeholder="1.0"
                  className="input"
                  disabled={busy}
                  value={samplers.repetitionPenalty}
                  onChange={(e) => setSamplers((s) => ({ ...s, repetitionPenalty: e.target.value }))}
                  onBlur={() => commitSampler('repetitionPenalty', 0, 5)}
                />
              </label>
              <label className="st-setting-field">
                <span>Reasoning Effort</span>
                <select
                  className="input"
                  disabled={busy}
                  value={settings.reasoningEffort ?? ''}
                  onChange={(e) => onUpdate({ reasoningEffort: e.target.value })}
                >
                  {REASONING_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                  {settings.reasoningEffort &&
                    !REASONING_OPTIONS.some((o) => o.value === settings.reasoningEffort) && (
                      <option value={settings.reasoningEffort}>{settings.reasoningEffort}</option>
                    )}
                </select>
              </label>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
