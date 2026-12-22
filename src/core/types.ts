export interface LorebookEntry {
  uid: string;
  /** Original World Info metadata, without duplicating large entry texts. */
  nativeFields?: Record<string, unknown>;
  nativeKey?: string;
  keys: string[];
  secondaryKeys: string[];
  selective: boolean;
  /** 0 = AND_ANY, 1 = NOT_ALL, 2 = NOT_ANY, 3 = AND_ALL */
  selectiveLogic: 0 | 1 | 2 | 3;
  constant: boolean;
  content: string;
  comment: string;
  enabled: boolean;
  order: number;
  position: LorebookPosition;
  /** Outlet name for `position === 'outlet'` (ST position 7); injected only via `{{outlet::Name}}` */
  outletName?: string;
  depth?: number;
  /** SillyTavern in-chat injection role (0=system, 1=user, 2=assistant) */
  role?: 'system' | 'user' | 'assistant';
  caseSensitive?: boolean;
  matchWholeWords?: boolean;
  excludeRecursion?: boolean;
  preventRecursion?: boolean;
  delayUntilRecursion?: boolean;
  scanDepth?: number;
  /** SillyTavern Timed Effects: keep active in context for N turns after trigger (0 = off) */
  sticky?: number;
  /** SillyTavern Timed Effects: block re-trigger for N turns after sticky expires (0 = off) */
  cooldown?: number;
  /** SillyTavern Timed Effects: only allow activation after turn N (0 = off) */
  delay?: number;
  /** SillyTavern Trigger % (1–100; default 100) */
  probability?: number;
  /** Whether probability gating is active (default true when probability < 100) */
  useProbability?: boolean;
}

export type WorldInfoInsertionStrategy = 'character_first' | 'sorted_evenly' | 'global_first';

export interface WorldInfoGlobalSettings {
  /** Recent messages scanned by default (default 5) */
  scanDepth: number;
  /** Context % budget cap of effective available context (default 43) */
  contextPercent: number;
  /** Hard token budget cap (0 = unlimited / use contextPercent only) */
  budgetCap: number;
  /** Minimum keyword activations; scans deeper when > 0 (default 0) */
  minActivations: number;
  /** Max depth for min-activations fallback (0 = unlimited) */
  maxDepth: number;
  /** Max recursion steps (0 = unlimited up to safety limit) */
  maxRecursionSteps: number;
  /** Ordering strategy across Character vs Global lorebooks */
  insertionStrategy: WorldInfoInsertionStrategy;
  /** Include speaker names in the scanned chat buffer */
  includeNames: boolean;
  /** Enable recursive scanning globally */
  recursiveScan: boolean;
  /** Global default for Case-Sensitive keyword matching */
  caseSensitive: boolean;
  /** Global default for Match Whole Words */
  matchWholeWords: boolean;
  /** Score entries by number of matched keywords */
  useGroupScoring: boolean;
  /** Surface an overflow indicator when entries are dropped by World Info budget */
  alertOnOverflow: boolean;
}

export interface LorebookEntryTimedState {
  stickyUntilTurn?: number;
  cooldownUntilTurn?: number;
}

/**
 * SillyTavern World Info insertion positions:
 * 0 before_char · 1 after_char · 2 before_an · 3 after_an · 4 in_chat (@ Depth)
 * 5 before_example · 6 after_example · 7 outlet
 */
export type LorebookPosition =
  | 'before_char'
  | 'after_char'
  | 'before_an'
  | 'after_an'
  | 'in_chat'
  | 'before_example'
  | 'after_example'
  | 'outlet';

export interface Lorebook {
  id: string;
  nativeFields?: Record<string, unknown>;
  name: string;
  description?: string;
  scanDepth: number;
  tokenBudget: number;
  recursiveScanning: boolean;
  maxRecursionSteps: number;
  entries: LorebookEntry[];
  importedAt: string;
}

export interface TavernHelperScriptButton {
  name: string;
  visible: boolean;
}

export interface TavernHelperScript {
  id?: string;
  name: string;
  content: string;
  enabled: boolean;
  info?: string;
  data?: Record<string, unknown>;
  source?: 'global' | 'preset' | 'card';
  button?: { enabled: boolean; buttons: TavernHelperScriptButton[] };
}

import type {
  MemoryLongTermMode,
  PendingPlotPlan,
  PlotPlannerConfig,
  TableDatabaseConfig,
} from './table-db-types.js';
export * from './table-db-types.js';

export interface CharacterCard {
  id: string;
  name: string;
  creator?: string;
  characterVersion?: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  alternateGreetings?: string[];
  messageExample: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  creatorNotes: string;
  tags: string[];
  avatar?: string;
  avatarDataUrl?: string;
  embeddedLorebook?: Lorebook;
  /** Primary standalone World Info lorebook ID linked to this character */
  primaryLorebookId?: string;
  /** Additional standalone World Info lorebook IDs linked to this character (active simultaneously) */
  additionalLorebookIds?: string[];
  regexScripts?: RegexScript[];
  tavernHelperScripts?: TavernHelperScript[];
  customExtensions?: Record<string, unknown>;
  resourceOrigins?: string[];
  importedAt: string;
}

export interface PresetPromptItem {
  identifier: string;
  name: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  enabled: boolean;
  marker: boolean;
  injectionPosition: number;
  injectionDepth: number;
  injectionOrder: number;
  isSectionHeader: boolean;
  forbidOverrides?: boolean;
  /** True when the prompt exists in the preset library (`prompts_unused`) rather than active `prompt_order`. */
  unused?: boolean;
  /** Extra metadata attached by TavernHelper / community preset scripts. */
  extra?: Record<string, unknown>;
}

export interface RegexScript {
  id?: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  disabled: boolean;
  placement: number[];
  /** Preserve a standalone import's explicit empty source list. */
  strictPlacement?: boolean;
  trimStrings?: string[];
  markdownOnly?: boolean;
  promptOnly?: boolean;
  runOnEdit?: boolean;
  minDepth?: number | null;
  maxDepth?: number | null;
  /** 0 = NONE, 1 = RAW, 2 = ESCAPED */
  substituteRegex?: number;
}

export interface Preset {
  id: string;
  name: string;
  prompts: PresetPromptItem[];
  regexScripts: RegexScript[];
  tavernHelperScripts?: TavernHelperScript[];
  /** Preserved arbitrary preset.extensions keys (excluding regex_scripts/tavern_helper.scripts) and tavern_helper.variables. */
  extensions?: Record<string, unknown>;
  resourceOrigins?: string[];
  samplingMeta: Record<string, unknown>;
  importedAt: string;
}

export interface LiveCharacterState {
  location: string;
  timeOfDay: string;
  mood: string;
  outfit: string;
  affection: number;
  inventory: string[];
  activeGoals: string[];
  customFields: Record<string, string>;
  summary: string;
  updatedAt: string;
}

export interface StoryTurn {
  /** Imported player input not followed by an assistant message. */
  userOnly?: true;
  turnId: string;
  index: number;
  userMessage?: string;
  /** Speaker at the time of the turn. Older logs use the pre-migration name. */
  userName?: string;
  narrative: string;
  /** Original floor text for display regexes that consume MVU markup. */
  displayNarrative?: string;
  /** Parsed commands for the live MVU event. Older turns predate this field. */
  mvuCommands?: MvuCommand[];
  thought?: string;
  /** Per-turn concise plot summary (~200 chars) used when this floor falls outside the full-prose window */
  memorySummary?: string;
  /** Optional fields keep existing JSONL snapshots readable after a plugin upgrade. */
  statsSnapshot?: Partial<LiveCharacterState>;
  /** Per-floor MVU stat_data snapshot for exact rollback on Swipe/Re-roll */
  statData?: Record<string, unknown>;
  /** Explicit message-variable replacement, including intentionally removed or empty data. */
  statDataReplaced?: boolean;
  options?: Array<{ label: string; category: string; text: string }>;
  /** Assistant message excluded from AI context (`/hide`, ST `is_system`) but still shown dimmed */
  hidden?: boolean;
  /** User message excluded from AI context (`/hide`) */
  userHidden?: boolean;
  /** SillyTavern-style alternative assistant replies for this message */
  swipes?: StorySwipe[];
  /** Index into `swipes` currently shown/used as `narrative` */
  swipeId?: number;
  /** True when a saved exact PromptSnapshot exists on disk for this turn */
  hasPromptSnapshot?: boolean;
  createdAt: string;
}

