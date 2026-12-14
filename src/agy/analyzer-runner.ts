import crypto from 'node:crypto';
import {
  extractCardAnalyzerConfig,
  resolveActiveAnalyzerPreset,
  type AnalyzerPresetConfig,
  type AnalyzerTaskConfig,
  type NormalizedCardAnalyzerConfig,
} from '../core/analyzer-config.js';
import {
  applyAnalyzerOutputToLorebook,
  assembleAnalyzerTaskPrompt,
  buildIncrementalRead,
  countStoryOrdinals,
  createDefaultStoryAnalyzerState,
  createEmptyChatAnalysisLorebook,
  resolveActiveOpeningGreeting,
  restoreAnalyzerSnapshot,
  resyncAnalyzerStateAfterRollback,
  type AnalyzerRunLogEntry,
  type StoryAnalyzerState,
} from '../core/analyzer-engine.js';
import {
  checkKeywordScan,
  collectDueTasks,
  computeCycleLength,
  computeCyclePosition,
  listAllEnabledTasks,
  resolveTaskBySpec,
} from '../core/analyzer-scheduler.js';
import { TavernStorage } from '../core/storage.js';
import { StoryLogStore, resolveStoryKey } from '../core/story-log.js';
import {
  resolvePeriodicAnalyzerConfig,
  type CharacterCard,
  type Lorebook,
  type PendingAnalyzerTaskJob,
  type PeriodicAnalyzerConfig,
  type PeriodicAnalyzerSubagentModel,
  type StoryTurn,
} from '../core/types.js';
import { proxyChatApi } from './external-api-proxy.js';

const DEFAULT_SESSION_ID = 'default';
const JOB_TTL_MS = 1_800_000; // 30 minutes so queued batches survive OOC troubleshooting pauses
const MAX_LOGS = 40;
const MAX_TRIGGERED_KEYS = 200;

export const ANALYZER_TRIGGER_PLACEHOLDER = '第 #分析 · 执行后台档案分析';
export const ANALYZER_PROMPT_MARKER = '[TAVERN_ANALYZER_JOB]';
const ANALYZER_TRIGGER_RE = /^第\s*#分析\s*·\s*执行后台档案分析$/;
const ANALYZER_STOP_CMD_RE = /^(?:请)?(?:停止|取消|清空|中止)(?:全部|当前|待处理)?(?:后台|档案)?分析(?:任务|队列)?[\s。！!.]*$/i;
const ANALYZER_RESUME_CMD_RE = /^(?:请)?(?:重新|继续|再次|立即|手动)?(?:执行|触发|运行|跑|开始|恢复)(?:全部|当前|待处理|剩余)?(?:后台|档案)?分析(?:任务|队列)?[\s。！!.]*$/i;

export function isAnalyzerTriggerPlaceholder(text: string): boolean {
  return ANALYZER_TRIGGER_RE.test(text.trim());
}

export function isAnalyzerStopCommand(text: string): boolean {
  return ANALYZER_STOP_CMD_RE.test(text.trim());
}

export function isAnalyzerResumeCommand(text: string): boolean {
  return ANALYZER_RESUME_CMD_RE.test(text.trim());
}

export function isAnalyzerSubagentPromptText(text: string | undefined): boolean {
  const s = String(text || '').trim();
  if (!s) return false;
  if (s.includes(ANALYZER_PROMPT_MARKER)) return true;
  if (s.includes('后台档案分析') && (s.includes('story_update_state') || s.includes('提交结果'))) return true;
  if (s.includes('Background Archive Analyzer') || s.includes('analysisCommit')) return true;
  return false;
}

export function getFreshAnalyzerQueueInfo(storage: TavernStorage): {
  count: number;
  newestCreatedAt: number;
  oldestCreatedAt: number;
} {
  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const now = Date.now();
  const fresh = (shared.pendingAnalyzerQueue ?? []).filter((j) => now - j.createdAt <= JOB_TTL_MS);
  if (fresh.length === 0) {
    return { count: 0, newestCreatedAt: 0, oldestCreatedAt: 0 };
  }
  let newest = 0;
  let oldest = Number.POSITIVE_INFINITY;
  for (const j of fresh) {
    if (j.createdAt > newest) newest = j.createdAt;
    if (j.createdAt < oldest) oldest = j.createdAt;
  }
  return { count: fresh.length, newestCreatedAt: newest, oldestCreatedAt: oldest };
}

export function clearPendingAnalyzerQueue(storage: TavernStorage): number {
  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const removed = (shared.pendingAnalyzerQueue ?? []).length + (shared.activeAnalyzerJob ? 1 : 0);
  shared.pendingAnalyzerQueue = undefined;
  shared.activeAnalyzerJob = undefined;
  shared.pendingDirectorInput = undefined;
  shared.pendingDirectorInputAt = undefined;
  if (
    shared.lastUserInputForCommit &&
    (isAnalyzerStopCommand(shared.lastUserInputForCommit) ||
      isAnalyzerTriggerPlaceholder(shared.lastUserInputForCommit) ||
      isAnalyzerResumeCommand(shared.lastUserInputForCommit))
  ) {
    shared.lastUserInputForCommit = undefined;
  }
  storage.saveSession(shared);
  return removed;
}

export function hasActiveAnalyzerJobInFlight(storage: TavernStorage, maxAgeMs = 120_000): boolean {
  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const active = shared.activeAnalyzerJob;
  if (!active) return false;
  return Date.now() - active.createdAt <= maxAgeMs;
}

/** Per-story serialization queue so concurrent external_api runs never race on disk writes */
const externalRunQueues = new Map<string, Promise<unknown>>();

