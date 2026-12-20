import React, { useEffect, useRef, useState } from 'react';
import {
  resolvePlotPlannerConfig,
  resolveTableDatabaseConfig,
  type PlotPlannerConfig,
  type TableDatabaseConfig,
  type TableDbRunLogEntry,
  type TableSheet,
} from '../core/types';

export interface TableDatabaseStatusSummary {
  config: TableDatabaseConfig;
  plotPlanner: PlotPlannerConfig;
  plotPlannerEffectivelyActive: boolean;
  directorMode: boolean;
  sharedExecutor: 'subagent' | 'external_api';
  sharedSubagentModel: string;
  sharedExternalApi: { url: string; model: string };
  hasExternalApiKey: boolean;
  storyKey: string;
  templateName: string;
  effectiveBoundaryOrdinal: number;
  hasDataRows: boolean;
  sheets: TableSheet[];
  lastProcessedOrdinalBySheet: Record<string, number>;
  lockedRowsBySheet: Record<string, string[]>;
  snapshotOrdinals: number[];
  logs: TableDbRunLogEntry[];
  pendingTableDbJobs: number;
}

interface TableDatabaseSettingsProps {
  mode: 'table_db' | 'plot_planner';
  status?: TableDatabaseStatusSummary;
  onSaveConfig: (payload: Record<string, unknown>) => Promise<void>;
  onRunFill: (targetSheetKeys?: string[]) => Promise<void>;
  onMutateRow: (payload: Record<string, unknown>) => Promise<void>;
  onImportTemplate: (payload: Record<string, unknown>) => Promise<boolean>;
  onExportTemplate: (includeDataRows: boolean) => Promise<string | null>;
  onRefresh: () => Promise<void>;
}

function fmtTime(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString();
  } catch {
    return '';
  }
}