export type PromptSegmentCategory =
  | 'system_preset'
  | 'character'
  | 'world_info'
  | 'chat_history'
  | 'depth_an';

export interface PromptSnapshotSegment {
  role: 'system' | 'user' | 'assistant';
  label: string;
  identifier?: string;
  category: PromptSegmentCategory;
  subCategory?: string;
  depth?: number;
  messageId?: number;
  tokens: number;
  content: string;
}

export interface PromptItemizationSummary {
  totalTokens: number;
  contextSize: number;
  /** SillyTavern effective available prompt window: Math.max(0, contextSize - maxResponseTokens) */
  effectiveContextSize: number;
  maxResponseTokens: number;
  systemPresetTokens: number;
  characterTokens: {
    total: number;
    description: number;
    personality: number;
    scenario: number;
    examples: number;
    persona: number;
  };
  worldInfoTokens: {
    total: number;
    before: number;
    after: number;
    outlets: number;
    inChat: number;
    outletBreakdown: Record<string, number>;
  };
  chatHistoryTokens: number;
  chatHistoryCount: number;
  depthAndAnTokens: number;
  authorsNoteTokens: number;
  depthPromptTokens: number;
}

export interface ActiveWorldInfoItem {
  bookId: string;
  bookName: string;
  isEmbeddedCard: boolean;
  uid: string;
  entryKey: string;
  comment: string;
  strategy: 'constant' | 'keyword';
  matchedKeyword?: string;
  position: LorebookPosition;
  outletName?: string;
  depth?: number;
  order: number;
  tokens: number;
  enabled: boolean;
}

export interface PromptSnapshot {
  capturedAt: string;
  reconstructed?: boolean;
  preview?: boolean;
  model?: string;
  targetMessageId?: number;
  summary: PromptItemizationSummary;
  segments: PromptSnapshotSegment[];
}

export interface StorySwipe {
  narrative: string;
  displayNarrative?: string;
  memorySummary?: string;
  thought?: string;
  statData?: Record<string, unknown>;
  statsSnapshot?: Partial<LiveCharacterState>;
  options?: Array<{ label: string; category: string; text: string }>;
  createdAt?: string;
}

export interface MvuCommand {
  type: 'set' | 'insert' | 'delete' | 'add';
  args: string[];
  full_match: string;
  reason: string;
}

export interface MemoryPluginConfig {
  /** Master toggle for per-turn summary prompt injection & sliding-window history compression */
  enabled: boolean;
  /** Number of latest floors (each user input = 1 floor, each assistant narrative = 1 floor) sent in full prose */
  recentFullFloors: number;
  /** Target character length hint for the per-turn summary (default 200) */
  summaryLengthHint: number;
  /** Optional custom instruction prompt overriding the built-in summary contract */
  customPrompt?: string;
  /** How <memory_summary> is displayed in the side-pane reader: 'fold' (collapsible chip) or 'hide' */
  summaryDisplayMode?: 'fold' | 'hide';
  /** Long-term memory strategy for floors outside recentFullFloors */
  longTermMode?: MemoryLongTermMode;
}

export interface SensitiveWordFilterConfig {
  /** Master toggle for pre-prompt sensitive-word to Taiwan Bopomofo (注音符号) filtering */
  enabled: boolean;
  /** Whether to include the built-in common single-char & two-char sensitive word list (default true) */
  useBuiltInWords: boolean;
  /** User custom rules, one per line: `词` (auto Bopomofo) or `词=自定义注音` (`#` lines are comments) */
  customWordsText: string;
  /** Whitelist of words exempted from replacement, one per line */
  excludeWordsText: string;
  /** Whether to inject a brief system hint so the model naturally understands Bopomofo terms (default true) */
  injectHint: boolean;
}

export interface PromptPaddingConfig {
  /** Master toggle for prepending a calibration corpus entry to assembled prompts */
  enabled: boolean;
  /** Selection mode: 'random' picks a random entry each turn; 'fixed' pins one entry for KV-Cache prefix stability */
  mode?: 'random' | 'fixed';
  /** Entry ID pinned when mode === 'fixed' (e.g. 'builtin-1' or 'custom-1') */
  fixedEntryId?: string;
  /** Whether to include the built-in corpus pool (default true) */
  useBuiltInPool: boolean;
  /** Optional user custom corpus entries separated by a standalone `---` line */
  customCorpusText: string;
  /** Optional custom ignore directive placed at the top of the isolation tag (blank = built-in directive) */
  customIgnoreInstruction?: string;
}

export interface PendingForkContext {
  cardId: string;
  turns: StoryTurn[];
  state: LiveCharacterState;
  statData?: Record<string, unknown>;
  createdAt: string;
}

export interface ScopedVariablesSnapshot {
  chat: Record<string, unknown>;
  character: Record<string, unknown>;
  preset: Record<string, unknown>;
  global: Record<string, unknown>;
  script: Record<string, Record<string, unknown>>;
}

export interface ScopedVariablesBuckets {
  chatByStoryKey?: Record<string, Record<string, unknown>>;
  scriptByStoryKey?: Record<string, Record<string, Record<string, unknown>>>;
  characterByCardId?: Record<string, Record<string, unknown>>;
  presetById?: Record<string, Record<string, unknown>>;
  global?: Record<string, unknown>;
}

export interface ScriptInjectedPrompt {
  id: string;
  content: string;
  position?: 'in_chat' | 'before_char' | 'after_char' | 'none' | string;
  depth?: number;
  role?: 'system' | 'user' | 'assistant';
  should_scan?: boolean;
}