function enqueueStoryWork<T>(storyKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = externalRunQueues.get(storyKey) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  externalRunQueues.set(
    storyKey,
    next.finally(() => {
      if (externalRunQueues.get(storyKey) === next) {
        externalRunQueues.delete(storyKey);
      }
    }),
  );
  return next;
}

function getActiveExternalLorebooks(storage: TavernStorage): Lorebook[] {
  const config = storage.getConfig();
  return config.activeLorebookIds
    .map((id) => storage.getLorebook(id))
    .filter((b): b is Lorebook => b !== null);
}

function loadOrCreateState(
  storage: TavernStorage,
  storyKey: string,
  cardId: string,
): StoryAnalyzerState {
  const saved = storage.getStoryAnalyzerState(storyKey);
  if (saved && saved.storyKey === storyKey) {
    return {
      ...createDefaultStoryAnalyzerState(storyKey, cardId),
      ...saved,
      bookmarks: { ...(saved.bookmarks ?? {}) },
      triggeredKeys: Array.isArray(saved.triggeredKeys) ? [...saved.triggeredKeys] : [],
      logs: Array.isArray(saved.logs) ? [...saved.logs] : [],
    };
  }
  return createDefaultStoryAnalyzerState(storyKey, cardId);
}

function appendRunLog(state: StoryAnalyzerState, entry: AnalyzerRunLogEntry): void {
  state.logs.unshift(entry);
  if (state.logs.length > MAX_LOGS) {
    state.logs = state.logs.slice(0, MAX_LOGS);
  }
  state.updatedAt = new Date().toISOString();
}

function resolveChatVarsForStory(
  storage: TavernStorage,
  storyKey: string,
): Record<string, unknown> {
  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const globalVars = shared.scopedVariables?.global ?? {};
  const chatVars = shared.scopedVariables?.chatByStoryKey?.[storyKey] ?? {};
  return { ...globalVars, ...chatVars };
}

function extractAssistantTextFromProxyBody(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const data = body as Record<string, unknown>;
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const msg = first?.message as Record<string, unknown> | undefined;
  if (typeof msg?.content === 'string' && msg.content.trim()) return msg.content;
  if (Array.isArray(msg?.content)) {
    const joined = msg.content
      .map((part) => (part && typeof part === 'object' ? String((part as Record<string, unknown>).text ?? '') : ''))
      .join('');
    if (joined.trim()) return joined;
  }
  if (typeof first?.text === 'string' && first.text.trim()) return first.text;
  if (typeof data.content === 'string' && data.content.trim()) return data.content;
  return '';
}

function buildExternalApiPayload(params: {
  analyzerCfg: PeriodicAnalyzerConfig;
  cardConfig: NormalizedCardAnalyzerConfig;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}): Record<string, unknown> {
  const { analyzerCfg, cardConfig, messages } = params;
  const ext = analyzerCfg.externalApi;
  const payload: Record<string, unknown> = {
    model: ext.model,
    messages,
  };

  // Card sampling params apply only when card explicitly enabled them; user overrides win
  if (cardConfig.gen.enabled) {
    for (const k of ['temperature', 'top_p', 'top_k', 'presence_penalty', 'frequency_penalty', 'max_tokens'] as const) {
      if (cardConfig.gen[k] !== undefined) payload[k] = cardConfig.gen[k];
    }
    if (cardConfig.gen.reasoning_effort) {
      payload.reasoning_effort = cardConfig.gen.reasoning_effort;
    }
  }
  if (ext.temperature !== undefined) payload.temperature = ext.temperature;
  if (ext.topP !== undefined) payload.top_p = ext.topP;
  if (ext.maxTokens !== undefined) payload.max_tokens = ext.maxTokens;
  if (ext.reasoningEffort) payload.reasoning_effort = ext.reasoningEffort;

  const isDeepSeek = /api\.deepseek\.com|deepseek/i.test(`${ext.url} ${ext.model}`);
  if (isDeepSeek) {
    payload.thinking = { type: ext.thinkingEnabled ? 'enabled' : 'disabled' };
    if (!ext.thinkingEnabled) {
      delete payload.reasoning_effort;
    }
  }

  return payload;
}

export interface ExternalTaskExecutionResult {
  taskKey: string;
  displayName: string;
  ok: boolean;
  outputKey?: string;
  reason?: string;
  sanitizedSummary?: string;
}

export interface ExternalBatchExecutionResult {
  ok: boolean;
  summary: string;
  completed: number;
  failed: number;
  results: ExternalTaskExecutionResult[];
}