export function TableDatabaseSettings({
  mode,
  status,
  onSaveConfig,
  onRunFill,
  onMutateRow,
  onImportTemplate,
  onExportTemplate,
  onRefresh,
}: TableDatabaseSettingsProps) {
  const dbCfg = resolveTableDatabaseConfig(status?.config);
  const plotCfg = resolvePlotPlannerConfig(status?.plotPlanner);
  const sheets = status?.sheets ?? [];
  const [busy, setBusy] = useState(false);
  const [selectedUid, setSelectedUid] = useState<string>('');
  const [editingRowIdx, setEditingRowIdx] = useState<number | null>(null);
  const [editingCells, setEditingCells] = useState<string[]>([]);
  const [showImportBox, setShowImportBox] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importNameDraft, setImportNameDraft] = useState('');
  const [applyTemplateToCurrent, setApplyTemplateToCurrent] = useState(false);
  const [pendingOverwriteConfirm, setPendingOverwriteConfirm] = useState<{
    kind: 'import' | 'reset';
    payload: Record<string, unknown>;
  } | null>(null);
  const overwriteConfirmDialog = useRef<HTMLDialogElement>(null);
  const [showConfigBox, setShowConfigBox] = useState(false);

  const existingDataRowCount = sheets.reduce((acc, s) => acc + Math.max(0, s.content.length - 1), 0);
  const existingLockCount = Object.values(status?.lockedRowsBySheet ?? {}).reduce(
    (acc, list) => acc + (Array.isArray(list) ? list.length : 0),
    0,
  );
  const existingSnapshotCount = status?.snapshotOrdinals?.length ?? 0;
  const hasExistingTableMemory =
    Boolean(status?.hasDataRows) ||
    existingDataRowCount > 0 ||
    existingLockCount > 0 ||
    existingSnapshotCount > 0;

  useEffect(() => {
    if (pendingOverwriteConfirm && overwriteConfirmDialog.current && !overwriteConfirmDialog.current.open) {
      overwriteConfirmDialog.current.showModal();
    }
  }, [pendingOverwriteConfirm]);
  const [plotPromptDraft, setPlotPromptDraft] = useState(plotCfg.customPrompt);
  const [dbModelOverrideDraft, setDbModelOverrideDraft] = useState(dbCfg.externalModelOverride ?? '');
  const [plotModelOverrideDraft, setPlotModelOverrideDraft] = useState(plotCfg.externalModelOverride ?? '');
  const [freqDraft, setFreqDraft] = useState(String(dbCfg.autoUpdateFrequency));
  const [batchDraft, setBatchDraft] = useState(String(dbCfg.updateBatchSize));
  const [skipDraft, setSkipDraft] = useState(String(dbCfg.skipUpdateFloors));
  const [blueDraft, setBlueDraft] = useState(String(dbCfg.recentChronicleBlueLightCount));

  useEffect(() => {
    if (sheets.length > 0 && !sheets.some((s) => s.uid === selectedUid)) {
      setSelectedUid(sheets[0].uid);
    }
  }, [sheets, selectedUid]);

  useEffect(() => {
    setPlotPromptDraft(plotCfg.customPrompt);
    setPlotModelOverrideDraft(plotCfg.externalModelOverride ?? '');
    setDbModelOverrideDraft(dbCfg.externalModelOverride ?? '');
    setFreqDraft(String(dbCfg.autoUpdateFrequency));
    setBatchDraft(String(dbCfg.updateBatchSize));
    setSkipDraft(String(dbCfg.skipUpdateFloors));
    setBlueDraft(String(dbCfg.recentChronicleBlueLightCount));
  }, [
    plotCfg.customPrompt,
    plotCfg.externalModelOverride,
    dbCfg.externalModelOverride,
    dbCfg.autoUpdateFrequency,
    dbCfg.updateBatchSize,
    dbCfg.skipUpdateFloors,
    dbCfg.recentChronicleBlueLightCount,
  ]);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const executeTemplateAction = async (kind: 'import' | 'reset', payload: Record<string, unknown>) => {
    await runAction(async () => {
      const ok = await onImportTemplate(payload);
      if (ok) {
        setShowImportBox(false);
        if (kind === 'import') setImportDraft('');
      }
    });
  };

  const requestTemplateAction = (kind: 'import' | 'reset', payload: Record<string, unknown>) => {
    if (payload.applyToCurrentStory !== false && hasExistingTableMemory) {
      setPendingOverwriteConfirm({ kind, payload });
      return;
    }
    void executeTemplateAction(kind, payload);
  };

  const executorLabel =
    status?.sharedExecutor === 'external_api'
      ? `External Aux API (${status.sharedExternalApi.model || 'Model unset'})`
      : `AGY Subagent (${status?.sharedSubagentModel || 'flash'})`;

  const externalIncomplete =
    status?.sharedExecutor === 'external_api' &&
    (!status.sharedExternalApi.url || !status.sharedExternalApi.model);

  if (mode === 'plot_planner') {
    const directorOff = status?.directorMode === false;
    return (
      <>
        <div className="card-box">
          <div className="row" style={{ alignItems: 'center' }}>
            <div>
              <strong>🎬 Pre-Turn Plot Planner (QRF Two-Stage Director)</strong>
              <div className="muted" style={{ marginTop: 2 }}>
                Generates a <code>&lt;plot&gt;</code> outline via a lightweight model before the writer responds. When Table Database is enabled, it can also recall <code>AM000x</code> chronicle entries as temporary Constant (Blue) lore. Independent toggle with zero overhead when off.
              </div>
            </div>
            <button
              className={`btn ${plotCfg.enabled && !directorOff ? 'btn-primary' : ''}`}
              disabled={busy || (directorOff && !plotCfg.enabled)}
              onClick={() =>
                void runAction(() =>
                  onSaveConfig({ plotPlanner: { enabled: !plotCfg.enabled } }),
                )
              }
            >
              {plotCfg.enabled ? (directorOff ? '⚠ On (Director Off)' : '● Enabled') : '○ Disabled'}
            </button>
          </div>

          {directorOff && (
            <div
              className="muted"
              style={{
                marginTop: 8,
                padding: '6px 8px',
                borderRadius: 6,
                background: 'rgba(184, 134, 11, 0.14)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span>⚠ Plot Planner only runs in Single-Window Director Mode, which is currently disabled.</span>
              <button
                className="btn btn-xs btn-primary"
                disabled={busy}
                onClick={() =>
                  void runAction(() =>
                    onSaveConfig({ enableDirectorMode: true, plotPlanner: { enabled: true } }),
                  )
                }
              >
                Enable Director Mode &amp; QRF
              </button>
            </div>
          )}

          <div className="mem-stats-bar" style={{ marginTop: 8 }}>
            <span>Shared Executor: <strong>{executorLabel}</strong></span>
            <span>Memory DB: <strong>{dbCfg.enabled ? 'Connected (with Chronicle Index)' : 'Off (Standalone Plot Planning)'}</strong></span>
          </div>

          {externalIncomplete && (
            <div className="muted" style={{ marginTop: 6, color: '#b45309', fontSize: 12 }}>
              ⚠ Shared executor is set to External Aux API, but API URL / Model is incomplete under State &amp; Settings → Periodic Archive Analyzer (will safely skip at runtime).
            </div>
          )}
        </div>

        <div className="card-box">
          <div className="row" style={{ alignItems: 'center', marginBottom: 8 }}>
            <div>
              <strong>Recent Context Turns</strong>
              <div className="muted">Recent story turns sent to the planner model (1–30, default 6)</div>
            </div>
            <div className="row-actions" style={{ gap: 6 }}>
              {[4, 6, 10, 15].map((n) => (
                <button
                  key={n}
                  className={`btn btn-xs ${plotCfg.contextTurns === n ? 'btn-primary' : ''}`}
                  disabled={busy}
                  onClick={() => void runAction(() => onSaveConfig({ plotPlanner: { contextTurns: n } }))}
                >
                  {n} turns
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12, marginBottom: 10 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                checked={plotCfg.includeTableDbContext}
                disabled={busy}
                onChange={(e) =>
                  void runAction(() =>
                    onSaveConfig({ plotPlanner: { includeTableDbContext: e.currentTarget.checked } }),
                  )
                }
              />
              Include Table DB overview &amp; chronicle index (when Table DB is enabled)
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                checked={plotCfg.enableChronicleRecall}
                disabled={busy}
                onChange={(e) =>
                  void runAction(() =>
                    onSaveConfig({ plotPlanner: { enableChronicleRecall: e.currentTarget.checked } }),
                  )
                }
              />
              Auto-parse AM codes in &lt;recall&gt; and boost to Constant (Blue)
            </label>
          </div>

          {status?.sharedExecutor === 'external_api' && (
            <div className="row" style={{ gap: 6, marginBottom: 10 }}>
              <span className="muted" style={{ fontSize: 12, minWidth: 96 }}>Model Override</span>
              <input
                className="input"
                placeholder="Leave blank to reuse shared external aux model"
                value={plotModelOverrideDraft}
                onChange={(e) => setPlotModelOverrideDraft(e.currentTarget.value)}
              />
              <button
                className="btn btn-xs"
                disabled={busy}
                onClick={() =>
                  void runAction(() =>
                    onSaveConfig({ plotPlanner: { externalModelOverride: plotModelOverrideDraft.trim() } }),
                  )
                }
              >
                Save
              </button>
            </div>
          )}

          <div>
            <div className="row" style={{ marginBottom: 4 }}>
              <strong style={{ fontSize: 12 }}>Custom Planner Prompt (leave blank for built-in default)</strong>
              <button
                className="btn btn-xs btn-primary"
                disabled={busy}
                onClick={() =>
                  void runAction(() =>
                    onSaveConfig({ plotPlanner: { customPrompt: plotPromptDraft } }),
                  )
                }
              >
                Save Prompt
              </button>
            </div>
            <textarea
              className="input"
              rows={4}
              placeholder="Leave blank to use the default QRF plot planning prompt (outputs <plot>...</plot> and optional <recall>AM000x</recall>)"
              value={plotPromptDraft}
              onChange={(e) => setPlotPromptDraft(e.currentTarget.value)}
            />
          </div>
        </div>
      </>
    );
  }

  // --- Structured Table Database View ---
  const activeSheet = sheets.find((s) => s.uid === selectedUid) ?? sheets[0];
  const headers = activeSheet?.content[0]?.slice(1) ?? [];
  const dataRows = activeSheet?.content.slice(1) ?? [];
  const lockedSet = new Set(
    activeSheet ? (status?.lockedRowsBySheet?.[activeSheet.uid] ?? []) : [],
  );

  const handleExportDownload = async (includeDataRows: boolean) => {
    const json = await onExportTemplate(includeDataRows);
    if (!json) return;
    try {
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${status?.templateName || 'table-db-template'}${includeDataRows ? '-with-data' : ''}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // ignore download fallback
    }
  };

  return (
    <>
      <div className="card-box">
        <div className="row" style={{ alignItems: 'center' }}>
          <div>
            <strong>🗄️ Structured Table Database (shujuku Compatible)</strong>
            <div className="muted" style={{ marginTop: 2 }}>
              Multi-sheet incremental table updates, row locks, per-message rollback snapshots, and Constant (Blue) / Keyword (Green) World Info projection. Automatically serves as the memory source for RUBY periodic analysis.
            </div>
          </div>
          <button
            className={`btn ${dbCfg.enabled ? 'btn-primary' : ''}`}
            disabled={busy}
            onClick={() =>
              void runAction(() => onSaveConfig({ tableDatabase: { enabled: !dbCfg.enabled } }))
            }
          >
            {dbCfg.enabled ? '● Master Toggle: On' : '○ Master Toggle: Off'}
          </button>
        </div>

        <div className="mem-stats-bar" style={{ marginTop: 8 }}>
          <span>Template: <strong>{status?.templateName || 'Default 8-Sheet Memory Template'}</strong> ({sheets.length} sheets)</span>
          <span>Synced up to: <strong>Message #{status?.effectiveBoundaryOrdinal ?? 0}</strong></span>
          <span>Executor: <strong>{executorLabel}</strong></span>
          {(status?.pendingTableDbJobs ?? 0) > 0 && (
            <span>Queued: <strong>{status?.pendingTableDbJobs}</strong></span>
          )}
        </div>

        {status?.directorMode === false && status?.sharedExecutor === 'subagent' && dbCfg.enabled && (
          <div className="muted" style={{ marginTop: 6, color: '#b45309', fontSize: 12 }}>
            ⚠ Director Mode is off with Subagent executor: auto-updates require Single-Window Director Mode or switching to External Aux API in State &amp; Settings (manual runs below still work).
          </div>
        )}

        <div className="row-actions" style={{ flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
          <button
            className="btn btn-xs btn-primary"
            disabled={busy}
            onClick={() => void runAction(() => onRunFill())}
          >
            ▶ Run Table Update Now
          </button>
          <button
            className="btn btn-xs"
            disabled={busy}
            onClick={() => setShowConfigBox((v) => !v)}
          >
            ⚙ Update &amp; Blue-Light Params
          </button>
          <button
            className="btn btn-xs"
            disabled={busy}
            onClick={() => {
              setShowImportBox((v) => {
                const next = !v;
                if (next) setApplyTemplateToCurrent(!hasExistingTableMemory);
                return next;
              });
            }}
          >
            📥 Import shujuku Template
          </button>
          <button
            className="btn btn-xs"
            disabled={busy}
            onClick={() => void runAction(async () => { await handleExportDownload(false); })}
          >
            📤 Export Template
          </button>
          <button
            className="btn btn-xs"
            disabled={busy}
            onClick={() => void runAction(async () => { await handleExportDownload(true); })}
          >
            📤 Export w/ Data
          </button>
          <button
            className="btn btn-xs"
            disabled={busy}
            onClick={() => void runAction(onRefresh)}
          >
            ↻ Refresh
          </button>
        </div>

        {showConfigBox && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 10,
              borderTop: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <label>
                Update Freq (messages):
                <input
                  type="number"
                  min={1}
                  max={50}
                  className="input"
                  style={{ width: 58, marginLeft: 4, padding: '2px 4px' }}
                  value={freqDraft}
                  onChange={(e) => setFreqDraft(e.currentTarget.value)}
                  onBlur={() => {
                    const v = parseInt(freqDraft, 10);
                    if (Number.isFinite(v)) {
                      const clamped = Math.max(1, Math.min(50, v));
                      setFreqDraft(String(clamped));
                      if (clamped !== dbCfg.autoUpdateFrequency) {
                        void runAction(() => onSaveConfig({ tableDatabase: { autoUpdateFrequency: clamped } }));
                      }
                    } else {
                      setFreqDraft(String(dbCfg.autoUpdateFrequency));
                    }
                  }}
                />
              </label>
              <label>
                Batch Size (messages):
                <input
                  type="number"
                  min={1}
                  max={20}
                  className="input"
                  style={{ width: 58, marginLeft: 4, padding: '2px 4px' }}
                  value={batchDraft}
                  onChange={(e) => setBatchDraft(e.currentTarget.value)}
                  onBlur={() => {
                    const v = parseInt(batchDraft, 10);
                    if (Number.isFinite(v)) {
                      const clamped = Math.max(1, Math.min(20, v));
                      setBatchDraft(String(clamped));
                      if (clamped !== dbCfg.updateBatchSize) {
                        void runAction(() => onSaveConfig({ tableDatabase: { updateBatchSize: clamped } }));
                      }
                    } else {
                      setBatchDraft(String(dbCfg.updateBatchSize));
                    }
                  }}
                />
              </label>
              <label>
                Skip Delay (messages):
                <input
                  type="number"
                  min={0}
                  max={20}
                  className="input"
                  style={{ width: 58, marginLeft: 4, padding: '2px 4px' }}
                  value={skipDraft}
                  onChange={(e) => setSkipDraft(e.currentTarget.value)}
                  onBlur={() => {
                    const v = parseInt(skipDraft, 10);
                    if (Number.isFinite(v)) {
                      const clamped = Math.max(0, Math.min(20, v));
                      setSkipDraft(String(clamped));
                      if (clamped !== dbCfg.skipUpdateFloors) {
                        void runAction(() => onSaveConfig({ tableDatabase: { skipUpdateFloors: clamped } }));
                      }
                    } else {
                      setSkipDraft(String(dbCfg.skipUpdateFloors));
                    }
                  }}
                />
              </label>
              <label>
                Recent Blue Chronicles:
                <input
                  type="number"
                  min={0}
                  max={30}
                  className="input"
                  style={{ width: 58, marginLeft: 4, padding: '2px 4px' }}
                  value={blueDraft}
                  onChange={(e) => setBlueDraft(e.currentTarget.value)}
                  onBlur={() => {
                    const v = parseInt(blueDraft, 10);
                    if (Number.isFinite(v)) {
                      const clamped = Math.max(0, Math.min(30, v));
                      setBlueDraft(String(clamped));
                      if (clamped !== dbCfg.recentChronicleBlueLightCount) {
                        void runAction(() =>
                          onSaveConfig({ tableDatabase: { recentChronicleBlueLightCount: clamped } }),
                        );
                      }
                    } else {
                      setBlueDraft(String(dbCfg.recentChronicleBlueLightCount));
                    }
                  }}
                />
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <input
                  type="checkbox"
                  checked={dbCfg.specialIndexLockEnabled}
                  disabled={busy}
                  onChange={(e) =>
                    void runAction(() =>
                      onSaveConfig({ tableDatabase: { specialIndexLockEnabled: e.currentTarget.checked } }),
                    )
                  }
                />
                Protect sequential AM chronicle codes
              </label>
            </div>
            {status?.sharedExecutor === 'external_api' && (
              <div className="row" style={{ gap: 6 }}>
                <span className="muted">Model Override:</span>
                <input
                  className="input"
                  placeholder="Leave blank to reuse shared external aux model"
                  value={dbModelOverrideDraft}
                  onChange={(e) => setDbModelOverrideDraft(e.currentTarget.value)}
                />
                <button
                  className="btn btn-xs"
                  disabled={busy}
                  onClick={() =>
                    void runAction(() =>
                      onSaveConfig({ tableDatabase: { externalModelOverride: dbModelOverrideDraft.trim() } }),
                    )
                  }
                >
                  Save
                </button>
              </div>
            )}
          </div>
        )}

        {showImportBox && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 10,
              borderTop: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div className="row" style={{ gap: 6 }}>
              <input
                className="input"
                placeholder="Template name (optional)"
                value={importNameDraft}
                onChange={(e) => setImportNameDraft(e.currentTarget.value)}
              />
              <label className="btn btn-xs" style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}>
                Choose .json File
                <input
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    if (!file) return;
                    if (!importNameDraft) setImportNameDraft(file.name.replace(/\.json$/i, ''));
                    const reader = new FileReader();
                    reader.onload = () => setImportDraft(String(reader.result ?? ''));
                    reader.readAsText(file, 'utf8');
                  }}
                />
              </label>
            </div>
            <textarea
              className="input"
              rows={4}
              placeholder="Paste community shujuku template JSON (standard object or double-encoded string)"
              value={importDraft}
              onChange={(e) => setImportDraft(e.currentTarget.value)}
            />
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={applyTemplateToCurrent}
                onChange={(e) => setApplyTemplateToCurrent(e.currentTarget.checked)}
              />
              <span>
                Also apply and reset tables in the current branch
                {hasExistingTableMemory
                  ? ` (⚠️ Clears ${existingDataRowCount} rows, ${existingLockCount} locks, and ${existingSnapshotCount} snapshots)`
                  : ' (no table data in current branch yet)'}
              </span>
            </label>
            <div className="row-actions" style={{ gap: 6 }}>
              <button
                className="btn btn-xs btn-primary"
                disabled={busy || !importDraft.trim()}
                onClick={() =>
                  requestTemplateAction('import', {
                    templateJson: importDraft,
                    templateName: importNameDraft.trim() || undefined,
                    applyToCurrentStory: applyTemplateToCurrent,
                  })
                }
              >
                {applyTemplateToCurrent ? 'Import & Overwrite Current Branch' : 'Import as Default for New Branches'}
              </button>
              <button
                className="btn btn-xs"
                disabled={busy}
                onClick={() =>
                  requestTemplateAction('reset', {
                    resetToDefault: true,
                    applyToCurrentStory: applyTemplateToCurrent,
                  })
                }
              >
                {applyTemplateToCurrent ? 'Reset to Default 8 Sheets & Clear Current' : 'Reset Default for New Branches Only'}
              </button>
            </div>
          </div>
        )}
      </div>

      {pendingOverwriteConfirm && (
        <dialog
          ref={overwriteConfirmDialog}
          aria-label="Confirm Overwrite Current Branch Table Memory"
          className="card-box helper-notice"
          onCancel={(e) => {
            if (busy) e.preventDefault();
          }}
          onClose={() => {
            if (!busy) setPendingOverwriteConfirm(null);
          }}
        >
          <strong style={{ display: 'block', marginBottom: 8 }}>⚠️ Confirm Overwriting Table Memory</strong>
          <p style={{ margin: '0 0 14px', lineHeight: 1.6 }}>
            The current branch has {existingDataRowCount} table rows
            {existingLockCount > 0 ? `, ${existingLockCount} locked rows` : ''}
            {existingSnapshotCount > 0 ? `, and ${existingSnapshotCount} rollback snapshots` : ''}.{' '}
            {pendingOverwriteConfirm.kind === 'reset'
              ? 'Resetting to the built-in 8-sheet default'
              : 'Importing and applying the new template'}{' '}
            will permanently clear this table data (story chat messages will not be deleted). Continue?
          </p>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                overwriteConfirmDialog.current?.close();
                setPendingOverwriteConfirm(null);
              }}
            >
              Cancel
            </button>
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={async () => {
                const pending = pendingOverwriteConfirm;
                if (!pending) return;
                await executeTemplateAction(pending.kind, pending.payload);
                overwriteConfirmDialog.current?.close();
                setPendingOverwriteConfirm(null);
              }}
            >
              {busy ? 'Applying…' : 'Clear & Apply'}
            </button>
          </div>
        </dialog>
      )}

      {/* Multi-sheet tabs & interactive table editor */}
      {sheets.length > 0 && activeSheet && (
        <div className="card-box">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
            {sheets.map((s) => {
              const rowCount = Math.max(0, s.content.length - 1);
              const active = s.uid === activeSheet.uid;
              return (
                <button
                  key={s.uid}
                  className={`btn btn-xs ${active ? 'btn-primary' : ''}`}
                  onClick={() => {
                    setSelectedUid(s.uid);
                    setEditingRowIdx(null);
                  }}
                >
                  {s.name} ({rowCount})
                </button>
              );
            })}
          </div>

          <div className="row" style={{ alignItems: 'center', marginBottom: 6 }}>
            <div className="muted" style={{ fontSize: 12 }}>
              <strong>{activeSheet.name}</strong> · Export:{' '}
              {activeSheet.exportConfig.enabled
                ? `${activeSheet.exportConfig.entryType === 'keyword' ? 'Keyword (Green)' : 'Constant (Blue)'}${activeSheet.exportConfig.splitByRow ? ' (Split by Row)' : ' (Full Sheet)'}`
                : 'Aggregated Blue Table'}
              {' · '}Synced: Message #{status?.lastProcessedOrdinalBySheet?.[activeSheet.uid] ?? 0}
            </div>
            <div className="row-actions" style={{ gap: 4 }}>
              <button
                className="btn btn-xs"
                disabled={busy}
                onClick={() => void runAction(() => onRunFill([activeSheet.uid]))}
              >
                Update Sheet
              </button>
              <button
                className="btn btn-xs"
                disabled={busy}
                onClick={() =>
                  void runAction(() =>
                    onMutateRow({
                      action: 'add_row',
                      sheetUid: activeSheet.uid,
                      cells: headers.map(() => ''),
                    }),
                  )
                }
              >
                + Add Row
              </button>
              <button
                className="btn btn-xs"
                disabled={busy || dataRows.length === 0}
                onClick={() =>
                  void runAction(() =>
                    onMutateRow({ action: 'clear_sheet', sheetUid: activeSheet.uid }),
                  )
                }
              >
                Clear
              </button>
            </div>
          </div>

          {dataRows.length === 0 ? (
            <div className="muted" style={{ fontSize: 12, padding: '8px 0' }}>
              No rows in this sheet yet (updates automatically during chat, or click "+ Add Row" / "Run Table Update Now").
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: 12,
                }}
              >
                <thead>
                  <tr>
                    <th style={{ borderBottom: '1px solid var(--border)', padding: '4px 6px', textAlign: 'left' }}>#</th>
                    {headers.map((h, i) => (
                      <th
                        key={i}
                        style={{
                          borderBottom: '1px solid var(--border)',
                          padding: '4px 6px',
                          textAlign: 'left',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {h}
                      </th>
                    ))}
                    <th style={{ borderBottom: '1px solid var(--border)', padding: '4px 6px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {dataRows.map((row, rIdx) => {
                    const rowId = String(row[0] ?? rIdx + 1);
                    const locked = lockedSet.has(rowId);
                    const isEditing = editingRowIdx === rIdx;
                    return (
                      <tr key={`${activeSheet.uid}-${rowId}-${rIdx}`}>
                        <td style={{ borderBottom: '1px solid var(--border)', padding: '4px 6px', verticalAlign: 'top' }}>
                          {rIdx + 1}
                          {locked ? ' 🔒' : ''}
                        </td>
                        {headers.map((_, cIdx) => (
                          <td
                            key={cIdx}
                            style={{
                              borderBottom: '1px solid var(--border)',
                              padding: '4px 6px',
                              verticalAlign: 'top',
                              maxWidth: 220,
                              wordBreak: 'break-word',
                            }}
                          >
                            {isEditing ? (
                              <input
                                className="input"
                                style={{ padding: '2px 4px', fontSize: 12, minWidth: 80 }}
                                value={editingCells[cIdx] ?? ''}
                                onChange={(e) => {
                                  const next = [...editingCells];
                                  next[cIdx] = e.currentTarget.value;
                                  setEditingCells(next);
                                }}
                              />
                            ) : (
                              <span>{row[cIdx + 1] ?? ''}</span>
                            )}
                          </td>
                        ))}
                        <td
                          style={{
                            borderBottom: '1px solid var(--border)',
                            padding: '4px 6px',
                            textAlign: 'right',
                            whiteSpace: 'nowrap',
                            verticalAlign: 'top',
                          }}
                        >
                          {isEditing ? (
                            <>
                              <button
                                className="btn btn-xs btn-primary"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(async () => {
                                    await onMutateRow({
                                      action: 'update_row',
                                      sheetUid: activeSheet.uid,
                                      rowIndex: rIdx,
                                      cells: editingCells,
                                    });
                                    setEditingRowIdx(null);
                                  })
                                }
                              >
                                Save
                              </button>{' '}
                              <button className="btn btn-xs" onClick={() => setEditingRowIdx(null)}>
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                className="btn btn-xs"
                                disabled={busy}
                                title={locked ? 'Unlock row (allow AI updates)' : 'Lock row (prevent AI edits/deletion)'}
                                onClick={() =>
                                  void runAction(() =>
                                    onMutateRow({
                                      action: 'toggle_lock',
                                      sheetUid: activeSheet.uid,
                                      rowIndex: rIdx,
                                      rowId,
                                    }),
                                  )
                                }
                              >
                                {locked ? '🔓' : '🔒'}
                              </button>{' '}
                              <button
                                className="btn btn-xs"
                                disabled={busy}
                                onClick={() => {
                                  setEditingRowIdx(rIdx);
                                  setEditingCells(headers.map((_, ci) => String(row[ci + 1] ?? '')));
                                }}
                              >
                                ✎
                              </button>{' '}
                              <button
                                className="btn btn-xs"
                                disabled={busy}
                                onClick={() =>
                                  void runAction(() =>
                                    onMutateRow({
                                      action: 'delete_row',
                                      sheetUid: activeSheet.uid,
                                      rowIndex: rIdx,
                                      rowId,
                                    }),
                                  )
                                }
                              >
                                ✕
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Snapshot rollback & execution logs */}
      {((status?.snapshotOrdinals?.length ?? 0) > 0 || (status?.logs?.length ?? 0) > 0) && (
        <div className="card-box">
          {(status?.snapshotOrdinals?.length ?? 0) > 0 && (
            <div className="row" style={{ alignItems: 'center', marginBottom: 8 }}>
              <strong style={{ fontSize: 12 }}>⏪ Message Snapshot Rollback</strong>
              <select
                className="input"
                style={{ maxWidth: 200 }}
                value=""
                disabled={busy}
                onChange={(e) => {
                  const ord = parseInt(e.currentTarget.value, 10);
                  if (Number.isFinite(ord)) {
                    void runAction(() =>
                      onMutateRow({ action: 'restore_snapshot', ordinal: ord }),
                    );
                  }
                }}
              >
                <option value="">— Restore from message snapshot —</option>
                <option value="0">Clear &amp; reset to empty tables</option>
                {status!.snapshotOrdinals.map((ord) => (
                  <option key={ord} value={ord}>
                    Restore snapshot at Message #{ord}
                  </option>
                ))}
              </select>
            </div>
          )}

          {(status?.logs?.length ?? 0) > 0 && (
            <div>
              <strong style={{ fontSize: 12 }}>Recent Table Update Logs</strong>
              <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11 }}>
                {status!.logs.slice(0, 8).map((log, i) => (
                  <div key={`${log.at}-${i}`} className="muted">
                    {log.ok ? '✓' : '✕'} [{fmtTime(log.at)}] {log.label}
                    {log.floorsRead ? ` (${log.floorsRead})` : ''}
                    {typeof log.appliedOps === 'number' ? ` · ${log.appliedOps} changes` : ''}
                    {log.reason ? ` · ${log.reason}` : ''}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