export interface SessionRuntime {
  conversationId: string;
  turnCount: number;
  lastUserInputHash: string;
  /** Tracks which card & preset had SessionStart injected into this conversation */
  sessionStartCardId?: string;
  sessionStartStoryKey?: string;
  sessionStartContextEpoch?: number;
  /** Changes when the active save or its history is replaced. */
  storyContextEpoch?: number;
  sessionStartPresetId?: string;
  sessionStartPersonaSignature?: string;
  /** Lorebook entry key (`${bookId}:${uid}`) -> last turn injected */
  injectedLorebookTurns: Record<string, number>;
  /** Per-entry SillyTavern Timed Effects state (Sticky / Cooldown) keyed by `${bookId}:${uid}` */
  lorebookTimedState?: Record<string, LorebookEntryTimedState>;
  lastStateInjectedHash: string;
  lastPostHistoryTurn: number;
  recentMessages: string[];
  variables: Record<string, string>;
  /** True MVU stat_data tree (initialized from [initvar] & updated via RFC 6902 JSON Patch) */
  statData: Record<string, unknown>;
  /** Isolated non-message TavernHelper variable scopes (chat/script/character/preset/global), kept cleanly separate from MVU statData */
  scopedVariables?: ScopedVariablesBuckets;
  state: LiveCharacterState;
  latestOptions: Array<{ label: string; category: string; text: string }>;
  /** Latest user input cached by PreInvocation in directorMode for the spawned subagent's SessionStart lorebook scan */
  pendingDirectorInput?: string;
  pendingDirectorInputAt?: number;
  /** Optional target turnId being regenerated / swiped / completed in Director Mode (slices history strictly before it) */
  stagedTargetTurnId?: string;
  stagedIsSwipe?: boolean;
  pendingDirectorTargetTurnId?: string;
  pendingDirectorIsSwipe?: boolean;
  activeTargetTurnId?: string;
  activeIsSwipe?: boolean;
  writerTargetTurnId?: string;
  writerIsSwipe?: boolean;
  /** Real user input staged by the side-pane reader so the main chat only receives a minimal floor-trigger signal */
  stagedSidePaneInput?: string;
  stagedSidePaneInputAt?: number;
  stagedSubmissionId?: string;
  activeSubmissionId?: string;
  /** Prompt blocks injected by helper scripts (e.g. `injectPrompts`) during side-pane pre-generation hooks */
  stagedScriptPrompts?: ScriptInjectedPrompt[];
  stagedScriptPromptsAt?: number;
  /** Script-injected prompt blocks promoted by PreInvocation for the spawned writer subagent's SessionStart */
  pendingDirectorScriptPrompts?: ScriptInjectedPrompt[];
  /** Fallback user message captured by PreInvocation in case story_commit_turn omits userMessage */
  lastUserInputForCommit?: string;
  /** Last issued handoff ID, retained after consumption so untagged/delayed writes cannot bypass it. */
  lastIssuedCommitId?: string;
  /** Assigned by the RP origin hook, not provided by the writer. */
  directorOriginConversationId?: string;
  /** An immutable, per-child binding after seeing the parent's dispatch marker in host metadata. */
  writerTurnBinding?: { turnId: string; rootConversationId: string };
  /** Bound turnId for plain-text Stop hook auto-commit (works with or without rootConversationId). */
  stopHookTurnId?: string;
  /** Turn ID already auto-committed by the Stop/PreToolUse/PostToolUse hooks so duplicate hooks never double-commit. */
  stopHookCommittedTurnId?: string;
  /** Latest transcriptPath observed on this writer subagent session (used by parent kill_subagent safety commit). */
  writerTranscriptPath?: string;
  /** Active writer subagent conversationId stored on shared 'default' session so parent PreToolUse(kill_subagent) can commit before termination. */
  activeWriterConversationId?: string;
  /** Active writer subagent transcriptPath stored on shared 'default' session for immediate pre-kill commit. */
  activeWriterTranscriptPath?: string;
  /** Persona that was active when lastUserInputForCommit entered the RP hooks. */
  lastTurnPersona?: {
    storyKey: string;
    userName: string;
    userPersona: string;
    startedAt: number;
  };
  /** Tracks whether [Memory Summary Contract] has already been injected in this session */
  memoryContractInjected?: boolean;
  /**
   * Stream-scoped MVU signature (`${cardId}#${slotId}|${computeMvuBlockSignature}`) of the blocks
   * applied by the latest `story_commit_turn`. Scoping by card+slot prevents a byte-identical
   * `<update>` payload from another card or another playthrough being mistaken for "already applied".
   * PreInvocation uses it to avoid re-applying non-idempotent ops (`_.add` / `_.insert`) twice.
   */
  lastCommittedMvuSignature?: string;
  /** Stream-scoped signature of MVU blocks the PreInvocation fallback already applied. */
  lastFallbackMvuSignature?: string;
  /** Marks a subagent session unlocked by SessionStart as story-writer so PreInvocation never injects director prompts into it */
  isWriterSubagent?: boolean;
  /** Director Mode per-turn handshake state stored on the shared 'default' session to prevent duplicate dispatch on subagent wakeup */
  directorTurnState?: 'idle' | 'dispatched' | 'committed';
  /** Timestamp when story_commit_turn finished the latest director turn (used to suppress post-commit kill-tool PreInvocation echoes) */
  directorCommittedAt?: number;
  /** Unique USER_INPUT step stamp from transcript.jsonl (`step_index|created_at`) for exact per-turn PreInvocation deduplication */
  lastDispatchedUserStep?: string;
  /** Timestamp (`stagedSidePaneInputAt`) of the side-pane staged input already dispatched by PreInvocation */
  lastDispatchedStagedAt?: number;
  /** Per-conversation RP activation flag set by `/rp` and cleared by `/rp off`, keeping normal AGY chats 100% isolated */
  rpModeActive?: boolean;
  /** Most recently `/rp`-bound Antigravity conversationId so external IM Sidecar can invoke `agentapi send-message` */
  activeRpConversationId?: string;
  /** Origin of the currently staged/dispatched turn ('im' | 'ui' | 'chat') */
  lastTurnSource?: 'im' | 'ui' | 'chat';
  /** IM target that triggered the current/pending turn (for reply-to-origin routing & onlyReplyToImTurns) */
  lastTurnImTarget?: ImTargetRef;
  /** Marks a subagent session unlocked by SessionStart as story-analyzer so PreInvocation never injects director prompts into it */
  isAnalyzerSubagent?: boolean;
  /** Queued background periodic-analyzer jobs staged for story-analyzer subagent execution (5-min TTL) */
  pendingAnalyzerQueue?: PendingAnalyzerTaskJob[];
  /** Currently popped job being executed by an active story-analyzer subagent */
  activeAnalyzerJob?: PendingAnalyzerTaskJob;
  /** Pre-generation QRF plot plan staged for the upcoming story-writer SessionStart */
  pendingPlotPlan?: PendingPlotPlan;
}

export type PeriodicAnalyzerExecutor = 'subagent' | 'external_api';
export type PeriodicAnalyzerSubagentModel = 'flash' | 'flash_lite' | 'pro' | 'inherit';

export interface PeriodicAnalyzerExternalApiConfig {
  /** OpenAI-compatible base URL (e.g. https://api.deepseek.com or http://127.0.0.1:11434/v1) */
  url: string;
  /** Exact model ID for external auxiliary API */
  model: string;
  /** Optional DeepSeek / provider thinking toggle */
  thinkingEnabled?: boolean;
  /** Optional sampling overrides (only sent when explicitly configured) */
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'medium' | 'high' | '';
}

export type PeriodicAnalyzerSummarySource = 'auto' | 'off' | 'memory_summary' | 'table_db';

export interface PeriodicAnalyzerConfig {
  /** Master enable switch for card-embedded periodic analyzer configs (e.g. RUBY v3) */
  enabled: boolean;
  /** Execution backend: AGY disposable subagent (zero extra API key) or external OpenAI-compatible API */
  executor: PeriodicAnalyzerExecutor;
  /** Model tier passed to invoke_subagent when executor === 'subagent' (default 'flash') */
  subagentModel: PeriodicAnalyzerSubagentModel;
  /** External OpenAI-compatible auxiliary model endpoint settings (API key stored separately in analyzer-secrets.json) */
  externalApi: PeriodicAnalyzerExternalApiConfig;
  /** Apply clean-room mechanical anti-cliche filter to analyzer outputs only (default true) */
  enableSanitizer: boolean;
  /** Honor card-embedded framing/format instructions (`jailbreak.items`) when enabled on task (default true) */
  respectCardFraming: boolean;
  /** Replace older story turns with TavernInAGY memorySummary when available (default false) */
  useMemorySummary: boolean;
  /** Unified summary data source ('auto' | 'off' | 'memory_summary' | 'table_db') */
  summarySource?: PeriodicAnalyzerSummarySource;
  /** Disable the 200,000-character incremental body cap (default false) */
  unlimitedInputChars: boolean;
  /** Per-card selected analyzer preset override (`cardId -> presetId`) */
  activePresetByCard?: Record<string, string>;
}

export interface PeriodicAnalyzerSecrets {
  externalApiKey?: string;
}

export type BackgroundAnalyzerJobKind = 'ruby_archive' | 'table_db' | 'plot_plan';

export interface PendingAnalyzerTaskJob {
  jobId: string;
  /** Unified background job kind (defaults to 'ruby_archive' for backward compatibility) */
  kind?: BackgroundAnalyzerJobKind;
  storyKey: string;
  cardId: string;
  presetId: string;
  taskKey: string;
  displayName: string;
  source: 'auto' | 'manual';
  endOrdinal: number;
  createdAt: number;
  /** TableDB batch payload when kind === 'table_db' */
  tableGroup?: {
    groupId: number;
    sheetKeys: string[];
    sheetNames: string[];
    startOrdinal: number;
    endOrdinal: number;
    batchSize: number;
    contextDepth: number;
  };
  /** QRF plot-planner payload when kind === 'plot_plan' */
  plotRequest?: {
    userInput: string;
    inputHash: string;
  };
}