export async function runExternalApiAnalyzerBatch(
  storage: TavernStorage,
  params: {
    card: CharacterCard;
    cardConfig: NormalizedCardAnalyzerConfig;
    preset: AnalyzerPresetConfig;
    storyKey: string;
    tasks: Array<{ taskKey: string; config: AnalyzerTaskConfig }>;
    source: 'auto' | 'manual';
    signal?: AbortSignal;
  },
): Promise<ExternalBatchExecutionResult> {
  return enqueueStoryWork(params.storyKey, async () => {
    const config = storage.getConfig();
    const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
    const secrets = storage.getAnalyzerSecrets();
    const storyLog = new StoryLogStore(storage.rootDir);
    const turns = storyLog.readTurns(params.storyKey);
    const openingGreeting = resolveActiveOpeningGreeting(
      params.card,
      config.activeGreetingIndices?.[params.storyKey] ?? 0,
    );
    const userName = config.userName || 'User';
    const externalLorebooks = getActiveExternalLorebooks(storage);
    const results: ExternalTaskExecutionResult[] = [];

    if (!analyzerCfg.externalApi.url || !analyzerCfg.externalApi.model) {
      const reason = '外部副模型 API 未配置地址或模型名';
      const st = loadOrCreateState(storage, params.storyKey, params.card.id);
      for (const item of params.tasks) {
        appendRunLog(st, {
          at: Date.now(),
          taskKey: item.taskKey,
          displayName: item.config.displayName,
          ok: false,
          executor: 'external_api',
          reason,
        });
        results.push({ taskKey: item.taskKey, displayName: item.config.displayName, ok: false, reason });
      }
      storage.saveStoryAnalyzerState(params.storyKey, st);
      return { ok: false, summary: reason, completed: 0, failed: results.length, results };
    }

    const unlimited = analyzerCfg.unlimitedInputChars || params.cardConfig.unlimitedInputChars;

    for (const item of params.tasks) {
      const task = item.config;
      const taskKey = item.taskKey;
      const state = loadOrCreateState(storage, params.storyKey, params.card.id);
      let chatLorebook =
        storage.getChatAnalysisLorebook(params.storyKey) ??
        createEmptyChatAnalysisLorebook(params.storyKey, params.card.name);

      try {
        let bookmark = state.bookmarks[taskKey] ?? 0;
        let inc = buildIncrementalRead({
          openingGreeting,
          turns,
          charName: params.cardConfig.charName || params.card.name,
          userName,
          bookmark,
          customTags: params.cardConfig.customContentTags,
          task,
          useMemorySummary: analyzerCfg.useMemorySummary,
          unlimitedInputChars: unlimited,
        });

        // Manual run resets bookmark if nothing unread so user can re-analyze cleanly
        if ((inc.count === 0 || !inc.rawText) && params.source === 'manual') {
          bookmark = 0;
          inc = buildIncrementalRead({
            openingGreeting,
            turns,
            charName: params.cardConfig.charName || params.card.name,
            userName,
            bookmark: 0,
            customTags: params.cardConfig.customContentTags,
            task,
            useMemorySummary: analyzerCfg.useMemorySummary,
            unlimitedInputChars: unlimited,
          });
        }

        if (inc.count === 0 || !inc.rawText) {
          const reason = '无可读新楼层';
          appendRunLog(state, {
            at: Date.now(),
            taskKey,
            displayName: task.displayName,
            ok: false,
            executor: 'external_api',
            reason,
          });
          storage.saveStoryAnalyzerState(params.storyKey, state);
          results.push({ taskKey, displayName: task.displayName, ok: false, reason });
          continue;
        }

        const assembled = assembleAnalyzerTaskPrompt({
          card: params.card,
          cardConfig: params.cardConfig,
          preset: params.preset,
          taskKey,
          task,
          chatLorebook,
          externalLorebooks,
          incremental: inc,
          userName,
          respectCardFraming: analyzerCfg.respectCardFraming,
          chatVariables: task.readChatVars ? resolveChatVarsForStory(storage, params.storyKey) : undefined,
        });

        if ('error' in assembled) {
          appendRunLog(state, {
            at: Date.now(),
            taskKey,
            displayName: task.displayName,
            ok: false,
            executor: 'external_api',
            reason: assembled.error,
          });
          storage.saveStoryAnalyzerState(params.storyKey, state);
          results.push({ taskKey, displayName: task.displayName, ok: false, reason: assembled.error });
          continue;
        }

        const payload = buildExternalApiPayload({
          analyzerCfg,
          cardConfig: params.cardConfig,
          messages: assembled.messages,
        });
        const callerSignal = params.signal ?? new AbortController().signal;
        const resp = await proxyChatApi(
          {
            mode: 'generate',
            url: analyzerCfg.externalApi.url,
            apiKey: secrets.externalApiKey,
            payload,
          },
          true,
          callerSignal,
        );
        const status = resp.structuredContent?.status ?? 500;
        const body = resp.structuredContent?.body;
        if (status < 200 || status >= 300) {
          const errMsg =
            (body && typeof body === 'object' && 'error' in body
              ? String((body as { error?: { message?: string } }).error?.message ?? '')
              : '') || `HTTP ${status}`;
          throw new Error(errMsg);
        }

        const reply = extractAssistantTextFromProxyBody(body);
        const applied = applyAnalyzerOutputToLorebook({
          lorebook: chatLorebook,
          state,
          task,
          taskKey,
          rawOutput: reply,
          endOrdinal: inc.endFloor,
          enableSanitizer: analyzerCfg.enableSanitizer,
        });

        if (!applied.ok) {
          throw new Error(applied.reason || '分析输出无效');
        }

        appendRunLog(state, {
          at: Date.now(),
          taskKey,
          displayName: task.displayName,
          ok: true,
          executor: 'external_api',
          outputKey: task.outputKey || undefined,
          floorsRead: `${inc.startFloor}-${inc.endFloor}`,
          sanitizedSummary: applied.sanitizedSummary || undefined,
        });

        storage.saveChatAnalysisLorebook(params.storyKey, chatLorebook);
        storage.saveStoryAnalyzerState(params.storyKey, state);
        results.push({
          taskKey,
          displayName: task.displayName,
          ok: true,
          outputKey: task.outputKey || undefined,
          sanitizedSummary: applied.sanitizedSummary || undefined,
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        appendRunLog(state, {
          at: Date.now(),
          taskKey,
          displayName: task.displayName,
          ok: false,
          executor: 'external_api',
          reason,
        });
        storage.saveStoryAnalyzerState(params.storyKey, state);
        results.push({ taskKey, displayName: task.displayName, ok: false, reason });
      }
    }

    const completed = results.filter((r) => r.ok).length;
    const failed = results.length - completed;
    return {
      ok: failed === 0 && completed > 0,
      summary: `${completed}/${results.length} 个分析任务完成${failed > 0 ? `（${failed} 失败）` : ''}`,
      completed,
      failed,
      results,
    };
  });
}

export interface AfterTurnCommitEvaluation {
  queuedCount: number;
  mode: 'disabled' | 'subagent' | 'external_api';
  subagentModel?: PeriodicAnalyzerSubagentModel;
  taskNames?: string[];
}

/**
 * Evaluates scheduled periodic-analyzer tasks immediately after `story_commit_turn` persists a new floor.
 * - In `external_api` mode: launches non-blocking sequential background execution.
 * - In `subagent` mode: stages pending jobs on shared session for `story-director` to dispatch `story-analyzer`.
 */
export function evaluateAnalyzerAfterTurnCommit(
  storage: TavernStorage,
  params: {
    card: CharacterCard | null;
    storyKey: string;
    turns: StoryTurn[];
  },
): AfterTurnCommitEvaluation {
  const { card, storyKey, turns } = params;
  if (!card) return { queuedCount: 0, mode: 'disabled' };

  const config = storage.getConfig();
  const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
  if (!analyzerCfg.enabled) return { queuedCount: 0, mode: 'disabled' };

  const cardConfig = extractCardAnalyzerConfig(card);
  if (!cardConfig) return { queuedCount: 0, mode: 'disabled' };

  const preset = resolveActiveAnalyzerPreset(cardConfig, analyzerCfg.activePresetByCard?.[card.id]);
  const openingGreeting = resolveActiveOpeningGreeting(
    card,
    config.activeGreetingIndices?.[storyKey] ?? 0,
  );
  const currentOrdinal = countStoryOrdinals(turns, openingGreeting);
  if (currentOrdinal <= 0) return { queuedCount: 0, mode: analyzerCfg.executor };

  const state = loadOrCreateState(storage, storyKey, card.id);
  // First-time baseline alignment:
  // On Turn #1 with opening greeting (currentOrdinal=2), baseline=1 -> triggers ordinal 2 (pos 2),
  // matching SillyTavern where chat[0] is the opening greeting.
  // If enabled mid-playthrough (turns.length > 1), anchor baseline at currentOrdinal - 1 so only
  // the newly committed turn is evaluated instead of backfilling old history unexpectedly.
  if (state.baselineOrdinal === 0 && currentOrdinal > 1) {
    state.baselineOrdinal = currentOrdinal - 1;
  }

  const triggeredSet = new Set(state.triggeredKeys);
  const { due } = collectDueTasks({
    preset,
    baselineOrdinal: state.baselineOrdinal,
    currentOrdinal,
    triggeredKeys: triggeredSet,
  });

  state.baselineOrdinal = currentOrdinal;
  for (const d of due) triggeredSet.add(d.idempotencyKey);
  state.triggeredKeys = Array.from(triggeredSet).slice(-MAX_TRIGGERED_KEYS);

  if (due.length === 0) {
    state.updatedAt = new Date().toISOString();
    storage.saveStoryAnalyzerState(storyKey, state);
    return { queuedCount: 0, mode: analyzerCfg.executor };
  }

  // Pre-filter keyword scans & empty reads before queuing/spawning subagents
  const userName = config.userName || 'User';
  const unlimited = analyzerCfg.unlimitedInputChars || cardConfig.unlimitedInputChars;
  const executable: Array<{ taskKey: string; config: AnalyzerTaskConfig }> = [];

  for (const item of due) {
    const bookmark = state.bookmarks[item.taskKey] ?? 0;
    const inc = buildIncrementalRead({
      openingGreeting,
      turns,
      charName: cardConfig.charName || card.name,
      userName,
      bookmark,
      customTags: cardConfig.customContentTags,
      task: item.config,
      useMemorySummary: analyzerCfg.useMemorySummary,
      unlimitedInputChars: unlimited,
    });
    if (inc.count === 0 || !inc.rawText) continue;
    const kw = checkKeywordScan(item.config, inc.rawText);
    if (!kw.run) continue; // Bookmark deliberately held for rescan next cycle
    executable.push({ taskKey: item.taskKey, config: item.config });
  }

  state.updatedAt = new Date().toISOString();
  storage.saveStoryAnalyzerState(storyKey, state);

  if (executable.length === 0) {
    return { queuedCount: 0, mode: analyzerCfg.executor };
  }

  if (analyzerCfg.executor === 'external_api') {
    void runExternalApiAnalyzerBatch(storage, {
      card,
      cardConfig,
      preset,
      storyKey,
      tasks: executable,
      source: 'auto',
    }).catch((err) => {
      console.error('[TavernAnalyzer] External API batch error:', err);
    });
    return {
      queuedCount: executable.length,
      mode: 'external_api',
      taskNames: executable.map((t) => t.config.displayName),
    };
  }

  // Subagent executor: stage ordered jobs with 5-min TTL on shared session
  const now = Date.now();
  const newJobs: PendingAnalyzerTaskJob[] = executable.map((t) => ({
    jobId: `anl-${now}-${crypto.randomBytes(3).toString('hex')}`,
    storyKey,
    cardId: card.id,
    presetId: preset.id,
    taskKey: t.taskKey,
    displayName: t.config.displayName,
    source: 'auto',
    endOrdinal: currentOrdinal,
    createdAt: now,
  }));

  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const existingFresh = (shared.pendingAnalyzerQueue ?? []).filter(
    (j) => now - j.createdAt <= JOB_TTL_MS && j.storyKey === storyKey,
  );
  shared.pendingAnalyzerQueue = [...existingFresh, ...newJobs];
  storage.saveSession(shared);

  return {
    queuedCount: shared.pendingAnalyzerQueue.length,
    mode: 'subagent',
    subagentModel: analyzerCfg.subagentModel,
    taskNames: executable.map((t) => t.config.displayName),
  };
}

export interface PoppedSubagentJobBundle {
  job: PendingAnalyzerTaskJob;
  systemMessage: string;
  remainingAfterPop: number;
}

/**
 * Called by `SessionStart` when a `story-analyzer` subagent boots (no `pendingDirectorInput` active).
 * Pops the next fresh job and builds its prompt on-demand from latest disk state so chained tasks
 * always see the freshly committed output of preceding tasks.
 */
export function popAndBuildNextSubagentJob(
  storage: TavernStorage,
): PoppedSubagentJobBundle | null {
  const config = storage.getConfig();
  const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
  if (!analyzerCfg.enabled) {
    return null;
  }

  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const now = Date.now();
  const freshQueue = (shared.pendingAnalyzerQueue ?? []).filter(
    (j) => now - j.createdAt <= JOB_TTL_MS,
  );
  if (freshQueue.length === 0) {
    if (shared.pendingAnalyzerQueue && shared.pendingAnalyzerQueue.length > 0) {
      shared.pendingAnalyzerQueue = undefined;
      storage.saveSession(shared);
    }
    return null;
  }

  // If a prior subagent job was interrupted/canceled before committing, record an audit log entry
  if (shared.activeAnalyzerJob) {
    const prev = shared.activeAnalyzerJob;
    const prevState = loadOrCreateState(storage, prev.storyKey, prev.cardId);
    appendRunLog(prevState, {
      at: now,
      taskKey: prev.taskKey,
      displayName: prev.displayName,
      ok: false,
      executor: 'subagent',
      reason: '上次分析中断未提交',
    });
    storage.saveStoryAnalyzerState(prev.storyKey, prevState);
    shared.activeAnalyzerJob = undefined;
  }

  const storyLog = new StoryLogStore(storage.rootDir);
  const externalLorebooks = getActiveExternalLorebooks(storage);
  const userName = config.userName || 'User';

  while (freshQueue.length > 0) {
    const job = freshQueue.shift()!;
    const card = storage.getCard(job.cardId);
    const cardConfig = extractCardAnalyzerConfig(card);
    if (!card || !cardConfig) continue;

    const preset = resolveActiveAnalyzerPreset(cardConfig, job.presetId);
    const task =
      job.taskKey === 'startup'
        ? preset.startupTask
        : preset.tasks.find((t) => `task_${t.id}` === job.taskKey);
    if (!task) continue;

    const turns = storyLog.readTurns(job.storyKey);
    const openingGreeting = resolveActiveOpeningGreeting(
      card,
      config.activeGreetingIndices?.[job.storyKey] ?? 0,
    );
    const state = loadOrCreateState(storage, job.storyKey, card.id);
    const chatLorebook = storage.getChatAnalysisLorebook(job.storyKey);
    const unlimited = analyzerCfg.unlimitedInputChars || cardConfig.unlimitedInputChars;

    let bookmark = state.bookmarks[job.taskKey] ?? 0;
    let inc = buildIncrementalRead({
      openingGreeting,
      turns,
      charName: cardConfig.charName || card.name,
      userName,
      bookmark,
      customTags: cardConfig.customContentTags,
      task,
      useMemorySummary: analyzerCfg.useMemorySummary,
      unlimitedInputChars: unlimited,
    });
    if ((inc.count === 0 || !inc.rawText) && job.source === 'manual') {
      bookmark = 0;
      inc = buildIncrementalRead({
        openingGreeting,
        turns,
        charName: cardConfig.charName || card.name,
        userName,
        bookmark: 0,
        customTags: cardConfig.customContentTags,
        task,
        useMemorySummary: analyzerCfg.useMemorySummary,
        unlimitedInputChars: unlimited,
      });
    }
    if (inc.count === 0 || !inc.rawText) continue;

    const assembled = assembleAnalyzerTaskPrompt({
      card,
      cardConfig,
      preset,
      taskKey: job.taskKey,
      task,
      chatLorebook,
      externalLorebooks,
      incremental: inc,
      userName,
      respectCardFraming: analyzerCfg.respectCardFraming,
      chatVariables: task.readChatVars ? resolveChatVarsForStory(storage, job.storyKey) : undefined,
    });
    if ('error' in assembled) {
      appendRunLog(state, {
        at: Date.now(),
        taskKey: job.taskKey,
        displayName: task.displayName,
        ok: false,
        executor: 'subagent',
        reason: assembled.error,
      });
      storage.saveStoryAnalyzerState(job.storyKey, state);
      continue;
    }

    const updatedJob: PendingAnalyzerTaskJob = {
      ...job,
      endOrdinal: inc.endFloor,
      createdAt: now,
    };
    shared.pendingAnalyzerQueue = freshQueue.length > 0 ? freshQueue : undefined;
    shared.activeAnalyzerJob = updatedJob;
    storage.saveSession(shared);

    const commitContract = [
      '[Background Archive Analysis Delivery Contract]',
      `- jobId: ${updatedJob.jobId}`,
      `- taskName: ${task.displayName}`,
      `- floorsRead: ${inc.startFloor}-${inc.endFloor}`,
      `- remainingAfterThis: ${freshQueue.length}`,
      'Generate ONLY the exact structured analysis output required by the task instructions above (no preamble, no prose continuation, no explanations).',
      'Then submit it by calling `call_mcp_tool` with:',
      '  ServerName: "tavern-in-agy_tavern-in-agy"',
      '  ToolName: "story_update_state"',
      `  Arguments: { "analysisCommit": { "jobId": "${updatedJob.jobId}", "content": "<your complete structured output>" } }`,
      'After the tool succeeds, reply with ONLY 1 concise line reporting completion and `[REMAINING:<remainingCount>]`.',
    ].join('\n');

    return {
      job: updatedJob,
      systemMessage: `${assembled.subagentSystemPrompt}\n\n---\n\n${commitContract}`,
      remainingAfterPop: freshQueue.length,
    };
  }

  shared.pendingAnalyzerQueue = undefined;
  storage.saveSession(shared);
  return null;
}

export interface CommitSubagentAnalysisResult {
  ok: boolean;
  displayName?: string;
  outputKey?: string;
  sanitizedSummary?: string;
  remainingCount: number;
  reason?: string;
}

/**
 * Persists a `story-analyzer` subagent's structured analysis output submitted via `story_update_state`.
 */
export function commitSubagentAnalysisResult(
  storage: TavernStorage,
  params: { jobId: string; content: string },
): CommitSubagentAnalysisResult {
  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const remainingCount = (shared.pendingAnalyzerQueue ?? []).filter(
    (j) => Date.now() - j.createdAt <= JOB_TTL_MS,
  ).length;

  const job = shared.activeAnalyzerJob;
  if (!job || (params.jobId && job.jobId !== params.jobId)) {
    return {
      ok: false,
      remainingCount,
      reason: `未找到匹配的分析任务 (${params.jobId || 'empty'})`,
    };
  }

  const config = storage.getConfig();
  const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
  const card = storage.getCard(job.cardId);
  const cardConfig = extractCardAnalyzerConfig(card);
  if (!card || !cardConfig) {
    shared.activeAnalyzerJob = undefined;
    storage.saveSession(shared);
    return { ok: false, remainingCount, reason: '角色卡或其分析配置不存在' };
  }

  const preset = resolveActiveAnalyzerPreset(cardConfig, job.presetId);
  const task =
    job.taskKey === 'startup'
      ? preset.startupTask
      : preset.tasks.find((t) => `task_${t.id}` === job.taskKey);
  if (!task) {
    shared.activeAnalyzerJob = undefined;
    storage.saveSession(shared);
    return { ok: false, remainingCount, reason: `任务不存在：${job.taskKey}` };
  }

  const state = loadOrCreateState(storage, job.storyKey, card.id);
  const chatLorebook =
    storage.getChatAnalysisLorebook(job.storyKey) ??
    createEmptyChatAnalysisLorebook(job.storyKey, card.name);

  const applied = applyAnalyzerOutputToLorebook({
    lorebook: chatLorebook,
    state,
    task,
    taskKey: job.taskKey,
    rawOutput: params.content,
    endOrdinal: job.endOrdinal,
    enableSanitizer: analyzerCfg.enableSanitizer,
  });

  if (!applied.ok) {
    appendRunLog(state, {
      at: Date.now(),
      taskKey: job.taskKey,
      displayName: task.displayName,
      ok: false,
      executor: 'subagent',
      reason: applied.reason,
    });
    storage.saveStoryAnalyzerState(job.storyKey, state);
    shared.activeAnalyzerJob = undefined;
    storage.saveSession(shared);
    return {
      ok: false,
      displayName: task.displayName,
      remainingCount,
      reason: applied.reason,
    };
  }

  appendRunLog(state, {
    at: Date.now(),
    taskKey: job.taskKey,
    displayName: task.displayName,
    ok: true,
    executor: 'subagent',
    outputKey: task.outputKey || undefined,
    floorsRead: `<= ${job.endOrdinal}`,
    sanitizedSummary: applied.sanitizedSummary || undefined,
  });

  storage.saveChatAnalysisLorebook(job.storyKey, chatLorebook);
  storage.saveStoryAnalyzerState(job.storyKey, state);
  shared.activeAnalyzerJob = undefined;
  storage.saveSession(shared);

  return {
    ok: true,
    displayName: task.displayName,
    outputKey: task.outputKey || undefined,
    sanitizedSummary: applied.sanitizedSummary || undefined,
    remainingCount,
  };
}

export async function runManualAnalyzerTasks(
  storage: TavernStorage,
  params: {
    taskSpec?: string;
    runAll?: boolean;
    signal?: AbortSignal;
  },
): Promise<{
  ok: boolean;
  mode: 'external_api' | 'subagent';
  summary: string;
  stagedCount?: number;
  subagentModel?: PeriodicAnalyzerSubagentModel;
  triggerPlaceholder?: string;
  results?: ExternalTaskExecutionResult[];
}> {
  const config = storage.getConfig();
  const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
  const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
  const cardConfig = extractCardAnalyzerConfig(card);
  if (!card || !cardConfig) {
    return {
      ok: false,
      mode: analyzerCfg.executor,
      summary: '当前激活角色卡未内嵌周期分析配置',
    };
  }

  const activeSlot = config.activeChatSlots?.[card.id] || 'default';
  const storyKey = resolveStoryKey(card.id, activeSlot);
  const preset = resolveActiveAnalyzerPreset(cardConfig, analyzerCfg.activePresetByCard?.[card.id]);

  let selected: Array<{ taskKey: string; config: AnalyzerTaskConfig }> = [];
  if (params.runAll || !params.taskSpec?.trim()) {
    selected = listAllEnabledTasks(preset);
  } else {
    const specs = params.taskSpec
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const sp of specs) {
      const hit = resolveTaskBySpec(preset, sp);
      if (hit) selected.push(hit);
    }
  }

  if (selected.length === 0) {
    return {
      ok: false,
      mode: analyzerCfg.executor,
      summary: '未找到可执行的分析任务',
    };
  }

  if (analyzerCfg.executor === 'external_api') {
    const res = await runExternalApiAnalyzerBatch(storage, {
      card,
      cardConfig,
      preset,
      storyKey,
      tasks: selected,
      source: 'manual',
      signal: params.signal,
    });
    return {
      ok: res.ok,
      mode: 'external_api',
      summary: res.summary,
      results: res.results,
    };
  }

  // Subagent mode: stage jobs and return lightweight trigger placeholder for chat dispatch
  const storyLog = new StoryLogStore(storage.rootDir);
  const turns = storyLog.readTurns(storyKey);
  const openingGreeting = resolveActiveOpeningGreeting(
    card,
    config.activeGreetingIndices?.[storyKey] ?? 0,
  );
  const currentOrdinal = countStoryOrdinals(turns, openingGreeting);
  const now = Date.now();
  const jobs: PendingAnalyzerTaskJob[] = selected.map((item) => ({
    jobId: `anl-${now}-${crypto.randomBytes(3).toString('hex')}`,
    storyKey,
    cardId: card.id,
    presetId: preset.id,
    taskKey: item.taskKey,
    displayName: item.config.displayName,
    source: 'manual',
    endOrdinal: currentOrdinal,
    createdAt: now,
  }));

  const shared = storage.getSession(DEFAULT_SESSION_ID);
  shared.pendingAnalyzerQueue = jobs;
  // Clear any prior uncommitted active job & stale RP writer input when starting a fresh manual batch
  shared.activeAnalyzerJob = undefined;
  shared.pendingDirectorInput = undefined;
  shared.pendingDirectorInputAt = undefined;
  shared.stagedSidePaneInput = undefined;
  shared.stagedSidePaneInputAt = undefined;
  shared.pendingDirectorScriptPrompts = undefined;
  storage.saveSession(shared);

  return {
    ok: true,
    mode: 'subagent',
    stagedCount: jobs.length,
    subagentModel: analyzerCfg.subagentModel,
    triggerPlaceholder: ANALYZER_TRIGGER_PLACEHOLDER,
    summary: `已排队 ${jobs.length} 个子智能体分析任务（${analyzerCfg.subagentModel} 档），发送触发消息即可执行`,
  };
}

export function rollbackAnalyzerOutput(
  storage: TavernStorage,
): { ok: boolean; outputKey?: string; reason?: string } {
  const config = storage.getConfig();
  const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
  if (!card) return { ok: false, reason: '未激活角色卡' };
  const activeSlot = config.activeChatSlots?.[card.id] || 'default';
  const storyKey = resolveStoryKey(card.id, activeSlot);
  const lorebook = storage.getChatAnalysisLorebook(storyKey);
  const state = storage.getStoryAnalyzerState(storyKey);
  if (!lorebook || !state) return { ok: false, reason: '当前存档暂无动态档案记录' };

  const res = restoreAnalyzerSnapshot(lorebook, state);
  if (res.ok) {
    storage.saveChatAnalysisLorebook(storyKey, lorebook);
    storage.saveStoryAnalyzerState(storyKey, state);
  }
  return res;
}

export function syncAnalyzerOnHistoryMutation(
  storage: TavernStorage,
  card: CharacterCard | null,
  storyKey: string,
  newTurns: StoryTurn[],
): void {
  if (!card) return;
  const state = storage.getStoryAnalyzerState(storyKey);
  if (!state) return;
  const config = storage.getConfig();
  const cardConfig = extractCardAnalyzerConfig(card);
  const openingGreeting = resolveActiveOpeningGreeting(
    card,
    config.activeGreetingIndices?.[storyKey] ?? 0,
  );
  const newOrd = countStoryOrdinals(newTurns, openingGreeting);
  const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
  const preset = cardConfig
    ? resolveActiveAnalyzerPreset(cardConfig, analyzerCfg.activePresetByCard?.[card.id])
    : null;
  const cycleLen = preset ? computeCycleLength(preset.startupTask, preset.tasks) : 1;

  if (resyncAnalyzerStateAfterRollback(state, newOrd, cycleLen)) {
    storage.saveStoryAnalyzerState(storyKey, state);
  }
}

export async function fetchAnalyzerExternalModels(
  storage: TavernStorage,
  params: { url?: string; apiKey?: string; signal?: AbortSignal },
): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const config = storage.getConfig();
  const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
  const secrets = storage.getAnalyzerSecrets();
  const url = (params.url ?? analyzerCfg.externalApi.url).trim();
  const apiKey = (params.apiKey !== undefined ? params.apiKey : secrets.externalApiKey) ?? '';
  if (!url) return { ok: false, models: [], error: '请先填写外部模型 API 地址' };

  const resp = await proxyChatApi(
    { mode: 'models_get', url, apiKey },
    true,
    params.signal ?? new AbortController().signal,
  );
  const status = resp.structuredContent?.status ?? 500;
  const body = resp.structuredContent?.body as Record<string, unknown> | undefined;
  if (status < 200 || status >= 300) {
    const errMsg =
      (body?.error && typeof body.error === 'object'
        ? String((body.error as { message?: string }).message ?? '')
        : '') || `HTTP ${status}`;
    return { ok: false, models: [], error: errMsg };
  }
  const list = Array.isArray(body?.data) ? body.data : [];
  const models = list
    .map((m) => (m && typeof m === 'object' ? String((m as Record<string, unknown>).id ?? '').trim() : ''))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  return { ok: true, models };
}