export type ImProvider = 'telegram' | 'feishu' | 'discord' | 'matrix';
export type ImInboundMode = 'auto' | 'sidecar' | 'relay' | 'outbound_only';
export type ImOutputContentMode = 'clean' | 'raw' | 'summary';
export type ImStatsDetailLevel = 'mvu' | 'basic';

export interface ImOutputFormatConfig {
  /** 'clean' = stripped prose, 'raw' = full original output with all tags/thinking, 'summary' = memorySummary only */
  mode: ImOutputContentMode;
  /** In clean mode, extract and prepend <think>/<thinking>/<thought> blocks */
  includeThinking: boolean;
  /** Prepend header line (e.g. "✦ 角色名 · 第 #N 楼") */
  includeHeader: boolean;
  /** Append live state snapshot / MVU status bar */
  includeStats: boolean;
  /** 'mvu' = render structured MVU statData status bar when present (default); 'basic' = 5-field live state summary only */
  statsDetail?: ImStatsDetailLevel;
  /** Append structured turn options if present */
  includeOptions: boolean;
  /** Append memorySummary footer when available (outside summary-only mode) */
  includeSummary: boolean;
  /** Strip <style>/<script>/HTML widget blocks & <details> wrappers in clean mode */
  stripHtmlWidgets: boolean;
  /** Strip unknown leftover custom XML tags in clean mode */
  stripCustomTags: boolean;
  /** Maximum characters per IM message chunk before auto-splitting (500 - 4096) */
  maxChunkChars: number;
}

export interface ImTelegramConfig {
  /** Base URL for Telegram Bot API (default https://api.telegram.org; supports reverse proxy) */
  apiBaseUrl: string;
  /** Default chat_id for outbound pushes when turn was not triggered by IM */
  defaultChatId: string;
  /** Whitelist of Telegram chat_ids allowed to trigger inbound turns (empty = allow defaultChatId only) */
  allowedChatIds: string[];
  /** Long-polling timeout in seconds (5 - 50, default 25) */
  pollTimeoutSec?: number;
}

export interface ImFeishuConfig {
  /** 'feishu' (open.feishu.cn) or 'lark' (open.larksuite.com) */
  domain: 'feishu' | 'lark';
  /** Feishu self-built app App ID */
  appId: string;
  /** Default chat_id (oc_xxx) or open_id (ou_xxx) for outbound pushes */
  defaultChatId: string;
  /** receive_id_type for defaultChatId ('chat_id' | 'open_id', default 'chat_id') */
  defaultReceiveIdType?: 'chat_id' | 'open_id';
  /** Whitelist of Feishu chat_ids/open_ids allowed to trigger inbound turns */
  allowedChatIds: string[];
}

export type ImDiscordDisplayStyle = 'prose' | 'embed' | 'plain';

export interface ImDiscordConfig {
  /** Base REST API URL (default https://discord.com/api/v10; supports reverse proxy) */
  apiBaseUrl: string;
  /** Optional custom Gateway WSS URL (leave empty to auto-discover via /gateway/bot) */
  gatewayUrl?: string;
  /** Default Discord channel_id (DM channel or private guild channel) for outbound pushes */
  defaultChannelId: string;
  /** Whitelist of channel_ids allowed to trigger inbound turns */
  allowedChannelIds: string[];
  /** Optional whitelist of Discord user_ids allowed to trigger inbound turns */
  allowedUserIds: string[];
  /** Visual style: 'prose' = full-width large-font Markdown + buttons (default), 'embed' = narrow Embed card, 'plain' = minimal plain text */
  displayStyle?: ImDiscordDisplayStyle;
  /** Legacy alias kept for backward compatibility (mapped to displayStyle) */
  useEmbeds?: boolean;
  /** Format standalone dialogue lines (「...」/“...”) as Discord quote blocks (default true) */
  quoteDialogue?: boolean;
  /** Wrap thinking blocks in Discord native ||spoiler|| tags when includeThinking is enabled (default true) */
  spoilerThinking?: boolean;
  /** Attach active card avatar as Embed thumbnail via multipart upload (default true, embed style only) */
  attachAvatar?: boolean;
  /** Attach interactive Action Row buttons (options / MVU / thinking / rollback) (default true) */
  enableButtons?: boolean;
  /** Show ⏳/✅ reactions and typing indicator while generating (default true) */
  enableTypingFeedback?: boolean;
  /** Embed sidebar accent color integer (default warm amber 0xC9A26B) */
  embedColor?: number;
}

export interface ImMatrixConfig {
  /** Matrix Homeserver URL (e.g. https://matrix.org, https://matrix.example.com, or http://127.0.0.1:8008) */
  homeserverUrl: string;
  /** Optional bot Matrix user ID (@bot:example.com); auto-resolved via /whoami if omitted */
  botUserId?: string;
  /** Default Matrix room_id (!xxx:example.com) for outbound pushes */
  defaultRoomId: string;
  /** Whitelist of room_ids allowed to trigger inbound turns */
  allowedRoomIds: string[];
  /** Optional whitelist of Matrix sender user_ids (@user:example.com) */
  allowedSenderIds: string[];
  /** /sync long-polling timeout in ms (5000 - 50000, default 25000) */
  syncTimeoutMs?: number;
}

export interface ImBridgeConfig {
  enabled: boolean;
  provider: ImProvider;
  inboundMode: ImInboundMode;
  inboundEnabled: boolean;
  outboundEnabled: boolean;
  /** When true, only reply to turns triggered from IM; when false, push every committed turn */
  onlyReplyToImTurns: boolean;
  outputFormat: ImOutputFormatConfig;
  telegram: ImTelegramConfig;
  feishu: ImFeishuConfig;
  discord: ImDiscordConfig;
  matrix: ImMatrixConfig;
}

export interface ImBridgeSecrets {
  telegramBotToken?: string;
  feishuAppSecret?: string;
  discordBotToken?: string;
  matrixAccessToken?: string;
}

export interface ImTargetRef {
  provider: ImProvider;
  chatId: string;
  receiveIdType?: 'chat_id' | 'open_id';
  replyToMessageId?: string;
}

export interface ImQueuedInboundMessage {
  id: string;
  provider: ImProvider;
  chatId: string;
  receiveIdType?: 'chat_id' | 'open_id';
  senderId?: string;
  senderName?: string;
  messageId: string;
  text: string;
  receivedAt: number;
}

export interface ImBridgeRuntimeState {
  sidecarHeartbeatAt?: number;
  sidecarPid?: number;
  relayHeartbeatAt?: number;
  activeInboundOwner?: 'sidecar' | 'relay' | 'none';
  connectionState?: 'idle' | 'connecting' | 'connected' | 'error';
  connectionError?: string;
  telegramLastUpdateId?: number;
  matrixNextBatch?: string;
  processedMessageIds?: string[];
  pendingQueue?: ImQueuedInboundMessage[];
  lastInboundAt?: number;
  lastInboundPreview?: string;
  lastOutboundAt?: number;
  lastOutboundStatus?: 'ok' | 'error' | 'skipped';
  lastOutboundDetail?: string;
  lastOutboundTurnId?: string;
  lastOutboundChunks?: number;
}

export interface SessionSnapshot {
  id: string;
  title: string;
  cardId: string | null;
  presetId: string | null;
  state: LiveCharacterState;
  variables: Record<string, string>;
  recentMessages: string[];
  createdAt: string;
}

export interface ChatSlotMeta {
  /** Custom branch display name (e.g. "Checkpoint #12" or user-entered name) */
  name?: string;
  /** Parent slotId from which this branch was forked */
  parentSlotId?: string;
  /** Parent storyKey from which this branch was forked */
  parentStoryKey?: string;
  /** SillyTavern Message ID (#N) in the parent branch where this fork occurred */
  forkMessageId?: number;
  /** Turn ID in the parent branch where this fork occurred (undefined when forked from #0 greeting) */
  forkTurnId?: string;
  /** Kind of message where the fork occurred */
  forkKind?: 'greeting' | 'user' | 'assistant';
  createdAt?: string;
}

export interface ChatSlotSummary {
  slotId: string;
  storyKey: string;
  label: string;
  name?: string;
  parentSlotId?: string;
  forkMessageId?: number;
  forkTurnId?: string;
  forkKind?: 'greeting' | 'user' | 'assistant';
  turnCount: number;
  updatedAt: string;
}

export interface UserPersona {
  id: string;
  name: string;
  description: string;
}

export interface UserPersonaLibrary {
  activeId: string;
  profiles: UserPersona[];
}

export type UserPersonaChange =
  | { type: 'create'; name: string; description: string }
  | { type: 'edit'; id: string; name: string; description: string }
  | { type: 'activate' | 'delete'; id: string };

export interface AiLoreNotebookConfig {
  /** Inject the branch's AI Lore Notebook below Chat History (default false) */
  enabled: boolean;
  /** Allow the AI to self-curate via <scratchpad_update> (true) vs Read-Only manual mode (false) */
  allowAiSelfUpdates: boolean;
  /** Target token budget guidance for the AI Lore Notebook (default 2000) */
  targetTokenBudget: number;
}

export interface BranchLoreNotebook {
  content: string;
  updatedAt?: string;
  lastUpdatedMessageId?: number;
}

export interface CustomUiThemePreset {
  id: string;
  name: string;
  css: string;
}

export interface UiStudioConfig {
  /** Active built-in theme ID (e.g. 'catppuccin-mocha-neon') or custom saved preset ID */
  activeThemeId: string;
  /** Live custom CSS injected into <style id="tavern-custom-ui-studio"> */
  customCss: string;
  /** Strip legacy inline style="..." attributes inside <internal_states> so older messages adopt the active theme */
  normalizeLegacyInlineStyles: boolean;
  /** User-saved custom theme presets */
  savedPresets: CustomUiThemePreset[];
}

export interface TavernConfig {
  enabled: boolean;
  allowExternalApiProxy?: boolean;
  /** Explicit opt-in allowing trusted TavernHelper scripts to mount host DOM widgets/popups/extensions menu (default false) */
  allowHostDomHelperMount?: boolean;
  userName: string;
  userPersona: string;
  userPersonas?: UserPersonaLibrary;
  legacyUserName?: string;
  activeCardId: string | null;
  activePresetId: string | null;
  activeLorebookIds: string[];
  cooldownTurns: number;
  stateRefreshInterval: number;
  postHistoryRefreshInterval: number;
  enablePostHistoryInjection: boolean;
  /** When true, every side-pane send spawns a fresh background conversation with full re-assembled context */
  statelessPerTurn?: boolean;
  /** When true, main window PreInvocation skips heavy injection and relays user input to a disposable writer subagent */
  directorMode?: boolean;
  /** Which subagent type Director Mode dispatches per turn: pure `story-writer` (default), enhanced `story-writer-enhanced`, or built-in `self` */
  directorSubagentType?: DirectorSubagentType;
  /** How the writer subagent delivers story output: 'mcp_tool' (default, story_commit_turn) or 'plain_text_stop_hook' (zero tool calls, Stop hook auto-commit + 2nd-round short receipt) */
  writerCommitMode?: WriterCommitMode;
  /** Whether the user has acknowledged the one-time risk notice for the enhanced subagent suite */
  enhancedSubagentAcknowledged?: boolean;
  /** UI visual scale percentage (80 - 130, default 100) */
  uiScale?: number;
  /** Narrative prose font size in px (12 - 22, default 14) */
  proseFontSize?: number;
  /** Narrative prose line height (1.4 - 2.2, default 1.7) */
  proseLineHeight?: number;
  /** Max reading width in px (0 = full width, e.g. 720 / 860 / 1000) */
  maxReadingWidth?: number;
  /** Persistent toggle for ST display regex beautification */
  enableRegexBeautify?: boolean;
  /** Fallback handling ONLY for leftover custom XML tags not consumed by any preset/card regex */
  unknownTagMode?: 'fold' | 'keep' | 'hide';
  /** SillyTavern-style Author's Note injected near the end of story history */
  authorsNote?: string;
  authorsNoteEnabled?: boolean;
  /** Per-card active multi-playthrough chat slot id (`cardId -> slotId`, default `'default'`) */
  activeChatSlots?: Record<string, string>;
  /** Selected opening greeting index per storyKey (0 = firstMessage, 1..N = alternateGreetings) */
  activeGreetingIndices?: Record<string, number>;
  /** Number of recent floors (user + assistant messages) shown by default before clicking "load earlier" (default 10 = 5 turns) */
  visibleFloorLimit?: number;
  /** Memory & sliding-window summary plugin configuration */
  memoryPlugin?: MemoryPluginConfig;
  /** Pre-prompt sensitive-word to Taiwan Bopomofo (注音符号) filter configuration */
  sensitiveWordFilter?: SensitiveWordFilterConfig;
  /** Optional random prefix calibration corpus injection configuration */
  promptPadding?: PromptPaddingConfig;
  /** External IM two-way bridge configuration (non-secret settings; secrets live in im-secrets.json) */
  imBridge?: ImBridgeConfig;
  /** Periodic character/worldbook background analyzer configuration (compatible with card-embedded RUBY configs) */
  periodicAnalyzer?: PeriodicAnalyzerConfig;
  /** Structured multi-sheet memory database (clean-room shujuku compatible) */
  tableDatabase?: TableDatabaseConfig;
  /** Pre-generation QRF plot planner configuration (requires directorMode) */
  plotPlanner?: PlotPlannerConfig;
  /**
   * Chat Completion settings used when no preset is active (SillyTavern preset JSON keys:
   * `openai_max_context`, `openai_max_tokens`, `stream_openai`, `squash_system_messages`, `names_behavior`, samplers).
   */
  chatCompletion?: Record<string, unknown>;
  /** Opening greeting (#0) hidden from AI context per storyKey (`/hide 0`) */
  hiddenGreetings?: Record<string, boolean>;
  /** Reader font family preset (`clean_sans` | `segoe_ui` | `book_serif` | `literary_serif` | `mono`) */
  fontFamily?: string;
  /** Custom prose/dialogue/thought/ambient colors applied to plain text nodes without breaking HTML widgets */
  proseColor?: string;
  dialogueColor?: string;
  thoughtColor?: string;
  thoughtItalic?: boolean;
  singleQuoteColor?: string;
  /** Saved LLM connection profiles (Antigravity Native, Google AI Studio, Vertex AI, OpenAI-Compatible / LM Studio) */
  connectionProfiles?: ConnectionProfile[];
  /** Active profile ID used as the Main RP Generator (default: `'antigravity-native'`) */
  activeConnectionProfileId?: string;
  /** Customizable Quick Reply / Vibe buttons shown directly above the chat input box */
  quickReplies?: QuickReplyButton[];
  /** Optional named-branch & fork-checkpoint metadata keyed by storyKey */
  chatSlotMeta?: Record<string, ChatSlotMeta>;
  /** Chat presentation mode: continuous Novel Broadsheet vs bordered Card View */
  chatLayoutMode?: 'broadsheet' | 'card';
  /** Render subtle editorial Drop-Cap on opening Assistant paragraphs in Newspaper themes */
  dropCaps?: boolean;
  /** Show compact mobile/iPad formatting helper bar (`" "` and `* *` buttons) above composer */
  showFormatBar?: boolean;
  /** Show or collapse the horizontal Quick Reply strip above composer */
  showQuickReplies?: boolean;
  /** Bookmarked message keys per branch (`storyKey -> ["greeting:0", "<turnId>:assistant", ...]`) */
  bookmarkedMessages?: Record<string, string[]>;
  /** Show collapsible "💭 Thought Process" bar on assistant messages & instruct AGY Native writer to emit <think> (default true) */
  showModelThinking?: boolean;
  /** Per-chat/branch linked standalone World Info lorebook IDs (`storyKey -> lorebookId[]`) */
  chatLorebookIds?: Record<string, string[]>;
  /** Global SillyTavern World Info / Lorebook Activation Settings */
  worldInfoSettings?: WorldInfoGlobalSettings;
  /** KV-Cache-friendly Self-Curated AI Lore Notebook configuration */
  aiLoreNotebook?: AiLoreNotebookConfig;
  /** Live Custom UI & HTML Template Studio configuration */
  uiStudio?: UiStudioConfig;
}