export interface AnalyzerStatusSnapshot {
  config: PeriodicAnalyzerConfig;
  hasExternalApiKey: boolean;
  hasCardConfig: boolean;
  storyKey: string;
  activePresetId: string;
  presets: Array<{ id: string; name: string; description: string; taskCount: number }>;
  cycleLength: number;
  currentOrdinal: number;
  currentPosition: number;
  pendingQueueCount: number;
  tasks: Array<{
    taskKey: string;
    id: number;
    displayName: string;
    enabled: boolean;
    manualOnly: boolean;
    cyclePositions: number[];
    outputKey: string;
    outputConstant: boolean;
    keywordScanEnabled: boolean;
    bookmark: number;
  }>;
  entries: Array<{
    uid: string;
    comment: string;
    keys: string[];
    constant: boolean;
    enabled: boolean;
    position: string;
    depth?: number;
    order: number;
    content: string;
  }>;
  lastSnapshot?: { outputKey: string; taskName: string; at: number };
  logs: AnalyzerRunLogEntry[];
}

export function buildAnalyzerStatusSnapshot(
  storage: TavernStorage,
): AnalyzerStatusSnapshot {
  const config = storage.getConfig();
  const analyzerCfg = resolvePeriodicAnalyzerConfig(config.periodicAnalyzer);
  const secrets = storage.getAnalyzerSecrets();
  const card = config.activeCardId ? storage.getCard(config.activeCardId) : null;
  const cardConfig = extractCardAnalyzerConfig(card);
  const activeSlot = card ? config.activeChatSlots?.[card.id] || 'default' : 'default';
  const storyKey = card ? resolveStoryKey(card.id, activeSlot) : 'default';

  const shared = storage.getSession(DEFAULT_SESSION_ID);
  const now = Date.now();
  const pendingQueueCount = (shared.pendingAnalyzerQueue ?? []).filter(
    (j) => now - j.createdAt <= JOB_TTL_MS && j.storyKey === storyKey,
  ).length;

  const chatLorebook = card ? storage.getChatAnalysisLorebook(storyKey) : null;
  const state = card ? storage.getStoryAnalyzerState(storyKey) : null;

  const entries = (chatLorebook?.entries ?? []).map((e) => ({
    uid: e.uid,
    comment: e.comment,
    keys: e.keys,
    constant: e.constant,
    enabled: e.enabled,
    position: e.position,
    depth: e.depth,
    order: e.order,
    content: e.content,
  }));

  if (!card || !cardConfig) {
    return {
      config: analyzerCfg,
      hasExternalApiKey: Boolean(secrets.externalApiKey),
      hasCardConfig: false,
      storyKey,
      activePresetId: '',
      presets: [],
      cycleLength: 0,
      currentOrdinal: 0,
      currentPosition: 0,
      pendingQueueCount,
      tasks: [],
      entries,
      lastSnapshot: state?.lastSnapshot
        ? {
            outputKey: state.lastSnapshot.outputKey,
            taskName: state.lastSnapshot.taskName,
            at: state.lastSnapshot.at,
          }
        : undefined,
      logs: state?.logs ?? [],
    };
  }

  const preset = resolveActiveAnalyzerPreset(cardConfig, analyzerCfg.activePresetByCard?.[card.id]);
  const storyLog = new StoryLogStore(storage.rootDir);
  const turns = storyLog.readTurns(storyKey);
  const openingGreeting = resolveActiveOpeningGreeting(
    card,
    config.activeGreetingIndices?.[storyKey] ?? 0,
  );
  const currentOrdinal = countStoryOrdinals(turns, openingGreeting);
  const cycleLength = computeCycleLength(preset.startupTask, preset.tasks);
  const currentPosition = computeCyclePosition(currentOrdinal, cycleLength);

  const taskRows: AnalyzerStatusSnapshot['tasks'] = [];
  if (preset.startupTask.enabled || preset.startupTask.promptKey) {
    taskRows.push({
      taskKey: 'startup',
      id: 0,
      displayName: preset.startupTask.displayName,
      enabled: preset.startupTask.enabled,
      manualOnly: preset.startupTask.manualOnly,
      cyclePositions: preset.startupTask.cyclePositions,
      outputKey: preset.startupTask.outputKey,
      outputConstant: preset.startupTask.outputConstant,
      keywordScanEnabled: preset.startupTask.keywordScanEnabled,
      bookmark: state?.bookmarks?.startup ?? 0,
    });
  }
  for (const t of preset.tasks) {
    const taskKey = `task_${t.id}`;
    taskRows.push({
      taskKey,
      id: t.id,
      displayName: t.displayName,
      enabled: t.enabled,
      manualOnly: t.manualOnly,
      cyclePositions: t.cyclePositions,
      outputKey: t.outputKey,
      outputConstant: t.outputConstant,
      keywordScanEnabled: t.keywordScanEnabled,
      bookmark: state?.bookmarks?.[taskKey] ?? 0,
    });
  }

  return {
    config: analyzerCfg,
    hasExternalApiKey: Boolean(secrets.externalApiKey),
    hasCardConfig: true,
    storyKey,
    activePresetId: preset.id,
    presets: cardConfig.presets.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      taskCount: (p.startupTask.enabled ? 1 : 0) + p.tasks.filter((t) => t.enabled).length,
    })),
    cycleLength,
    currentOrdinal,
    currentPosition,
    pendingQueueCount,
    tasks: taskRows,
    entries,
    lastSnapshot: state?.lastSnapshot
      ? {
          outputKey: state.lastSnapshot.outputKey,
          taskName: state.lastSnapshot.taskName,
          at: state.lastSnapshot.at,
        }
      : undefined,
    logs: state?.logs ?? [],
  };
}