export function createDefaultAiLoreNotebookConfig(): AiLoreNotebookConfig {
  return {
    enabled: false,
    allowAiSelfUpdates: true,
    targetTokenBudget: 2000,
  };
}

export function resolveAiLoreNotebookConfig(
  partial?: Partial<AiLoreNotebookConfig> | null,
): AiLoreNotebookConfig {
  const def = createDefaultAiLoreNotebookConfig();
  if (!partial) return def;
  const budget =
    typeof partial.targetTokenBudget === 'number' && Number.isFinite(partial.targetTokenBudget)
      ? Math.max(200, Math.min(32_000, Math.floor(partial.targetTokenBudget)))
      : def.targetTokenBudget;
  return {
    enabled: Boolean(partial.enabled),
    allowAiSelfUpdates: partial.allowAiSelfUpdates ?? def.allowAiSelfUpdates,
    targetTokenBudget: budget,
  };
}

export function createDefaultUiStudioConfig(): UiStudioConfig {
  return {
    activeThemeId: 'aged-sepia-gazette',
    customCss: '',
    normalizeLegacyInlineStyles: true,
    savedPresets: [],
  };
}

export function resolveUiStudioConfig(partial?: Partial<UiStudioConfig> | null): UiStudioConfig {
  const def = createDefaultUiStudioConfig();
  if (!partial) return def;
  const savedPresets: CustomUiThemePreset[] = Array.isArray(partial.savedPresets)
    ? partial.savedPresets
        .filter((p): p is CustomUiThemePreset => Boolean(p && typeof p.id === 'string' && typeof p.name === 'string'))
        .map((p) => ({ id: p.id.trim(), name: p.name.trim(), css: String(p.css ?? '') }))
        .filter((p) => p.id && p.name)
    : [];
  return {
    activeThemeId:
      typeof partial.activeThemeId === 'string' && partial.activeThemeId.trim()
        ? partial.activeThemeId.trim()
        : def.activeThemeId,
    customCss: typeof partial.customCss === 'string' ? partial.customCss : '',
    normalizeLegacyInlineStyles: partial.normalizeLegacyInlineStyles ?? def.normalizeLegacyInlineStyles,
    savedPresets,
  };
}

export function createDefaultWorldInfoGlobalSettings(): WorldInfoGlobalSettings {
  return {
    scanDepth: 5,
    contextPercent: 43,
    budgetCap: 0,
    minActivations: 0,
    maxDepth: 0,
    maxRecursionSteps: 0,
    insertionStrategy: 'character_first',
    includeNames: true,
    recursiveScan: true,
    caseSensitive: false,
    matchWholeWords: false,
    useGroupScoring: false,
    alertOnOverflow: false,
  };
}

export function resolveWorldInfoGlobalSettings(
  partial?: Partial<WorldInfoGlobalSettings> | null,
): WorldInfoGlobalSettings {
  const def = createDefaultWorldInfoGlobalSettings();
  if (!partial) return def;
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.floor(v))) : fallback;
  const strat =
    partial.insertionStrategy === 'sorted_evenly' || partial.insertionStrategy === 'global_first'
      ? partial.insertionStrategy
      : 'character_first';
  return {
    scanDepth: num(partial.scanDepth, def.scanDepth, 0, 1000),
    contextPercent: num(partial.contextPercent, def.contextPercent, 0, 100),
    budgetCap: num(partial.budgetCap, def.budgetCap, 0, 2_000_000),
    minActivations: num(partial.minActivations, def.minActivations, 0, 1000),
    maxDepth: num(partial.maxDepth, def.maxDepth, 0, 10_000),
    maxRecursionSteps: num(partial.maxRecursionSteps, def.maxRecursionSteps, 0, 20),
    insertionStrategy: strat,
    includeNames: partial.includeNames ?? def.includeNames,
    recursiveScan: partial.recursiveScan ?? def.recursiveScan,
    caseSensitive: Boolean(partial.caseSensitive),
    matchWholeWords: Boolean(partial.matchWholeWords),
    useGroupScoring: Boolean(partial.useGroupScoring),
    alertOnOverflow: Boolean(partial.alertOnOverflow),
  };
}

export function createDefaultImOutputFormat(): ImOutputFormatConfig {
  return {
    mode: 'clean',
    includeThinking: false,
    includeHeader: true,
    includeStats: false,
    statsDetail: 'mvu',
    includeOptions: true,
    includeSummary: false,
    stripHtmlWidgets: true,
    stripCustomTags: true,
    maxChunkChars: 3800,
  };
}

export function createDefaultImBridgeConfig(): ImBridgeConfig {
  return {
    enabled: false,
    provider: 'telegram',
    inboundMode: 'auto',
    inboundEnabled: true,
    outboundEnabled: true,
    onlyReplyToImTurns: false,
    outputFormat: createDefaultImOutputFormat(),
    telegram: {
      apiBaseUrl: 'https://api.telegram.org',
      defaultChatId: '',
      allowedChatIds: [],
      pollTimeoutSec: 25,
    },
    feishu: {
      domain: 'feishu',
      appId: '',
      defaultChatId: '',
      defaultReceiveIdType: 'chat_id',
      allowedChatIds: [],
    },
    discord: {
      apiBaseUrl: 'https://discord.com/api/v10',
      gatewayUrl: '',
      defaultChannelId: '',
      allowedChannelIds: [],
      allowedUserIds: [],
      displayStyle: 'prose',
      useEmbeds: false,
      quoteDialogue: true,
      spoilerThinking: true,
      attachAvatar: true,
      enableButtons: true,
      enableTypingFeedback: true,
      embedColor: 0xc9a26b,
    },
    matrix: {
      homeserverUrl: 'https://matrix.org',
      botUserId: '',
      defaultRoomId: '',
      allowedRoomIds: [],
      allowedSenderIds: [],
      syncTimeoutMs: 25_000,
    },
  };
}

export function resolveImBridgeConfig(partial?: Partial<ImBridgeConfig>): ImBridgeConfig {
  const def = createDefaultImBridgeConfig();
  if (!partial) return def;
  const rawMaxChunk = partial.outputFormat?.maxChunkChars;
  const maxChunkChars =
    typeof rawMaxChunk === 'number' && Number.isFinite(rawMaxChunk)
      ? Math.max(500, Math.min(4096, Math.round(rawMaxChunk)))
      : def.outputFormat.maxChunkChars;
  const rawPollTimeout = partial.telegram?.pollTimeoutSec;
  const pollTimeoutSec =
    typeof rawPollTimeout === 'number' && Number.isFinite(rawPollTimeout)
      ? Math.max(5, Math.min(50, Math.round(rawPollTimeout)))
      : def.telegram.pollTimeoutSec;
  const rawSyncTimeout = partial.matrix?.syncTimeoutMs;
  const syncTimeoutMs =
    typeof rawSyncTimeout === 'number' && Number.isFinite(rawSyncTimeout)
      ? Math.max(5_000, Math.min(50_000, Math.round(rawSyncTimeout)))
      : def.matrix.syncTimeoutMs;
  const provider: ImProvider =
    partial.provider === 'feishu' ||
    partial.provider === 'discord' ||
    partial.provider === 'matrix'
      ? partial.provider
      : 'telegram';
  return {
    enabled: Boolean(partial.enabled),
    provider,
    inboundMode:
      partial.inboundMode === 'sidecar' ||
      partial.inboundMode === 'relay' ||
      partial.inboundMode === 'outbound_only'
        ? partial.inboundMode
        : 'auto',
    inboundEnabled: partial.inboundEnabled ?? def.inboundEnabled,
    outboundEnabled: partial.outboundEnabled ?? def.outboundEnabled,
    onlyReplyToImTurns: Boolean(partial.onlyReplyToImTurns),
    outputFormat: {
      mode:
        partial.outputFormat?.mode === 'raw' || partial.outputFormat?.mode === 'summary'
          ? partial.outputFormat.mode
          : 'clean',
      includeThinking: Boolean(partial.outputFormat?.includeThinking),
      includeHeader: partial.outputFormat?.includeHeader ?? def.outputFormat.includeHeader,
      includeStats: Boolean(partial.outputFormat?.includeStats),
      statsDetail: partial.outputFormat?.statsDetail === 'basic' ? 'basic' : 'mvu',
      includeOptions: partial.outputFormat?.includeOptions ?? def.outputFormat.includeOptions,
      includeSummary: Boolean(partial.outputFormat?.includeSummary),
      stripHtmlWidgets: partial.outputFormat?.stripHtmlWidgets ?? def.outputFormat.stripHtmlWidgets,
      stripCustomTags: partial.outputFormat?.stripCustomTags ?? def.outputFormat.stripCustomTags,
      maxChunkChars,
    },
    telegram: {
      apiBaseUrl: (partial.telegram?.apiBaseUrl || def.telegram.apiBaseUrl).trim().replace(/\/+$/, ''),
      defaultChatId: (partial.telegram?.defaultChatId ?? '').trim(),
      allowedChatIds: Array.isArray(partial.telegram?.allowedChatIds)
        ? partial.telegram.allowedChatIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
      pollTimeoutSec,
    },
    feishu: {
      domain: partial.feishu?.domain === 'lark' ? 'lark' : 'feishu',
      appId: (partial.feishu?.appId ?? '').trim(),
      defaultChatId: (partial.feishu?.defaultChatId ?? '').trim(),
      defaultReceiveIdType: partial.feishu?.defaultReceiveIdType === 'open_id' ? 'open_id' : 'chat_id',
      allowedChatIds: Array.isArray(partial.feishu?.allowedChatIds)
        ? partial.feishu.allowedChatIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
    },
    discord: (() => {
      const explicitStyle = partial.discord?.displayStyle;
      const displayStyle: ImDiscordDisplayStyle =
        explicitStyle === 'prose' || explicitStyle === 'embed' || explicitStyle === 'plain'
          ? explicitStyle
          : partial.discord?.useEmbeds === true
            ? 'embed'
            : partial.discord?.useEmbeds === false
              ? 'plain'
              : def.discord.displayStyle!;
      return {
        apiBaseUrl: (partial.discord?.apiBaseUrl || def.discord.apiBaseUrl).trim().replace(/\/+$/, ''),
        gatewayUrl: (partial.discord?.gatewayUrl ?? '').trim(),
        defaultChannelId: (partial.discord?.defaultChannelId ?? '').trim(),
        allowedChannelIds: Array.isArray(partial.discord?.allowedChannelIds)
          ? partial.discord.allowedChannelIds.map((id) => String(id).trim()).filter(Boolean)
          : [],
        allowedUserIds: Array.isArray(partial.discord?.allowedUserIds)
          ? partial.discord.allowedUserIds.map((id) => String(id).trim()).filter(Boolean)
          : [],
        displayStyle,
        useEmbeds: displayStyle === 'embed',
        quoteDialogue: partial.discord?.quoteDialogue ?? def.discord.quoteDialogue,
        spoilerThinking: partial.discord?.spoilerThinking ?? def.discord.spoilerThinking,
        attachAvatar: partial.discord?.attachAvatar ?? def.discord.attachAvatar,
        enableButtons: partial.discord?.enableButtons ?? def.discord.enableButtons,
        enableTypingFeedback: partial.discord?.enableTypingFeedback ?? def.discord.enableTypingFeedback,
        embedColor:
          typeof partial.discord?.embedColor === 'number' && Number.isFinite(partial.discord.embedColor)
            ? Math.max(0, Math.min(0xffffff, Math.round(partial.discord.embedColor)))
            : def.discord.embedColor,
      };
    })(),
    matrix: {
      homeserverUrl: (partial.matrix?.homeserverUrl || def.matrix.homeserverUrl).trim().replace(/\/+$/, ''),
      botUserId: (partial.matrix?.botUserId ?? '').trim(),
      defaultRoomId: (partial.matrix?.defaultRoomId ?? '').trim(),
      allowedRoomIds: Array.isArray(partial.matrix?.allowedRoomIds)
        ? partial.matrix.allowedRoomIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
      allowedSenderIds: Array.isArray(partial.matrix?.allowedSenderIds)
        ? partial.matrix.allowedSenderIds.map((id) => String(id).trim()).filter(Boolean)
        : [],
      syncTimeoutMs,
    },
  };
}

export function createDefaultPeriodicAnalyzerConfig(): PeriodicAnalyzerConfig {
  return {
    enabled: false,
    executor: 'subagent',
    subagentModel: 'flash',
    externalApi: {
      url: '',
      model: '',
      thinkingEnabled: false,
      reasoningEffort: '',
    },
    enableSanitizer: true,
    respectCardFraming: true,
    useMemorySummary: false,
    summarySource: 'auto',
    unlimitedInputChars: false,
    activePresetByCard: {},
  };
}

export function resolvePeriodicAnalyzerConfig(
  partial?: Partial<PeriodicAnalyzerConfig> | null,
): PeriodicAnalyzerConfig {
  const def = createDefaultPeriodicAnalyzerConfig();
  if (!partial) return def;
  const executor: PeriodicAnalyzerExecutor =
    partial.executor === 'external_api' ? 'external_api' : 'subagent';
  const subagentModel: PeriodicAnalyzerSubagentModel =
    partial.subagentModel === 'flash_lite' ||
    partial.subagentModel === 'pro' ||
    partial.subagentModel === 'inherit'
      ? partial.subagentModel
      : 'flash';
  const ext = partial.externalApi;
  const temp = typeof ext?.temperature === 'number' && Number.isFinite(ext.temperature)
    ? Math.max(0, Math.min(2, ext.temperature))
    : undefined;
  const topP = typeof ext?.topP === 'number' && Number.isFinite(ext.topP) && ext.topP > 0 && ext.topP <= 1
    ? ext.topP
    : undefined;
  const maxTokens = typeof ext?.maxTokens === 'number' && Number.isFinite(ext.maxTokens) && ext.maxTokens >= 1
    ? Math.round(ext.maxTokens)
    : undefined;
  const reasoningEffort =
    ext?.reasoningEffort === 'low' || ext?.reasoningEffort === 'medium' || ext?.reasoningEffort === 'high'
      ? ext.reasoningEffort
      : '';
  return {
    enabled: partial.enabled ?? def.enabled,
    executor,
    subagentModel,
    externalApi: {
      url: String(ext?.url ?? '').trim().replace(/\/+$/, ''),
      model: String(ext?.model ?? '').trim(),
      thinkingEnabled: ext?.thinkingEnabled === true,
      ...(temp !== undefined ? { temperature: temp } : {}),
      ...(topP !== undefined ? { topP } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      reasoningEffort,
    },
    enableSanitizer: partial.enableSanitizer ?? def.enableSanitizer,
    respectCardFraming: partial.respectCardFraming ?? def.respectCardFraming,
    useMemorySummary: Boolean(partial.useMemorySummary),
    summarySource:
      partial.summarySource === 'off' ||
      partial.summarySource === 'memory_summary' ||
      partial.summarySource === 'table_db' ||
      partial.summarySource === 'auto'
        ? partial.summarySource
        : partial.useMemorySummary
          ? 'memory_summary'
          : 'auto',
    unlimitedInputChars: Boolean(partial.unlimitedInputChars),
    activePresetByCard:
      partial.activePresetByCard && typeof partial.activePresetByCard === 'object'
        ? { ...partial.activePresetByCard }
        : {},
  };
}

export function createDefaultState(): LiveCharacterState {
  return {
    location: '',
    timeOfDay: '',
    mood: '',
    outfit: '',
    affection: 0,
    inventory: [],
    activeGoals: [],
    customFields: {},
    summary: '',
    updatedAt: new Date().toISOString(),
  };
}

export type DirectorSubagentType = 'story-writer' | 'story-writer-enhanced' | 'self';
export type WriterCommitMode = 'mcp_tool' | 'plain_text_stop_hook';

export type ConnectionBackendType =
  | 'antigravity_native'
  | 'google_ai_studio'
  | 'vertex_ai'
  | 'openai_compatible';

export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';

export type OpenAiReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export type GeminiServiceTier = 'standard' | 'flex' | 'priority';

export interface ConnectionProfile {
  id: string;
  name: string;
  type: ConnectionBackendType;
  /** Google AI Studio / Vertex AI / OpenAI-Compatible API key */
  apiKey?: string;
  /** Vertex AI OAuth2 Bearer token (alternative to API key) */
  bearerToken?: string;
  /** Vertex AI custom endpoint URL (optional; overrides projectId/location template) */
  endpoint?: string;
  /** Vertex AI GCP Project ID */
  projectId?: string;
  /** Vertex AI location (e.g. `us-central1` or `global`) */
  location?: string;
  /** OpenAI-Compatible / Local LM Studio base URL (e.g. `http://localhost:1234/v1`) */
  baseUrl?: string;
  /** Target model ID (e.g. `gemini-2.5-pro`, `local-model`) */
  modelId?: string;
  /** Gemini / Vertex thinking level */
  thinkingLevel?: ThinkingLevel;
  /** OpenAI-Compatible reasoning effort (undefined = Default/Auto, omits `reasoning_effort` from payload) */
  reasoningEffort?: OpenAiReasoningEffort;
  /** Whether to send Gemini thoughtSignature fields back on multi-turn calls (default false) */
  sendThoughtSignatures?: boolean;
  /** Google AI Studio / Vertex AI service tier (`standard` | `flex` | `priority`) */
  serviceTier?: GeminiServiceTier;
  /** Prompt post-processing mode for OpenAI-compatible endpoints (`semi` | `strict` | `none`; default `semi`) */
  promptPostProcessing?: 'semi' | 'strict' | 'none';
  /** Optional custom JSON or YAML `key: value` fields deep-merged into outgoing request body */
  extraBody?: string;
  /** Comma-separated list of keys to strip from outgoing request body (top-level and nested) */
  excludeBodyKeys?: string;
}

export interface QuickReplyButton {
  id: string;
  label: string;
  systemPrompt: string;
  /** Target ConnectionProfile ID (e.g. local LM Studio profile) */
  profileId: string;
  enabled?: boolean;
}

export const ANTIGRAVITY_NATIVE_PROFILE_ID = 'antigravity-native';

export function createDefaultConnectionProfiles(): ConnectionProfile[] {
  return [
    {
      id: ANTIGRAVITY_NATIVE_PROFILE_ID,
      name: 'Antigravity Native (story-writer)',
      type: 'antigravity_native',
    },
    {
      id: 'local-lm-studio',
      name: 'Local LM Studio',
      type: 'openai_compatible',
      baseUrl: 'http://localhost:1234/v1',
      apiKey: '',
      modelId: '',
    },
  ];
}

export function resolveConnectionProfiles(profiles?: ConnectionProfile[] | null): ConnectionProfile[] {
  const list = Array.isArray(profiles) && profiles.length > 0 ? [...profiles] : createDefaultConnectionProfiles();
  if (!list.some((p) => p.id === ANTIGRAVITY_NATIVE_PROFILE_ID)) {
    list.unshift({
      id: ANTIGRAVITY_NATIVE_PROFILE_ID,
      name: 'Antigravity Native (story-writer)',
      type: 'antigravity_native',
    });
  }
  return list;
}

export function createDefaultQuickReplies(): QuickReplyButton[] {
  return [
    {
      id: 'qr-vibe-en',
      label: '✨ Vibe → EN',
      systemPrompt:
        'Rewrite and translate the user input into vivid, natural English roleplay prose matching the exact intent, tone, and emotional vibe. Preserve spoken dialogue in double quotes and actions/thoughts in *italics*. Output ONLY the rewritten text with no explanations.',
      profileId: 'local-lm-studio',
      enabled: true,
    },
    {
      id: 'qr-polish',
      label: '🎭 Polish Prose',
      systemPrompt:
        'Polish the user roleplay input for richer sensory detail, natural pacing, and expressive dialogue while keeping the exact meaning and player agency intact. Output ONLY the polished text.',
      profileId: 'local-lm-studio',
      enabled: true,
    },
    {
      id: 'qr-casual',
      label: '💬 Naturalize',
      systemPrompt:
        'Make this roleplay message sound effortless, grounded, and conversational without sounding robotic or purple. Output ONLY the revised text.',
      profileId: 'local-lm-studio',
      enabled: true,
    },
  ];
}

export function resolveQuickReplies(buttons?: QuickReplyButton[] | null): QuickReplyButton[] {
  return Array.isArray(buttons) ? buttons : createDefaultQuickReplies();
}

export type ResolvedWriterAgentType =
  | DirectorSubagentType
  | 'story-writer-web'
  | 'story-writer-enhanced-web';

export function resolveDirectorSubagentTypes(
  type?: DirectorSubagentType | string,
  opts?: { enableWebSearch?: boolean; commitMode?: WriterCommitMode },
): {
  writerType: ResolvedWriterAgentType;
  analyzerType: 'story-analyzer' | 'story-analyzer-enhanced';
} {
  const useWebVariant = Boolean(opts?.enableWebSearch) && opts?.commitMode !== 'mcp_tool';
  if (type === 'self') {
    return { writerType: 'self', analyzerType: 'story-analyzer' };
  }
  if (type === 'story-writer-enhanced') {
    return {
      writerType: useWebVariant ? 'story-writer-enhanced-web' : 'story-writer-enhanced',
      analyzerType: 'story-analyzer-enhanced',
    };
  }
  return {
    writerType: useWebVariant ? 'story-writer-web' : 'story-writer',
    analyzerType: 'story-analyzer',
  };
}

export function createDefaultConfig(): TavernConfig {
  return {
    enabled: true,
    allowExternalApiProxy: false,
    allowHostDomHelperMount: false,
    userName: 'User',
    userPersona: '',
    activeCardId: null,
    activePresetId: null,
    activeLorebookIds: [],
    cooldownTurns: 3,
    stateRefreshInterval: 3,
    postHistoryRefreshInterval: 0,
    enablePostHistoryInjection: true,
    statelessPerTurn: false,
    directorMode: true,
    directorSubagentType: 'story-writer',
    writerCommitMode: 'plain_text_stop_hook',
    enhancedSubagentAcknowledged: false,
    uiScale: 100,
    proseFontSize: 14,
    proseLineHeight: 1.7,
    maxReadingWidth: 0,
    fontFamily: 'gazette_serif',
    proseColor: '',
    dialogueColor: '',
    thoughtColor: '',
    thoughtItalic: true,
    singleQuoteColor: '',
    chatLayoutMode: 'broadsheet',
    dropCaps: true,
    showFormatBar: false,
    showQuickReplies: true,
    bookmarkedMessages: {},
    connectionProfiles: createDefaultConnectionProfiles(),
    activeConnectionProfileId: ANTIGRAVITY_NATIVE_PROFILE_ID,
    quickReplies: createDefaultQuickReplies(),
    enableRegexBeautify: true,
    unknownTagMode: 'fold',
    authorsNote: '',
    authorsNoteEnabled: false,
    activeChatSlots: {},
  };
}
