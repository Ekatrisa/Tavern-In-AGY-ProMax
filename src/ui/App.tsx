import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { App } from '@modelcontextprotocol/ext-apps';
import * as zod4 from 'zod4';
import * as lodash from 'lodash-es';
import * as jsYaml from 'js-yaml';
import {
  ANTIGRAVITY_NATIVE_PROFILE_ID,
  resolveAiLoreNotebookConfig,
  resolveConnectionProfiles,
  resolveQuickReplies,
  resolveUiStudioConfig,
  resolveWorldInfoGlobalSettings,
  type ActiveWorldInfoItem,
  type AiLoreNotebookConfig,
  type BranchLoreNotebook,
  type ConnectionProfile,
  type WorldInfoGlobalSettings,
  type ImBridgeConfig,
  type ImQueuedInboundMessage,
  type ImTargetRef,
  type MemoryPluginConfig,
  type PromptPaddingConfig,
  type PromptSnapshot,
  type QuickReplyButton,
  type RegexScript,
  type SensitiveWordFilterConfig,
  type ScriptInjectedPrompt,
  type TavernHelperScript,
  type TavernHelperScriptButton,
  type UiStudioConfig,
  type UserPersonaChange,
} from '../core/types';
import { resolveUiStudioThemeCss } from '../core/ui-studio-themes';
import { AiLoreNotebookPanel } from './AiLoreNotebookPanel';
import { UiStudioPanel } from './UiStudioPanel';
import { UserPersonas, type PersonaSnapshot } from './UserPersonas';
import { CharacterCardLibrary } from './CharacterCardLibrary';
import { ImBridgeSettings, type ImBridgeStatusSummary } from './ImBridgeSettings';
import {
  PeriodicAnalyzerSettings,
  type AnalyzerStatusSummary,
} from './PeriodicAnalyzerSettings';
import {
  TableDatabaseSettings,
  type TableDatabaseStatusSummary,
} from './TableDatabaseSettings';
import {
  SensitiveFilterSettings,
  type SensitiveFilterPreviewResult,
} from './SensitiveFilterSettings';
import {
  PromptPaddingSettings,
  type PromptPaddingPreviewResult,
} from './PromptPaddingSettings';
import { createChatApiFetch, type SandboxApiProxy, type SandboxProxyResult } from './sandbox-api-proxy';
import { installWindowExportBridge, type SandboxExportHandler } from './export-bridge';
import { createWorldInfoFetch, readWorldbook, type NativeWorldInfo, type WorldbookTarget } from './world-info';
import { createWorldbookWriteQueue } from './worldbook-write-queue';
import { stableStringify } from './stable-json';
import { callAppTool } from './app-rpc';
import { createContextEventSource, createFunctionToolRegistry, ST_EVENT_TYPES } from './st-context';
import { countStoryFloors, splitTurnsByRecentFloors } from '../core/memory-engine';
import { sortEntriesByOrder } from '../core/world-info-utils';
import { MvuTreeView } from './MvuTreeView';
import { TavernFrontendHost, type CardFrontendPayload } from './TavernFrontendHost';
import { MvuZodRuntimeHost, type MvuZodRuntimeHandle } from './MvuZodRuntimeHost';
import { FloorRenderer } from './FloorRenderer';
import { loadFrontendWithScriptCache, type HelperScriptCache } from './helper-script-cache';
import { GlobalHelperManager, prepareGlobalHelperImport } from './GlobalHelperManager';
import { RegexManager, type RegexImportMode, type RegexMutation, type RegexSummary } from './RegexManager';
import { ExternalWorldbookEditor } from './ExternalWorldbookEditor';
import { EmbeddedWorldbookEntryEditor, formatPositionBadge } from './WorldbookEntryEditor';
import { PromptItemizationModal } from './PromptItemizationModal';
import { ActionPopover } from './ActionPopover';
import { ActiveWorldInfoModal } from './ActiveWorldInfoModal';
import { WorldInfoGlobalPanel } from './WorldInfoGlobalPanel';
import { CardLoreLinkModal } from './CardLoreLinkModal';
import { ManageChatsModal } from './ManageChatsModal';
import { isRegexImportJson, parseRegexImportJson } from '../core/regex-parser';
import { StoryFloor } from './StoryFloor';
import { preferredPanelHeight } from './panel-height';
import { buildChatRows, type ChatRowTarget } from './chat-rows';
import {
  ensureHostJQuery,
  isProseBeautifierScript,
  proseTextToStMesHtml,
  type SandboxMessageMutator,
  type SandboxMessageOp,
  type SandboxMessageResult,
  type SandboxScopedVariables,
  type SandboxStatUpdate,
  reloadSandboxDefaults,
  type SandboxWorldbookEntry,
} from './sandbox-shim';
import { unpackCharacterCardPng } from './png-unpack';
import { estimateTokens, formatTokenCount } from '../core/tokenizer';
import { parseAddMessageCommand, parseDeleteCommand, parseHideCommand } from '../core/message-ids';
import { DEFAULT_CHAT_COMPLETION_SETTINGS, type ChatCompletionSettings } from '../core/chat-completion';
import { PresetSettingsPanel, type TokenReport } from './PresetSettingsPanel';
import { PresetPromptList, type InspectPromptMarkerResult, type PresetPromptFullItem } from './PresetPromptList';
import { CharacterCardEditor, type CardDetailsPayload } from './CharacterCardEditor';
import { ConnectionsPanel } from './ConnectionsPanel';
import { QuickReplyBar } from './QuickReplyBar';
import { InsertMessageModal, type InsertMessageModalTarget } from './InsertMessageModal';
import { ChatSearchBar, type ChatSearchResultItem } from './ChatSearchBar';

const FONT_FAMILY_STACKS: Record<string, string> = {
  gazette_serif: 'Georgia, "Playfair Display", "Book Antiqua", "Palatino Linotype", serif',
  clean_sans: '"Inter", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif',
  segoe_ui: '"Segoe UI", system-ui, -apple-system, sans-serif',
  book_serif: 'Georgia, "Times New Roman", Cambria, serif',
  literary_serif: '"Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif',
  mono: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
};

if (typeof window !== 'undefined') {
  const w = window as unknown as Record<string, unknown>;
  w.__TAVERN_ZOD4__ = zod4;
  w.__TAVERN_RELOAD_DEFAULTS__ = reloadSandboxDefaults;
  w.__TAVERN_LODASH__ = lodash;
  w.__TAVERN_YAML__ = {
    ...jsYaml,
    parse: jsYaml.load,
    stringify: jsYaml.dump,
  };
}

const ST_COMPAT_IMAGE_RE =
  /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;

function extractLatestImageUrls(text: string): string[] {
  const urls: string[] = [];
  if (!text) return urls;
  ST_COMPAT_IMAGE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ST_COMPAT_IMAGE_RE.exec(text))) {
    const url = (match[1] || match[2] || '').trim();
    if (/^(?:https?:\/\/|\/\/|blob:|data:image\/(?:png|webp|jpe?g|avif);)/i.test(url)) urls.push(url);
  }
  return urls;
}

interface EmbeddedLoreEntrySummary {
  entryKey?: string;
  uid: string;
  comment: string;
  keys: string[];
  constant: boolean;
  enabled: boolean;
  order: number;
  position?: string;
  outletName?: string;
  depth?: number;
  tokens?: number;
  contentPreview?: string;
}

interface HelperScriptSummary extends Pick<TavernHelperScript, 'id' | 'button'> {
  index: number;
  name: string;
  enabled: boolean;
  charLength: number;
}

interface CardSummary {
  id: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  allGreetings?: string[];
  activeGreetingIndex?: number;
  tags: string[];
  /** Full card fields for the ACTIVE card only, consumed by in-floor sandbox widgets. */
  charData?: CardFrontendPayload['charData'];
  avatarDataUrl?: string;
  avatarSize?: number;
  importedAt?: string;
  avatar?: string;
  hasEmbeddedLorebook: boolean;
  embeddedLorebookName?: string;
  primaryLorebookId?: string;
  additionalLorebookIds?: string[];
  charWorldbookName?: string;
  embeddedLorebookCount: number;
  embeddedLorebookEntries?: EmbeddedLoreEntrySummary[];
  hasFrontendHtml?: boolean;
  hasHelperScripts?: boolean;
  regexScripts?: RegexSummary[];
  regexRevision?: string;
  helperScripts?: HelperScriptSummary[];
}

interface PresetPromptSummary {
  identifier: string;
  name: string;
  role: string;
  enabled: boolean;
  marker: boolean;
  isSectionHeader: boolean;
  charLength: number;
  injectionPosition?: number;
  injectionDepth?: number;
  injectionOrder?: number;
  tokens?: number;
}

interface PresetSummary {
  id: string;
  name: string;
  regexCount: number;
  samplingMeta: Record<string, unknown>;
  prompts: PresetPromptSummary[];
  regexScripts?: RegexSummary[];
  regexRevision?: string;
  helperScripts?: HelperScriptSummary[];
}

interface LorebookSummary {
  id: string;
  name: string;
  entryCount: number;
  constantCount: number;
  scanDepth: number;
  tokenBudget: number;
}

interface LiveState {
  location: string;
  timeOfDay: string;
  mood: string;
  outfit: string;
  affection: number;
  inventory: string[];
  activeGoals: string[];
  summary: string;
}

interface WaveOption {
  label: string;
  category: string;
  text: string;
}

interface StoryTurnItem {
  userOnly?: true;
  turnId: string;
  index: number;
  userMessage?: string;
  userName?: string;
  narrative: string;
  displayNarrative?: string;
  thought?: string;
  memorySummary?: string;
  hidden?: boolean;
  userHidden?: boolean;
  swipeId?: number;
  swipeCount?: number;
  hasPromptSnapshot?: boolean;
  statsSnapshot?: {
    location?: string;
    mood?: string;
    outfit?: string;
    affection?: number;
  };
  createdAt: string;
}

interface ChatSlotSummary {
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

interface HistoryPage {
  turns: StoryTurnItem[];
  earlierFloorCount: number;
}

interface TavernConfig {
  enabled: boolean;
  allowExternalApiProxy?: boolean;
  allowHostDomHelperMount?: boolean;
  userName: string;
  userPersona: string;
  legacyUserName?: string;
  activeCardId: string | null;
  activePresetId: string | null;
  activeLorebookIds: string[];
  cooldownTurns: number;
  postHistoryRefreshInterval: number;
  enablePostHistoryInjection: boolean;
  statelessPerTurn?: boolean;
  directorMode?: boolean;
  directorSubagentType?: 'self' | 'story-writer' | 'story-writer-enhanced';
  writerCommitMode?: 'mcp_tool' | 'plain_text_stop_hook';
  enhancedSubagentAcknowledged?: boolean;
  uiScale?: number;
  proseFontSize?: number;
  proseLineHeight?: number;
  maxReadingWidth?: number;
  fontFamily?: string;
  proseColor?: string;
  dialogueColor?: string;
  thoughtColor?: string;
  thoughtItalic?: boolean;
  singleQuoteColor?: string;
  chatLayoutMode?: 'broadsheet' | 'card';
  dropCaps?: boolean;
  showFormatBar?: boolean;
  showQuickReplies?: boolean;
  bookmarkedMessages?: Record<string, string[]>;
  connectionProfiles?: ConnectionProfile[];
  activeConnectionProfileId?: string;
  quickReplies?: QuickReplyButton[];
  enableRegexBeautify?: boolean;
  unknownTagMode?: 'fold' | 'keep' | 'hide';
  showModelThinking?: boolean;
  worldInfoSettings?: WorldInfoGlobalSettings;
  chatLorebookIds?: Record<string, string[]>;
  authorsNote?: string;
  authorsNoteEnabled?: boolean;
  visibleFloorLimit?: number;
  memoryPlugin?: MemoryPluginConfig;
  sensitiveWordFilter?: SensitiveWordFilterConfig;
  promptPadding?: PromptPaddingConfig;
  imBridge?: ImBridgeConfig;
  aiLoreNotebook?: AiLoreNotebookConfig;
  uiStudio?: UiStudioConfig;
}

interface BootstrapData {
  earlierFloorCount?: number;
  earlierMessageCount?: number;
  greetingHidden?: boolean;
  pendingSwipe?: boolean;
  chatCompletion?: ChatCompletionSettings;
  outletNames?: string[];
  chatVariables?: Record<string, unknown>;
  branchLoreNotebook?: BranchLoreNotebook;
  statBeforePreview?: Record<string, unknown>;
  panelPreview?: true;
  addedResourceOrigins?: string[];
  config: TavernConfig;
  cards: CardSummary[];
  presets: PresetSummary[];
  lorebooks: LorebookSummary[];
  sessionState: LiveState;
  statData?: Record<string, unknown>;
  scopedVariables?: SandboxScopedVariables;
  latestOptions: WaveOption[];
  storyTurns: StoryTurnItem[];
  chatSlots?: ChatSlotSummary[];
  activeChatSlot?: string;
  activeChatLorebookIds?: string[];
  activeBookmarks?: string[];
  directorTurnBusy?: boolean;
  /** Preserves the in-flight user message bubble across panel close/reopen so it never visually disappears */
  inFlightUserMessage?: string;
  storyRevision?: string;
  globalRegexScripts?: RegexSummary[];
  globalRegexRevision?: string;
  globalHelperScripts?: Array<HelperScriptSummary & { id: string; contentHash: string }>;
  activeDisplayRegexScripts?: RegexScript[];
  imBridgeStatus?: ImBridgeStatusSummary;
  analyzerStatus?: AnalyzerStatusSummary;
  tableDbStatus?: TableDatabaseStatusSummary;
  dataDir: string;
  versionInfo?: {
    runtimeVersion: string;
    manifestVersion?: string;
  };
}

const UI_VERSION = '0.10.1';

type TabKey = 'chat' | 'personas' | 'cards' | 'presets' | 'lorebooks' | 'connections' | 'memory' | 'state';
type RegexScope = 'global' | 'preset' | 'card';

interface RegexTarget {
  scope: RegexScope;
  targetId?: string;
}

interface PendingRegexImport extends RegexTarget {
  fileName: string;
  jsonText: string;
  count: number;
}

/**
 * Hard cap for a single persisted scoped-variable bucket. Protects `sessions/default.json`
 * from being inflated by base64 blobs, battle logs, or runaway tick state. 256 KB is far above
 * anything a normal card stores in chat/script scope, and far below anything that would make the
 * full-file `saveSession` rewrite hurt.
 */
const MAX_SCOPED_VARS_JSON_CHARS = 256_000;
/** Warn once per bucket so a per-tick writer cannot flood the console. */
const scopedOversizeWarned = new Set<string>();

const UserBubbleProse = React.memo(function UserBubbleProse({ text }: { text: string }) {
  const html = useMemo(() => proseTextToStMesHtml(text, true), [text]);
  return <div className="user-bubble-body" dangerouslySetInnerHTML={{ __html: html }} />;
});

export function AppView() {
  const appRef = useRef<App | null>(null);
  const floorStatCacheRef = useRef<Map<string, Map<string, Record<string, unknown>>>>(new Map());
  const scopedVarsRef = useRef<SandboxScopedVariables>({
    chat: {},
    character: {},
    preset: {},
    global: {},
    script: {},
  });
  const scopedVarsRevRef = useRef<number>(0);
  const scopedContextKeyRef = useRef<string>('');
  const scopedTargetRef = useRef<{ cardId: string; chatSlot: string; presetId: string }>({
    cardId: 'default',
    chatSlot: 'default',
    presetId: 'default',
  });
  const scopedPersistedJsonRef = useRef<Map<string, string>>(new Map());
  const scopedPendingRef = useRef<
    Map<
      string,
      {
        scope: 'chat' | 'character' | 'preset' | 'global' | 'script';
        scriptId?: string;
        data: Record<string, unknown>;
        json: string;
        target: { cardId: string; chatSlot: string; presetId: string };
      }
    >
  >(new Map());
  const scopedPersistTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerTextRef = useRef<string>('');
  const [data, setData] = useState<BootstrapData | null>(null);
  const [tab, setTab] = useState<TabKey>('chat');
  const [cardLibraryEpoch, setCardLibraryEpoch] = useState(0);
  const [cardAvatarRefresh, setCardAvatarRefresh] = useState(0);
  const loadCardAvatars = useCallback(async (ids: string[], signal: AbortSignal) => {
    const app = appRef.current;
    if (!app) return [];
    const response = await callAppTool(app, 'story_app_card_avatars', { ids }, { signal });
    const result = response.structuredContent as { avatars?: Array<{ id: string; dataUrl: string }> } | undefined;
    return response.isError ? [] : result?.avatars ?? [];
  }, []);
  // A player can leave the card tab before a star write returns. Make the
  // reopened shelf wait for that write rather than displaying an old snapshot.
  const favoriteWriteTail = useRef<Promise<void>>(Promise.resolve());
  const requestCardFavorites = useCallback((change?: { id: string; favorite: boolean }, signal?: AbortSignal) => {
    const work = favoriteWriteTail.current.then(async () => {
      signal?.throwIfAborted();
      const app = appRef.current;
      if (!app) throw new Error('Plugin not connected yet');
      const response = await callAppTool(app, 'story_app_card_favorites', change ? { change } : {}, { signal });
      const data = response.structuredContent as { favoriteIds?: string[] } | undefined;
      if (response.isError || !Array.isArray(data?.favoriteIds)) {
        throw new Error(response.content.find((item) => item.type === 'text')?.text || 'Failed to load favorite character cards');
      }
      return data.favoriteIds;
    });
    if (change) favoriteWriteTail.current = work.then(() => undefined, () => undefined);
    return work;
  }, []);
  const [memorySubTab, setMemorySubTab] = useState<'lore_notebook' | 'table_db' | 'plot_planner'>('lore_notebook');
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [insertModalTarget, setInsertModalTarget] = useState<InsertMessageModalTarget | null>(null);
  const [embeddedLoreSearch, setEmbeddedLoreSearch] = useState('');
  const [settingsFilter, setSettingsFilter] = useState('');
  const [highlightedMsgKey, setHighlightedMsgKey] = useState<string | null>(null);
  const [showLatestPill, setShowLatestPill] = useState(false);
  const [hasUnreadLatest, setHasUnreadLatest] = useState(false);
  const chatStreamRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const pinBottomAfterCommitRef = useRef<boolean>(false);
  const pendingUserPersistedRef = useRef<boolean>(false);
  const prevLastTurnIdRef = useRef<string | null>(null);
  const [personaRefresh, setPersonaRefresh] = useState(0);
  const requestPersonas = useCallback(async (change?: UserPersonaChange, revision?: string) => {
    const app = appRef.current;
    if (!app) throw new Error('Panel not connected yet');
    const res = await callAppTool(app, 'story_app_user_personas', change ? { change, revision } : {});
    if (res.isError) throw new Error(res.content.find(c => c.type === 'text')?.text || 'Failed to load personas');
    const snapshot = res.structuredContent as unknown as PersonaSnapshot;
    if (!snapshot.profiles.some(p => p.id === snapshot.activeId)) throw new Error('Active persona not found');
    return snapshot;
  }, []);
  const onPersonaSnapshot = useCallback((snapshot: PersonaSnapshot) => {
    const active = snapshot.profiles.find(p => p.id === snapshot.activeId);
    if (!active) return;
    setData(prev => prev && ({
      ...prev,
      config: { ...prev.config, userName: active.name, userPersona: active.description, legacyUserName: snapshot.legacyUserName },
    }));
  }, []);
  const [statusMsg, setStatusMsg] = useState<string>('Connecting to TavernInAGY local engine...');
  const [helperNotice, setHelperNotice] = useState('');
  const noticeDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (helperNotice && noticeDialog.current && !noticeDialog.current.open) noticeDialog.current.showModal();
  }, [helperNotice]);
  const [enhancedConfirmOpen, setEnhancedConfirmOpen] = useState(false);
  const [enhancedConfirmBusy, setEnhancedConfirmBusy] = useState(false);
  const [subagentSwitching, setSubagentSwitching] = useState(false);
  const enhancedConfirmDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (enhancedConfirmOpen && enhancedConfirmDialog.current && !enhancedConfirmDialog.current.open) {
      enhancedConfirmDialog.current.showModal();
    }
  }, [enhancedConfirmOpen]);
  const [presetSearch, setPresetSearch] = useState('');
  const readOnly = false;
  const [hostCanMessage, setHostCanMessage] = useState(false);
  const canMessage = hostCanMessage;
  const [editingTurnId, setEditingTurnId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<string>('');
  const [editingOpening, setEditingOpening] = useState<boolean>(false);
  const [editingOpeningDraft, setEditingOpeningDraft] = useState<string>('');
  const [extraFloors, setExtraFloors] = useState(0);
  const [earlierPage, setEarlierPage] = useState<HistoryPage | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const historyRequest = useRef<symbol | null>(null);
  const [showSavedOpening, setShowSavedOpening] = useState(false);
  const [hasComposerText, setHasComposerText] = useState<boolean>(false);
  const [pendingSend, setPendingSend] = useState<string | null>(null);
  const [activeStream, setActiveStream] = useState<{
    streamId: string;
    profileName: string;
    modelId: string;
    prose: string;
    thought: string;
    originalText: string;
    userPersisted?: boolean;
    startedAt: number;
  } | null>(null);
  const sendingRef = useRef<boolean>(false);
  const pendingBaseLastTurnIdRef = useRef<string | null>(null);
  const pendingBaseSnapshotRef = useRef<{
    turnId: string | null;
    targetTurnId: string | null;
    narrative: string;
    userOnly: boolean;
    swipeCount: number;
    swipeId: number;
  } | null>(null);
  const pendingIsTrailingReplyRef = useRef<boolean>(false);
  const [cardFrontend, setCardFrontend] = useState<{ signature: string; payload: CardFrontendPayload } | null>(null);
  const helperScriptCache = useRef<HelperScriptCache>(new Map());
  const [frontendRetry, setFrontendRetry] = useState(0);
  const runtimeRef = useRef<MvuZodRuntimeHandle>(null);
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const [runtimeReady, setRuntimeReady] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const pendingUserTextRef = useRef<string | null>(null);
  const submissionIdRef = useRef<string | null>(null);
  const [buttonOverrides, setButtonOverrides] = useState(() => new Map<string, TavernHelperScriptButton[]>());
  const [newOrigins, setNewOrigins] = useState<string[]>([]);
  const [pendingProxySetting, setPendingProxySetting] = useState<boolean | null>(null);
  const proxyScope = JSON.stringify([data?.config.activeCardId, data?.activeChatSlot]);
  const generationSequence = useRef(0);
  const [generationReceipt, setGenerationReceipt] = useState<{
    scope: string; time: string; status?: number; excerpt: string;
  } | null>(null);
  const eventSource = useMemo(createContextEventSource, []);
  const completionSettingsRef = useRef<Record<string, unknown>>({});
  const toolRegistry = useMemo(() => createFunctionToolRegistry(() => completionSettingsRef.current), []);
  const worldbookCacheRef = useRef(new Map<string, Promise<unknown>>());
  const handleButtonsSync = useCallback((id: string, buttons: TavernHelperScriptButton[]) => {
    setButtonOverrides(previous => new Map(previous).set(id, buttons));
  }, []);
  const handleApiProxy = useCallback<SandboxApiProxy>(async (mode, payload, signal) => {
    const sequence = mode === 'generate' ? ++generationSequence.current : undefined;
    if (sequence !== undefined) setGenerationReceipt(null);
    let response: SandboxProxyResult | undefined;
    try {
      const result = appRef.current
        ? await callAppTool(
            appRef.current,
            'story_app_proxy_chat_api',
            { mode, payload },
            { timeout: mode === 'generate' ? 185_000 : 35_000, signal },
          )
        : undefined;
      const value = result?.structuredContent as SandboxProxyResult | undefined;
      if (!result?.isError && value && Number.isInteger(value.status)) response = value;
    } finally {
      if (sequence === generationSequence.current) {
        const body = response?.body as { choices?: Array<{ message?: { content?: unknown }; text?: string }> } | null;
        const choice = body?.choices?.[0];
        const content = choice?.message?.content ?? choice?.text;
        const reply = typeof content === 'string' ? content :
          Array.isArray(content) ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('') : '';
        setGenerationReceipt({ scope: proxyScope, time: new Date().toLocaleTimeString(), status: response?.status,
          excerpt: reply.length > 300 ? reply.slice(0, 300) + '…' : reply });
      }
    }
    if (!response) {
      return { status: 502, body: { error: { message: 'Side pane could not reach the model proxy tool' } } };
    }
    return response;
  }, [proxyScope]);
  const [exportToast, setExportToast] = useState<{
    filename: string;
    savedPath: string;
    folderPath: string;
    bytes: number;
  } | null>(null);
  const exportToastTimerRef = useRef<number | null>(null);
  const showExportToast = useCallback(
    (payload: { filename: string; savedPath: string; folderPath?: string; bytes?: number }) => {
      if (exportToastTimerRef.current) window.clearTimeout(exportToastTimerRef.current);
      setExportToast({
        filename: payload.filename,
        savedPath: payload.savedPath,
        folderPath: payload.folderPath || '',
        bytes: payload.bytes ?? 0,
      });
      exportToastTimerRef.current = window.setTimeout(() => {
        setExportToast(null);
      }, 12_000);
    },
    [],
  );
  const openExportsFolder = useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    try {
      await callAppTool(app, 'story_app_open_exports_folder', {});
    } catch (err) {
      setStatusMsg(`Could not open exports folder: ${String(err)}`);
    }
  }, []);
  const handleExportFile = useCallback<SandboxExportHandler>(async (payload) => {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await callAppTool(app, 'story_app_save_export', {
        filename: payload.filename,
        content: payload.content,
        encoding: payload.encoding ?? 'utf8',
        mimeType: payload.mimeType,
      });
      const sc = res?.structuredContent as
        | { ok?: boolean; savedPath?: string; folderPath?: string; filename?: string; bytes?: number }
        | undefined;
      if (!res?.isError && sc?.savedPath) {
        const kb = Math.max(0.1, (sc.bytes ?? payload.content.length) / 1024).toFixed(1);
        setStatusMsg(`Saved export: ${sc.filename || payload.filename} (${kb} KB)`);
        showExportToast({
          filename: sc.filename || payload.filename,
          savedPath: sc.savedPath,
          folderPath: sc.folderPath,
          bytes: sc.bytes ?? payload.content.length,
        });
      } else {
        setStatusMsg('File export failed: check side-pane connection or retry later');
      }
    } catch (err) {
      setStatusMsg(`File export failed: ${String(err)}`);
    }
  }, [showExportToast]);
  const [mvuSchemaCount, setMvuSchemaCount] = useState<number>(0);
  const [scriptErrors, setScriptErrors] = useState<Array<{ scriptName: string; message: string; at: string }>>([]);
  const [jumpingGreeting, setJumpingGreeting] = useState<boolean>(false);
  const [jumpGreetingInput, setJumpGreetingInput] = useState<string>('');
  const [pendingRegexImport, setPendingRegexImport] = useState<PendingRegexImport | null>(null);
  const [regexBusy, setRegexBusy] = useState(false);
  const regexBusyRef = useRef(false);
  const regexFileRequestRef = useRef(0);
  const [showPresetHelperList, setShowPresetHelperList] = useState<boolean>(false);
  const [showCardHelperList, setShowCardHelperList] = useState<boolean>(false);
  const [itemizationModal, setItemizationModal] = useState<{
    open: boolean;
    loading: boolean;
    error: string | null;
    snapshot: PromptSnapshot | null;
    titleHint?: string;
  }>({ open: false, loading: false, error: null, snapshot: null });
  const [branchModal, setBranchModal] = useState<{
    messageId: number;
    kind: 'greeting' | 'user' | 'assistant';
    turnId?: string;
    draftName: string;
    busy: boolean;
  } | null>(null);
  const [activeWiModalOpen, setActiveWiModalOpen] = useState(false);
  const [editingUserTurnId, setEditingUserTurnId] = useState<string | null>(null);
  const [editingUserDraft, setEditingUserDraft] = useState<string>('');
  const [linkingLoreCardId, setLinkingLoreCardId] = useState<string | null>(null);
  const [manageChatsOpen, setManageChatsOpen] = useState(false);
  const [authorsNoteModalOpen, setAuthorsNoteModalOpen] = useState(false);
  const [anModalDraft, setAnModalDraft] = useState('');
  const [authorsNoteEnabledDraft, setAuthorsNoteEnabledDraft] = useState(true);
  const [deleteMode, setDeleteMode] = useState(false);
  const [selectedDeleteKeys, setSelectedDeleteKeys] = useState<string[]>([]);
  const [impersonating, setImpersonating] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [showEmbeddedLore, setShowEmbeddedLore] = useState<boolean>(true);
  const embeddedEditorId = useId();
  const [editingEmbeddedLore, setEditingEmbeddedLore] = useState<{ cardId: string; entryKey: string; locked: boolean } | null>(null);
  const [embeddedDragKey, setEmbeddedDragKey] = useState<string | null>(null);
  const [embeddedDropKey, setEmbeddedDropKey] = useState<string | null>(null);
  const [openExternalBookId, setOpenExternalBookId] = useState<string | null>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [quickReplyRunningId, setQuickReplyRunningId] = useState<string | null>(null);
  const [quickReplyUndoText, setQuickReplyUndoText] = useState<string | null>(null);
  const [tokenReport, setTokenReport] = useState<TokenReport | null>(null);
  const [tokenLoading, setTokenLoading] = useState<boolean>(false);
  const tokenReportReqRef = useRef<number>(0);
  const [draftUiScale, setDraftUiScale] = useState<number | null>(null);
  const [draftFontSize, setDraftFontSize] = useState<number | null>(null);
  const [draftLineHeight, setDraftLineHeight] = useState<number | null>(null);
  const [authorsNoteDraft, setAuthorsNoteDraft] = useState<string>('');
  const [visibleFloorLimitDraft, setVisibleFloorLimitDraft] = useState<string>('10');
  const [dismissedVersionWarning, setDismissedVersionWarning] = useState<boolean>(false);

  useEffect(() => {
    const app = new App({ name: 'TavernInAGY', version: UI_VERSION }, {}, { autoResize: false });
    appRef.current = app;
    let lastRequestedHeight: number | undefined;
    const syncHost = () => {
      if (appRef.current !== app) return;
      const caps = app.getHostCapabilities();
      setHostCanMessage(Boolean(caps?.message));
      const height = preferredPanelHeight(app.getHostContext());
      if (height === lastRequestedHeight) return;
      lastRequestedHeight = height;
      if (height !== undefined) void app.sendSizeChanged({ height }).catch(() => {
        if (lastRequestedHeight === height) lastRequestedHeight = undefined;
      });
    };

    app.ontoolresult = async (result) => {
      const sc = result?.structuredContent as
        | (BootstrapData & { delta?: false })
        | {
            delta: true;
            committedTurn?: StoryTurnItem;
            sessionState?: LiveState;
            statData?: Record<string, unknown>;
            latestOptions?: WaveOption[];
          }
        | undefined;
      if (!sc) return;

      if ('delta' in sc && sc.delta) {
        setData((prev) => {
          if (!prev) return prev;
          const nextTurns = sc.committedTurn
            ? [
                ...prev.storyTurns.filter((t) => t.turnId !== sc.committedTurn!.turnId),
                sc.committedTurn,
              ]
            : prev.storyTurns;
          return {
            ...prev,
            storyTurns: nextTurns.length > 200 ? nextTurns.slice(-200) : nextTurns,
            earlierFloorCount: prev.earlierFloorCount === undefined ? undefined : prev.earlierFloorCount + countStoryFloors(nextTurns.slice(0, -200)),
            statBeforePreview: undefined,
            sessionState: sc.sessionState ?? prev.sessionState,
            statData: sc.statData ?? prev.statBeforePreview ?? prev.statData,
            latestOptions: sc.latestOptions ?? prev.latestOptions,
          };
        });
        setPendingSend(null);
        setStatusMsg(
          sc.committedTurn
            ? `Synced Message #${sc.committedTurn.index} and live state`
            : 'Story and MVU state synced',
        );
        return;
      }

      if ('config' in sc && sc.config) {
        // Older story_open_panel results omit display regexes as well as the transcript.
        // A launch notification may be delivered again after the full bootstrap.
        if (sc.panelPreview || (sc.activeDisplayRegexScripts === undefined && sc.storyTurns?.length === 0)) {
          setData(prev => prev ?? { ...sc, panelPreview: true });
          return;
        }
        setData((prev) => ({
          ...sc,
          activeDisplayRegexScripts: sc.activeDisplayRegexScripts ?? prev?.activeDisplayRegexScripts,
          cards: sc.cards.map((c) => {
            const old = prev?.cards.find((x) => x.id === c.id);
            return {
              ...c,
              avatarDataUrl: c.avatarDataUrl ?? (c.id === sc.config.activeCardId ? old?.avatarDataUrl : undefined),
              embeddedLorebookEntries: c.embeddedLorebookEntries ?? old?.embeddedLorebookEntries,
            };
          }),
        }));
        const latestTurnNotified = sc.storyTurns?.[sc.storyTurns.length - 1];
        const baseSnap = pendingBaseSnapshotRef.current;
        const targetTurnNotified = baseSnap?.targetTurnId
          ? sc.storyTurns?.find((t) => t.turnId === baseSnap.targetTurnId)
          : latestTurnNotified;
        const completedNotified = Boolean(
          targetTurnNotified &&
            !targetTurnNotified.userOnly &&
            (baseSnap
              ? targetTurnNotified.turnId !== baseSnap.turnId ||
                (baseSnap.userOnly && !targetTurnNotified.userOnly) ||
                (targetTurnNotified.swipeCount ?? 0) !== baseSnap.swipeCount ||
                (targetTurnNotified.swipeId ?? 0) !== baseSnap.swipeId ||
                (targetTurnNotified.narrative ?? '') !== baseSnap.narrative
              : targetTurnNotified.turnId !== pendingBaseLastTurnIdRef.current),
        );
        if (completedNotified) {
          setPendingSend(null);
        }
        setStatusMsg('Story and MVU state synced');
      }
    };

    app.onhostcontextchanged = syncHost;

    app
      .connect()
      .then(async () => {
        if (appRef.current !== app) return;
        syncHost();
        await callTool('story_app_bootstrap', {});
      })
      .catch((err) => {
        if (appRef.current === app) setStatusMsg(`Connection failed: ${String(err)}`);
      });
    return () => {
      if (appRef.current === app) appRef.current = null;
      void app.close().catch(() => {});
    };
  }, []);

  // Sync controlled text & numeric drafts whenever persisted config updates
  useEffect(() => {
    if (!data?.config) return;
    setAuthorsNoteDraft(data.config.authorsNote ?? '');
    setVisibleFloorLimitDraft(String(data.config.visibleFloorLimit ?? 10));
  }, [
    data?.config.authorsNote,
    data?.config.visibleFloorLimit,
  ]);

  // Reset transient editing & pagination state whenever active card or playthrough slot switches
  useEffect(() => {
    setEditingTurnId(null);
    setEditingOpening(false);
    setJumpingGreeting(false);
    setShowSavedOpening(false);
  }, [data?.config.activeCardId, data?.activeChatSlot]);

  // Auto-resize slim 1-line composer textarea smoothly up to 140px
  const autoResizeComposer = useCallback((el?: HTMLTextAreaElement | null) => {
    const target = el ?? composerRef.current;
    if (!target) return;
    target.style.height = '34px';
    const next = Math.min(140, Math.max(34, target.scrollHeight));
    target.style.height = `${next}px`;
  }, []);

  // Isolated imperative composer setter: updates DOM & ref directly and ONLY triggers an App
  // state update when empty <-> non-empty flips (0 re-renders per keystroke in long chats).
  const setComposerValue = useCallback(
    (next: string) => {
      composerTextRef.current = next;
      const el = composerRef.current;
      if (el && el.value !== next) {
        el.value = next;
      }
      autoResizeComposer(el);
      const nonEmpty = next.trim().length > 0;
      setHasComposerText((prev) => (prev === nonEmpty ? prev : nonEmpty));
    },
    [autoResizeComposer],
  );

  useEffect(() => {
    ensureHostJQuery();
  }, []);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    if (el.value !== composerTextRef.current) {
      el.value = composerTextRef.current;
      autoResizeComposer(el);
    }
    const onNativeInput = () => {
      composerTextRef.current = el.value;
      const nonEmpty = el.value.trim().length > 0;
      setHasComposerText((prev) => (prev === nonEmpty ? prev : nonEmpty));
      autoResizeComposer(el);
    };
    el.addEventListener('input', onNativeInput);
    el.addEventListener('change', onNativeInput);
    return () => {
      el.removeEventListener('input', onNativeInput);
      el.removeEventListener('change', onNativeInput);
    };
  }, [tab, Boolean(data), autoResizeComposer]);

  // Reset pagination when switching active card or chat slot
  useEffect(() => {
    setEditingOpening(false);
    setEditingTurnId(null);
  }, [data?.config.activeCardId, data?.activeChatSlot, data?.config.visibleFloorLimit]);

  useLayoutEffect(() => {
    historyRequest.current = null;
    setExtraFloors(0);
    setEarlierPage(null);
    setLoadingEarlier(false);
    return () => { historyRequest.current = null; };
  }, [data?.storyTurns, data?.config.activeCardId, data?.activeChatSlot, data?.config.visibleFloorLimit]);

  // Auto-scroll to bottom when new turns arrive, stream completes, or user sends a message.
  // Uses useLayoutEffect + RAF snap (with `overflow-anchor: none` on `.chat-stream`) so swapping
  // a tall streaming bubble for a committed turn with collapsed `<details>` NEVER jumps 3–4 messages up.
  const latestTurnIdNow = data?.storyTurns?.[data.storyTurns.length - 1]?.turnId ?? null;
  const activeStreamIdForScroll = activeStream?.streamId ?? null;
  useLayoutEffect(() => {
    const turnChanged = latestTurnIdNow !== prevLastTurnIdRef.current;
    prevLastTurnIdRef.current = latestTurnIdNow;
    if (tab !== 'chat') return;
    const shouldPin = pinBottomAfterCommitRef.current || isNearBottomRef.current;
    if (shouldPin) {
      const el = chatStreamRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      } else {
        chatEndRef.current?.scrollIntoView({ behavior: 'auto' });
      }
      setHasUnreadLatest(false);
      setShowLatestPill(false);
      if (pinBottomAfterCommitRef.current) {
        let raf2 = 0;
        const raf1 = window.requestAnimationFrame(() => {
          if (!pinBottomAfterCommitRef.current) return;
          const node = chatStreamRef.current;
          if (node) node.scrollTop = node.scrollHeight;
          isNearBottomRef.current = true;
          raf2 = window.requestAnimationFrame(() => {
            if (!pinBottomAfterCommitRef.current) return;
            const node2 = chatStreamRef.current;
            if (node2) node2.scrollTop = node2.scrollHeight;
            isNearBottomRef.current = true;
            pinBottomAfterCommitRef.current = false;
          });
        });
        return () => {
          window.cancelAnimationFrame(raf1);
          if (raf2) window.cancelAnimationFrame(raf2);
        };
      }
    } else if (turnChanged && latestTurnIdNow) {
      setShowLatestPill(true);
      setHasUnreadLatest(true);
    }
  }, [latestTurnIdNow, pendingSend, activeStreamIdForScroll, tab]);

  // Close slide-over overlay drawer on Escape
  useEffect(() => {
    if (tab === 'chat') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTab('chat');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab]);

  const insertFormatPair = useCallback(
    (openChar: string, closeChar: string) => {
      const el = composerRef.current;
      const current = el?.value ?? composerTextRef.current;
      const start = el?.selectionStart ?? current.length;
      const end = el?.selectionEnd ?? current.length;
      const selected = current.slice(start, end);
      const next = `${current.slice(0, start)}${openChar}${selected}${closeChar}${current.slice(end)}`;
      setComposerValue(next);
      window.requestAnimationFrame(() => {
        const target = composerRef.current;
        if (!target) return;
        target.focus();
        const cursor = selected ? start + openChar.length + selected.length + closeChar.length : start + openChar.length;
        target.setSelectionRange(cursor, cursor);
        autoResizeComposer(target);
      });
    },
    [setComposerValue, autoResizeComposer],
  );

  const handleToggleBookmark = useCallback(async (key: string) => {
    const ok = await callTool('story_app_toggle_bookmark', { key });
    if (ok) {
      setStatusMsg('Updated bookmark');
    }
  }, []);

  const handleSearchChat = useCallback(async (query: string, bookmarksOnly: boolean) => {
    const app = appRef.current;
    if (!app) return { results: [], totalMessages: 0, totalBookmarks: 0 };
    const res = await callAppTool(app, 'story_app_search_chat', { query, bookmarksOnly, limit: 80 });
    const sc = res?.structuredContent as
      | { results?: ChatSearchResultItem[]; totalMessages?: number; totalBookmarks?: number }
      | undefined;
    return {
      results: sc?.results ?? [],
      totalMessages: sc?.totalMessages ?? 0,
      totalBookmarks: sc?.totalBookmarks ?? 0,
    };
  }, []);

  const handleJumpToMessage = useCallback(async (item: ChatSearchResultItem) => {
    setTab('chat');
    const selector = `[data-msg-key="${item.key}"]`;
    const scrollToEl = () => {
      const el = document.querySelector(selector) as HTMLElement | null;
      if (!el) return false;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedMsgKey(item.key);
      window.setTimeout(() => {
        setHighlightedMsgKey((cur) => (cur === item.key ? null : cur));
      }, 2200);
      return true;
    };
    if (scrollToEl()) return;
    // Expand visible window so older matched messages mount, then scroll
    setExtraFloors((prev) => prev + 2000);
    window.setTimeout(() => {
      if (!scrollToEl()) {
        setStatusMsg(`Message #${item.messageId} is in earlier archived history — click "Show earlier" at the top to load it.`);
      }
    }, 120);
  }, []);

  const handleInsertModalSubmit = useCallback(async (target: InsertMessageModalTarget, text: string) => {
    if (target.mode === 'paste_swipe' && target.turnId) {
      const ok = await callTool('story_app_add_swipe', { turnId: target.turnId, text });
      if (ok) {
        setStatusMsg(`Added manual swipe on Message #${target.messageId ?? '?'}`);
        void refreshTokenReport();
      }
      return;
    }
    const role = target.mode === 'add_user' ? 'user' : 'assistant';
    const ok = await callTool('story_app_insert_message', {
      role,
      text,
      ...(target.turnId ? { afterTurnId: target.turnId, afterPart: target.part } : {}),
    });
    if (ok) {
      setStatusMsg(
        target.turnId
          ? `Inserted ${role === 'user' ? 'User' : 'Assistant'} message below #${target.messageId ?? '?'}`
          : `Added ${role === 'user' ? 'User' : 'Assistant'} message`,
      );
      void refreshTokenReport();
    }
  }, []);

  // Live 150ms polling loop for active external/local SSE streaming turns (thoughts + prose)
  const activeStreamId = activeStream?.streamId ?? null;
  useEffect(() => {
    if (!activeStreamId) return;
    let cancelled = false;
    let timer = 0;

    const pollStream = async () => {
      if (cancelled) return;
      const app = appRef.current;
      if (!app) return;
      try {
        const res = await callAppTool(app, 'story_app_poll_stream_turn', { streamId: activeStreamId });
        if (cancelled) return;
        const sc = res?.structuredContent as
          | {
              found?: boolean;
              status?: 'streaming' | 'done' | 'error' | 'aborted';
              prose?: string;
              thought?: string;
              generatedModel?: string;
              serviceTier?: string;
              error?: string;
              bootstrap?: BootstrapData;
            }
          | undefined;
        if (!sc || sc.found === false) {
          setActiveStream(null);
          setPendingSend(null);
          sendingRef.current = false;
          setStatusMsg(sc?.error || 'Stream ended unexpectedly');
          return;
        }
        if (sc.status === 'streaming') {
          setActiveStream((prev) => {
            if (!prev || prev.streamId !== activeStreamId) return prev;
            const nextProse = sc.prose ?? '';
            const nextThought = sc.thought ?? '';
            if (prev.prose === nextProse && prev.thought === nextThought) return prev;
            return { ...prev, prose: nextProse, thought: nextThought };
          });
          if (isNearBottomRef.current) {
            const el = chatStreamRef.current;
            if (el) el.scrollTop = el.scrollHeight;
            else chatEndRef.current?.scrollIntoView({ behavior: 'auto' });
          }
          timer = window.setTimeout(pollStream, 150);
          return;
        }
        if (sc.status === 'done') {
          // Capture follow-bottom state BEFORE atomic swap so collapsing `<details>` never jumps 3-4 messages up
          pinBottomAfterCommitRef.current = isNearBottomRef.current;
          if (sc.bootstrap?.config) {
            // Atomic React 18 batch: committed turn mounts in the exact same frame the streaming bubble unmounts
            setData(sc.bootstrap);
            setActiveStream(null);
            setPendingSend(null);
          } else {
            // Wait for committed bootstrap BEFORE unmounting the streaming bubble (zero collapse frame)
            await callTool('story_app_bootstrap', {});
            if (cancelled) return;
            setActiveStream(null);
            setPendingSend(null);
          }
          setQuickReplyUndoText(null);
          sendingRef.current = false;
          const tierLabel = sc.serviceTier && sc.serviceTier !== 'standard' ? ` · ${sc.serviceTier}` : '';
          setStatusMsg(`Streamed via ${sc.generatedModel || 'external API'}${tierLabel}`);
          void refreshTokenReport();
          return;
        }
        // error or aborted — user turn stays persisted in chat storage; only restore draft if not yet persisted
        const wasAborted = sc.status === 'aborted';
        setActiveStream((prev) => {
          if (!wasAborted && prev?.userPersisted === false && prev?.originalText && !composerTextRef.current.trim()) {
            setComposerValue(prev.originalText);
          }
          return null;
        });
        setPendingSend(null);
        sendingRef.current = false;
        void callTool('story_app_bootstrap', {});
        setStatusMsg(
          wasAborted
            ? 'Streaming stopped (your message is kept in chat — press Enter to retry).'
            : `Generation failed: ${sc.error || 'Unknown error'} (your message is kept in chat — press Enter to retry)`,
        );
      } catch {
        if (!cancelled) {
          timer = window.setTimeout(pollStream, 350);
        }
      }
    };

    timer = window.setTimeout(pollStream, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStreamId]);

  async function handleAbortActiveStream() {
    const cur = activeStream;
    const app = appRef.current;
    if (!cur || !app) return;
    try {
      await callAppTool(app, 'story_app_abort_stream_turn', { streamId: cur.streamId });
    } catch {
      // ignore
    }
    setActiveStream(null);
    setPendingSend(null);
    sendingRef.current = false;
    void callTool('story_app_bootstrap', {});
    setStatusMsg('Streaming stopped (your message is kept in chat — press Enter to retry).');
  }

  // Adaptive auto-poll while waiting for a reply (2.5s for first 3 min, then 5s up to 20 min)
  const backendTurnBusy = Boolean(data?.directorTurnBusy);
  useEffect(() => {
    if ((!pendingSend && !backendTurnBusy) || activeStream) return;
    let cancelled = false;
    const startedAt = Date.now();
    const MAX_POLL_MS = 20 * 60 * 1000;
    let timer = 0;
    let knownStoryRevision = data?.storyRevision;

    const pollOnce = async () => {
      if (cancelled) return;
      if (Date.now() - startedAt > MAX_POLL_MS) {
        setPendingSend(null);
        setData((prev) => (prev ? { ...prev, directorTurnBusy: false } : prev));
        setStatusMsg('Sync timed out. If the reply finished on the left, click Refresh in the top right.');
        return;
      }
      const app = appRef.current;
      if (app) {
        try {
          const res = await callAppTool(app, 'story_app_bootstrap', knownStoryRevision ? { knownStoryRevision } : {});
          const sc = res?.structuredContent as (BootstrapData & { storyUnchanged?: boolean }) | undefined;
          if (!cancelled && sc && sc.config) {
            knownStoryRevision = sc.storyRevision;
            const turns = sc.storyTurns ?? [];
            const latestTurn = turns[turns.length - 1];
            const baseSnap = pendingBaseSnapshotRef.current;
            const watchedTurn = baseSnap?.targetTurnId
              ? turns.find((t) => t.turnId === baseSnap.targetTurnId) ?? latestTurn
              : latestTurn;
            const completedTurn = Boolean(
              watchedTurn &&
                !watchedTurn.userOnly &&
                (baseSnap
                  ? watchedTurn.turnId !== baseSnap.turnId ||
                    (baseSnap.userOnly && !watchedTurn.userOnly) ||
                    (watchedTurn.swipeCount ?? 0) !== baseSnap.swipeCount ||
                    (watchedTurn.swipeId ?? 0) !== baseSnap.swipeId ||
                    (watchedTurn.narrative ?? '') !== baseSnap.narrative
                  : watchedTurn.turnId !== pendingBaseLastTurnIdRef.current),
            );
            if (watchedTurn && completedTurn) {
              pinBottomAfterCommitRef.current = isNearBottomRef.current;
              setData(sc);
              setPendingSend(null);
              setStatusMsg(`Auto-synced Message #${watchedTurn.index}`);
              return;
            }
            if (!pendingSend && sc.directorTurnBusy === false) {
              setData(sc);
              return;
            }
          } else if (!cancelled && sc?.storyUnchanged && !pendingSend && !sc.directorTurnBusy) {
            setData((prev) => (prev ? { ...prev, directorTurnBusy: false } : prev));
            return;
          }
        } catch {
          // ignore transient poll errors
        }
      }
      if (!cancelled) {
        const delay = Date.now() - startedAt < 180_000 ? 2500 : 5000;
        timer = window.setTimeout(pollOnce, delay);
      }
    };

    timer = window.setTimeout(pollOnce, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Keep this wait's initial revision; a render or manual refresh must not reset its timeout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSend, backendTurnBusy]);

  // Sidebar Relay loop: refreshes relay heartbeat and receives queued external IM inbound messages
  // whenever Sidecar is offline (in 'auto' or 'relay' inbound mode).
  const imRelayActive = Boolean(
    data?.config.imBridge?.enabled &&
      data.config.imBridge.inboundEnabled &&
      (data.config.imBridge.inboundMode === 'auto' || data.config.imBridge.inboundMode === 'relay') &&
      canMessage,
  );
  const sendTextToChatRef = useRef<
    ((text: string, origin?: { source?: 'ui' | 'im'; imTarget?: ImTargetRef }) => Promise<void>) | null
  >(null);

  const imPendingRef = useRef(pendingSend);
  imPendingRef.current = pendingSend;
  useEffect(() => {
    if (!imRelayActive) return;
    let cancelled = false;
    let timer = 0;

    const pollInbox = async () => {
      if (cancelled) return;
      const app = appRef.current;
      if (app && !sendingRef.current) {
        try {
          // While a local turn is pending keep our heartbeat without taking off the queue.
          const res = await callAppTool(app, 'story_app_im_poll_inbox', { takeMessage: !imPendingRef.current });
          const sc = res?.structuredContent as
            | { message?: ImQueuedInboundMessage | null; imBridgeStatus?: ImBridgeStatusSummary }
            | undefined;
          if (!cancelled && sc) {
            if (sc.imBridgeStatus) {
              setData((prev) => (prev ? { ...prev, imBridgeStatus: sc.imBridgeStatus } : prev));
            }
            if (sc.message && !imPendingRef.current && !sendingRef.current && sendTextToChatRef.current) {
              setStatusMsg(`Received external IM message (${sc.message.provider}), starting turn...`);
              void sendTextToChatRef.current(sc.message.text, {
                source: 'im',
                imTarget: {
                  provider: sc.message.provider,
                  chatId: sc.message.chatId,
                  receiveIdType: sc.message.receiveIdType,
                  replyToMessageId: sc.message.messageId,
                },
              });
            }
          }
        } catch {
          // ignore transient poll errors
        }
      }
      if (!cancelled) {
        timer = window.setTimeout(pollInbox, imPendingRef.current ? 5000 : 2500);
      }
    };

    timer = window.setTimeout(pollInbox, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [imRelayActive]);

  async function callTool(
    name: string, args: Record<string, unknown>, options?: { throwOnError?: boolean },
  ): Promise<BootstrapData | undefined> {
    const app = appRef.current;
    if (!app) {
      if (options?.throwOnError) throw new Error('Tavern panel not connected yet');
      return undefined;
    }
    const caps = app.getHostCapabilities();
    if (caps) {
      setHostCanMessage(Boolean(caps.message));
    }
    try {
      const res = await callAppTool(app, name, args);
      if (res?.isError) {
        const errText =
          (res.content ?? [])
            .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
            .filter(Boolean)
            .join(' ') || 'Unknown tool error';
        if (options?.throwOnError) throw new Error(errText);
        setStatusMsg(`Action failed: ${errText}`);
        return undefined;
      }
      const sc = res?.structuredContent as BootstrapData | undefined;
      if (sc && sc.config) {
        if (name === 'story_app_bootstrap' || name === 'story_app_replace_worldbook' || name === 'story_app_save_worldinfo' || name.includes('lorebook') || name.startsWith('story_app_import_') || name.startsWith('story_app_delete_')) {
          worldbookCacheRef.current.clear();
        }
        setData(sc);
        if (name === 'story_app_bootstrap') {
          setCardAvatarRefresh((rev) => rev + 1);
          setStatusMsg((prev) => (prev === 'Connecting to TavernInAGY local engine...' ? 'Story and MVU state synced' : prev));
        }
        if (sc.addedResourceOrigins?.length) {
          const added = sc.addedResourceOrigins;
          setNewOrigins(previous => [...new Set([...previous, ...added])]);
        }
        const latestId = sc.storyTurns?.[sc.storyTurns.length - 1]?.turnId ?? null;
        if (
          name === 'story_app_rollback_turn' ||
          (latestId && latestId !== pendingBaseLastTurnIdRef.current)
        ) {
          setPendingSend(null);
        }
      }
      return sc;
    } catch (err) {
      if (options?.throwOnError) throw err;
      setStatusMsg(`Action failed: ${String(err)}`);
      return undefined;
    }
  }

  async function handleSelectDirectorSubagent(raw: string): Promise<void> {
    const currentType: 'self' | 'story-writer' | 'story-writer-enhanced' =
      data?.config.directorSubagentType === 'self'
        ? 'self'
        : data?.config.directorSubagentType === 'story-writer-enhanced'
          ? 'story-writer-enhanced'
          : 'story-writer';
    const nextType: 'self' | 'story-writer' | 'story-writer-enhanced' =
      raw === 'self'
        ? 'self'
        : raw === 'story-writer-enhanced'
          ? 'story-writer-enhanced'
          : 'story-writer';
    if (nextType === currentType || subagentSwitching || enhancedConfirmBusy || Boolean(pendingSend)) {
      return;
    }
    if (
      nextType === 'story-writer-enhanced' &&
      !data?.config.enhancedSubagentAcknowledged
    ) {
      setEnhancedConfirmOpen(true);
      return;
    }
    setSubagentSwitching(true);
    try {
      const ok = await callTool('story_app_update_config', {
        directorSubagentType: nextType,
      });
      setStatusMsg(
        ok
          ? nextType === 'self'
            ? 'Switched to built-in self subagent'
            : nextType === 'story-writer-enhanced'
              ? 'Switched to Enhanced subagent (with jailbreak · synced with analyzer)'
              : 'Switched to clean story-writer subagent (default)'
          : 'Failed to switch writer subagent type; see error below',
      );
    } finally {
      setSubagentSwitching(false);
    }
  }

  async function stageUploadText(
    text: string,
    label: string,
  ): Promise<{ jsonText?: string; uploadId?: string } | null> {
    const CHUNK_SIZE = 384 * 1024;
    if (text.length <= CHUNK_SIZE) {
      return { jsonText: text };
    }
    const app = appRef.current;
    if (!app) return null;
    const uploadId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const totalChunks = Math.ceil(text.length / CHUNK_SIZE);
    for (let i = 0; i < totalChunks; i += 1) {
      setStatusMsg(`Uploading ${label} in chunks (${i + 1}/${totalChunks})...`);
      const slice = text.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      try {
        const res = await callAppTool(app, 'story_app_upload_chunk', {
          uploadId,
          chunkIndex: i,
          totalChunks,
          data: slice,
        });
        if (res?.isError) {
          const errText =
            (res.content ?? [])
              .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
              .filter(Boolean)
              .join(' ') || 'Chunk upload failed';
          setStatusMsg(`Upload failed: ${errText}`);
          return null;
        }
      } catch (err) {
        setStatusMsg(`Chunk upload failed (${i + 1}/${totalChunks}): ${String(err)}`);
        return null;
      }
    }
    return { uploadId };
  }

  const refreshTokenReport = useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    const req = ++tokenReportReqRef.current;
    setTokenLoading(true);
    try {
      const res = await callAppTool(app, 'story_app_token_report', {});
      if (req !== tokenReportReqRef.current) return;
      const sc = res?.structuredContent as { report?: TokenReport | null } | undefined;
      if (!res?.isError && sc && 'report' in sc) {
        setTokenReport(sc.report ?? null);
      }
    } catch {
      // Non-fatal: token report will retry on next state change or manual refresh
    } finally {
      if (req === tokenReportReqRef.current) setTokenLoading(false);
    }
  }, []);

  const tokenReportKey = data
    ? JSON.stringify([
        data.config.activeCardId,
        data.config.activePresetId,
        data.activeChatSlot,
        data.storyRevision,
        data.storyTurns?.length ?? 0,
        data.storyTurns?.map((t) => `${t.turnId}:${t.hidden ? 1 : 0}${t.userHidden ? 1 : 0}:${t.swipeId ?? 0}:${t.narrative.length}`),
        data.greetingHidden,
        data.config.authorsNoteEnabled,
        data.config.authorsNote?.length ?? 0,
        data.config.activeLorebookIds,
        data.chatCompletion,
        data.presets
          .find((p) => p.id === data.config.activePresetId)
          ?.prompts.map((p) => `${p.identifier}:${p.enabled ? 1 : 0}:${p.injectionPosition ?? 0}:${p.injectionDepth ?? 0}:${p.injectionOrder ?? 0}:${p.charLength}`),
      ])
    : '';

  useEffect(() => {
    if (!data?.config.activeCardId || data.panelPreview) {
      setTokenReport(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void refreshTokenReport();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [tokenReportKey, data?.config.activeCardId, data?.panelPreview, refreshTokenReport]);

  async function sendTextToChat(
    rawText: string,
    origin?: { source?: 'ui' | 'im'; imTarget?: ImTargetRef; targetSwipeTurnId?: string; isSwipe?: boolean },
  ) {
    const isSwipeGen = Boolean(origin?.isSwipe && origin?.targetSwipeTurnId);
    const curStoryTurns = data?.storyTurns ?? [];
    const trailingUserTurn =
      !isSwipeGen && curStoryTurns.length > 0 && curStoryTurns[curStoryTurns.length - 1]?.userOnly
        ? curStoryTurns[curStoryTurns.length - 1]
        : null;
    const rawTrimmed = rawText.trim();
    const replyingToTrailingUser = !isSwipeGen && !rawTrimmed && Boolean(trailingUserTurn);
    const text = replyingToTrailingUser
      ? ((trailingUserTurn?.userMessage ?? '').trim() || 'Continue.')
      : rawTrimmed;
    const pendingDisplayLabel = text || (isSwipeGen ? 'Regenerating swipe...' : '');
    if ((!text && !isSwipeGen) || sendingRef.current || pendingSend) return;
    // SillyTavern `/addas <text>` and `/adduser <text>` manual insertion (zero AI call)
    if (/^\/(addas|adduser)(\s|$)/i.test(text)) {
      try {
        const addCmd = parseAddMessageCommand(text);
        if (addCmd) {
          setComposerValue('');
          const ok = await callTool('story_app_insert_message', {
            role: addCmd.role,
            text: addCmd.text,
          });
          if (ok) {
            setStatusMsg(`Added manual ${addCmd.role === 'user' ? 'User' : 'Assistant'} message`);
            void refreshTokenReport();
          }
          return;
        }
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    // SillyTavern `/del` and `/del N` commands (preserves previous message and ALL its < 1/N > swipes)
    if (/^\/del(\s|$)/i.test(text)) {
      try {
        const delCmd = parseDeleteCommand(text);
        if (delCmd) {
          setComposerValue('');
          const app = appRef.current;
          if (!app) return;
          const res = await callAppTool(app, 'story_app_del_last_messages', { count: delCmd.count });
          const sc = res?.structuredContent as (BootstrapData & { deletedCount?: number }) | undefined;
          if (!res?.isError && sc?.config) {
            setData(sc);
            const removed = sc.deletedCount ?? 0;
            setStatusMsg(
              removed > 0
                ? `Deleted last ${removed} message${removed === 1 ? '' : 's'} (previous swipes preserved)`
                : 'No messages to delete',
            );
            void refreshTokenReport();
          }
          return;
        }
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    // SillyTavern `/hide X`, `/hide X-Y`, `/unhide X-Y`, `/unhide` slash commands
    if (/^\/(hide|unhide)(\s|$)/i.test(text)) {
      try {
        const cmd = parseHideCommand(text);
        if (cmd) {
          setComposerValue('');
          const ok = await callTool('story_app_set_message_hidden', {
            hidden: cmd.action === 'hide',
            ...(cmd.range ? { start: cmd.range[0], end: cmd.range[1] } : {}),
          });
          if (ok) {
            const label = !cmd.range
              ? 'all messages'
              : cmd.range[0] === cmd.range[1]
                ? `message #${cmd.range[0]}`
                : `messages #${cmd.range[0]}-#${cmd.range[1]}`;
            setStatusMsg(`${cmd.action === 'hide' ? 'Hidden' : 'Unhidden'} ${label}`);
            void refreshTokenReport();
          }
          return;
        }
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    const app = appRef.current;
    const profilesNow = resolveConnectionProfiles(data?.config.connectionProfiles);
    const activeConnId = data?.config.activeConnectionProfileId || ANTIGRAVITY_NATIVE_PROFILE_ID;
    const activeConn = profilesNow.find((p) => p.id === activeConnId) ?? profilesNow[0];
    const useDirectExternal = Boolean(activeConn && activeConn.type !== 'antigravity_native');

    if (!app || (!canMessage && !useDirectExternal)) {
      setStatusMsg('No active chat bound yet: send your first message on the left, or select an external/local profile in the Connections tab.');
      return;
    }

    if (useDirectExternal && activeConn) {
      sendingRef.current = true;
      setComposerValue('');
      pendingIsTrailingReplyRef.current = replyingToTrailingUser || isSwipeGen;
      pendingUserPersistedRef.current = replyingToTrailingUser || isSwipeGen;
      setPendingSend(pendingDisplayLabel);
      const wantLiveStreaming = (data?.chatCompletion?.streaming ?? true) !== false;
      if (wantLiveStreaming) {
        setStatusMsg(`Streaming via ${activeConn.name}${activeConn.modelId ? ` (${activeConn.modelId})` : ''}...`);
        try {
          const startRes = await callAppTool(app, 'story_app_start_stream_turn', {
            userMessage: text,
            ...(replyingToTrailingUser ? { replyToTrailingUser: true } : {}),
            ...(isSwipeGen ? { targetSwipeTurnId: origin?.targetSwipeTurnId, isSwipe: true } : {}),
            profileId: activeConn.id,
          });
          if (startRes?.isError) {
            const errText = startRes.content?.find((c) => c.type === 'text')?.text || 'Failed to start stream';
            throw new Error(errText);
          }
          const sc = startRes?.structuredContent as
            | { streamId?: string; profileName?: string; modelId?: string; userPersisted?: boolean; bootstrap?: BootstrapData }
            | undefined;
          if (!sc?.streamId) throw new Error('Backend did not return a streamId');
          if (sc.bootstrap?.config) {
            pendingIsTrailingReplyRef.current = true;
            pendingUserPersistedRef.current = true;
            setData(sc.bootstrap);
          }
          setActiveStream({
            streamId: sc.streamId,
            profileName: sc.profileName || activeConn.name,
            modelId: sc.modelId || activeConn.modelId || '',
            prose: '',
            thought: '',
            originalText: text,
            userPersisted: Boolean(sc.userPersisted || sc.bootstrap?.config),
            startedAt: Date.now(),
          });
        } catch (err) {
          setActiveStream(null);
          setPendingSend(null);
          let persisted = false;
          try {
            const bootRes = await callAppTool(app, 'story_app_bootstrap', {});
            const bootSc = bootRes?.structuredContent as BootstrapData | undefined;
            if (bootSc?.config) {
              setData(bootSc);
              const lastT = bootSc.storyTurns?.[bootSc.storyTurns.length - 1];
              if (lastT?.userOnly && (lastT.userMessage ?? '').trim() === text) {
                persisted = true;
              }
            }
          } catch {
            // ignore
          }
          if (!persisted) {
            setComposerValue(text);
          }
          setStatusMsg(
            persisted
              ? `Generation failed: ${err instanceof Error ? err.message : String(err)} (your message is kept in chat — press Enter to retry)`
              : `Generation failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          sendingRef.current = false;
        }
        return;
      }

      setStatusMsg(`Generating reply via ${activeConn.name}${activeConn.modelId ? ` (${activeConn.modelId})` : ''}...`);
      try {
        const res = await callAppTool(
          app,
          'story_app_generate_turn',
          {
            userMessage: text,
            ...(replyingToTrailingUser ? { replyToTrailingUser: true } : {}),
            ...(isSwipeGen ? { targetSwipeTurnId: origin?.targetSwipeTurnId, isSwipe: true } : {}),
            profileId: activeConn.id,
          },
          { timeout: 920_000 },
        );
        if (res?.isError) {
          const errText = res.content?.find((c) => c.type === 'text')?.text || 'External generation failed';
          throw new Error(errText);
        }
        const sc = res?.structuredContent as (BootstrapData & { generatedModel?: string }) | undefined;
        pinBottomAfterCommitRef.current = isNearBottomRef.current;
        if (sc?.config) {
          setData(sc);
        }
        setPendingSend(null);
        setQuickReplyUndoText(null);
        setStatusMsg(`Generated via ${activeConn.name}${sc?.generatedModel ? ` (${sc.generatedModel})` : ''}`);
        void refreshTokenReport();
      } catch (err) {
        setPendingSend(null);
        let persisted = false;
        try {
          const bootRes = await callAppTool(app, 'story_app_bootstrap', {});
          const bootSc = bootRes?.structuredContent as BootstrapData | undefined;
          if (bootSc?.config) {
            setData(bootSc);
            const lastT = bootSc.storyTurns?.[bootSc.storyTurns.length - 1];
            if (lastT?.userOnly && (lastT.userMessage ?? '').trim() === text) {
              persisted = true;
            }
          }
        } catch {
          // ignore
        }
        if (!persisted) {
          setComposerValue(text);
        }
        setStatusMsg(
          persisted
            ? `Generation failed: ${err instanceof Error ? err.message : String(err)} (your message is kept in chat — press Enter to retry)`
            : `Generation failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        sendingRef.current = false;
      }
      return;
    }
    sendingRef.current = true;
    const useDirector = Boolean(data?.config.directorMode);
    const useStateless = !useDirector && Boolean(data?.config.statelessPerTurn);
    setComposerValue('');
    const currentTurns = data?.storyTurns ?? [];
    const baseTargetTurn = origin?.targetSwipeTurnId
      ? currentTurns.find((t) => t.turnId === origin.targetSwipeTurnId)
      : currentTurns[currentTurns.length - 1];
    pendingBaseLastTurnIdRef.current = currentTurns[currentTurns.length - 1]?.turnId ?? null;
    pendingBaseSnapshotRef.current = {
      turnId: baseTargetTurn?.turnId ?? null,
      targetTurnId: origin?.targetSwipeTurnId ?? (replyingToTrailingUser ? baseTargetTurn?.turnId ?? null : null),
      narrative: baseTargetTurn?.narrative ?? '',
      userOnly: Boolean(baseTargetTurn?.userOnly),
      swipeCount: baseTargetTurn?.swipeCount ?? 0,
      swipeId: baseTargetTurn?.swipeId ?? 0,
    };
    pendingIsTrailingReplyRef.current = replyingToTrailingUser || isSwipeGen;
    pendingUserPersistedRef.current = replyingToTrailingUser || isSwipeGen;
    pendingUserTextRef.current = text;
    let submissionId: string | null = null;
    setPendingSend(pendingDisplayLabel);
    try {
      if (useDirector) {
        // getRandomValues also works in restricted/non-secure iframe contexts where randomUUID is absent.
        const bytes = window.crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const id = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
        submissionId = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
      }
      submissionIdRef.current = submissionId;
      let injectedPrompts: ScriptInjectedPrompt[] = [];
      if (frontend && frontend.helperScripts.length > 0 && runtimeReady && runtimeRef.current) {
        setStatusMsg('Running pre-generation card scripts and aux model hooks...');
        try {
          injectedPrompts = await runtimeRef.current.prepareGeneration(text, 'normal');
        } catch {
          injectedPrompts = [];
        }
      }
      setStatusMsg(
        useDirector
          ? data?.config.directorSubagentType === 'story-writer-enhanced'
            ? 'Director dispatched a fresh Enhanced writer subagent (auto-syncs on completion)...'
            : data?.config.directorSubagentType === 'self'
              ? 'Director dispatched a built-in self subagent (auto-syncs on completion)...'
              : 'Director dispatched a fresh story-writer subagent (auto-syncs on completion)...'
          : 'Sent; waiting for character reply (will sync automatically)...',
      );
      let outboundText = text;
      if (submissionId) {
        const explicitTargetTurnId = isSwipeGen
          ? origin?.targetSwipeTurnId
          : replyingToTrailingUser
            ? trailingUserTurn?.turnId
            : undefined;
        const stageRes = await callAppTool(app, 'story_app_stage_director_input', {
          text,
          submissionId,
          persistUserTurn: !explicitTargetTurnId && !isSwipeGen,
          ...(explicitTargetTurnId ? { targetTurnId: explicitTargetTurnId } : {}),
          ...(isSwipeGen ? { isSwipe: true } : {}),
          source: origin?.source ?? 'ui',
          ...(origin?.imTarget ? { imTarget: origin.imTarget } : {}),
          injectedPrompts,
        });
        if (stageRes?.isError || !stageRes?.structuredContent) throw new Error('Failed to stage input for this turn');
        const stageSc = stageRes.structuredContent as { userPersisted?: boolean; bootstrap?: BootstrapData };
        if (stageSc.bootstrap?.config) {
          pendingIsTrailingReplyRef.current = true;
          pendingUserPersistedRef.current = Boolean(stageSc.userPersisted);
          const stagedTurns = stageSc.bootstrap.storyTurns ?? [];
          const stagedWatched = origin?.targetSwipeTurnId
            ? stagedTurns.find((t) => t.turnId === origin.targetSwipeTurnId)
            : stagedTurns[stagedTurns.length - 1];
          pendingBaseLastTurnIdRef.current = stagedTurns[stagedTurns.length - 1]?.turnId ?? pendingBaseLastTurnIdRef.current;
          pendingBaseSnapshotRef.current = {
            turnId: stagedWatched?.turnId ?? null,
            targetTurnId: origin?.targetSwipeTurnId ?? (stagedWatched?.userOnly ? stagedWatched.turnId : null),
            narrative: stagedWatched?.narrative ?? '',
            userOnly: Boolean(stagedWatched?.userOnly),
            swipeCount: stagedWatched?.swipeCount ?? 0,
            swipeId: stagedWatched?.swipeId ?? 0,
          };
          setData(stageSc.bootstrap);
        }
        outboundText = `Message #${currentTurns.length + 1} • Generating... [${submissionId}]`;
      } else if (injectedPrompts.length > 0 || origin?.source === 'im') {
        try {
          await callAppTool(app, 'story_app_stage_director_input', {
            promptsOnly: origin?.source !== 'im',
            ...(origin?.source === 'im' ? { text, source:'im', imTarget: origin.imTarget } : {}),
            injectedPrompts,
          });
        } catch {
          // Preserve the native non-director path even if helper prompt staging fails.
        }
      }
      const payload = useStateless
        ? ({
            role: 'user',
            content: [{ type: 'text', text: outboundText }],
            _meta: { 'com.google.antigravity/message': { target: 'new' } },
          } as Parameters<App['sendMessage']>[0])
        : {
            role: 'user' as const,
            content: [{ type: 'text' as const, text: outboundText }],
          };
      const delivery = await app.sendMessage(payload);
      if (delivery.isError) throw new Error('Host rejected message');
    } catch (err) {
      if (submissionId) await callAppTool(app, 'story_app_cancel_submission', { submissionId }).catch(() => {});
      if (submissionIdRef.current === submissionId) submissionIdRef.current = null;
      setPendingSend(null);
      if (!pendingUserPersistedRef.current) {
        setComposerValue(text);
      }
      setStatusMsg(
        pendingUserPersistedRef.current
          ? `Send failed: ${String(err)} (your message is kept in chat — press Enter to retry)`
          : `Send failed: ${String(err)}`,
      );
      emitHostEvent(ST_EVENT_TYPES.GENERATION_STOPPED, []);
    } finally {
      pendingUserTextRef.current = null;
      sendingRef.current = false;
    }
  }
  sendTextToChatRef.current = sendTextToChat;

  async function restorePendingInput() {
    const app = appRef.current;
    const submissionId = submissionIdRef.current;
    if (!pendingSend || sendingRef.current) return;
    if (!submissionId) {
      // Ordinary host chat doesn't provide a submission handle. This clears UI waiting only.
      setPendingSend(null);
      setStatusMsg('Stopped waiting in side pane (host generation was not canceled; stop it on the left before resending).');
      return;
    }
    if (!app) return;
    sendingRef.current = true;
    try {
      const result = await callAppTool(app, 'story_app_cancel_submission', { submissionId });
      if (result?.isError || !result?.structuredContent) throw new Error('Cancellation not confirmed');
      if (submissionIdRef.current !== submissionId) return;
      submissionIdRef.current = null;
      setPendingSend(null);
      if (result.structuredContent.canceled && !pendingUserPersistedRef.current && !composerTextRef.current.trim()) {
        setComposerValue(pendingSend);
      }
      void callTool('story_app_bootstrap', {});
      setStatusMsg(
        result.structuredContent.canceled
          ? pendingUserPersistedRef.current
            ? 'Canceled generation (your message is kept in chat — press Enter to retry).'
            : 'Canceled pending turn; you can edit and resend.'
          : 'This turn has already finished or expired.',
      );
      emitHostEvent(ST_EVENT_TYPES.GENERATION_STOPPED, []);
    } catch {
      setStatusMsg('Could not cancel this turn right now. Please try again.');
    } finally {
      sendingRef.current = false;
    }
  }

  async function prepareReplay(turn: StoryTurnItem | undefined) {
    const profilesNow = resolveConnectionProfiles(data?.config.connectionProfiles);
    const activeConnId = data?.config.activeConnectionProfileId || ANTIGRAVITY_NATIVE_PROFILE_ID;
    const activeConn = profilesNow.find((p) => p.id === activeConnId) ?? profilesNow[0];
    const canSend = canMessage || Boolean(activeConn && activeConn.type !== 'antigravity_native');
    if (!turn || !canSend || rollingBack || pendingSend || sendingRef.current) return;
    setRollingBack(true);
    try {
      const ok = await callTool('story_app_rollback_turn', { turnId: turn.turnId, inclusive: false });
      if (!ok) return;
      const prompt = turn.userMessage ?? '';
      setComposerValue(prompt);
      composerRef.current?.focus();
      setStatusMsg(prompt.trim()
        ? `Rolled back Message #${turn.index} and restored your prompt — press Enter to resend`
        : `Rolled back Message #${turn.index} — enter a new prompt`);
    } finally {
      setRollingBack(false);
    }
  }

  async function handleHideToggle(messageId: number, hidden: boolean) {
    const ok = await callTool('story_app_set_message_hidden', {
      hidden,
      start: messageId,
      end: messageId,
    });
    if (ok) {
      setStatusMsg(`${hidden ? 'Hidden' : 'Unhidden'} message #${messageId}`);
      void refreshTokenReport();
    }
  }

  async function openPromptItemization(opts: {
    turnId?: string;
    messageId?: number;
    swipeId?: number;
    previewInput?: string;
    titleHint?: string;
  }) {
    setItemizationModal({
      open: true,
      loading: true,
      error: null,
      snapshot: null,
      titleHint: opts.titleHint,
    });
    const app = appRef.current;
    if (!app) {
      setItemizationModal((prev) => ({
        ...prev,
        loading: false,
        error: 'Side pane is not connected to the MCP server.',
      }));
      return;
    }
    try {
      const res = await callAppTool(app, 'story_app_get_prompt_itemization', {
        ...(opts.turnId !== undefined ? { turnId: opts.turnId } : {}),
        ...(opts.messageId !== undefined ? { messageId: opts.messageId } : {}),
        ...(opts.swipeId !== undefined ? { swipeId: opts.swipeId } : {}),
        ...(opts.previewInput !== undefined ? { previewInput: opts.previewInput } : {}),
      });
      const sc = res?.structuredContent as { snapshot?: PromptSnapshot | null } | undefined;
      if (res?.isError || !sc?.snapshot) {
        setItemizationModal((prev) => ({
          ...prev,
          loading: false,
          error: 'Could not assemble prompt itemization (check active character card).',
        }));
        return;
      }
      setItemizationModal({
        open: true,
        loading: false,
        error: null,
        snapshot: sc.snapshot,
        titleHint: opts.titleHint,
      });
    } catch (err) {
      setItemizationModal((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  function openBranchModal(
    messageId: number,
    kind: 'greeting' | 'user' | 'assistant',
    turnId?: string,
  ) {
    setBranchModal({
      messageId,
      kind,
      turnId,
      draftName: `Checkpoint #${messageId}`,
      busy: false,
    });
  }

  async function submitBranchFromMessage() {
    if (!branchModal || branchModal.busy) return;
    const { messageId, kind, turnId, draftName } = branchModal;
    setBranchModal((prev) => (prev ? { ...prev, busy: true } : null));
    try {
      const resolvedName = draftName.trim() || `Checkpoint #${messageId}`;
      const ok = await callTool('story_app_branch_from_message', {
        messageId,
        kind,
        ...(turnId ? { turnId } : {}),
        branchName: resolvedName,
      });
      if (ok) {
        setBranchModal(null);
        setStatusMsg(`Branched "${resolvedName}" from Message #${messageId}`);
        void refreshTokenReport();
      } else {
        setBranchModal((prev) => (prev ? { ...prev, busy: false } : null));
      }
    } catch {
      setBranchModal((prev) => (prev ? { ...prev, busy: false } : null));
    }
  }

  function getForkBranchesFor(
    kind: 'greeting' | 'user' | 'assistant',
    turnId: string | undefined,
    messageId: number | undefined,
  ): ChatSlotSummary[] {
    const activeSlot = data?.activeChatSlot || 'default';
    const slots = data?.chatSlots ?? [];
    return slots.filter((s) => {
      if (s.slotId === activeSlot) return false;
      if (s.parentSlotId !== activeSlot) return false;
      if (kind === 'greeting') {
        return s.forkKind === 'greeting' || s.forkMessageId === 0;
      }
      if (s.forkTurnId && turnId) {
        return s.forkTurnId === turnId && (!s.forkKind || s.forkKind === kind);
      }
      return messageId !== undefined && s.forkMessageId === messageId && (!s.forkKind || s.forkKind === kind);
    });
  }

  function renderForkBadges(branches: ChatSlotSummary[]) {
    if (branches.length === 0) return null;
    return (
      <div className="fork-badges-row">
        {branches.map((b) => (
          <button
            key={b.slotId}
            type="button"
            className="fork-branch-badge"
            title={`Jump to branched timeline "${b.name || b.label}" (${b.turnCount} turns)`}
            onClick={() =>
              void callTool('story_app_switch_chat_slot', { slotId: b.slotId }).then(() =>
                setStatusMsg(`Switched to branch "${b.name || b.label}"`),
              )
            }
          >
            🔀 Branched → {b.name || b.label}
          </button>
        ))}
      </div>
    );
  }

  async function handleSelectSwipe(turnId: string, swipeIndex: number) {
    if (pendingSend || rollingBack) return;
    const ok = await callTool('story_app_select_swipe', { turnId, swipeIndex });
    if (ok) {
      setStatusMsg(`Switched to swipe ${swipeIndex + 1}`);
      void refreshTokenReport();
    }
  }

  async function handleGenerateSwipe(turn: StoryTurnItem) {
    const profilesNow = resolveConnectionProfiles(data?.config.connectionProfiles);
    const activeConnId = data?.config.activeConnectionProfileId || ANTIGRAVITY_NATIVE_PROFILE_ID;
    const activeConn = profilesNow.find((p) => p.id === activeConnId) ?? profilesNow[0];
    const canSend = canMessage || Boolean(activeConn && activeConn.type !== 'antigravity_native');
    if (!canSend || rollingBack || pendingSend || sendingRef.current) return;
    // Resolve the prompt from the target turn OR its paired preceding `userOnly` turn (e.g. ST .jsonl import)
    // without destructively deleting Swipe 0 from disk (parallel swipe branches cleanly from T - 1).
    const turnsNow = data?.storyTurns ?? [];
    const idx = turnsNow.findIndex((t) => t.turnId === turn.turnId);
    let pairedPrevUser: string | undefined;
    if (!turn.userMessage?.trim() && idx > 0) {
      for (let i = idx - 1; i >= 0; i--) {
        const prev = turnsNow[i];
        const userVis = Boolean(prev.userMessage?.trim()) && !prev.userHidden;
        const aiVis = !prev.userOnly && !prev.hidden;
        if (!userVis && !aiVis) continue;
        if (prev.userOnly && prev.userMessage?.trim()) {
          pairedPrevUser = prev.userMessage.trim();
        }
        break;
      }
    }
    const prompt = turn.userMessage?.trim() || pairedPrevUser || '';
    await sendTextToChat(prompt, { targetSwipeTurnId: turn.turnId, isSwipe: true });
  }

  async function handleRunQuickReply(button: QuickReplyButton) {
    const app = appRef.current;
    const currentInput = (composerRef.current?.value ?? composerTextRef.current).trim();
    if (!app || !currentInput || quickReplyRunningId || pendingSend) return;
    setQuickReplyRunningId(button.id);
    setStatusMsg(`Running Quick Reply "${button.label}"...`);
    try {
      const res = await callAppTool(app, 'story_app_run_quick_reply', {
        buttonId: button.id,
        inputText: currentInput,
      });
      if (res?.isError) {
        const errText = res.content?.find((c) => c.type === 'text')?.text || 'Quick Reply failed';
        throw new Error(errText);
      }
      const sc = res?.structuredContent as { text?: string; profileName?: string; model?: string } | undefined;
      if (!sc?.text) throw new Error('Quick Reply returned empty text');
      setQuickReplyUndoText(currentInput);
      setComposerValue(sc.text);
      setStatusMsg(`Replaced input via "${button.label}" (${sc.profileName ?? button.profileId})`);
    } catch (err) {
      setStatusMsg(`Quick Reply failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setQuickReplyRunningId(null);
    }
  }

  async function handleExportActivePreset() {
    if (!activePreset || !appRef.current) return;
    try {
      const res = await callAppTool(appRef.current, 'story_app_export_preset', {
        presetId: activePreset.id,
      });
      const sc = res?.structuredContent as
        | { ok?: boolean; savedPath?: string; folderPath?: string; filename?: string; bytes?: number }
        | undefined;
      if (res?.isError || !sc?.savedPath) {
        setStatusMsg('Failed to export preset JSON');
        return;
      }
      setStatusMsg(`Exported preset: ${sc.filename || `${activePreset.name}.json`}`);
      showExportToast({
        filename: sc.filename || `${activePreset.name || 'preset'}.json`,
        savedPath: sc.savedPath,
        folderPath: sc.folderPath,
        bytes: sc.bytes,
      });
    } catch (err) {
      setStatusMsg(`Failed to export preset: ${String(err)}`);
    }
  }

  async function handleExportChat(format: 'jsonl' | 'md') {
    if (!activeCard || !appRef.current) return;
    try {
      const res = await callAppTool(appRef.current, 'story_app_export_chat', { format });
      const sc = res?.structuredContent as
        | { ok?: boolean; savedPath?: string; folderPath?: string; filename?: string; bytes?: number }
        | undefined;
      if (res?.isError || !sc?.savedPath) {
        setStatusMsg(`Failed to export chat (.${format})`);
        return;
      }
      setStatusMsg(`Exported chat: ${sc.filename}`);
      showExportToast({
        filename: sc.filename || `chat.${format}`,
        savedPath: sc.savedPath,
        folderPath: sc.folderPath,
        bytes: sc.bytes,
      });
    } catch (err) {
      setStatusMsg(`Failed to export chat: ${String(err)}`);
    }
  }

  async function handleExportCard(cardId: string, format: 'json' | 'png') {
    if (!appRef.current) return;
    try {
      const res = await callAppTool(appRef.current, 'story_app_export_card', { cardId, format });
      const sc = res?.structuredContent as
        | { ok?: boolean; savedPath?: string; folderPath?: string; filename?: string; bytes?: number }
        | undefined;
      if (res?.isError || !sc?.savedPath) {
        setStatusMsg(`Failed to export card (.${format})`);
        return;
      }
      setStatusMsg(`Exported card: ${sc.filename}`);
      showExportToast({
        filename: sc.filename || `card.${format}`,
        savedPath: sc.savedPath,
        folderPath: sc.folderPath,
        bytes: sc.bytes,
      });
    } catch (err) {
      setStatusMsg(`Failed to export card: ${String(err)}`);
    }
  }

  async function handleDuplicateCard(cardId: string) {
    const ok = await callTool('story_app_duplicate_card', { cardId });
    if (ok) setStatusMsg('Duplicated character card');
  }

  async function handleChangeCardAvatar(cardId: string, file: File) {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file'));
        reader.readAsDataURL(file);
      });
      const ok = await callTool('story_app_update_card_avatar', {
        cardId,
        avatarDataUrl: dataUrl,
      });
      if (ok) {
        setCardAvatarRefresh((n) => n + 1);
        setStatusMsg(`Updated avatar (${file.name})`);
      }
    } catch (err) {
      setStatusMsg(`Failed to update avatar: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleDeleteSingleMessage(
    turnId: string,
    part: 'user' | 'assistant',
    mode: 'single' | 'from_here',
    label: string,
  ) {
    const ok = await callTool('story_app_delete_message', { turnId, part, mode });
    if (ok) {
      setStatusMsg(mode === 'from_here' ? `Deleted from ${label} onward` : `Deleted ${label}`);
      void refreshTokenReport();
    }
  }

  async function handleSaveAndRegenerateUser(turn: StoryTurnItem, nextText: string) {
    const trimmed = nextText.trim();
    if (!trimmed) {
      setStatusMsg('User message cannot be empty');
      return;
    }
    setEditingUserTurnId(null);
    // Delete the user message and its assistant reply cleanly, then send the edited text to generate fresh
    const ok = await callTool('story_app_delete_message', {
      turnId: turn.turnId,
      part: 'user',
      mode: 'from_here',
    });
    if (ok) {
      await sendTextToChat(trimmed);
    }
  }

  async function handleToggleActiveWiEntry(entry: ActiveWorldInfoItem, enabled: boolean) {
    if (entry.isEmbeddedCard && activeCard) {
      await callTool('story_app_toggle_card_lore_entry', {
        cardId: activeCard.id,
        uid: entry.uid,
        entryKey: entry.entryKey,
        enabled,
      });
    } else {
      await callTool('story_app_toggle_lorebook_entry', {
        bookId: entry.bookId,
        uid: entry.uid,
        entryKey: entry.entryKey,
        enabled,
      });
    }
    await refreshTokenReport();
  }

  function handleJumpToActiveWiEdit(entry: ActiveWorldInfoItem) {
    setActiveWiModalOpen(false);
    setTab('lorebooks');
    if (entry.isEmbeddedCard && activeCard) {
      setShowEmbeddedLore(true);
      setEditingEmbeddedLore({ cardId: activeCard.id, entryKey: entry.entryKey, locked: false });
    } else {
      setOpenExternalBookId(entry.bookId);
    }
  }

  const loadCardDetails = useCallback(async (cardId: string): Promise<CardDetailsPayload | null> => {
    const app = appRef.current;
    if (!app) return null;
    const res = await callAppTool(app, 'story_app_get_card_details', { cardId });
    const sc = res?.structuredContent as { card?: CardDetailsPayload } | undefined;
    return res?.isError ? null : sc?.card ?? null;
  }, []);

  const saveCardFields = useCallback(
    async (payload: Parameters<React.ComponentProps<typeof CharacterCardEditor>['onSaveFields']>[0]) => {
      const app = appRef.current;
      if (!app) return null;
      const res = await callAppTool(app, 'story_app_update_card_fields', payload);
      if (res?.isError) {
        const msg = res.content?.find((c) => c.type === 'text')?.text || 'Failed to save character card';
        throw new Error(msg);
      }
      const sc = res?.structuredContent as (BootstrapData & { card?: CardDetailsPayload }) | undefined;
      if (sc?.config) {
        setData(sc);
        setStatusMsg('Saved character card changes');
      }
      return sc?.card ?? null;
    },
    [],
  );

  /**
   * Zero-limit chunked browser upload: slices ANY File into 256 KB chunks streamed directly to
   * a temp file on the Node backend (`story_app_stream_upload_chunk`), supporting 50MB–200MB+
   * .jsonl chats, huge World Info books, and PNG/JSON cards without MCP payload or RAM caps.
   */
  async function streamFileToNode(
    file: File,
    label: string,
    binary = false,
  ): Promise<string | null> {
    const app = appRef.current;
    if (!app) {
      setStatusMsg('Side pane is not connected to the MCP server.');
      return null;
    }
    const CHUNK_BYTES = 256 * 1024;
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_BYTES));
    const streamId = `s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const bufToBase64 = (buf: ArrayBuffer): string => {
      const bytes = new Uint8Array(buf);
      let bin = '';
      const step = 0x8000;
      for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode(...bytes.subarray(i, i + step));
      }
      return btoa(bin);
    };

    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_BYTES;
      const slice = file.slice(start, Math.min(file.size, start + CHUNK_BYTES));
      const data = binary ? bufToBase64(await slice.arrayBuffer()) : await slice.text();
      if (totalChunks > 1) {
        const mb = ((Math.min(file.size, start + CHUNK_BYTES)) / (1024 * 1024)).toFixed(1);
        setStatusMsg(`Uploading ${label} (${i + 1}/${totalChunks} · ${mb} MB)...`);
      }
      const res = await callAppTool(app, 'story_app_stream_upload_chunk', {
        streamId,
        chunkIndex: i,
        totalChunks,
        data,
        encoding: binary ? 'base64' : 'utf8',
      });
      if (res?.isError) {
        const errText = res.content?.find((c) => c.type === 'text')?.text || 'chunk upload failed';
        setStatusMsg(`Upload failed for ${label}: ${errText}`);
        return null;
      }
    }
    return streamId;
  }

  /** Opens the native OS file picker on the Node host and imports selected file(s) directly from PC disk. */
  async function handleBrowseLocalFile(
    kind: 'chat' | 'lorebook' | 'card' | 'preset',
    opts: { multiSelect?: boolean } = {},
  ) {
    const app = appRef.current;
    if (!app) return;
    setStatusMsg(`Opening PC file dialog (${kind})...`);
    try {
      const res = await callAppTool(
        app,
        'story_app_pick_and_import_local_file',
        {
          kind,
          multiSelect: opts.multiSelect,
          activate: true,
          preserveMessageIds: true,
        },
        { timeout: 300_000 },
      );
      if (res?.isError) {
        const msg = res.content?.find((c) => c.type === 'text')?.text || 'Local file import failed';
        setStatusMsg(msg);
        return;
      }
      const sc = res?.structuredContent as
        | (BootstrapData & { cancelled?: boolean; summary?: string })
        | undefined;
      if (sc?.cancelled) {
        setStatusMsg('File selection cancelled');
        return;
      }
      if (sc?.config) {
        setData(sc);
        if (kind === 'card') setCardLibraryEpoch((rev) => rev + 1);
        setStatusMsg(sc.summary || `Imported ${kind} directly from PC disk`);
        void refreshTokenReport();
      }
    } catch (err) {
      setStatusMsg(`Local file import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleCardUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    try {
      for (const file of files) {
        const isPng = file.name.toLowerCase().endsWith('.png');
        // Stream binary PNG or large JSON in 256 KB chunks directly to Node disk (zero byte limits)
        if (isPng || file.size > 256 * 1024) {
          const streamId = await streamFileToNode(file, `card ${file.name}`, isPng);
          if (!streamId) continue;
          setStatusMsg(`Importing character card ${file.name}...`);
          const ok = await callTool('story_app_import_card', {
            filename: file.name,
            streamId,
            isPng,
            setActive: true,
          });
          if (ok) {
            setCardLibraryEpoch((rev) => rev + 1);
            setStatusMsg(`Imported and activated character card: ${file.name}`);
          }
        } else {
          const jsonText = await file.text();
          JSON.parse(jsonText);
          const ok = await callTool('story_app_import_card', {
            filename: file.name,
            jsonText,
            isPng: false,
            setActive: true,
          });
          if (ok) {
            setCardLibraryEpoch((rev) => rev + 1);
            setStatusMsg(`Imported and activated character card: ${file.name}`);
          }
        }
      }
    } catch (err) {
      setStatusMsg(`Failed to import character card: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      e.target.value = '';
    }
  }

  async function handlePresetUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    e.currentTarget.value = '';
    const targetId = activePreset?.id;
    const request = ++regexFileRequestRef.current;
    setStatusMsg(`Parsing preset ${file.name}...`);
    try {
      if (file.size > 512 * 1024) {
        const streamId = await streamFileToNode(file, `preset ${file.name}`, false);
        if (!streamId) return;
        const ok = await callTool('story_app_import_preset', {
          filename: file.name,
          streamId,
          setActive: true,
        });
        if (ok) setStatusMsg(`Imported and activated preset: ${file.name}`);
        return;
      }
      const jsonText = await file.text();
      if (request !== regexFileRequestRef.current) return;
      const raw: unknown = JSON.parse(jsonText);
      if (isRegexImportJson(raw)) {
        stageRegexImport({ scope: 'preset', targetId }, file.name, jsonText, raw);
        return;
      }
      const ok = await callTool('story_app_import_preset', {
        filename: file.name,
        jsonText,
        setActive: true,
      });
      if (ok) {
        setStatusMsg(`Imported and activated preset: ${file.name}`);
      }
    } catch (err) {
      if (request === regexFileRequestRef.current) {
        setStatusMsg(`Failed to import preset: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async function importGlobalHelpers(file: File) {
    let saved = false;
    await runScriptMutation(async () => {
      try {
        const text = prepareGlobalHelperImport(await file.text(), file.name);
        const staged = await stageUploadText(text, 'global helper scripts');
        if (!staged) return;
        const result = await callTool('story_app_import_helper_script', { filename: file.name, mode: 'append', ...staged });
        if (result?.config) {
          saved = true;
          setStatusMsg('Global helper imported. Manually enable trusted scripts.');
        }
      } catch (err) {
        setStatusMsg(`Failed to import helper script: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    return saved;
  }

  function stageRegexImport(target: RegexTarget, fileName: string, jsonText: string, raw: unknown) {
    const count = parseRegexImportJson(raw).length;
    setPendingRegexImport({ ...target, fileName, jsonText, count });
    setStatusMsg(target.scope === 'preset' && !target.targetId
      ? 'Detected regex JSON. Please activate a preset first.'
      : 'Detected regex JSON. Choose Append or Replace.');
  }

  async function handleRegexFile(target: RegexTarget, file: File) {
    const request = ++regexFileRequestRef.current;
    try {
      const jsonText = await file.text();
      if (request !== regexFileRequestRef.current) return;
      stageRegexImport(target, file.name, jsonText, JSON.parse(jsonText));
    } catch (error) {
      if (request === regexFileRequestRef.current) {
        setStatusMsg(`Failed to read regex file: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  async function runScriptMutation(operation: () => Promise<void>) {
    if (regexBusyRef.current) return;
    regexBusyRef.current = true;
    setRegexBusy(true);
    try {
      await operation();
    } finally {
      regexBusyRef.current = false;
      setRegexBusy(false);
    }
  }

  async function loadRegexRule(target: RegexTarget, index: number, revision: string): Promise<RegexScript> {
    const app = appRef.current;
    if (!app) throw new Error('Tavern panel not connected yet');
    let offset = 0;
    const parts: string[] = [];
    for (;;) {
      const result = await callAppTool(app, 'story_app_get_regex', { ...target, revision, index, offset });
      if (result.isError) {
        throw new Error(result.content?.flatMap(item => item.type === 'text' ? [item.text] : []).join(' ') || 'Failed to load regex script');
      }
      const page = result.structuredContent as { chunk?: string; next?: number | null } | undefined;
      if (!page || typeof page.chunk !== 'string' || !page.chunk.length) throw new Error('Incomplete regex script response');
      parts.push(page.chunk);
      if (page.next === null) break;
      if (page.next !== offset + page.chunk.length) throw new Error('Invalid regex pagination offset');
      offset = page.next;
    }
    return JSON.parse(parts.join('')) as RegexScript;
  }

  function renderRegexManager(
    title: string, target: RegexTarget, revision: string | undefined, rules: RegexSummary[] = [],
  ) {
    const pending = pendingRegexImport?.scope === target.scope &&
      (pendingRegexImport.targetId === target.targetId ||
        (target.scope === 'preset' && pendingRegexImport.targetId === undefined))
      ? pendingRegexImport : undefined;
    return (
      <RegexManager
        key={`${target.scope}:${target.targetId ?? ''}`}
        title={title}
        rules={rules}
        revision={revision}
        disabled={regexBusy || !revision}
        pendingImport={pending}
        loadRule={(index, loadedRevision) => loadRegexRule(target, index, loadedRevision)}
        saveRule={async (index, loadedRevision, patch) => {
          if (regexBusyRef.current) throw new Error('Another regex operation is in progress; please try again');
          await runScriptMutation(async () => {
            const staged = await stageUploadText(JSON.stringify(patch), 'regex edit');
            if (!staged) throw new Error('Regex edit upload did not complete');
            const result = await callTool('story_app_edit_regex', {
              ...target, revision: loadedRevision, index, ...staged,
            }, { throwOnError: true });
            if (!result?.config) throw new Error('Did not receive regex save confirmation; please refresh and retry');
            setStatusMsg('Regex script saved.');
          });
        }}
        onPickFile={file => handleRegexFile(target, file)}
        onCancelImport={() => setPendingRegexImport(null)}
        onImport={(mode: RegexImportMode) => {
          if (!pending || !revision) return;
          void runScriptMutation(async () => {
            const staged = await stageUploadText(pending.jsonText, `regex ${pending.fileName}`);
            if (!staged) return;
            setStatusMsg(`Importing regex ${pending.fileName}...`);
            const ok = await callTool('story_app_import_regex', { ...target, revision, mode, ...staged });
            if (!ok) return;
            setPendingRegexImport(current => current === pending ? null : current);
            setStatusMsg(`${mode === 'replace' ? 'Replaced with' : 'Appended'} ${pending.count} regex scripts in ${title}.`);
          });
        }}
        onManage={(mutation: RegexMutation) => {
          if (!revision) return;
          void runScriptMutation(async () => {
            const ok = await callTool('story_app_manage_regex', { ...target, revision, ...mutation });
            if (!ok) return;
            const action = mutation.action === 'clear' ? 'Cleared'
              : mutation.action === 'delete' ? 'Deleted' : mutation.disabled ? 'Disabled' : 'Enabled';
            setStatusMsg(mutation.action === 'clear' ? `${action} ${title}.` : `${action} a script in ${title}.`);
          });
        }}
      />
    );
  }

  async function handleLorebookUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    try {
      let imported = 0;
      for (const file of files) {
        const streamId = await streamFileToNode(file, `World Info ${file.name}`, false);
        if (!streamId) continue;
        setStatusMsg(`Parsing World Info ${file.name}...`);
        const ok = await callTool('story_app_import_lorebook', {
          filename: file.name,
          streamId,
          activate: true,
        });
        if (ok) imported += 1;
      }
      if (imported > 0) {
        setStatusMsg(
          imported === 1
            ? `Imported World Info: ${files[0].name}`
            : `Imported ${imported} World Info lorebooks`,
        );
        void refreshTokenReport();
      }
    } catch (err) {
      setStatusMsg(`Failed to import World Info: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      e.target.value = '';
    }
  }

  async function handleImportChatHistory(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const streamId = await streamFileToNode(file, `chat history ${file.name}`, false);
      if (!streamId) return;
      setStatusMsg(`Streaming & importing ${file.name}...`);
      const ok = await callTool('story_app_import_chat_history', {
        filename: file.name,
        preserveMessageIds: true,
        streamId,
      });
      if (ok) {
        setStatusMsg(`Imported chat history: ${file.name} (${ok.storyTurns?.length ?? 0} turns)`);
        void refreshTokenReport();
      }
    } catch (err) {
      setStatusMsg(`Failed to import chat history: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      e.target.value = '';
    }
  }

  function toggleDeleteSelection(key: string) {
    setSelectedDeleteKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  async function commitBatchDelete() {
    if (selectedDeleteKeys.length === 0) return;
    const targets = selectedDeleteKeys.map((k) => {
      const sep = k.indexOf(':');
      return {
        part: k.slice(0, sep) as 'user' | 'assistant',
        turnId: k.slice(sep + 1),
      };
    });
    const ok = await callTool('story_app_delete_messages_batch', { targets });
    if (ok) {
      setSelectedDeleteKeys([]);
      setDeleteMode(false);
      setStatusMsg(`Deleted ${targets.length} selected message${targets.length === 1 ? '' : 's'}`);
      void refreshTokenReport();
    }
  }

  async function handleImpersonate() {
    const app = appRef.current;
    if (!app || impersonating || Boolean(pendingSend)) return;
    setImpersonating(true);
    setStatusMsg('Impersonating next user response...');
    try {
      const res = await callAppTool(
        app,
        'story_app_impersonate',
        { draftHint: composerRef.current?.value || undefined },
        { timeout: 120_000 },
      );
      if (res?.isError) {
        const msg = res.content?.find((c) => c.type === 'text')?.text || 'Impersonate failed';
        setStatusMsg(msg);
        return;
      }
      const sc = res?.structuredContent as { text?: string; profileName?: string } | undefined;
      if (sc?.text) {
        setComposerValue(sc.text);
        composerRef.current?.focus();
        setStatusMsg(`Impersonated via ${sc.profileName || 'model'} (edit or press Send)`);
      }
    } catch (err) {
      setStatusMsg(`Impersonate failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setImpersonating(false);
    }
  }

  async function handleContinueLastMessage() {
    const curTurns = data?.storyTurns ?? [];
    const lastTurnNow = curTurns.length > 0 ? curTurns[curTurns.length - 1] : null;
    // When the last message is a trailing User message (e.g. after `/del 1`), Continue generates
    // a new Assistant reply to that trailing User message across both AGY Native and External APIs.
    if (lastTurnNow?.userOnly) {
      await sendTextToChat('');
      return;
    }
    const app = appRef.current;
    if (!app || continuing || Boolean(pendingSend)) return;
    setContinuing(true);
    setStatusMsg('Continuing last AI message...');
    try {
      const res = await callAppTool(app, 'story_app_continue_turn', {}, { timeout: 185_000 });
      if (res?.isError) {
        const msg = res.content?.find((c) => c.type === 'text')?.text || 'Continue failed';
        setStatusMsg(msg);
        return;
      }
      const sc = res?.structuredContent as BootstrapData | undefined;
      if (sc?.config) {
        setData(sc);
        setStatusMsg('Continued last AI message');
        void refreshTokenReport();
      }
    } catch (err) {
      setStatusMsg(`Continue failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setContinuing(false);
    }
  }

  async function handleForkBranch() {
    await callTool('story_app_prepare_fork', {});
    const app = appRef.current;
    if (app && canMessage) {
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: 'Please continue the story seamlessly from the current branch point.' }],
          _meta: { 'com.google.antigravity/message': { target: 'new' } },
        } as Parameters<App['sendMessage']>[0]);
        setStatusMsg('Launched a new branch session with the trimmed history!');
        return;
      } catch {
        // Fallback to manual new chat
      }
    }
    setStatusMsg('Branch state ready! Open a new chat to continue from the trimmed history.');
  }

  const activeCard = useMemo(() => {
    if (!data?.config.activeCardId) return null;
    return data.cards.find((c) => c.id === data.config.activeCardId) ?? null;
  }, [data]);
  const activeEmbeddedEdit = editingEmbeddedLore?.cardId === activeCard?.id ? editingEmbeddedLore : null;

  const activePreset = useMemo(() => {
    if (!data?.config.activePresetId) return null;
    return data.presets.find((p) => p.id === data.config.activePresetId) ?? null;
  }, [data]);
  completionSettingsRef.current = activePreset?.samplingMeta ?? {};

  // Include backend content hashes so equal-length edits invalidate the stage.
  // Disabled global imports should not restart existing card or preset scripts.
  const enabledHelperSig = useMemo(() => JSON.stringify([
    activeCard?.id, activePreset?.id, activeCard?.helperScripts, activePreset?.helperScripts,
    data?.globalHelperScripts?.filter(script => script.enabled),
  ]), [activeCard, activePreset, data?.globalHelperScripts]);
  const needsFrontend = !data?.panelPreview && Boolean(
    activeCard?.hasHelperScripts || activeCard?.hasFrontendHtml ||
    activePreset?.helperScripts?.some(s => s.enabled) || data?.globalHelperScripts?.some(s => s.enabled)
  );
  const frontend = needsFrontend && cardFrontend?.signature === enabledHelperSig &&
    cardFrontend.payload.cardId === (activeCard?.id ?? '') &&
    (!('presetId' in cardFrontend.payload) || (cardFrontend.payload.presetId ?? null) === (activePreset?.id ?? null))
    ? cardFrontend.payload : null;
  const cardKey = data?.config.activeCardId ?? '';
  const slotKey = data?.activeChatSlot ?? 'default';
  const savedSnapshots = useMemo(() => new Map<string, Record<string, unknown> | null>(), [cardKey, slotKey]);
  // A new turn can notify scripts before the saved snapshots arrive. Keep the last two
  // observed assistant states available until their persisted versions have been read.
  const recentSnapshots = useMemo(() => new Map<string, Record<string, unknown>>(), [cardKey, slotKey]);
  const newestTurnId = data?.storyTurns?.at(-1)?.turnId;
  useLayoutEffect(() => {
    if (!newestTurnId || !data?.statData) return;
    recentSnapshots.delete(newestTurnId);
    recentSnapshots.set(newestTurnId, data.statData);
    if (recentSnapshots.size > 2) recentSnapshots.delete(recentSnapshots.keys().next().value!);
  }, [newestTurnId, data?.statData, recentSnapshots]);
  const [hydratedSnapshots, setHydratedSnapshots] = useState<typeof savedSnapshots | null>(null);
  const historicalIds = JSON.stringify((data?.storyTurns ?? []).slice(0, -1).map(turn => turn.turnId));
  const needsScriptHistory = Boolean(frontend?.helperScripts.length);
  useEffect(() => {
    if (!needsScriptHistory || !appRef.current) return;
    const app = appRef.current;
    const ids: string[] = JSON.parse(historicalIds);
    const currentIds = new Set(ids);
    for (const id of savedSnapshots.keys()) if (!currentIds.has(id)) savedSnapshots.delete(id);
    const missing = ids.filter(id => !savedSnapshots.has(id));
    let cancelled = false;
    async function preload() {
      for (let start = 0; start < missing.length && !cancelled;) {
        const turnIds = missing.slice(start, start + 16);
        const result = await callAppTool(app, 'story_app_get_turn_stat_data', { cardId: cardKey, chatSlot: slotKey, turnIds });
        const snapshots = result.structuredContent?.snapshots as Record<string, Record<string, unknown> | null> | undefined;
        if (result.isError || !snapshots) throw new Error('Failed to load historical message variables');
        const received = turnIds.filter(id => Object.hasOwn(snapshots, id));
        if (!received.length) throw new Error('Missing historical message variables response');
        if (!cancelled) for (const id of received) {
          if (!savedSnapshots.has(id)) savedSnapshots.set(id, snapshots[id]);
        }
        start += received.length;
      }
    }
    void preload().catch(() => {
      if (!cancelled) setStatusMsg('Some historical message variables could not be loaded');
    }).finally(() => {
      if (!cancelled) setHydratedSnapshots(savedSnapshots);
    });
    return () => { cancelled = true; };
  }, [cardKey, slotKey, historicalIds, needsScriptHistory, savedSnapshots, runtimeRevision]);
  const floorCharacter = activeCard?.charData ?? frontend?.charData;
  const floorAvatar = activeCard?.avatar ?? frontend?.charData?.avatar;
  const floorExtensions = frontend?.customExtensions;
  // Bootstrap polling returns fresh objects for unchanged character data. Preserve the
  // frame when only object identity changes, including for cards without helper scripts.
  const floorCardContext = useMemo(() => ({
    cardId: cardKey,
    chatSlot: slotKey,
    charData: floorCharacter && { ...floorCharacter, avatar: floorAvatar },
    customExtensions: floorExtensions,
  }), [cardKey, slotKey, floorExtensions, floorCharacter?.name, floorAvatar,
    floorCharacter?.description, floorCharacter?.personality, floorCharacter?.scenario,
    floorCharacter?.first_mes, JSON.stringify(floorCharacter?.tags)]);
  const loadFloorSnapshot = useCallback(async (turnId: string) => {
    if (savedSnapshots.has(turnId)) return savedSnapshots.get(turnId) ?? null;
    const result = appRef.current
      ? await callAppTool(appRef.current, 'story_app_get_turn_stat_data', { cardId: cardKey, chatSlot: slotKey, turnId })
      : undefined;
    const snapshot = result?.structuredContent as { found: boolean; statData?: Record<string, unknown> } | undefined;
    if (result?.isError || !snapshot) throw new Error('Failed to load message variables');
    const value = snapshot.found ? snapshot.statData ?? {} : null;
    if (!savedSnapshots.has(turnId)) savedSnapshots.set(turnId, value);
    return savedSnapshots.get(turnId) ?? null;
  }, [cardKey, slotKey, savedSnapshots]);
  const revisions = useMemo(() => new Map<string, string>(), [cardKey, slotKey]);
  const opening = activeCard?.allGreetings?.[activeCard.activeGreetingIndex ?? 0] ?? activeCard?.firstMessage;
  const chatBuffer = useMemo(() => [] as Array<{ name: string; is_user: boolean; is_system: boolean; mes: string; message: string }>, [cardKey, slotKey]);
  const chatView = useMemo(() => buildChatRows({
    opening,
    characterName: activeCard?.name || 'Character',
    userName: data?.config.legacyUserName || data?.config.userName || 'User',
    activeGreetingIndex: activeCard?.activeGreetingIndex ?? 0,
    greetings: activeCard?.allGreetings?.length ? activeCard.allGreetings : [opening ?? ''],
    turns: data?.storyTurns ?? [],
    statData: data?.statData,
    savedSnapshots,
    recentSnapshots,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [opening, activeCard?.name, activeCard?.activeGreetingIndex, activeCard?.allGreetings,
    data?.config.legacyUserName, data?.config.userName, data?.storyTurns, data?.statData, savedSnapshots, recentSnapshots]);
  const storedChat = chatView.rows as unknown as Array<{ name: string; is_user: boolean; is_system: boolean; mes: string; message: string }>;
  const chatViewRef = useRef(chatView);
  chatViewRef.current = chatView;
  function readWorldbookCached(name: string, format: 'native' | 'helper') {
    const app = appRef.current;
    if (!app) return Promise.reject(new Error('Tavern panel not connected yet'));
    const cacheKey = `${cardKey}\0${format}\0${name}`;
    const existing = worldbookCacheRef.current.get(cacheKey);
    if (existing) {
      return existing as Promise<Awaited<ReturnType<typeof readWorldbook>>>;
    }
    const pending = readWorldbook(app, { bookName: name, cardId: cardKey }, format).then(
      (result) => {
        if (!result) worldbookCacheRef.current.delete(cacheKey);
        return result;
      },
      (err) => {
        worldbookCacheRef.current.delete(cacheKey);
        throw err;
      },
    );
    worldbookCacheRef.current.set(cacheKey, pending);
    return pending;
  }
  function invalidateWorldbookCache(name?: string) {
    if (!name) {
      worldbookCacheRef.current.clear();
      return;
    }
    worldbookCacheRef.current.delete(`${cardKey}\0native\0${name}`);
    worldbookCacheRef.current.delete(`${cardKey}\0helper\0${name}`);
  }
  async function loadWorldInfo(name: string) {
    const result = await readWorldbookCached(name, 'native');
    if (!result) return null;
    revisions.set(name, result.revision);
    return result.value as NativeWorldInfo;
  }
  async function persistWorldbook(target: WorldbookTarget, name: string, document: NativeWorldInfo, revision: string) {
    const app = appRef.current;
    if (!app) throw new Error('Tavern panel not connected yet');
    const payload = await stageUploadText(JSON.stringify(document), 'World Info ' + name);
    if (!payload) throw new Error('World Info upload did not complete');
    const result = await callAppTool(app, 'story_app_save_worldinfo', { ...target, revision, ...payload });
    const receipt = result.structuredContent as { saved?: boolean; revision?: string } | undefined;
    if (result.isError || !receipt?.saved || !receipt.revision) throw new Error(result.content?.flatMap(x => x.type === 'text' ? [x.text] : []).join(' ') || 'Failed to save World Info');
    return receipt.revision;
  }
  async function saveWorldInfo(name: string, document: NativeWorldInfo, _immediately = false) {
    if (!revisions.has(name)) await loadWorldInfo(name);
    const revision = revisions.get(name);
    if (!revision) throw new Error('World Info to save was not found');
    const savedRevision = await persistWorldbook({ bookName: name, cardId: cardKey }, name, document, revision);
    revisions.set(name, savedRevision);
    invalidateWorldbookCache(name);
    await reloadWorldInfoEditor(name);
  }
  async function loadEditableWorldbook(target: WorldbookTarget) {
    const app = appRef.current;
    if (!app) throw new Error('Tavern panel not connected yet');
    const result = await readWorldbook(app, target, 'native');
    if (!result || Array.isArray(result.value)) throw new Error('World Info not found');
    return { document: result.value, revision: result.revision };
  }
  async function saveExternalWorldbook(book: LorebookSummary, document: NativeWorldInfo, revision: string) {
    const savedRevision = await persistWorldbook({ bookId: book.id }, book.name, document, revision);
    invalidateWorldbookCache();
    const entries = Object.values(document.entries);
    setData(current => current && {
      ...current,
      lorebooks: current.lorebooks.map(item => item.id === book.id ? {
        ...item, entryCount: entries.length,
        constantCount: entries.filter(entry => entry.constant === true && entry.disable !== true).length,
      } : item),
    });
    return savedRevision;
  }
  async function saveEmbeddedWorldbookEntry(card: CardSummary, entryKey: string, document: NativeWorldInfo, revision: string) {
    const edited = document.entries[entryKey];
    if (!edited) throw new Error('World Info entry to save was not found');
    const savedRevision = await persistWorldbook({ embeddedCardId: card.id, entryKey }, card.embeddedLorebookName || card.name, document, revision);
    invalidateWorldbookCache();
    const ext =
      edited.extensions && typeof edited.extensions === 'object' && !Array.isArray(edited.extensions)
        ? (edited.extensions as Record<string, unknown>)
        : {};
    const nextOrder = Number(edited.order ?? edited.insertion_order);
    const nextPos = ext.position !== undefined && ext.position !== null ? ext.position : edited.position;
    const nextOutlet =
      typeof ext.outlet_name === 'string'
        ? ext.outlet_name
        : typeof edited.outletName === 'string'
          ? edited.outletName
          : undefined;
    const nextDepth = typeof ext.depth === 'number' ? ext.depth : typeof edited.depth === 'number' ? edited.depth : undefined;
    setData(current => current && {
      ...current,
      cards: current.cards.map(item => item.id === card.id && item.embeddedLorebookEntries ? {
        ...item,
        embeddedLorebookEntries: sortEntriesByOrder(
          item.embeddedLorebookEntries.map(entry => (entry.entryKey ?? entry.uid) === entryKey ? {
            ...entry,
            comment: typeof edited.comment === 'string' ? edited.comment : entry.comment,
            keys: Array.isArray(edited.key) ? edited.key.filter(value => typeof value === 'string') : entry.keys,
            constant: typeof edited.constant === 'boolean' ? edited.constant : entry.constant,
            enabled: typeof edited.disable === 'boolean' ? !edited.disable : entry.enabled,
            order: Number.isFinite(nextOrder) ? nextOrder : entry.order,
            position: nextPos !== undefined ? String(nextPos) : entry.position,
            outletName: nextOutlet,
            depth: nextDepth ?? entry.depth,
            tokens: typeof edited.content === 'string' ? estimateTokens(edited.content) : entry.tokens,
          } : entry),
        ),
      } : item),
    });
    return savedRevision;
  }
  async function reloadWorldInfoEditor(name: string) {
    const fresh = await handleGetWorldbook(name);
    if (!fresh.found) throw new Error('Failed to refresh World Info');
    setData(current => current && current.config.activeCardId === cardKey ? {
      ...current,
      cards: current.cards.map(card => card.id === cardKey && [card.embeddedLorebookName, card.charWorldbookName].includes(name)
        ? { ...card, embeddedLorebookCount: fresh.entries.length, embeddedLorebookEntries: fresh.entries.map(entry => ({
          entryKey: entry.entryKey, uid: String(entry.uid), comment: entry.comment ?? entry.name ?? '', keys: entry.keys ?? [],
          constant: entry.constant ?? false, enabled: entry.enabled ?? !entry.disable, order: entry.order ?? 100,
        })) } : card),
      lorebooks: current.lorebooks.map(book => book.id === name || book.name === name ? { ...book, entryCount: fresh.entries.length } : book),
    } : current);
    await eventSource.emit(ST_EVENT_TYPES.WORLDINFO_UPDATED, name, fresh.entries);
  }
  const extensionSettings = useMemo(() => ({ regexBinding: {}, variables: { global: {} } }), [enabledHelperSig]);
  const rowExtras = useMemo(() => new Map<string | object, Record<string, unknown>>(), [cardKey, slotKey]);
  const readContext = () => {
    const chatId = data?.activeChatSlot || 'default';
    const name1 = data?.config.userName || 'User';
    const name2 = activeCard?.name || 'Character';
    const charData = {
      name: name2, description: activeCard?.description, personality: activeCard?.personality,
      scenario: activeCard?.scenario, first_mes: activeCard?.firstMessage, tags: activeCard?.tags,
      ...frontend?.charData,
      extensions: {
        ...frontend?.customExtensions,
        world: frontend?.customExtensions.world || activeCard?.charWorldbookName || frontend?.charWorldbookName || activeCard?.embeddedLorebookName || '',
      },
    };
    const draft = pendingUserTextRef.current;
    // ST keeps the chat array identity until the user switches character or slot.
    if (chatBuffer[0] !== storedChat[0] || chatBuffer.length !== storedChat.length + (draft ? 1 : 0) ||
        (draft && chatBuffer.at(-1)?.mes !== draft)) {
      chatBuffer.splice(0, chatBuffer.length, ...storedChat);
      if (draft) chatBuffer.push({ name: name1, is_user: true, is_system: false, mes: draft, message: draft });
    }
    return {
      name1, name2, chatId, getCurrentChatId: () => chatId, characterId: activeCard ? 0 : undefined, groupId: null,
      characters: activeCard ? [{ ...charData, avatar: frontend?.charData?.avatar || activeCard.avatar || name2 + '.png', data: charData }] : [],
      chat: chatBuffer, loadWorldInfo, saveWorldInfo, reloadWorldInfoEditor,
      rowTarget: (row: typeof chatBuffer[number]) => chatView.targets[chatBuffer.indexOf(row)],
      rowExtras, extensionSettings, saveSettingsDebounced: () => {}, onlineStatus: 'connected',
      chatCompletionSettings: activePreset?.samplingMeta ?? {},
      // The AGY model's tokenizer is not exposed here. UTF-8 bytes give card budget checks a conservative estimate.
      getTokenCountAsync: async (value: string) => new TextEncoder().encode(String(value)).length,
      chatMetadata: { variables: scopedVarsRef.current.chat ?? {} },
      replaceChatVariables: (value: Record<string, unknown>, scope: { cardId?: string; chatSlot: string }) => {
        if (scope.cardId !== cardKey || scope.chatSlot !== slotKey) throw new Error('Chat branch changed');
        const nextData = value && typeof value === 'object' && !Array.isArray(value) ? structuredClone(value) : {};
        scopedVarsRef.current.chat = nextData;
        window.postMessage({ type: 'tavern:updateScopedVars', widgetId: '', scope: 'chat', data: nextData }, '*');
      },
      eventSource, eventTypes: ST_EVENT_TYPES, getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
      ToolManager: toolRegistry.ToolManager,
      registerFunctionTool: toolRegistry.registerFunctionTool,
      unregisterFunctionTool: toolRegistry.unregisterFunctionTool,
      canPerformToolCalls: toolRegistry.canPerformToolCalls,
    };
  };
  const contextReader = useRef(readContext);
  useLayoutEffect(() => { contextReader.current = readContext; });
  useLayoutEffect(() => {
    const host = window as Window & { SillyTavern?: { getContext: () => unknown } };
    const previous = host.SillyTavern;
    const originalFetch = window.fetch;
    const api = { getContext: () => contextReader.current() };
    for (const key of [
      'extensionSettings', 'saveSettingsDebounced', 'name1', 'name2', 'chatId', 'characterId', 'groupId',
      'onlineStatus', 'getCurrentChatId', 'characters', 'chat', 'chatMetadata', 'chatCompletionSettings',
      'eventSource', 'eventTypes', 'getRequestHeaders', 'ToolManager', 'registerFunctionTool',
      'unregisterFunctionTool', 'canPerformToolCalls',
    ] as const) Object.defineProperty(api, key, { get: () => contextReader.current()[key] });
    host.SillyTavern = api;
    const worldFetch = createWorldInfoFetch(originalFetch.bind(window), name => contextReader.current().loadWorldInfo(name), document.baseURI);
    window.fetch = createChatApiFetch(worldFetch, handleApiProxy, document.baseURI);
    const uninstallExportBridge = installWindowExportBridge(window, handleExportFile);
    return () => {
      uninstallExportBridge();
      if (previous) host.SillyTavern = previous; else delete host.SillyTavern;
      window.fetch = originalFetch;
    };
  }, [handleApiProxy, handleExportFile]);

  const cardRegexRevision = activeCard?.regexRevision;

  useEffect(() => {
    setCardFrontend(null);
    setMvuSchemaCount(0);
    setScriptErrors([]);
    toolRegistry.clear();
  }, [enabledHelperSig, toolRegistry]);
  useEffect(() => {
    return () => {
      toolRegistry.clear();
    };
  }, [enabledHelperSig, runtimeRevision, toolRegistry]);
  useEffect(() => {
    worldbookCacheRef.current.clear();
  }, [cardKey]);
  useEffect(() => { setButtonOverrides(new Map()); }, [enabledHelperSig, data?.config.userName]);

  // Extract enabled SillyTavern `#chat .mes .mes_text` prose-beautifier scripts for FloorRenderer
  const activeProseBeautifierScripts = useMemo(() => {
    return (frontend?.helperScripts ?? []).filter(
      (s) => s.enabled && isProseBeautifierScript(s.content),
    );
  }, [frontend]);

  // Auto-load global, preset and character helpers into the same background sandbox.
  useEffect(() => {
    if (!needsFrontend) {
      setCardFrontend(null);
      setMvuSchemaCount(0);
      return;
    }
    let cancelled = false;
    const app = appRef.current;
    if (!app) return;
    // Some transports turn an undefined field into null; omit cardId entirely
    // when loading global/preset helpers without an active character.
    const targetCardId = activeCard?.id;
    const targetPresetId = activePreset?.id ?? null;
    void loadFrontendWithScriptCache(async skipScriptHashes => {
      const res = await callAppTool(app, 'story_app_get_card_frontend', {
        ...(targetCardId === undefined ? {} : { cardId: targetCardId }),
        ...(skipScriptHashes ? { skipScriptHashes } : {}),
      });
      const sc = res?.structuredContent as CardFrontendPayload | undefined;
      if (res.isError || !sc || sc.cardId !== (targetCardId ?? '') ||
          ('presetId' in sc && (sc.presetId ?? null) !== targetPresetId)) {
        throw new Error('Frontend target changed or resources failed to load');
      }
      return sc;
    }, helperScriptCache.current)
      .then(({ payload, cache }) => {
        if (cancelled) return;
        helperScriptCache.current = cache;
        setCardFrontend({ signature: enabledHelperSig, payload });
      })
      .catch(() => {
        if (!cancelled) setStatusMsg('Failed to load frontend resources. Please reload in State & Settings.');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledHelperSig, cardRegexRevision, activeCard?.hasFrontendHtml, needsFrontend, frontendRetry]);

  const statWriteQueue = useRef(Promise.resolve());
  const statWriteVersion = useRef(0);
  const greetingIndex = activeCard?.activeGreetingIndex ?? 0;
  const showSettlementPreview = useCallback<SandboxStatUpdate>((statData, origin) => {
    setData(prev => {
      if (!prev || !origin || prev.config.activeCardId !== origin.cardId ||
          prev.activeChatSlot !== origin.chatSlot || prev.storyTurns.at(-1)?.turnId !== origin.turnId) return prev;
      return { ...prev, statData, statBeforePreview: prev.statBeforePreview ?? prev.statData ?? {} };
    });
  }, []);
  const handleSilentStatUpdate = useCallback<SandboxStatUpdate>((statData, origin) => {
    const app = appRef.current;
    if (!app || readOnly) return;
    const expected = { cardId: cardKey || 'default', chatSlot: slotKey, turnId: newestTurnId ?? null, greetingIndex };
    if (origin && ((origin.cardId !== undefined && origin.cardId !== expected.cardId) ||
        (origin.chatSlot !== undefined && origin.chatSlot !== expected.chatSlot) ||
        (origin.turnId !== undefined && origin.turnId !== expected.turnId) ||
        (origin.greetingIndex !== undefined && origin.greetingIndex !== expected.greetingIndex))) {
      setStatusMsg('Message or chat branch changed; canceled stale variable write');
      return;
    }
    const version = ++statWriteVersion.current;
    statWriteQueue.current = statWriteQueue.current.then(async () => {
      const result = await callAppTool(app, 'story_app_set_stat_data', {
        statData,
        expected,
        messageVariables: origin?.messageVariables,
        receiptOnly: true,
      });
      if (result.isError) throw new Error(result.content?.find(item => item.type === 'text')?.text || 'Failed to save variables');
      const currentStat = result.structuredContent?.statData as Record<string, unknown> | undefined;
      if (origin?.messageVariables && newestTurnId && currentStat) savedSnapshots.set(newestTurnId, currentStat);
      if (!currentStat || version !== statWriteVersion.current) return;
      setData(prev => {
        const card = prev?.cards.find(item => item.id === prev.config.activeCardId);
        if (!prev || (prev.config.activeCardId || 'default') !== expected.cardId ||
            (prev.activeChatSlot || 'default') !== expected.chatSlot ||
            (prev.storyTurns.at(-1)?.turnId ?? null) !== expected.turnId ||
            (card?.activeGreetingIndex ?? 0) !== expected.greetingIndex) return prev;
        if (stableStringify(prev.statData ?? {}) === stableStringify(currentStat)) return prev;
        return { ...prev, statData: currentStat };
      });
    }).catch(error => setStatusMsg(error instanceof Error ? error.message : 'Failed to save variables'));
  }, [cardKey, slotKey, newestTurnId, greetingIndex, savedSnapshots, readOnly]);

  const broadcastScopedVars = useCallback(
    (payload: Record<string, unknown>) => {
      const frames = document.querySelectorAll('iframe');
      frames.forEach((frame) => {
        try {
          frame.contentWindow?.postMessage(payload, '*');
        } catch {
          // ignore cross-origin or detached frames
        }
      });
    },
    [],
  );

  const emitHostEvent = useCallback(
    (event: string, args: unknown[] = [], originWidgetId = '') => {
      if (!event) return;
      broadcastScopedVars({
        type: 'tavern:hostEvent',
        originWidgetId,
        event,
        args,
      });
      void eventSource.emit(event, ...args).catch(() => {});
    },
    [broadcastScopedVars, eventSource],
  );

  // Global cross-iframe event relay: forward eventEmit() from one sandbox iframe to all peer iframes & host eventSource
  useEffect(() => {
    const onBroadcast = (evt: MessageEvent) => {
      const msg = evt.data;
      if (!msg || typeof msg !== 'object' || msg.type !== 'tavern:eventBroadcast') return;
      if (typeof msg.event !== 'string' || !msg.event) return;
      const originWidgetId = typeof msg.widgetId === 'string' ? msg.widgetId : '';
      const args = Array.isArray(msg.args) ? msg.args : [];
      emitHostEvent(msg.event, args, originWidgetId);
    };
    window.addEventListener('message', onBroadcast);
    return () => window.removeEventListener('message', onBroadcast);
  }, [emitHostEvent]);

  // Broadcast CHAT_CHANGED ('chat_id_changed') to all mounted iframes when active card or chat slot switches
  const prevBroadcastScopeRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const slot = data?.activeChatSlot;
    if (!slot) return;
    const scopeKey = `${data?.config.activeCardId || ''}:${slot}`;
    if (prevBroadcastScopeRef.current !== undefined && prevBroadcastScopeRef.current !== scopeKey) {
      broadcastScopedVars({ type: 'tavern:chatChanged', chatId: slot });
      void eventSource.emit(ST_EVENT_TYPES.CHAT_CHANGED, slot).catch(() => {});
    }
    prevBroadcastScopeRef.current = scopeKey;
  }, [data?.config.activeCardId, data?.activeChatSlot, broadcastScopedVars, eventSource]);

  const persistScopedBucket = useCallback(
    (
      bucketKey: string,
      entry: {
        scope: 'chat' | 'character' | 'preset' | 'global' | 'script';
        scriptId?: string;
        data: Record<string, unknown>;
        json: string;
        target: { cardId: string; chatSlot: string; presetId: string };
      },
    ) => {
      const app = appRef.current;
      if (!app) return;
      // Oversized payloads are dropped BEFORE they reach the MCP tool: the tool call would be
      // rejected server-side anyway, but marking it persisted here stops the 1500ms debounce from
      // retrying (and re-warning) forever while a card keeps ticking.
      if (entry.json.length > MAX_SCOPED_VARS_JSON_CHARS) {
        scopedPersistedJsonRef.current.set(bucketKey, entry.json);
        if (!scopedOversizeWarned.has(bucketKey)) {
          scopedOversizeWarned.add(bucketKey);
          console.warn(
            `[TavernInAGY] scoped variables "${bucketKey}" are ${entry.json.length} chars (limit ${MAX_SCOPED_VARS_JSON_CHARS}); kept in memory only, not persisted.`,
          );
        }
        return;
      }
      scopedPersistedJsonRef.current.set(bucketKey, entry.json);
      callAppTool(app, 'story_app_set_scoped_vars', {
        scope: entry.scope,
        ...(entry.scriptId ? { scriptId: entry.scriptId } : {}),
        cardId: entry.target.cardId,
        chatSlot: entry.target.chatSlot,
        presetId: entry.target.presetId,
        data: entry.data,
      })
        .catch(() => {
          // Allow retry on next mutation if transient IPC failure occurred
          if (scopedPersistedJsonRef.current.get(bucketKey) === entry.json) {
            scopedPersistedJsonRef.current.delete(bucketKey);
          }
        });
    },
    [],
  );

  const flushPendingScopedVars = useCallback(() => {
    scopedPersistTimersRef.current.forEach((timer) => clearTimeout(timer));
    scopedPersistTimersRef.current.clear();
    const pendingEntries = Array.from(scopedPendingRef.current.entries());
    scopedPendingRef.current.clear();
    for (const [bucketKey, entry] of pendingEntries) {
      if (scopedPersistedJsonRef.current.get(bucketKey) === entry.json) continue;
      persistScopedBucket(bucketKey, entry);
    }
  }, [persistScopedBucket]);

  // Sync initial / slot-switched scopedVariables from backend into memory & live iframes
  const activeScopedContextKey = data
    ? `${data.config.activeCardId || 'default'}|${data.activeChatSlot || 'default'}|${data.config.activePresetId || 'default'}`
    : '';
  useEffect(() => {
    if (!data || !data.scopedVariables) return;
    const contextChanged = scopedContextKeyRef.current !== activeScopedContextKey;
    if (contextChanged) {
      if (scopedContextKeyRef.current) {
        flushPendingScopedVars();
      }
      scopedContextKeyRef.current = activeScopedContextKey;
      scopedTargetRef.current = {
        cardId: data.config.activeCardId || 'default',
        chatSlot: data.activeChatSlot || 'default',
        presetId: data.config.activePresetId || 'default',
      };
      scopedPersistedJsonRef.current.clear();
      const nextScoped: SandboxScopedVariables = {
        chat: data.scopedVariables.chat ?? {},
        character: data.scopedVariables.character ?? {},
        preset: data.scopedVariables.preset ?? {},
        global: data.scopedVariables.global ?? {},
        script: data.scopedVariables.script ?? {},
      };
      scopedVarsRef.current = nextScoped;
      const rev = ++scopedVarsRevRef.current;
      broadcastScopedVars({
        type: 'tavern:scopedVarsSync',
        rev,
        scopedVariables: nextScoped,
      });
    }
  }, [activeScopedContextKey, data, broadcastScopedVars, flushPendingScopedVars]);

  // Global hub: listen to sandbox scoped variable writes, hot-broadcast with origin+rev, and debounce persist
  useEffect(() => {
    const validScopes = new Set(['chat', 'character', 'preset', 'global', 'script']);
    const onMessage = (evt: MessageEvent) => {
      const msg = evt.data;
      if (!msg || typeof msg !== 'object' || msg.type !== 'tavern:updateScopedVars') return;
      if (typeof msg.scope !== 'string' || !validScopes.has(msg.scope)) return;
      if (!msg.data || typeof msg.data !== 'object' || Array.isArray(msg.data)) return;

      const scope = msg.scope as 'chat' | 'character' | 'preset' | 'global' | 'script';
      const scriptId = scope === 'script' ? String(msg.scriptId || '__default__') : undefined;
      const nextData = msg.data as Record<string, unknown>;
      const originWidgetId = typeof msg.widgetId === 'string' ? msg.widgetId : '';

      // 1. Update in-memory truth immediately
      const cur = scopedVarsRef.current;
      if (scope === 'script') {
        cur.script = { ...(cur.script ?? {}), [scriptId!]: nextData };
      } else {
        cur[scope] = nextData;
      }

      // 2. Hot-broadcast to all mounted iframes with monotonic rev & originWidgetId to prevent loops
      const rev = ++scopedVarsRevRef.current;
      broadcastScopedVars({
        type: 'tavern:scopedVarsSync',
        originWidgetId,
        rev,
        scope,
        scriptId,
        data: nextData,
      });

      // 3. Content deduplication + 1500ms trailing debounce before disk persistence
      let serialized = '';
      try {
        serialized = stableStringify(nextData);
      } catch {
        return;
      }
      const bucketKey = scope === 'script' ? `script:${scriptId}` : scope;
      if (scopedPersistedJsonRef.current.get(bucketKey) === serialized) {
        const existingTimer = scopedPersistTimersRef.current.get(bucketKey);
        if (existingTimer) {
          clearTimeout(existingTimer);
          scopedPersistTimersRef.current.delete(bucketKey);
        }
        scopedPendingRef.current.delete(bucketKey);
        return;
      }

      scopedPendingRef.current.set(bucketKey, {
        scope,
        scriptId,
        data: nextData,
        json: serialized,
        target: { ...scopedTargetRef.current },
      });
      const prevTimer = scopedPersistTimersRef.current.get(bucketKey);
      if (prevTimer) clearTimeout(prevTimer);
      const timer = setTimeout(() => {
        scopedPersistTimersRef.current.delete(bucketKey);
        const pending = scopedPendingRef.current.get(bucketKey);
        if (!pending) return;
        scopedPendingRef.current.delete(bucketKey);
        if (scopedPersistedJsonRef.current.get(bucketKey) === pending.json) return;
        persistScopedBucket(bucketKey, pending);
      }, 1500);
      scopedPersistTimersRef.current.set(bucketKey, timer);
    };

    const onPageHide = () => flushPendingScopedVars();
    window.addEventListener('message', onMessage);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('pagehide', onPageHide);
      flushPendingScopedVars();
    };
  }, [broadcastScopedVars, flushPendingScopedVars, persistScopedBucket]);

  const handleGetWorldbook = useCallback(
    async (bookName: string): Promise<{ found: boolean; entries: SandboxWorldbookEntry[] }> => {
      if (!appRef.current) return { found: false, entries: [] };
      try {
        const book = await readWorldbookCached(bookName, 'helper');
        return { found: Boolean(book), entries: book?.value as SandboxWorldbookEntry[] ?? [] };
      } catch {
        return { found: false, entries: [] };
      }
    },
    [cardKey],
  );

  const persistWorldbookBatchRef = useRef<
    (batch: { bookName: string; entries: SandboxWorldbookEntry[]; allowEmpty: boolean; cardId: string }) => Promise<void>
  >(async () => {});

  persistWorldbookBatchRef.current = async ({ bookName, entries, allowEmpty, cardId }) => {
    const app = appRef.current;
    if (!app) return;
    invalidateWorldbookCache(bookName);
    try {
      const res = await callAppTool(app, 'story_app_replace_worldbook', {
        bookName,
        entries,
        allowEmpty,
        cardId,
        receiptOnly: true,
      });
      if (res?.isError) {
        const errText =
          (res.content ?? [])
            .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
            .filter(Boolean)
            .join(' ') || 'Unknown tool error';
        setStatusMsg(`Action failed: ${errText}`);
        return;
      }
      const receipt = res?.structuredContent as
        | {
            saved?: boolean;
            changed?: boolean;
            bookName?: string;
            bookId?: string;
            embeddedCardId?: string;
            entryCount?: number;
            constantCount?: number;
            embeddedEntries?: EmbeddedLoreEntrySummary[];
          }
        | undefined;
      if (receipt?.changed === false) return;
      if (receipt?.saved) {
        setData((current) => {
          if (!current) return current;
          if (receipt.embeddedCardId) {
            return {
              ...current,
              cards: current.cards.map((card) =>
                card.id === receipt.embeddedCardId
                  ? {
                      ...card,
                      embeddedLorebookCount: receipt.entryCount ?? card.embeddedLorebookCount,
                      embeddedLorebookEntries: receipt.embeddedEntries ?? card.embeddedLorebookEntries,
                    }
                  : card,
              ),
            };
          }
          if (receipt.bookId) {
            return {
              ...current,
              lorebooks: current.lorebooks.map((book) =>
                book.id === receipt.bookId
                  ? {
                      ...book,
                      entryCount: receipt.entryCount ?? book.entryCount,
                      constantCount: receipt.constantCount ?? book.constantCount,
                    }
                  : book,
              ),
            };
          }
          return current;
        });
      }
      try {
        await eventSource.emit(ST_EVENT_TYPES.WORLDINFO_UPDATED, bookName, entries);
      } catch (err) {
        handleScriptError('runtime', String(err));
      }
    } catch (err) {
      setStatusMsg(`Action failed: ${String(err)}`);
    }
  };

  const worldbookWriteQueue = useMemo(
    () =>
      createWorldbookWriteQueue<SandboxWorldbookEntry>(
        (batch) => persistWorldbookBatchRef.current(batch),
        64,
      ),
    [],
  );

  useEffect(() => {
    const onPageHide = () => worldbookWriteQueue.flush();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      worldbookWriteQueue.dispose();
    };
  }, [worldbookWriteQueue]);

  useEffect(() => {
    return () => {
      worldbookWriteQueue.flush();
    };
  }, [cardKey, worldbookWriteQueue]);

  const handleReplaceWorldbook = useCallback(
    (bookName: string, entries: SandboxWorldbookEntry[], allowEmpty?: boolean) => {
      worldbookWriteQueue.enqueue({
        bookName,
        entries,
        allowEmpty: Boolean(allowEmpty),
        cardId: cardKey,
      });
    },
    [cardKey, worldbookWriteQueue],
  );

  /**
   * Applies floor mutations requested by card scripts (TavernHelper.setChatMessages /
   * createChatMessages / deleteChatMessages). The real chat is derived from the JSONL story log,
   * so every write goes through an MCP tool and then a bootstrap refresh.
   */
  const handleMutateMessages = useCallback<SandboxMessageMutator>(async (ops: SandboxMessageOp[]) => {
    const results: SandboxMessageResult[] = [];
    for (const op of ops) {
      results.push(await applySandboxMessageOp(op));
    }
    return results;

    async function applySandboxMessageOp(op: SandboxMessageOp): Promise<SandboxMessageResult> {
      const currentChatView = chatViewRef.current;
      const targets = currentChatView.targets;
      try {
        if (op.kind === 'edit') {
          const messageId = op.message_id;
          const target = typeof messageId === 'number' ? targets[messageId] : null;
          if (!target) return { ok: false, reason: 'Message does not exist or is not loaded' };
          const text = op.message ?? '';
          if (target.kind === 'greeting') {
            const res = await callTool('story_app_edit_greeting', { index: target.greetingIndex, content: text });
            if (!res) return { ok: false, reason: 'Failed to save greeting edit' };
          } else if (target.kind === 'assistant') {
            const res = await callTool('story_app_edit_turn', { turnId: target.turnId, narrative: text });
            if (!res) return { ok: false, reason: 'Failed to save message edit' };
          } else {
            const res = await callTool('story_app_edit_turn', { turnId: target.turnId, userMessage: text });
            if (!res) return { ok: false, reason: 'Failed to save user message edit' };
          }
          if (typeof messageId === 'number') emitHostEvent(ST_EVENT_TYPES.MESSAGE_EDITED, [messageId]);
          return { ok: true };
        }
        if (op.kind === 'create') {
          const text = op.message ?? '';
          if (op.role === 'user') {
            // Matches SillyTavern: the text only lands in the input box, no generation is started.
            setComposerValue(text);
            return { ok: true };
          }
          if (op.role === 'assistant') {
            const res = await callTool('story_app_append_turn', { narrative: text });
            return res ? { ok: true } : { ok: false, reason: 'Failed to append message' };
          }
          return { ok: false, reason: 'Inserting system messages is not supported yet' };
        }
        if (op.kind === 'delete') {
          const ids = op.message_ids ?? [];
          const lastIndex = currentChatView.lastTurnIndex;
          const assistantTurnIds = new Set<string>();
          const userTurnIds = new Set<string>();
          for (const id of ids) {
            const target = targets[id];
            if (!target) return { ok: false, reason: 'Message does not exist or is not loaded' };
            if (target.kind === 'greeting') return { ok: false, reason: 'Greeting message cannot be deleted' };
            if (lastIndex === null || target.index !== lastIndex) {
              return { ok: false, reason: 'Only the latest message can be deleted; use rollback for earlier messages' };
            }
            if (target.kind === 'assistant') assistantTurnIds.add(target.turnId);
            else userTurnIds.add(target.turnId);
          }
          for (const turnId of assistantTurnIds) {
            const res = await callTool('story_app_rollback_turn', { turnId, inclusive: false });
            if (!res) return { ok: false, reason: 'Failed to delete message' };
            userTurnIds.delete(turnId);
          }
          for (const turnId of userTurnIds) {
            const res = await callTool('story_app_edit_turn', { turnId, userMessage: '' });
            if (!res) return { ok: false, reason: 'Failed to delete user message' };
          }
          return { ok: true };
        }
        return { ok: false, reason: 'Unknown operation' };
      } catch (err) {
        return { ok: false, reason: String(err) };
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardKey]);

  const handleScriptError = useCallback((scriptName: string, message: string) => {
    setScriptErrors((prev) => {
      const exists = prev.some((e) => e.scriptName === scriptName && e.message === message);
      if (exists) return prev;
      return [
        { scriptName, message, at: new Date().toLocaleTimeString() },
        ...prev,
      ].slice(0, 10);
    });
  }, []);

  const aiLoreNotebookConfig = useMemo(
    () => resolveAiLoreNotebookConfig(data?.config.aiLoreNotebook),
    [data?.config.aiLoreNotebook],
  );
  const uiStudioConfig = useMemo(
    () => resolveUiStudioConfig(data?.config.uiStudio),
    [data?.config.uiStudio],
  );
  useEffect(() => {
    if (typeof document === 'undefined') return;
    let styleEl = document.getElementById('tavern-custom-ui-studio') as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'tavern-custom-ui-studio';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = resolveUiStudioThemeCss(uiStudioConfig);
  }, [uiStudioConfig]);

  if (!data || data.panelPreview) {
    return (
      <div className="app-shell">
        <div className="card-box">
          <strong>{activeCard?.name || 'TavernInAGY'}</strong>
          <div className="muted">{statusMsg}</div>
          {data?.panelPreview && <button className="btn" onClick={() => void callTool('story_app_bootstrap', {})}>Refresh</button>}
        </div>
      </div>
    );
  }

  const hasMvuInfo = Boolean(
    data.sessionState.timeOfDay ||
      data.sessionState.location ||
      data.sessionState.mood ||
      data.sessionState.outfit ||
      data.sessionState.affection !== 0,
  );

  const runtimeFrontend = needsScriptHistory && historicalIds !== '[]' && hydratedSnapshots !== savedSnapshots ? null : frontend;
  const panelScope = data.config.allowHostDomHelperMount && activeCard && runtimeFrontend?.helperScripts.length
    ? JSON.stringify([enabledHelperSig, slotKey, runtimeRevision, data.config.userName])
    : undefined;
  const enableRegexBeautify = data.config.enableRegexBeautify !== false;
  const unknownTagMode = data.config.unknownTagMode ?? 'fold';
  const visibleFloorLimit = Math.max(2, Math.min(200, data.config.visibleFloorLimit ?? 10));
  const currentTurns = data.storyTurns ?? [];
  const allStoryTurns = earlierPage ? [...earlierPage.turns, ...currentTurns] : currentTurns;
  let panelNarrative = opening ?? '';
  if (panelScope) {
    for (let i = allStoryTurns.length - 1; i >= 0; i--) {
      if (!allStoryTurns[i].userOnly) { panelNarrative = allStoryTurns[i].narrative; break; }
    }
  }
  const floorScopeKey = `${data.config.activeCardId ?? ''}:${data.activeChatSlot ?? 'default'}`;
  const floorStatMap = (() => {
    let bucket = floorStatCacheRef.current.get(floorScopeKey);
    if (!bucket) {
      bucket = new Map<string, Record<string, unknown>>();
      floorStatCacheRef.current.set(floorScopeKey, bucket);
    }
    // Prune stale turnIds from rolled-back or re-rolled branches so old timeline state never resurrects.
    const validKeys = new Set<string>(['__opening__']);
    for (const t of allStoryTurns) validKeys.add(t.turnId);
    for (const key of Array.from(bucket.keys())) {
      if (!validKeys.has(key)) bucket.delete(key);
    }
    const latestFloorKey = allStoryTurns.length > 0 ? allStoryTurns[allStoryTurns.length - 1].turnId : '__opening__';
    if (data.statData && Object.keys(data.statData).length > 0) {
      bucket.set(latestFloorKey, data.statData);
    }
    return bucket;
  })();
  const turnsWithCachedStat = allStoryTurns.map((t) => {
    const cached = floorStatMap.get(t.turnId);
    return cached ? { ...t, statData: cached } : t;
  });
  const remainingOnServer = earlierPage?.earlierFloorCount ?? data.earlierFloorCount ?? 0;
  // Exact SillyTavern Message IDs (#0 = greeting, then each user / assistant message increments by 1)
  const turnMessageIds = (() => {
    const map = new Map<string, { userId?: number; aiId?: number }>();
    let nextId = remainingOnServer + (opening ? 1 : 0);
    for (const t of allStoryTurns) {
      const entry: { userId?: number; aiId?: number } = {};
      if (t.userMessage) entry.userId = nextId++;
      if (!t.userOnly) entry.aiId = nextId++;
      map.set(t.turnId, entry);
    }
    return map;
  })();
  const chatCompletionSettings = data.chatCompletion ?? DEFAULT_CHAT_COMPLETION_SETTINGS;
  const recent = splitTurnsByRecentFloors(allStoryTurns, visibleFloorLimit);
  const budget = visibleFloorLimit + extraFloors;
  const visible = extraFloors ? splitTurnsByRecentFloors(allStoryTurns, budget) : recent;
  const hiddenFloors = Math.max(0, remainingOnServer + visible.totalFloors + (opening ? 1 : 0) - budget);
  async function loadEarlierFloors() {
    if (historyRequest.current) return;
    const needed = budget + visibleFloorLimit - visible.totalFloors;
    if (needed <= 0 || remainingOnServer === 0) {
      setExtraFloors(n => n + visibleFloorLimit);
      return;
    }
    const request = Symbol();
    historyRequest.current = request;
    setLoadingEarlier(true);
    try {
      const result = appRef.current
        ? await callAppTool(appRef.current, 'story_app_get_earlier_turns', {
            cardId: cardKey,
            chatSlot: slotKey,
            beforeTurnId: allStoryTurns[0].turnId,
            floorCount: Math.min(needed, 200),
          })
        : undefined;
      if (historyRequest.current !== request) return;
      const page = result?.structuredContent as unknown as HistoryPage | undefined;
      if (!page?.turns?.length) throw new Error('Could not load earlier messages; please refresh and retry');
      setEarlierPage({ turns: [...page.turns, ...(earlierPage?.turns ?? [])], earlierFloorCount: page.earlierFloorCount });
      setExtraFloors(n => n + visibleFloorLimit);
    } catch (error) {
      if (historyRequest.current === request) setStatusMsg(String(error));
    } finally {
      if (historyRequest.current === request) {
        historyRequest.current = null;
        setLoadingEarlier(false);
      }
    }
  }
  const uiScale = Math.max(80, Math.min(130, draftUiScale ?? data.config.uiScale ?? 100));
  const proseFontSize = Math.max(12, Math.min(22, draftFontSize ?? data.config.proseFontSize ?? 14));
  const proseLineHeight = Math.max(1.4, Math.min(2.2, draftLineHeight ?? data.config.proseLineHeight ?? 1.7));
  const maxReadingWidth = data.config.maxReadingWidth ?? 0;
  const fontFamilyKey = data.config.fontFamily ?? 'gazette_serif';
  const fontProseStack = FONT_FAMILY_STACKS[fontFamilyKey] ?? FONT_FAMILY_STACKS.gazette_serif;
  const isLightNewspaperTheme = uiStudioConfig.activeThemeId === 'aged-sepia-gazette';
  const defaultProseColor = isLightNewspaperTheme ? '#1c1915' : '#e4dccb';
  const defaultDialogueColor = isLightNewspaperTheme ? '#214e35' : '#9dc5a0';
  const defaultThoughtColor = isLightNewspaperTheme ? '#5b4b39' : '#b5a790';
  const defaultSingleQuoteColor = isLightNewspaperTheme ? '#7a4419' : '#d7ae6a';
  const proseColor = data.config.proseColor || defaultProseColor;
  const dialogueColor = data.config.dialogueColor || defaultDialogueColor;
  const thoughtColor = data.config.thoughtColor || defaultThoughtColor;
  const thoughtItalic = data.config.thoughtItalic !== false;
  const singleQuoteColor = data.config.singleQuoteColor || defaultSingleQuoteColor;
  const chatLayoutMode = data.config.chatLayoutMode ?? 'broadsheet';
  const dropCapsEnabled = data.config.dropCaps !== false;
  const showFormatBar = Boolean(data.config.showFormatBar);
  const showQuickReplies = data.config.showQuickReplies !== false;
  const bookmarkSet = new Set(data.activeBookmarks ?? []);
  const isGenerating = Boolean(pendingSend) || impersonating || continuing || Boolean(data.directorTurnBusy);
  const headerStatus: 'writing' | 'ready' | 'paused' = isGenerating
    ? 'writing'
    : data.config.enabled
      ? 'ready'
      : 'paused';

  const connectionProfiles = resolveConnectionProfiles(data.config.connectionProfiles);
  const activeConnectionProfileId = data.config.activeConnectionProfileId || ANTIGRAVITY_NATIVE_PROFILE_ID;
  const activeConnectionProfile =
    connectionProfiles.find((p) => p.id === activeConnectionProfileId) ?? connectionProfiles[0];
  const useDirectConnection = Boolean(
    activeConnectionProfile && activeConnectionProfile.type !== 'antigravity_native',
  );
  const canSendChat = canMessage || useDirectConnection;
  const quickReplies = resolveQuickReplies(data.config.quickReplies);

  const shellStyle = {
    zoom: uiScale / 100,
    height: `${(10000 / uiScale).toFixed(2)}vh`,
    '--font-prose': fontProseStack,
    ...(data.config.proseColor ? { '--prose-color': data.config.proseColor } : {}),
    ...(data.config.dialogueColor ? { '--prose-dialogue-color': data.config.dialogueColor } : {}),
    ...(data.config.thoughtColor ? { '--prose-thought-color': data.config.thoughtColor } : {}),
    '--prose-thought-style': thoughtItalic ? 'italic' : 'normal',
    ...(data.config.singleQuoteColor ? { '--prose-single-quote-color': data.config.singleQuoteColor } : {}),
    '--prose-font-size': `${proseFontSize}px`,
    '--prose-line-height': String(proseLineHeight),
    '--reading-max-width': maxReadingWidth > 0 ? `${maxReadingWidth}px` : '100%',
  } as React.CSSProperties;

  const activeScopedVars: SandboxScopedVariables =
    scopedContextKeyRef.current === activeScopedContextKey
      ? scopedVarsRef.current
      : (data.scopedVariables ?? scopedVarsRef.current);

  return (
    <div
      className={`app-shell v2-shell${dropCapsEnabled ? ' gazette-drop-caps' : ''}`}
      style={shellStyle}
    >
      {helperNotice && (
        <dialog ref={noticeDialog} aria-label="Card Notice" className="card-box helper-notice" onClose={() => setHelperNotice('')}>
          <p>{helperNotice}</p>
          <button className="btn" onClick={() => noticeDialog.current?.close()}>Close</button>
        </dialog>
      )}
      {enhancedConfirmOpen && (
        <dialog
          ref={enhancedConfirmDialog}
          aria-label="Enhanced Subagent Risk Notice"
          className="card-box helper-notice"
          onCancel={(e) => {
            if (enhancedConfirmBusy) e.preventDefault();
          }}
          onClose={() => {
            if (!enhancedConfirmBusy) setEnhancedConfirmOpen(false);
          }}
        >
          <strong style={{ display: 'block', marginBottom: 8 }}>Risk Notice</strong>
          <p style={{ margin: '0 0 14px', lineHeight: 1.6 }}>
            Unlike the default clean subagent, the Enhanced subagent bundle includes strong jailbreak prompts for higher compliance. Please use at your own discretion.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button
              className="btn"
              disabled={enhancedConfirmBusy}
              onClick={() => {
                enhancedConfirmDialog.current?.close();
                setEnhancedConfirmOpen(false);
              }}
            >
              Cancel
            </button>
            <button
              className="btn btn-primary"
              disabled={enhancedConfirmBusy}
              onClick={async () => {
                setEnhancedConfirmBusy(true);
                try {
                  const ok = await callTool('story_app_update_config', {
                    directorSubagentType: 'story-writer-enhanced',
                    enhancedSubagentAcknowledged: true,
                  });
                  setStatusMsg(
                    ok
                      ? 'Switched to Enhanced subagent (with jailbreak · synced with analyzer)'
                      : 'Failed to switch to Enhanced subagent; see error below',
                  );
                } finally {
                  setEnhancedConfirmBusy(false);
                  enhancedConfirmDialog.current?.close();
                  setEnhancedConfirmOpen(false);
                }
              }}
            >
              {enhancedConfirmBusy ? 'Switching…' : 'I Understand'}
            </button>
          </div>
        </dialog>
      )}
      <MvuZodRuntimeHost
        ref={runtimeRef}
        onNotice={setHelperNotice}
        runtimeRevision={runtimeRevision}
        onReadyChange={setRuntimeReady}
        frontend={runtimeFrontend}
        panelScope={panelScope}
        onScriptButtonsSync={handleButtonsSync}
        onApiProxy={handleApiProxy}
        onExportFile={handleExportFile}
        statData={data.statData ?? {}}
        scopedVariables={activeScopedVars}
        userName={data.config.userName || 'User'}
        chatSlot={data.activeChatSlot}
        activeGreetingIndex={greetingIndex}
        storyTurns={turnsWithCachedStat}
        regexScripts={data.activeDisplayRegexScripts ?? []}
        onUpdateStatData={handleSilentStatUpdate}
        onSettlementPreview={readOnly ? showSettlementPreview : undefined}
        onGetWorldbook={handleGetWorldbook}
        onReplaceWorldbook={handleReplaceWorldbook}
        onMutateMessages={readOnly ? undefined : handleMutateMessages}
        onSchemaCountChange={setMvuSchemaCount}
        onScriptError={handleScriptError}
      />
      <header className="masthead-bar">
        <div className="masthead-left">
          {headerStatus === 'writing' ? (
            <button
              type="button"
              className="masthead-status-btn writing"
              disabled
              aria-busy="true"
              title="Writing… (Generation in progress — auto-syncs when finished)"
            >
              <span className="masthead-dot writing" />
              <span className="masthead-status-label">Writing…</span>
            </button>
          ) : (
            <button
              type="button"
              className={`masthead-status-btn ${headerStatus}`}
              title={
                headerStatus === 'ready'
                  ? 'Ready — RP Active (click to pause)'
                  : 'Paused — RP Paused (click to resume)'
              }
              onClick={() =>
                void callTool('story_app_update_config', { enabled: !data.config.enabled })
              }
            >
              <span className={`masthead-dot ${headerStatus}`} />
              <span className="masthead-status-label">{headerStatus === 'ready' ? 'Ready' : 'Paused'}</span>
            </button>
          )}
          {activeCard?.avatarDataUrl ? (
            <img
              src={activeCard.avatarDataUrl}
              alt={activeCard.name}
              className="masthead-avatar"
            />
          ) : null}
          <span
            className="masthead-title"
            title={activeCard ? activeCard.name : 'TavernInAGY Broadsheet'}
          >
            {activeCard ? activeCard.name : 'TavernInAGY'}
          </span>
        </div>

        <div className="masthead-right">
          {readOnly && newestTurnId && frontend?.helperScripts.some((script) => script.enabled) && (
            <button
              type="button"
              className="masthead-token-pill"
              disabled={!runtimeReady || Boolean(data.statBeforePreview)}
              title="Run current helper settlement on this message for local preview only"
              onClick={() => runtimeRef.current?.previewSettlement(newestTurnId)}
            >
              {data.statBeforePreview ? 'Previewed' : 'Preview'}
            </button>
          )}
          {activeCard && (() => {
            const ctxTotal = tokenReport?.contextSize ?? chatCompletionSettings.contextSize;
            const maxResp = tokenReport?.maxResponseTokens ?? chatCompletionSettings.maxResponseTokens;
            const availCtx = tokenReport?.effectiveContextSize ?? Math.max(0, ctxTotal - maxResp);
            const usedTok = tokenReport?.totalTokens ?? 0;
            const fmtK = (n: number) => (n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n));
            const budgetTip = `${usedTok.toLocaleString()} / ${availCtx.toLocaleString()}t (${fmtK(ctxTotal)} Context − ${fmtK(maxResp)} Response) — click to recount`;
            const activeWi = tokenReport?.activeWorldInfo ?? [];
            const activeWiTokens = tokenReport?.worldInfoTokens ?? 0;
            const tokenClass =
              tokenReport && usedTok > availCtx
                ? ' over'
                : tokenReport && availCtx > 0 && usedTok >= availCtx * 0.85
                  ? ' warn'
                  : '';
            return (
              <>
                <button
                  type="button"
                  className={`masthead-token-pill${tokenClass}`}
                  title={budgetTip}
                  onClick={() => void refreshTokenReport()}
                >
                  {tokenReport
                    ? `${fmtK(usedTok)}/${fmtK(availCtx)}`
                    : tokenLoading
                      ? '…'
                      : `0/${fmtK(availCtx)}`}
                </button>
                <button
                  type="button"
                  className="masthead-icon-btn"
                  title={`Active World Info: ${activeWi.length} entries (${formatTokenCount(activeWiTokens)})`}
                  onClick={() => setActiveWiModalOpen(true)}
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                  </svg>
                  {activeWi.length > 0 && <span className="masthead-badge-num">{activeWi.length}</span>}
                </button>
              </>
            );
          })()}

          <button
            type="button"
            className={`masthead-icon-btn${chatSearchOpen ? ' active' : ''}`}
            title="Search chat messages, jump to #ID, or browse ⭐ Bookmarks"
            onClick={() => {
              setTab('chat');
              setChatSearchOpen((v) => !v);
            }}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </button>

          <button
            type="button"
            className="masthead-icon-btn"
            title={
              isLightNewspaperTheme
                ? 'Switch to Midnight Noir Press (Dark Broadsheet)'
                : 'Switch to Aged Sepia Gazette (Light Newspaper)'
            }
            onClick={() => {
              const nextTheme = isLightNewspaperTheme ? 'midnight-noir-press' : 'aged-sepia-gazette';
              void callTool('story_app_update_config', {
                uiStudio: { activeThemeId: nextTheme },
              }).then((ok) => {
                if (ok) {
                  setStatusMsg(
                    nextTheme === 'midnight-noir-press'
                      ? 'Switched edition: Midnight Noir Press'
                      : 'Switched edition: Aged Sepia Gazette',
                  );
                }
              });
            }}
          >
            {isLightNewspaperTheme ? (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" />
                <line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
            )}
          </button>

          {!isGenerating && (
            <button
              type="button"
              className="masthead-icon-btn"
              title="Sync latest story messages and state"
              onClick={() => {
                if (tab === 'personas') setPersonaRefresh((n) => n + 1);
                void callTool('story_app_bootstrap', {});
              }}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="23 4 23 10 17 10" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
              </svg>
            </button>
          )}

          <span className="masthead-divider" aria-hidden="true" />

          <button
            type="button"
            className={`masthead-icon-btn${tab === 'cards' ? ' active' : ''}`}
            title={`Characters (${data.cards.length})`}
            aria-label="Characters"
            onClick={() => setTab((cur) => (cur === 'cards' ? 'chat' : 'cards'))}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </button>

          <button
            type="button"
            className={`masthead-icon-btn${tab === 'personas' ? ' active' : ''}`}
            title={`User Personas (${data.config.userName || 'User'})`}
            aria-label="Personas"
            onClick={() => setTab((cur) => (cur === 'personas' ? 'chat' : 'personas'))}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </button>

          <button
            type="button"
            className={`masthead-icon-btn${tab === 'presets' ? ' active' : ''}`}
            title={`Presets (${data.presets.length})`}
            aria-label="Presets"
            onClick={() => setTab((cur) => (cur === 'presets' ? 'chat' : 'presets'))}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="4" y1="21" x2="4" y2="14" />
              <line x1="4" y1="10" x2="4" y2="3" />
              <line x1="12" y1="21" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12" y2="3" />
              <line x1="20" y1="21" x2="20" y2="16" />
              <line x1="20" y1="12" x2="20" y2="3" />
              <line x1="1" y1="14" x2="7" y2="14" />
              <line x1="9" y1="8" x2="15" y2="8" />
              <line x1="17" y1="16" x2="23" y2="16" />
            </svg>
          </button>

          <button
            type="button"
            className={`masthead-icon-btn${tab === 'lorebooks' ? ' active' : ''}`}
            title={`World Info / Lorebooks (${data.lorebooks.length + (activeCard?.hasEmbeddedLorebook ? 1 : 0)})`}
            aria-label="World Info"
            onClick={() => setTab((cur) => (cur === 'lorebooks' ? 'chat' : 'lorebooks'))}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="2" y1="12" x2="22" y2="12" />
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </svg>
          </button>

          <button
            type="button"
            className={`masthead-icon-btn${tab === 'connections' ? ' active' : ''}`}
            title={`Connections / API (${useDirectConnection ? (activeConnectionProfile?.name || 'External') : 'AGY Native'})`}
            aria-label="Connections"
            onClick={() => setTab((cur) => (cur === 'connections' ? 'chat' : 'connections'))}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
            {useDirectConnection && <span className="masthead-indicator-dot" />}
          </button>

          <button
            type="button"
            className={`masthead-icon-btn${tab === 'memory' ? ' active' : ''}`}
            title="Memory & AI Lore Notebook"
            aria-label="Memory"
            onClick={() => setTab((cur) => (cur === 'memory' ? 'chat' : 'memory'))}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
              <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
            </svg>
            {(aiLoreNotebookConfig.enabled || data.tableDbStatus?.config.enabled || data.tableDbStatus?.plotPlannerEffectivelyActive) && (
              <span className="masthead-indicator-dot" />
            )}
          </button>

          <button
            type="button"
            className={`masthead-icon-btn${tab === 'state' ? ' active' : ''}`}
            title="Appearance, Themes & Settings"
            aria-label="Settings"
            onClick={() => setTab((cur) => (cur === 'state' ? 'chat' : 'state'))}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </header>

      {(() => {
        if (dismissedVersionWarning) return null;
        const manifestVersion = data.versionInfo?.manifestVersion;
        const runtimeVersion = data.versionInfo?.runtimeVersion;
        const hasMismatch = Boolean(
          (manifestVersion && manifestVersion !== UI_VERSION) ||
          (manifestVersion && runtimeVersion && manifestVersion !== runtimeVersion) ||
          (runtimeVersion && runtimeVersion !== UI_VERSION),
        );
        if (!hasMismatch) return null;
        const builtLabel =
          runtimeVersion && runtimeVersion !== UI_VERSION
            ? `Backend v${runtimeVersion} / Frontend v${UI_VERSION}`
            : `v${runtimeVersion || UI_VERSION}`;
        return (
          <aside className="resource-notice" role="status">
            <div>
              <strong>Plugin manifest and compiled build version mismatch</strong>
              <div>
                {manifestVersion
                  ? `plugin.json is v${manifestVersion}, while running dist/ is ${builtLabel} (usually a missed rebuild after updating).`
                  : `Running build artifact versions do not match (${builtLabel}).`}
                {' '}Run <code>npm run update</code> (or <code>npm run build &amp;&amp; npm run install:plugin</code>) in the repo, then refresh MCP and reopen the side pane.
              </div>
            </div>
            <button
              className="btn btn-xs"
              onClick={() => setDismissedVersionWarning(true)}
              aria-label="Dismiss version mismatch warning"
            >
              Close
            </button>
          </aside>
        );
      })()}

      {newOrigins.length > 0 && (
        <aside className="resource-notice" role="status">
          <div>
            <strong>Detected new external resource domain(s)</strong>
            <div className="resource-domains">{newOrigins.join(', ')}</div>
            If images or media fail to load, close and reopen the TavernInAGY side pane to update the browser CSP. The top-right Refresh button only syncs data.
          </div>
          <button className="btn btn-xs" onClick={() => setNewOrigins([])} aria-label="Dismiss external domain notice">Close</button>
        </aside>
      )}
      <div className="chat-stage">
        {hasMvuInfo && (
          <div className="mvu-strip">
            {data.sessionState.timeOfDay && (
              <span>Time: <strong>{data.sessionState.timeOfDay}</strong></span>
            )}
            {data.sessionState.location && (
              <span>Location: <strong>{data.sessionState.location}</strong></span>
            )}
            {data.sessionState.mood && (
              <span>Mood: <strong>{data.sessionState.mood}</strong></span>
            )}
            {data.sessionState.outfit && (
              <span>Outfit: <strong>{data.sessionState.outfit}</strong></span>
            )}
            {data.sessionState.affection !== 0 && (
              <span>Affection: <strong>{data.sessionState.affection}</strong></span>
            )}
          </div>
        )}

        <ChatSearchBar
          open={chatSearchOpen}
          bookmarkCount={bookmarkSet.size}
          onClose={() => setChatSearchOpen(false)}
          onSearch={handleSearchChat}
          onJumpToMessage={(item) => void handleJumpToMessage(item)}
        />

        <div
          ref={chatStreamRef}
          className={`chat-stream layout-${chatLayoutMode}`}
          onScroll={(e) => {
            const el = e.currentTarget;
            const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            const near = distFromBottom <= 100;
            isNearBottomRef.current = near;
            if (!near && distFromBottom > 140) {
              pinBottomAfterCommitRef.current = false;
            }
            if (near) {
              setShowLatestPill(false);
              setHasUnreadLatest(false);
            } else if (distFromBottom > 260) {
              setShowLatestPill(true);
            }
          }}
        >
          <>
            {!activeCard && (
              <div className="story-paper">
                <div className="story-prose">
                  <p>Welcome to TavernInAGY. Open the Characters and Presets icons in the top masthead to import a Character Card and Preset, then start chatting right here.</p>
                </div>
                <div className="row" style={{ justifyContent: 'flex-start' }}>
                  <button className="btn btn-primary" onClick={() => setTab('cards')}>
                    Import Character Card
                  </button>
                  <button className="btn" onClick={() => setTab('presets')}>
                    Import Preset
                  </button>
                </div>
              </div>
            )}

            {hiddenFloors > 0 && (
              <button
                className="load-more-floors-btn"
                disabled={loadingEarlier}
                onClick={loadEarlierFloors}
              >
                ↑ Load {Math.min(visibleFloorLimit, hiddenFloors)} earlier messages ({hiddenFloors} more collapsed)
              </button>
            )}

            {hiddenFloors === 0 && activeCard && opening && (() => {
              const allGreetings = activeCard.allGreetings && activeCard.allGreetings.length > 0
                ? activeCard.allGreetings
                : [activeCard.firstMessage];
              const gIdx = Math.max(0, Math.min(allGreetings.length - 1, activeCard.activeGreetingIndex ?? 0));
              const currentOpening = allGreetings[gIdx] || activeCard.firstMessage;
              const selectGreeting = async (targetIdx: number) => {
                const wrapped = ((targetIdx % allGreetings.length) + allGreetings.length) % allGreetings.length;
                setJumpingGreeting(false);
                setEditingOpening(false);
                const ok = await callTool('story_app_select_greeting', { index: wrapped });
                if (ok) {
                  emitHostEvent(ST_EVENT_TYPES.MESSAGE_SWIPED, [0]);
                  emitHostEvent(ST_EVENT_TYPES.MESSAGE_UPDATED, [0]);
                  emitHostEvent(ST_EVENT_TYPES.CHARACTER_FIRST_MESSAGE_SELECTED, [{
                    input: currentOpening,
                    output: allGreetings[wrapped] || '',
                    character: activeCard,
                  }]);
                }
                setStatusMsg(`Switched to greeting ${wrapped + 1}/${allGreetings.length}`);
              };
              const greetingTokens = estimateTokens(currentOpening);
              const greetingIsHidden = Boolean(data.greetingHidden);
              const greetingBookmarked = bookmarkSet.has('greeting:0');
              return (
                <div
                  data-msg-key="greeting:0"
                  className={`story-paper${greetingIsHidden ? ' is-hidden-message' : ''}${highlightedMsgKey === 'greeting:0' ? ' msg-jump-highlight' : ''}`}
                >
                  <div className="row">
                    <span className="muted">
                      #0 • {formatTokenCount(greetingTokens)} · Greeting · {activeCard.name}
                    </span>
                    <div className="floor-actions floor-actions-visible">
                      {greetingBookmarked && <span className="badge" title="Bookmarked">⭐</span>}
                      {greetingIsHidden && <span className="badge">Hidden</span>}
                      <span className="badge">
                        {allGreetings.length > 1 ? `Opening ${gIdx + 1}/${allGreetings.length}` : 'Opening'}
                      </span>
                      {!editingOpening ? (
                        <ActionPopover
                          triggerTitle="Greeting actions"
                          items={[
                            {
                              id: 'edit',
                              icon: '✏️',
                              label: 'Edit Greeting',
                              onClick: () => {
                                setEditingOpening(true);
                                setEditingOpeningDraft(currentOpening);
                              },
                            },
                            {
                              id: 'bookmark',
                              icon: greetingBookmarked ? '★' : '☆',
                              label: greetingBookmarked ? 'Remove Bookmark' : 'Bookmark Message',
                              onClick: () => void handleToggleBookmark('greeting:0'),
                            },
                            {
                              id: 'branch',
                              icon: '🔀',
                              label: 'Branch from here',
                              disabled: Boolean(pendingSend),
                              onClick: () => openBranchModal(0, 'greeting'),
                            },
                            {
                              id: 'hide',
                              icon: greetingIsHidden ? '👁️' : '🙈',
                              label: greetingIsHidden ? 'Unhide from AI' : 'Hide from AI',
                              onClick: () => void handleHideToggle(0, !greetingIsHidden),
                            },
                            {
                              id: 'insert-as-below',
                              icon: '➕',
                              label: 'Insert Assistant Below',
                              dividerBefore: true,
                              disabled: Boolean(pendingSend),
                              onClick: () =>
                                setInsertModalTarget({
                                  mode: 'add_assistant',
                                  turnId: '__greeting__',
                                  messageId: 0,
                                }),
                            },
                            {
                              id: 'insert-user-below',
                              icon: '➕',
                              label: 'Insert User Below',
                              disabled: Boolean(pendingSend),
                              onClick: () =>
                                setInsertModalTarget({
                                  mode: 'add_user',
                                  turnId: '__greeting__',
                                  messageId: 0,
                                }),
                            },
                          ]}
                        />
                      ) : (
                        <>
                          <button
                            className="btn btn-xs btn-primary"
                            onClick={async () => {
                              const ok = await callTool('story_app_edit_greeting', {
                                index: gIdx,
                                content: editingOpeningDraft,
                              });
                              if (ok) {
                                setEditingOpening(false);
                                setStatusMsg('Saved greeting changes');
                                emitHostEvent(ST_EVENT_TYPES.MESSAGE_EDITED, [0]);
                                emitHostEvent(ST_EVENT_TYPES.MESSAGE_UPDATED, [0]);
                              }
                            }}
                          >
                            Save
                          </button>
                          <button
                            className="btn btn-xs"
                            onClick={() => setEditingOpening(false)}
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {editingOpening ? (
                    <textarea
                      className="textarea"
                      style={{ minHeight: 140 }}
                      value={editingOpeningDraft}
                      onChange={(e) => setEditingOpeningDraft(e.target.value)}
                    />
                  ) : allStoryTurns.length > 0 && !showSavedOpening ? (
                    <button className="btn btn-xs" onClick={() => setShowSavedOpening(true)}>Show Greeting</button>
                  ) : (
                    <FloorRenderer
                      cardContext={floorCardContext}
                      onApiProxy={handleApiProxy}
                      onExportFile={handleExportFile}
                      key={`opening-${activeCard.id}-${gIdx}`}
                      narrative={currentOpening
                        .replace(/\{\{char\}\}|<char>/gi, activeCard.name)
                        .replace(/\{\{user\}\}|<user>/gi, data.config.userName || 'User')}
                      messageId={0}
                      depth={allStoryTurns.length}
                      regexScripts={data.activeDisplayRegexScripts ?? []}
                      enableRegex={enableRegexBeautify}
                      normalizeLegacyInternalStyles={uiStudioConfig.normalizeLegacyInlineStyles}
                      proseBeautifierScripts={activeProseBeautifierScripts}
                      unknownTagMode={unknownTagMode}
                      charName={activeCard.name}
                      userName={data.config.userName || 'User'}
                      statData={data.statData ?? {}}
                      scopedVariables={activeScopedVars}
                      storyTurns={turnsWithCachedStat}
                      greetings={allGreetings}
                      activeGreetingIndex={gIdx}
                      worldbookNames={frontend?.worldbookNames}
                      charWorldbookName={activeCard.charWorldbookName || frontend?.charWorldbookName}
                      onSendMessage={sendTextToChat}
                      onSetInput={(txt) => {
                        setComposerValue(txt);
                        setStatusMsg('Inserted choice into composer');
                      }}
                      onUpdateStatData={handleSilentStatUpdate}
                      onGetWorldbook={handleGetWorldbook}
                      onReplaceWorldbook={handleReplaceWorldbook}
                      onMutateMessages={handleMutateMessages}
                      onSelectGreeting={selectGreeting}
                    />
                  )}
                  {allGreetings.length > 1 && (
                    <div className="greeting-swipe-bar">
                      <button
                        className="btn btn-xs"
                        title="Previous greeting"
                        onClick={() => selectGreeting(gIdx - 1)}
                      >
                        ‹
                      </button>
                      {jumpingGreeting ? (
                        <form
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          onSubmit={(e) => {
                            e.preventDefault();
                            const n = parseInt(jumpGreetingInput, 10);
                            if (Number.isFinite(n) && n >= 1 && n <= allGreetings.length) {
                              selectGreeting(n - 1);
                            } else {
                              setJumpingGreeting(false);
                            }
                          }}
                        >
                          <input
                            type="number"
                            className="input"
                            style={{ width: 54, height: 22, padding: '1px 5px', fontSize: 11, textAlign: 'center' }}
                            min={1}
                            max={allGreetings.length}
                            autoFocus
                            value={jumpGreetingInput}
                            onChange={(e) => setJumpGreetingInput(e.target.value)}
                            onBlur={() => setJumpingGreeting(false)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setJumpingGreeting(false);
                            }}
                          />
                          <span className="muted">/ {allGreetings.length}</span>
                        </form>
                      ) : (
                        <button
                          className="greeting-counter-btn"
                          title="Click to jump to a specific greeting number"
                          onClick={() => {
                            setJumpGreetingInput(String(gIdx + 1));
                            setJumpingGreeting(true);
                          }}
                        >
                          {gIdx + 1}/{allGreetings.length}
                        </button>
                      )}
                      <button
                        className="btn btn-xs"
                        title="Next greeting"
                        onClick={() => selectGreeting(gIdx + 1)}
                      >
                        ›
                      </button>
                    </div>
                  )}
                  {renderForkBadges(getForkBranchesFor('greeting', undefined, 0))}
                </div>
              );
            })()}

            {visible.fullEntries.map(({ turn: t, includeUserFull }, idx, arr) => {
              const isEditing = editingTurnId === t.turnId;
              const depth = arr.length - 1 - idx;
              const ids = turnMessageIds.get(t.turnId);
              const userMsgId = ids?.userId;
              const aiMsgId = ids?.aiId ?? t.index;
              const userTokens = t.userMessage ? estimateTokens(t.userMessage) : 0;
              const aiTokens = t.userOnly ? 0 : estimateTokens(t.narrative);
              const isLatestTurn = t.turnId === allStoryTurns.at(-1)?.turnId;
              const totalSwipes = Math.max(1, t.swipeCount ?? 1);
              const currentSwipe = Math.max(0, Math.min(totalSwipes - 1, t.swipeId ?? totalSwipes - 1));
              const showSwipeBar = !t.userOnly && (totalSwipes > 1 || isLatestTurn);
              const userMsgKey = `${t.turnId}:user`;
              const aiMsgKey = `${t.turnId}:assistant`;
              const userBookmarked = bookmarkSet.has(userMsgKey);
              const aiBookmarked = bookmarkSet.has(aiMsgKey);
              const cutoffId =
                (tokenReport?.trimmedHistoryCount ?? 0) > 0
                  ? (tokenReport?.contextCutoffMessageId ?? null)
                  : null;
              const showCutoffBeforeUser = Boolean(
                includeUserFull && cutoffId !== null && userMsgId === cutoffId,
              );
              const showCutoffBeforeAi = Boolean(
                !t.userOnly && cutoffId !== null && aiMsgId === cutoffId && !showCutoffBeforeUser,
              );
              const renderContextCutoffDivider = () => {
                const effCtx = tokenReport?.effectiveContextSize ?? Math.max(0, chatCompletionSettings.contextSize - chatCompletionSettings.maxResponseTokens);
                const effLabel = effCtx >= 1000 ? `${+(effCtx / 1000).toFixed(1)}k` : `${effCtx}t`;
                return (
                  <div className="context-cutoff-divider" role="separator">
                    <span className="cutoff-top">
                      ▲ Outside Active Context Window ({tokenReport?.trimmedHistoryCount ?? 0} older messages trimmed)
                    </span>
                    <span className="cutoff-bottom">
                      ▼ Included in {effLabel} Active Context Window
                    </span>
                  </div>
                );
              };
              return (
                <React.Fragment key={t.turnId}>
                  {showCutoffBeforeUser && renderContextCutoffDivider()}
                  {includeUserFull && (() => {
                    const isEditingUser = editingUserTurnId === t.turnId;
                    const userDelKey = `user:${t.turnId}`;
                    const userDelChecked = selectedDeleteKeys.includes(userDelKey);
                    return (
                      <div
                        data-msg-key={userMsgKey}
                        className={`user-bubble${t.userHidden ? ' is-hidden-message' : ''}${highlightedMsgKey === userMsgKey ? ' msg-jump-highlight' : ''}`}
                      >
                        <div className="user-bubble-header">
                          <span className="muted" style={{ display: 'inline-flex', alignItems: 'center' }}>
                            {deleteMode && (
                              <label className="msg-delete-check" title="Select this message for deletion">
                                <input
                                  type="checkbox"
                                  checked={userDelChecked}
                                  onChange={() => toggleDeleteSelection(userDelKey)}
                                />
                              </label>
                            )}
                            {userMsgId !== undefined ? `#${userMsgId} • ${formatTokenCount(userTokens)} · ` : ''}
                            {t.userName || data.config.legacyUserName || data.config.userName || 'User'}
                          </span>
                          <div className="user-bubble-actions">
                            {userBookmarked && <span className="badge" title="Bookmarked">⭐</span>}
                            {t.userHidden && <span className="badge">Hidden</span>}
                            {!isEditingUser && userMsgId !== undefined && (
                              <ActionPopover
                                triggerTitle={`Actions for Message #${userMsgId}`}
                                items={[
                                  {
                                    id: 'edit',
                                    icon: '✏️',
                                    label: 'Edit Message',
                                    onClick: () => {
                                      setEditingUserTurnId(t.turnId);
                                      setEditingUserDraft(t.userMessage ?? '');
                                    },
                                  },
                                  {
                                    id: 'bookmark',
                                    icon: userBookmarked ? '★' : '☆',
                                    label: userBookmarked ? 'Remove Bookmark' : 'Bookmark Message',
                                    onClick: () => void handleToggleBookmark(userMsgKey),
                                  },
                                  {
                                    id: 'branch',
                                    icon: '🔀',
                                    label: 'Branch from here',
                                    disabled: Boolean(pendingSend),
                                    onClick: () => openBranchModal(userMsgId, 'user', t.turnId),
                                  },
                                  {
                                    id: 'hide',
                                    icon: t.userHidden ? '👁️' : '🙈',
                                    label: t.userHidden ? 'Unhide from AI' : 'Hide from AI',
                                    onClick: () => void handleHideToggle(userMsgId, !t.userHidden),
                                  },
                                  {
                                    id: 'insert-as-below',
                                    icon: '➕',
                                    label: 'Insert Assistant Below',
                                    dividerBefore: true,
                                    disabled: Boolean(pendingSend),
                                    onClick: () =>
                                      setInsertModalTarget({
                                        mode: 'add_assistant',
                                        turnId: t.turnId,
                                        part: 'user',
                                        messageId: userMsgId,
                                      }),
                                  },
                                  {
                                    id: 'insert-user-below',
                                    icon: '➕',
                                    label: 'Insert User Below',
                                    disabled: Boolean(pendingSend),
                                    onClick: () =>
                                      setInsertModalTarget({
                                        mode: 'add_user',
                                        turnId: t.turnId,
                                        part: 'user',
                                        messageId: userMsgId,
                                      }),
                                  },
                                  {
                                    id: 'del-single',
                                    icon: '🗑️',
                                    label: 'Delete Message',
                                    danger: true,
                                    dividerBefore: true,
                                    disabled: Boolean(pendingSend),
                                    onClick: () =>
                                      void handleDeleteSingleMessage(t.turnId, 'user', 'single', `Message #${userMsgId}`),
                                  },
                                  {
                                    id: 'del-from',
                                    icon: '✂️',
                                    label: 'Delete from here',
                                    danger: true,
                                    disabled: Boolean(pendingSend),
                                    onClick: () =>
                                      void handleDeleteSingleMessage(t.turnId, 'user', 'from_here', `Message #${userMsgId}`),
                                  },
                                ]}
                              />
                            )}
                          </div>
                        </div>
                        {isEditingUser ? (
                          <div className="user-edit-box">
                            <textarea
                              className="textarea"
                              style={{ minHeight: 72 }}
                              autoFocus
                              value={editingUserDraft}
                              onChange={(e) => setEditingUserDraft(e.target.value)}
                            />
                            <div className="user-edit-actions">
                              <button
                                type="button"
                                className="btn btn-xs btn-primary"
                                disabled={!editingUserDraft.trim() || Boolean(pendingSend)}
                                onClick={async () => {
                                  const ok = await callTool('story_app_edit_turn', {
                                    turnId: t.turnId,
                                    userMessage: editingUserDraft,
                                  });
                                  if (ok) {
                                    setEditingUserTurnId(null);
                                    setStatusMsg(`Saved edits to Message #${userMsgId}`);
                                    void refreshTokenReport();
                                  }
                                }}
                              >
                                Save
                              </button>
                              {isLatestTurn && canSendChat && (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-primary"
                                  disabled={!editingUserDraft.trim() || Boolean(pendingSend) || rollingBack}
                                  title="Save this edited user message and immediately regenerate the AI reply"
                                  onClick={() => void handleSaveAndRegenerateUser(t, editingUserDraft)}
                                >
                                  Save &amp; Regenerate
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-xs"
                                onClick={() => setEditingUserTurnId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <UserBubbleProse text={t.userMessage ?? ''} />
                        )}
                        {renderForkBadges(getForkBranchesFor('user', t.turnId, userMsgId))}
                      </div>
                    );
                  })()}
                  {showCutoffBeforeAi && renderContextCutoffDivider()}
                  {!t.userOnly && (
                    <div
                      data-msg-key={aiMsgKey}
                      className={`story-paper${t.hidden ? ' is-hidden-message' : ''}${highlightedMsgKey === aiMsgKey ? ' msg-jump-highlight' : ''}`}
                    >
                    <div className="row">
                      <span className="muted" style={{ display: 'inline-flex', alignItems: 'center' }}>
                        {deleteMode && (
                          <label className="msg-delete-check" title="Select this message for deletion">
                            <input
                              type="checkbox"
                              checked={selectedDeleteKeys.includes(`assistant:${t.turnId}`)}
                              onChange={() => toggleDeleteSelection(`assistant:${t.turnId}`)}
                            />
                          </label>
                        )}
                        #{aiMsgId} • {formatTokenCount(aiTokens)} · {activeCard?.name ?? 'Character'}
                        {t.statsSnapshot?.location ? ` · ${t.statsSnapshot.location}` : ''}
                      </span>
                      <div className="floor-actions floor-actions-visible">
                        {aiBookmarked && <span className="badge" title="Bookmarked">⭐</span>}
                        {t.hidden && <span className="badge">Hidden</span>}
                        {!isEditing ? (
                          <ActionPopover
                            triggerTitle={`Actions for Message #${aiMsgId}`}
                            items={[
                              {
                                id: 'edit',
                                icon: '✏️',
                                label: 'Edit Message',
                                onClick: () => {
                                  setEditingTurnId(t.turnId);
                                  setEditingDraft(t.displayNarrative ?? t.narrative);
                                },
                              },
                              {
                                id: 'bookmark',
                                icon: aiBookmarked ? '★' : '☆',
                                label: aiBookmarked ? 'Remove Bookmark' : 'Bookmark Message',
                                onClick: () => void handleToggleBookmark(aiMsgKey),
                              },
                              {
                                id: 'itemization',
                                icon: '📊',
                                label: 'Prompt Itemization',
                                onClick: () =>
                                  void openPromptItemization({
                                    turnId: t.turnId,
                                    messageId: aiMsgId,
                                    swipeId: currentSwipe,
                                    titleHint: `Message #${aiMsgId}`,
                                  }),
                              },
                              {
                                id: 'branch',
                                icon: '🔀',
                                label: 'Branch from here',
                                disabled: Boolean(pendingSend),
                                onClick: () => openBranchModal(aiMsgId, 'assistant', t.turnId),
                              },
                              {
                                id: 'hide',
                                icon: t.hidden ? '👁️' : '🙈',
                                label: t.hidden ? 'Unhide from AI' : 'Hide from AI',
                                onClick: () => void handleHideToggle(aiMsgId, !t.hidden),
                              },
                              {
                                id: 'paste-swipe',
                                icon: '➕',
                                label: 'Paste as New Swipe',
                                dividerBefore: true,
                                disabled: Boolean(pendingSend),
                                onClick: () =>
                                  setInsertModalTarget({
                                    mode: 'paste_swipe',
                                    turnId: t.turnId,
                                    part: 'assistant',
                                    messageId: aiMsgId,
                                  }),
                              },
                              {
                                id: 'insert-as-below',
                                icon: '➕',
                                label: 'Insert Assistant Below',
                                disabled: Boolean(pendingSend),
                                onClick: () =>
                                  setInsertModalTarget({
                                    mode: 'add_assistant',
                                    turnId: t.turnId,
                                    part: 'assistant',
                                    messageId: aiMsgId,
                                  }),
                              },
                              {
                                id: 'insert-user-below',
                                icon: '➕',
                                label: 'Insert User Below',
                                disabled: Boolean(pendingSend),
                                onClick: () =>
                                  setInsertModalTarget({
                                    mode: 'add_user',
                                    turnId: t.turnId,
                                    part: 'assistant',
                                    messageId: aiMsgId,
                                  }),
                              },
                              {
                                id: 'reroll',
                                icon: '🔄',
                                label: 'Reroll from here',
                                disabled: !canSendChat || rollingBack || Boolean(pendingSend),
                                dividerBefore: true,
                                onClick: () => prepareReplay(t),
                              },
                              {
                                id: 'del-single',
                                icon: '🗑️',
                                label: 'Delete Message',
                                danger: true,
                                dividerBefore: true,
                                disabled: Boolean(pendingSend),
                                onClick: () =>
                                  void handleDeleteSingleMessage(t.turnId, 'assistant', 'single', `Message #${aiMsgId}`),
                              },
                              {
                                id: 'del-from',
                                icon: '✂️',
                                label: 'Delete from here',
                                danger: true,
                                disabled: Boolean(pendingSend),
                                onClick: () =>
                                  void handleDeleteSingleMessage(t.turnId, 'assistant', 'from_here', `Message #${aiMsgId}`),
                              },
                            ]}
                          />
                        ) : (
                          <>
                            <button
                              className="btn btn-xs btn-primary"
                              onClick={async () => {
                                const ok = await callTool('story_app_edit_turn', {
                                  turnId: t.turnId,
                                  narrative: editingDraft,
                                });
                                if (ok) {
                                  setEditingTurnId(null);
                                  setStatusMsg(`Saved edits to Message #${aiMsgId}`);
                                  const msgIdx = storedChat.findIndex(
                                    (row) => !row.is_user && (row as { tavernTurnIndex?: number }).tavernTurnIndex === t.index,
                                  );
                                  const messageId = msgIdx >= 0 ? msgIdx : Math.max(0, storedChat.length - 1);
                                  emitHostEvent(ST_EVENT_TYPES.MESSAGE_EDITED, [messageId]);
                                  emitHostEvent(ST_EVENT_TYPES.MESSAGE_UPDATED, [messageId]);
                                }
                              }}
                            >
                              Save
                            </button>
                            <button
                              className="btn btn-xs"
                              onClick={() => setEditingTurnId(null)}
                            >
                              Cancel
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    {isEditing ? (
                      <textarea
                        className="textarea"
                        style={{ minHeight: 110 }}
                        value={editingDraft}
                        onChange={(e) => setEditingDraft(e.target.value)}
                      />
                    ) : (
                      <StoryFloor
                        cardContext={floorCardContext}
                        turnId={t.turnId}
                        loadSnapshot={loadFloorSnapshot}
                        onApiProxy={handleApiProxy}
                        onExportFile={handleExportFile}
                        narrative={t.narrative}
                        displayNarrative={t.displayNarrative}
                        messageId={aiMsgId}
                        depth={depth}
                        regexScripts={data.activeDisplayRegexScripts ?? []}
                        enableRegex={enableRegexBeautify}
                        normalizeLegacyInternalStyles={uiStudioConfig.normalizeLegacyInlineStyles}
                        proseBeautifierScripts={activeProseBeautifierScripts}
                        allowSandboxIframe={depth < Math.min(10, recent.fullEntries.length)}
                        unknownTagMode={unknownTagMode}
                        thought={t.thought}
                        showModelThinking={data.config.showModelThinking !== false}
                        memorySummary={t.memorySummary}
                        memorySummaryDisplayMode={data.config.memoryPlugin?.summaryDisplayMode ?? 'fold'}
                        charName={activeCard?.name ?? 'Character'}
                        userName={t.userName || data.config.legacyUserName || data.config.userName || 'User'}
                        statData={floorStatMap.get(t.turnId) ?? data.statData ?? {}}
                        scopedVariables={activeScopedVars}
                        storyTurns={turnsWithCachedStat}
                        worldbookNames={frontend?.worldbookNames}
                        charWorldbookName={activeCard?.charWorldbookName || frontend?.charWorldbookName}
                        onSendMessage={sendTextToChat}
                        onSetInput={(txt) => {
                          setComposerValue(txt);
                          setStatusMsg('Inserted choice into composer');
                        }}
                        onUpdateStatData={handleSilentStatUpdate}
                        onGetWorldbook={handleGetWorldbook}
                        onReplaceWorldbook={handleReplaceWorldbook}
                        onMutateMessages={handleMutateMessages}
                      />
                    )}
                    {showSwipeBar && !isEditing && (
                      <div className="greeting-swipe-bar">
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={currentSwipe <= 0 || rollingBack || Boolean(pendingSend)}
                          title="Previous swipe"
                          onClick={() => void handleSelectSwipe(t.turnId, currentSwipe - 1)}
                        >
                          ‹
                        </button>
                        <span className="muted" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
                          {currentSwipe + 1}/{totalSwipes}
                        </span>
                        {currentSwipe + 1 < totalSwipes ? (
                          <button
                            type="button"
                            className="btn btn-xs"
                            disabled={rollingBack || Boolean(pendingSend)}
                            title="Next swipe"
                            onClick={() => void handleSelectSwipe(t.turnId, currentSwipe + 1)}
                          >
                            ›
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-xs"
                            disabled={!isLatestTurn || !canSendChat || rollingBack || Boolean(pendingSend)}
                            title={
                              isLatestTurn
                                ? canSendChat
                                  ? 'Generate a new swipe (keeps current reply in < 1/N >)'
                                  : 'Open from a bound chat or select an external profile to generate swipes'
                                : 'New swipes can only be generated on the latest message'
                            }
                            onClick={() => void handleGenerateSwipe(t)}
                          >
                            ›
                          </button>
                        )}
                      </div>
                    )}
                    {renderForkBadges(getForkBranchesFor('assistant', t.turnId, aiMsgId))}
                  </div>
                  )}
                </React.Fragment>
              );
            })}

            {data.pendingSwipe && !pendingSend && (
              <div className="status-banner row">
                <span>Previous reply was stashed for swipe regeneration.</span>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() => void callTool('story_app_restore_pending_swipe', {})}
                >
                  Restore Previous Swipe
                </button>
              </div>
            )}

            {pendingSend ? (
              <>
                {!pendingIsTrailingReplyRef.current && (
                  <div className="user-bubble">
                    <span className="muted">{data.config.userName || 'User'}: </span>
                    <UserBubbleProse text={pendingSend} />
                  </div>
                )}
                {activeStream ? (
                  <div className="story-paper streaming-paper">
                    <div className="row" style={{ marginBottom: 6 }}>
                      <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span className="masthead-dot writing" />
                        <span>
                          {activeCard?.name ?? 'Character'} · Streaming…
                          {activeStream.prose || activeStream.thought
                            ? ` (${formatTokenCount(estimateTokens(activeStream.prose + activeStream.thought))})`
                            : ''}
                        </span>
                      </span>
                      <button
                        className="btn btn-xs btn-danger"
                        type="button"
                        onClick={() => void handleAbortActiveStream()}
                      >
                        ⏹ Stop
                      </button>
                    </div>
                    {data.config.showModelThinking !== false && activeStream.thought && (
                      <details className="floor-thought streaming-thought" open={!activeStream.prose}>
                        <summary>
                          💭 Thought Process{!activeStream.prose ? ' (thinking…)' : ''}
                        </summary>
                        <pre className="streaming-thought-body">{activeStream.thought}</pre>
                      </details>
                    )}
                    <div className="story-prose streaming-prose">
                      {activeStream.prose ? (
                        <>
                          {activeStream.prose}
                          <span className="stream-cursor" aria-hidden="true">▋</span>
                        </>
                      ) : (
                        <span className="muted">
                          {activeStream.thought
                            ? 'Reasoning in progress…'
                            : `Awaiting first token from ${activeStream.profileName}${activeStream.modelId ? ` (${activeStream.modelId})` : ''}…`}
                        </span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="story-paper">
                    <div className="muted">🕯️ {activeCard?.name ?? 'Character'} is writing… (auto-syncs automatically when finished)</div>
                    <button className="btn btn-xs" type="button" onClick={() => void restorePendingInput()}>
                      {submissionIdRef.current ? 'Cancel & Restore Input' : 'Stop Waiting'}
                    </button>
                  </div>
                )}
              </>
            ) : data.directorTurnBusy && data.inFlightUserMessage ? (
              <>
                {!(
                  allStoryTurns.length > 0 &&
                  allStoryTurns[allStoryTurns.length - 1]?.userOnly &&
                  (allStoryTurns[allStoryTurns.length - 1]?.userMessage ?? '').trim() === data.inFlightUserMessage.trim()
                ) && (
                  <div className="user-bubble">
                    <span className="muted">{data.config.userName || 'User'}: </span>
                    <UserBubbleProse text={data.inFlightUserMessage} />
                  </div>
                )}
                <div className="story-paper">
                  <div className="muted">🕯️ {activeCard?.name ?? 'Character'} is writing… (auto-syncs automatically when finished)</div>
                </div>
              </>
            ) : null}

          </>
        {/* Keep the mount alive across drawers. A stage change discards the whole subtree. */}
        {panelScope && (
          <div key={panelScope} id="chat" className="st-compat-chat-host">
            <div className="mes" {...{ is_user: 'false', is_system: 'false', ch_name: activeCard?.name }}>
              <div className="mes_block">
                <div className="mes_text" hidden>
                  {extractLatestImageUrls(panelNarrative)
                    .map((url, i) => <img loading="lazy" key={i} src={url} alt="" />)}
                </div>
              </div>
            </div>
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      {showLatestPill && (
        <button
          type="button"
          className="scroll-latest-pill"
          title="Jump to latest message"
          onClick={() => {
            chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
            setShowLatestPill(false);
            setHasUnreadLatest(false);
          }}
        >
          {hasUnreadLatest && <span className="pill-new-dot" />}
          <span>↓ Latest</span>
        </button>
      )}

      <div className="composer-dock">
            <div className="script-shortcuts">
              {frontend?.helperScripts.flatMap(script => {
                if (!script.enabled || script.button?.enabled === false || !script.id) return [];
                const id = script.id;
                return (buttonOverrides.get(id) ?? script.button?.buttons ?? []).filter(button => button.visible).map((button, index) => (
                  <button key={JSON.stringify([id, button.name, index])} className="btn btn-xs" title={script.name}
                    disabled={!runtimeReady || Boolean(pendingSend) || sendingRef.current}
                    onClick={() => {
                      if (!runtimeReady || pendingSend || sendingRef.current) return;
                      runtimeRef.current?.clickButton(id, button.name);
                    }}>
                    {button.name}
                  </button>
                ));
              })}
            </div>
            {generationReceipt?.scope === proxyScope && (
              <details className="muted">
                <summary>Last aux model response · {generationReceipt.status ? `HTTP ${generationReceipt.status}` : 'Proxy returned no status'} · {generationReceipt.time}</summary>
                <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{generationReceipt.excerpt || 'No displayable model reply body.'}</div>
              </details>
            )}
            {showQuickReplies && (
              <QuickReplyBar
                buttons={quickReplies}
                profiles={connectionProfiles}
                runningId={quickReplyRunningId}
                hasInputText={hasComposerText}
                canUndo={quickReplyUndoText !== null}
                disabled={Boolean(pendingSend)}
                onRun={(btn) => void handleRunQuickReply(btn)}
                onUndo={() => {
                  if (quickReplyUndoText === null) return;
                  const prev = quickReplyUndoText;
                  setQuickReplyUndoText(null);
                  setComposerValue(prev);
                  setStatusMsg('Restored previous input text');
                }}
                onSaveButtons={async (next) => {
                  await callTool('story_app_update_config', { quickReplies: next });
                  setStatusMsg('Saved Quick Reply buttons');
                }}
              />
            )}

            {showFormatBar && (
              <div className="composer-format-strip">
                <button
                  type="button"
                  className="btn btn-xs"
                  title="Insert spoken quotes (&quot; &quot;) around cursor or selection"
                  onClick={() => insertFormatPair('"', '"')}
                >
                  &quot; &quot; Dialogue
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  title="Insert action/thought asterisks (* *) around cursor or selection"
                  onClick={() => insertFormatPair('*', '*')}
                >
                  * * Action
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  title="Insert single quotes (' ') around cursor or selection"
                  onClick={() => insertFormatPair("'", "'")}
                >
                  &apos; &apos; Thought
                </button>
              </div>
            )}

            {deleteMode && (
              <div className="delete-mode-bar">
                <span>
                  🗑️ Delete mode · <strong>{selectedDeleteKeys.length}</strong> selected
                </span>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    type="button"
                    className="btn btn-xs btn-danger"
                    disabled={selectedDeleteKeys.length === 0 || Boolean(pendingSend)}
                    onClick={() => void commitBatchDelete()}
                  >
                    Delete Selected ({selectedDeleteKeys.length})
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      setDeleteMode(false);
                      setSelectedDeleteKeys([]);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="composer-slim-row">
              {(() => {
                const activeSlotObj = (data.chatSlots ?? []).find(
                  (s) => s.slotId === (data.activeChatSlot || 'default'),
                );
                const parentSlotId = activeSlotObj?.parentSlotId;
                const latestTurn = allStoryTurns.at(-1);
                const latestIds = latestTurn ? turnMessageIds.get(latestTurn.turnId) : undefined;
                const latestMsgId = latestTurn
                  ? latestTurn.userOnly
                    ? (latestIds?.userId ?? latestTurn.index)
                    : (latestIds?.aiId ?? latestTurn.index)
                  : 0;
                const latestKind: 'greeting' | 'user' | 'assistant' = !latestTurn
                  ? 'greeting'
                  : latestTurn.userOnly
                    ? 'user'
                    : 'assistant';
                return (
                  <ActionPopover
                    triggerLabel="☰"
                    triggerTitle="Chat & Generation Menu"
                    triggerClassName="btn composer-hamburger-btn"
                    align="left"
                    direction="up"
                    items={[
                      {
                        id: 'preview-prompt',
                        icon: '📊',
                        label: 'Preview Prompt',
                        disabled: !activeCard || Boolean(pendingSend),
                        onClick: () =>
                          void openPromptItemization({
                            previewInput: composerRef.current?.value ?? composerTextRef.current,
                            titleHint: 'Preview Before Sending',
                          }),
                      },
                      {
                        id: 'authors-note',
                        icon: '📝',
                        label: `Author's Note${data.config.authorsNoteEnabled && data.config.authorsNote?.trim() ? ' (On)' : ''}`,
                        onClick: () => {
                          setAnModalDraft(data.config.authorsNote ?? '');
                          setAuthorsNoteEnabledDraft(Boolean(data.config.authorsNoteEnabled));
                          setAuthorsNoteModalOpen(true);
                        },
                      },
                      {
                        id: 'add-assistant',
                        icon: '➕',
                        label: 'Add Assistant Message',
                        dividerBefore: true,
                        disabled: !activeCard || Boolean(pendingSend),
                        onClick: () => setInsertModalTarget({ mode: 'add_assistant' }),
                      },
                      {
                        id: 'add-user',
                        icon: '➕',
                        label: 'Add User Message',
                        disabled: !activeCard || Boolean(pendingSend),
                        onClick: () => setInsertModalTarget({ mode: 'add_user' }),
                      },
                      ...(parentSlotId
                        ? [
                            {
                              id: 'back-parent',
                              icon: '↩️',
                              label: 'Back to parent chat',
                              dividerBefore: true,
                              disabled: Boolean(pendingSend),
                              onClick: () =>
                                void callTool('story_app_switch_chat_slot', { slotId: parentSlotId }).then(() =>
                                  setStatusMsg('Returned to parent chat'),
                                ),
                            },
                          ]
                        : []),
                      {
                        id: 'save-checkpoint',
                        icon: '🔖',
                        label: `Save checkpoint (#${latestMsgId})`,
                        dividerBefore: !parentSlotId,
                        disabled: !activeCard || Boolean(pendingSend),
                        onClick: () => openBranchModal(latestMsgId, latestKind, latestTurn?.turnId),
                      },
                      {
                        id: 'new-chat',
                        icon: '🆕',
                        label: 'Start new chat',
                        disabled: !activeCard || Boolean(pendingSend),
                        onClick: async () => {
                          await callTool('story_app_new_chat_slot', {});
                          setStatusMsg('Started a new chat');
                        },
                      },
                      {
                        id: 'manage-chats',
                        icon: '📂',
                        label: `Manage chat files (${data.chatSlots?.length ?? 1})`,
                        disabled: !activeCard,
                        onClick: () => setManageChatsOpen(true),
                      },
                      {
                        id: 'delete-messages',
                        icon: '🗑️',
                        label: deleteMode ? 'Exit delete mode' : 'Delete messages',
                        dividerBefore: true,
                        disabled: allStoryTurns.length === 0 || Boolean(pendingSend),
                        onClick: () => {
                          setDeleteMode((v) => !v);
                          setSelectedDeleteKeys([]);
                        },
                      },
                      {
                        id: 'regenerate',
                        icon: '🔄',
                        label: 'Regenerate',
                        dividerBefore: true,
                        disabled: !latestTurn || !canSendChat || rollingBack || Boolean(pendingSend),
                        onClick: () => {
                          if (!latestTurn) return;
                          if (latestTurn.userOnly) {
                            void sendTextToChat('');
                          } else {
                            void handleGenerateSwipe(latestTurn);
                          }
                        },
                      },
                      {
                        id: 'impersonate',
                        icon: '🎭',
                        label: impersonating ? 'Impersonating…' : 'Impersonate',
                        disabled: !activeCard || impersonating || Boolean(pendingSend),
                        onClick: () => void handleImpersonate(),
                      },
                      {
                        id: 'continue',
                        icon: '➡️',
                        label: continuing ? 'Continuing…' : 'Continue',
                        disabled: !activeCard || allStoryTurns.length === 0 || continuing || Boolean(pendingSend),
                        onClick: () => void handleContinueLastMessage(),
                      },
                      {
                        id: 'toggle-format-bar',
                        icon: 'Aa',
                        label: showFormatBar ? 'Hide Format Bar (" " / * *)' : 'Show Format Bar (" " / * *)',
                        dividerBefore: true,
                        onClick: () =>
                          void callTool('story_app_update_config', { showFormatBar: !showFormatBar }),
                      },
                      {
                        id: 'connections-jump',
                        icon: '⚡',
                        label: `API: ${useDirectConnection ? (activeConnectionProfile?.name || 'External') : 'AGY Native'}`,
                        onClick: () => setTab('connections'),
                      },
                    ]}
                  />
                );
              })()}
              {(() => {
                const hasTrailingUserMessage = Boolean(
                  allStoryTurns.length > 0 && allStoryTurns[allStoryTurns.length - 1]?.userOnly,
                );
                return (
                  <>
                    <textarea
                      id="send_textarea"
                      ref={composerRef}
                      rows={1}
                      className="composer-input composer-slim-input"
                      placeholder={
                        canSendChat
                          ? hasTrailingUserMessage
                            ? 'Press Enter to generate AI reply (or type a new message)...'
                            : 'Write a reply (/hide, /del, /addas, /adduser)...'
                          : readOnly
                            ? 'Read-only preview — reopen panel to edit'
                            : 'Open from a bound chat or pick an external API in Connections'
                      }
                      defaultValue=""
                      disabled={!canSendChat}
                      onChange={(e) => {
                        const v = e.target.value;
                        composerTextRef.current = v;
                        const nonEmpty = v.trim().length > 0;
                        setHasComposerText((prev) => (prev === nonEmpty ? prev : nonEmpty));
                        autoResizeComposer(e.currentTarget);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          sendTextToChat(composerRef.current?.value ?? composerTextRef.current);
                          if (composerRef.current) {
                            composerRef.current.style.height = 'auto';
                          }
                        }
                      }}
                    />
                    <button
                      type="button"
                      className={`btn composer-qr-toggle${showQuickReplies ? ' active' : ''}`}
                      title={showQuickReplies ? 'Hide Quick Reply strip' : 'Show Quick Reply strip'}
                      onClick={() =>
                        void callTool('story_app_update_config', { showQuickReplies: !showQuickReplies })
                      }
                    >
                      ⚡
                    </button>
                    <button
                      id="send_but"
                      type="button"
                      className="btn btn-primary composer-send-icon"
                      disabled={!canSendChat || Boolean(pendingSend) || Boolean(quickReplyRunningId)}
                      style={{ opacity: hasComposerText || hasTrailingUserMessage ? 1 : 0.65 }}
                      title={
                        !hasComposerText && hasTrailingUserMessage
                          ? 'Generate AI reply to the trailing user message'
                          : 'Send message'
                      }
                      onClick={() => {
                        sendTextToChat(composerRef.current?.value ?? composerTextRef.current);
                        if (composerRef.current) {
                          composerRef.current.style.height = 'auto';
                        }
                      }}
                    >
                      ➤
                    </button>
                  </>
                );
              })()}
            </div>

            {statusMsg && (
              <div className="muted" style={{ fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {statusMsg}
              </div>
            )}
          </div>
      </div>

      {tab !== 'chat' && (
        <div
          className="v2-drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTab('chat');
          }}
        >
          <div className="v2-drawer-panel" role="dialog" aria-label="Tavern Drawer">
            <div className="v2-drawer-header">
              <strong>
                {tab === 'cards'
                  ? `Characters (${data.cards.length})`
                  : tab === 'personas'
                    ? 'User Personas'
                    : tab === 'presets'
                      ? `Presets (${data.presets.length})`
                      : tab === 'lorebooks'
                        ? `World Info / Lorebooks (${data.lorebooks.length + (activeCard?.hasEmbeddedLorebook ? 1 : 0)})`
                        : tab === 'connections'
                          ? 'Connections / API Profiles'
                          : tab === 'memory'
                            ? 'Memory & AI Lore Notebook'
                            : 'Appearance, Themes & Settings'}
              </strong>
              <button
                type="button"
                className="btn btn-xs"
                title="Close drawer and return to chat (Esc)"
                onClick={() => setTab('chat')}
              >
                ✕ Close
              </button>
            </div>
            <div className="v2-drawer-body">
              <UserPersonas
                open={tab === 'personas'}
                request={requestPersonas}
                onSnapshot={onPersonaSnapshot}
                refresh={personaRefresh}
                pending={Boolean(pendingSend)}
              />
              {tab !== 'personas' && (
                <div className="main-scroll">
          {tab === 'cards' && (
            <div className="card-box">
              <div className="row">
                <strong>Character Cards (PNG V2/V3 &amp; JSON)</strong>
                <div style={{ display: 'flex', gap: 4 }}>
                  {activeCard && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setEditingCardId(activeCard.id)}
                      title="View or edit active character card fields, greetings, and embedded World Info"
                    >
                      Edit Active
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    disabled={Boolean(pendingSend)}
                    title="Open Windows native file dialog to import PNG/JSON cards directly from PC disk (no transfer limit)"
                    onClick={() => void handleBrowseLocalFile('card', { multiSelect: true })}
                  >
                    🖥️ Browse PC File
                  </button>
                  <label className="btn btn-primary">
                    + Import
                    <input type="file" accept=".png,.json" multiple hidden onChange={handleCardUpload} />
                  </label>
                </div>
              </div>
              <div className="muted">
                💡 Send <code>/rp</code> in chat to bind Single-Window Director Mode (or select{' '}
                <strong>story-director</strong>
                ), then switch character cards here for instant effect.
              </div>
              <CharacterCardLibrary
                key={cardLibraryEpoch}
                cards={data.cards}
                avatarRefresh={cardAvatarRefresh}
                activeId={data.config.activeCardId}
                activateDisabled={regexBusy || Boolean(pendingSend)}
                deleteDisabled={regexBusy}
                loadAvatars={loadCardAvatars}
                requestFavorites={requestCardFavorites}
                onSelect={(id) => void callTool('story_app_update_config', { activeCardId: id })}
                onEdit={(id) => setEditingCardId(id)}
                onDuplicate={(id) => void handleDuplicateCard(id)}
                onExportCard={(id, fmt) => void handleExportCard(id, fmt)}
                onChangeAvatar={(id, file) => void handleChangeCardAvatar(id, file)}
                onLinkLorebooks={(id) => setLinkingLoreCardId(id)}
                onExtractCardLore={(id) =>
                  void callTool('story_app_extract_card_lore', { cardId: id }).then((ok) => {
                    if (ok) setStatusMsg('Extracted embedded card lore into standalone World Info book');
                  })
                }
                onDelete={(id) => void callTool('story_app_delete_asset', { kind: 'card', id })}
              />

              {activeCard && renderRegexManager(
                `Character Regex Scripts (${activeCard.name})`,
                { scope: 'card', targetId: activeCard.id },
                activeCard.regexRevision,
                activeCard.regexScripts,
              )}

              {activeCard && activeCard.helperScripts && activeCard.helperScripts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div
                    className="section-header"
                    onClick={() => setShowCardHelperList((v) => !v)}
                  >
                    <span>
                      {showCardHelperList ? '▾' : '▸'} Character Helper Scripts ({activeCard.name})
                    </span>
                    <span className="muted">
                      {activeCard.helperScripts.filter((s) => s.enabled).length}/{activeCard.helperScripts.length}
                    </span>
                  </div>
                  {showCardHelperList && (
                    <div className="st-prompt-list">
                      {activeCard.helperScripts.map((s) => (
                        <div
                          key={s.index}
                          className={`st-prompt-row ${s.enabled ? '' : 'disabled'}`}
                        >
                          <div className="st-prompt-left">
                            <span className="st-star">⚙</span>
                            <span className="st-prompt-name" title={s.name}>
                              {s.name}
                            </span>
                            <span className="badge">{Math.max(1, Math.round(s.charLength / 1024))} KB</span>
                          </div>
                          <div className="st-prompt-right">
                            <label className="st-switch">
                              <input
                                type="checkbox"
                                checked={s.enabled}
                                onChange={(e) =>
                                  callTool('story_app_toggle_card_helper', {
                                    cardId: activeCard.id,
                                    index: s.index,
                                    enabled: e.target.checked,
                                  })
                                }
                              />
                              <span className="st-slider" />
                            </label>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'presets' && (
            <div className="card-box">
              <div className="row">
                <strong>Chat Completion Presets</strong>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={regexBusy}
                    title="Open Windows native file dialog to import a Preset JSON directly from PC disk"
                    onClick={() => void handleBrowseLocalFile('preset', { multiSelect: false })}
                  >
                    🖥️ Browse PC File
                  </button>
                  <label className="btn btn-primary">
                    + Import JSON
                    <input type="file" accept=".json" hidden disabled={regexBusy} onChange={handlePresetUpload} />
                  </label>
                </div>
              </div>
              {data.presets.length > 0 && (
                <div className="row">
                  <select
                    className="input"
                    value={data.config.activePresetId ?? ''}
                    disabled={regexBusy}
                    onChange={(e) =>
                      callTool('story_app_update_config', {
                        activePresetId: e.target.value || null,
                      })
                    }
                  >
                    <option value="">(No preset — use character card default assembly)</option>
                    {data.presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.prompts.length} prompts / {p.regexCount} regex)
                      </option>
                    ))}
                  </select>
                  {activePreset && (
                    <button
                      className="btn btn-danger"
                      disabled={regexBusy}
                      onClick={() => callTool('story_app_delete_asset', { kind: 'preset', id: activePreset.id })}
                    >
                      Del
                    </button>
                  )}
                </div>
              )}

              {/* SillyTavern-style Chat Completion settings panel at the top of the Presets tab */}
              <PresetSettingsPanel
                settings={chatCompletionSettings}
                tokenReport={tokenReport}
                tokenLoading={tokenLoading}
                hasActivePreset={Boolean(activePreset)}
                showModelThinking={data.config.showModelThinking !== false}
                busy={regexBusy || Boolean(pendingSend)}
                onUpdate={(patch) => void callTool('story_app_update_chat_completion', patch)}
                onToggleShowThinking={(enabled) =>
                  void callTool('story_app_update_config', { showModelThinking: enabled })
                }
                onRefreshTokens={() => void refreshTokenReport()}
                onExportPreset={activePreset ? () => void handleExportActivePreset() : undefined}
              />

              {/* Prompts list directly below the settings panel */}
              {activePreset && (
                <>
                  <input
                    className="input"
                    placeholder="Search prompt name or identifier..."
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                  />
                  <PresetPromptList
                    presetId={activePreset.id}
                    prompts={activePreset.prompts}
                    search={presetSearch}
                    livePromptTokens={tokenReport?.promptTokens}
                    busy={regexBusy || Boolean(pendingSend)}
                    onToggle={(identifier, enabled) =>
                      void callTool('story_app_toggle_preset_prompt', {
                        presetId: activePreset.id,
                        identifier,
                        enabled,
                      })
                    }
                    onReorder={(identifiers) =>
                      void callTool('story_app_reorder_preset_prompts', {
                        presetId: activePreset.id,
                        identifiers,
                      }).then((ok) => {
                        if (ok) setStatusMsg('Updated prompt order');
                      })
                    }
                    onFetchFull={async (identifier) => {
                      const app = appRef.current;
                      if (!app) return null;
                      const res = await callAppTool(app, 'story_app_get_preset_prompt', {
                        presetId: activePreset.id,
                        identifier,
                      });
                      const sc = res?.structuredContent as { item?: PresetPromptFullItem } | undefined;
                      return sc?.item ?? null;
                    }}
                    onSaveEdit={async (payload) => {
                      const metaOk = await callTool('story_app_update_preset_prompt_meta', {
                        presetId: activePreset.id,
                        identifier: payload.identifier,
                        name: payload.name,
                        role: payload.role,
                        injectionPosition: payload.injectionPosition,
                        injectionDepth: payload.injectionDepth,
                        injectionOrder: payload.injectionOrder,
                      });
                      if (!metaOk) return false;
                      if (payload.content !== undefined) {
                        const contentOk = await callTool('story_app_edit_preset_prompt', {
                          presetId: activePreset.id,
                          identifier: payload.identifier,
                          content: payload.content,
                          role: payload.role,
                        });
                        if (!contentOk) return false;
                      }
                      setStatusMsg(`Saved prompt "${payload.name || payload.identifier}"`);
                      void refreshTokenReport();
                      return true;
                    }}
                    onAddPrompt={async (payload) => {
                      const ok = await callTool('story_app_add_preset_prompt', {
                        presetId: activePreset.id,
                        ...payload,
                      });
                      if (ok) setStatusMsg(`Created prompt "${payload.name}"`);
                      return Boolean(ok);
                    }}
                    onDeletePrompt={async (identifier) => {
                      const ok = await callTool('story_app_delete_preset_prompt', {
                        presetId: activePreset.id,
                        identifier,
                      });
                      if (ok) setStatusMsg('Deleted prompt');
                      return Boolean(ok);
                    }}
                    onInspectMarker={async (identifier) => {
                      const app = appRef.current;
                      if (!app) return null;
                      const res = await callAppTool(app, 'story_app_inspect_prompt_marker', { identifier });
                      const sc = res?.structuredContent as { inspected?: InspectPromptMarkerResult | null } | undefined;
                      return sc?.inspected ?? null;
                    }}
                  />
                </>
              )}

              {pendingRegexImport?.scope === 'preset' && !pendingRegexImport.targetId && !activePreset && (
                <div className="regex-import-choice">
                  <div>Detected {pendingRegexImport.count} regex scripts in <strong>{pendingRegexImport.fileName}</strong>. Import or activate a preset first, then choose an import mode.</div>
                  <div className="regex-manager-actions">
                    <button type="button" className="btn btn-xs" onClick={() => setPendingRegexImport(null)}>Cancel</button>
                  </div>
                </div>
              )}

              {activePreset && renderRegexManager(
                `Preset Regex Scripts (${activePreset.name})`,
                { scope: 'preset', targetId: activePreset.id },
                activePreset.regexRevision,
                activePreset.regexScripts,
              )}

              {activePreset && activePreset.helperScripts && activePreset.helperScripts.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div
                    className="section-header"
                    onClick={() => setShowPresetHelperList((v) => !v)}
                  >
                    <span>
                      {showPresetHelperList ? '▾' : '▸'} Preset Helper Scripts
                    </span>
                    <span className="muted">
                      {activePreset.helperScripts.filter((s) => s.enabled).length}/{activePreset.helperScripts.length}
                    </span>
                  </div>
                  {showPresetHelperList && (
                    <div className="st-prompt-list">
                      {activePreset.helperScripts.map((s) => (
                        <div
                          key={s.index}
                          className={`st-prompt-row ${s.enabled ? '' : 'disabled'}`}
                        >
                          <div className="st-prompt-left">
                            <span className="st-star">⚙</span>
                            <span className="st-prompt-name" title={s.name}>
                              {s.name}
                            </span>
                            <span className="badge">{Math.max(1, Math.round(s.charLength / 1024))} KB</span>
                          </div>
                          <div className="st-prompt-right">
                            <label className="st-switch">
                              <input
                                type="checkbox"
                                checked={s.enabled}
                                onChange={(e) =>
                                  callTool('story_app_toggle_preset_helper', {
                                    presetId: activePreset.id,
                                    index: s.index,
                                    enabled: e.target.checked,
                                  })
                                }
                              />
                              <span className="st-slider" />
                            </label>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {renderRegexManager('Global Regex Scripts', { scope: 'global' }, data.globalRegexRevision, data.globalRegexScripts)}

              {data.globalHelperScripts && (
                <GlobalHelperManager
                  scripts={data.globalHelperScripts}
                  busy={regexBusy || !!data.panelPreview}
                  onImport={importGlobalHelpers}
                  onToggle={({ id, index }, enabled) => void runScriptMutation(async () => {
                    if (await callTool('story_app_toggle_global_helper', { id, index, enabled })) {
                      setStatusMsg(enabled ? 'Global helper enabled.' : 'Global helper disabled.');
                    }
                  })}
                  onDelete={({ id, index }) => void runScriptMutation(async () => {
                    if (await callTool('story_app_delete_global_helper', { id, index })) setStatusMsg('Global helper removed.');
                  })}
                />
              )}
            </div>
          )}

          {tab === 'lorebooks' && (
            <div className="card-box">
              <div className="row">
                <strong>World Info / Lorebooks</strong>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={Boolean(pendingSend)}
                    title="Open Windows native file dialog to import one or many World Info JSON files directly from PC disk (no size limit)"
                    onClick={() => void handleBrowseLocalFile('lorebook', { multiSelect: true })}
                  >
                    🖥️ Browse PC File
                  </button>
                  <label className="btn btn-primary">
                    + Import JSON
                    <input type="file" accept=".json" multiple hidden onChange={handleLorebookUpload} />
                  </label>
                </div>
              </div>
              <WorldInfoGlobalPanel
                settings={resolveWorldInfoGlobalSettings(data.config.worldInfoSettings)}
                lorebooks={data.lorebooks}
                activeGlobalIds={data.config.activeLorebookIds ?? []}
                activeChatIds={data.activeChatLorebookIds ?? []}
                hasActiveChat={Boolean(activeCard)}
                wiBudgetOverflow={Boolean(tokenReport?.wiBudgetOverflow)}
                busy={Boolean(pendingSend)}
                onUpdateSettings={(patch) =>
                  void callTool('story_app_update_config', { worldInfoSettings: patch }).then(() =>
                    void refreshTokenReport(),
                  )
                }
                onUpdateGlobalBooks={(ids) =>
                  void callTool('story_app_update_config', { activeLorebookIds: ids }).then(() =>
                    void refreshTokenReport(),
                  )
                }
                onUpdateChatBooks={(ids) =>
                  void callTool('story_app_set_chat_lorebooks', { lorebookIds: ids }).then(() =>
                    void refreshTokenReport(),
                  )
                }
                onMergeBooks={async (bookIds, name, activate) => {
                  const ok = await callTool('story_app_merge_lorebooks', { bookIds, name, activate });
                  if (ok) {
                    setStatusMsg(`Merged ${bookIds.length} lorebooks into "${name}"`);
                    void refreshTokenReport();
                  }
                  return Boolean(ok);
                }}
              />
              {activeCard && activeCard.hasEmbeddedLorebook && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <button
                    type="button"
                    className="section-header"
                    aria-expanded={showEmbeddedLore}
                    disabled={activeEmbeddedEdit?.locked}
                    onClick={() => {
                      setShowEmbeddedLore(value => !value);
                      setEditingEmbeddedLore(null);
                    }}
                  >
                    <span>
                      {showEmbeddedLore ? '▾' : '▸'} Embedded Lorebook: {activeCard.embeddedLorebookName || activeCard.name}
                    </span>
                    <span className="muted">
                      {(activeCard.embeddedLorebookEntries ?? []).filter((e) => e.enabled).length}/{activeCard.embeddedLorebookCount}
                    </span>
                  </button>
                  {showEmbeddedLore && (() => {
                    const q = embeddedLoreSearch.trim().toLowerCase();
                    const allSorted = sortEntriesByOrder(activeCard.embeddedLorebookEntries ?? []);
                    const filteredEmbedded = q
                      ? allSorted.filter((entry) => {
                          if ((entry.comment || '').toLowerCase().includes(q)) return true;
                          if ((entry.outletName || '').toLowerCase().includes(q)) return true;
                          if (entry.keys.some((k) => k.toLowerCase().includes(q))) return true;
                          if ((entry.contentPreview || '').toLowerCase().includes(q)) return true;
                          return false;
                        })
                      : allSorted;
                    return (
                    <div className="st-prompt-list">
                      <div style={{ padding: '4px 6px', display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          className="input"
                          style={{ flex: 1, fontSize: 12, padding: '4px 8px' }}
                          placeholder="🔍 Search embedded entries (title, keywords, outlet, content)…"
                          value={embeddedLoreSearch}
                          onChange={(e) => setEmbeddedLoreSearch(e.target.value)}
                        />
                        {embeddedLoreSearch && (
                          <span className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                            {filteredEmbedded.length}/{allSorted.length}
                          </span>
                        )}
                      </div>
                      {filteredEmbedded.map((entry, _eIdx, sortedList) => {
                        const entryKey = entry.entryKey ?? entry.uid;
                        const entryName = entry.comment || `Entry #${entry.uid}`;
                        const selected = activeEmbeddedEdit?.entryKey === entryKey;
                        const target = { embeddedCardId: activeCard.id, entryKey };
                        const canDrag = !activeEmbeddedEdit && !Boolean(pendingSend);
                        const isDropTarget = embeddedDropKey === entryKey && embeddedDragKey !== entryKey;
                        const posBadge = formatPositionBadge(entry.position, entry.depth, entry.outletName);
                        return (
                          <div
                            key={entryKey}
                            draggable={canDrag}
                            onDragStart={(e) => {
                              if (!canDrag) return;
                              setEmbeddedDragKey(entryKey);
                              e.dataTransfer.effectAllowed = 'move';
                            }}
                            onDragOver={(e) => {
                              if (!canDrag) return;
                              e.preventDefault();
                              setEmbeddedDropKey(entryKey);
                            }}
                            onDragLeave={() => {
                              if (embeddedDropKey === entryKey) setEmbeddedDropKey(null);
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              const fromKey = embeddedDragKey;
                              setEmbeddedDragKey(null);
                              setEmbeddedDropKey(null);
                              if (!fromKey || fromKey === entryKey) return;
                              const keys = sortedList.map((x) => x.entryKey ?? x.uid);
                              const fromIdx = keys.indexOf(fromKey);
                              const toIdx = keys.indexOf(entryKey);
                              if (fromIdx < 0 || toIdx < 0) return;
                              const next = [...keys];
                              const [moved] = next.splice(fromIdx, 1);
                              next.splice(toIdx, 0, moved);
                              void callTool('story_app_reorder_worldbook_entries', {
                                cardId: activeCard.id,
                                orderedKeys: next,
                                movedKey: fromKey,
                              }).then((ok) => {
                                if (ok) setStatusMsg('Reordered embedded World Info entries');
                              });
                            }}
                            onDragEnd={() => {
                              setEmbeddedDragKey(null);
                              setEmbeddedDropKey(null);
                            }}
                          >
                            <div className={`st-prompt-row${entry.enabled ? '' : ' disabled'}${isDropTarget ? ' st-drop-target' : ''}`}>
                              <button
                                type="button"
                                className="st-prompt-left worldbook-disclosure"
                                aria-label={`${selected ? 'Collapse' : 'Edit'} ${entryName}`}
                                aria-expanded={selected}
                                aria-controls={selected ? embeddedEditorId : undefined}
                                disabled={activeEmbeddedEdit?.locked}
                                onClick={() => setEditingEmbeddedLore(current => {
                                  if (current?.cardId === activeCard.id && current.locked) return current;
                                  return selected ? null : { cardId: activeCard.id, entryKey, locked: false };
                                })}
                              >
                                {canDrag && <span className="st-drag-handle" title="Drag to reorder">⋮⋮</span>}
                                <span
                                  className={!entry.enabled ? 'wi-dot off' : entry.constant ? 'wi-dot blue' : 'wi-dot green'}
                                  title={!entry.enabled ? 'Disabled' : entry.constant ? 'Constant (Blue)' : 'Keyword (Green)'}
                                />
                                <span className="worldbook-disclosure-text">
                                  <span className="st-prompt-name" title={entryName}>{entryName}</span>
                                  <span className="muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    Ord {entry.order} · {entry.constant ? 'Constant' : `Keys: ${entry.keys.slice(0, 4).join(', ') || 'None'}`}
                                  </span>
                                </span>
                              </button>
                              <div className="st-prompt-right" style={{ gap: 5 }}>
                                <span className="badge">{posBadge}</span>
                                {entry.tokens !== undefined && (
                                  <span className="badge st-wi-tok">{formatTokenCount(entry.tokens)}</span>
                                )}
                                <label className="st-switch">
                                  <input
                                    type="checkbox"
                                    aria-label={`Enable entry ${entryName}`}
                                    checked={entry.enabled}
                                    disabled={selected}
                                    onChange={event => callTool('story_app_toggle_card_lore_entry', {
                                      cardId: activeCard.id, uid: entry.uid, entryKey, enabled: event.currentTarget.checked,
                                    })}
                                  />
                                  <span className="st-slider" />
                                </label>
                              </div>
                            </div>
                            {selected && (
                              <EmbeddedWorldbookEntryEditor
                                key={`${activeCard.id}:${entryKey}`}
                                id={embeddedEditorId}
                                entryKey={entryKey}
                                outletNames={data.outletNames ?? []}
                                load={() => loadEditableWorldbook(target)}
                                save={(document, revision) => saveEmbeddedWorldbookEntry(activeCard, entryKey, document, revision)}
                                onClose={() => setEditingEmbeddedLore(null)}
                                onDraftStateChange={locked => setEditingEmbeddedLore(current => current?.cardId === activeCard.id &&
                                  current.entryKey === entryKey && current.locked !== locked ? { ...current, locked } : current)}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                    );
                  })()}
                </div>
              )}

              {data.lorebooks.length === 0 && !activeCard?.hasEmbeddedLorebook && (
                <div className="muted">No external World Info imported yet (character-embedded character_book lore activates automatically).</div>
              )}
              {data.lorebooks.map((book) => {
                const active = data.config.activeLorebookIds.includes(book.id);
                return (
                  <ExternalWorldbookEditor
                    key={book.id}
                    bookName={book.name}
                    summary={`${book.entryCount} entries · ${book.constantCount} constant · Depth ${book.scanDepth}`}
                    active={active}
                    open={openExternalBookId === book.id}
                    outletNames={data.outletNames ?? []}
                    onToggle={() => setOpenExternalBookId(id => id === book.id ? null : book.id)}
                    load={() => loadEditableWorldbook({ bookId: book.id })}
                    save={(document, revision) => saveExternalWorldbook(book, document, revision)}
                  >
                    <label className="st-switch">
                      <input
                        type="checkbox"
                        aria-label={`Enable World Info ${book.name}`}
                        checked={active}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...data.config.activeLorebookIds, book.id]
                            : data.config.activeLorebookIds.filter((x) => x !== book.id);
                          callTool('story_app_update_config', { activeLorebookIds: next });
                        }}
                      />
                      <span className="st-slider" />
                    </label>
                    <button
                      className="btn btn-danger"
                      onClick={() => callTool('story_app_delete_asset', { kind: 'lorebook', id: book.id })}
                    >
                      Del
                    </button>
                  </ExternalWorldbookEditor>
                );
              })}
            </div>
          )}

          {tab === 'connections' && (
            <ConnectionsPanel
              profiles={connectionProfiles}
              activeProfileId={activeConnectionProfileId}
              busy={Boolean(pendingSend)}
              onSaveProfiles={async (nextProfiles, nextActive) => {
                await callTool('story_app_update_config', {
                  connectionProfiles: nextProfiles,
                  ...(nextActive ? { activeConnectionProfileId: nextActive } : {}),
                });
              }}
              onSelectActive={async (profileId) => {
                const ok = await callTool('story_app_update_config', {
                  activeConnectionProfileId: profileId,
                });
                const chosen = connectionProfiles.find((p) => p.id === profileId);
                if (ok && chosen) {
                  setStatusMsg(`Main RP Generator set to "${chosen.name}"`);
                }
              }}
              onFetchModels={async (profile) => {
                const app = appRef.current;
                if (!app) throw new Error('Panel not connected');
                const res = await callAppTool(app, 'story_app_fetch_profile_models', { profile });
                if (res?.isError) {
                  throw new Error(res.content?.find((c) => c.type === 'text')?.text || 'Failed to fetch models');
                }
                const sc = res?.structuredContent as { models?: string[] } | undefined;
                return sc?.models ?? [];
              }}
              onTestConnection={async (profile) => {
                const app = appRef.current;
                if (!app) throw new Error('Panel not connected');
                const res = await callAppTool(
                  app,
                  'story_app_test_connection',
                  { profile },
                  { timeout: 120_000 },
                );
                const sc = res?.structuredContent as
                  | {
                      ok?: boolean;
                      message?: string;
                      latencyMs?: number;
                      model?: string;
                      serviceTier?: string;
                      httpStatus?: number;
                    }
                  | undefined;
                return {
                  ok: Boolean(sc?.ok),
                  message: sc?.message || res?.content?.find((c) => c.type === 'text')?.text || 'No response',
                  latencyMs: sc?.latencyMs,
                  model: sc?.model,
                  serviceTier: sc?.serviceTier,
                  httpStatus: sc?.httpStatus,
                };
              }}
            />
          )}

          {tab === 'memory' && (() => {
            const tableDbEnabled = Boolean(data.tableDbStatus?.config.enabled);
            const plotActive = Boolean(data.tableDbStatus?.plotPlannerEffectivelyActive);

            const updateTableDbConfig = async (payload: Record<string, unknown>, msg?: string) => {
              const app = appRef.current;
              if (!app) return;
              const res = await callAppTool(app, 'story_app_update_table_db_config', payload);
              const sc = res?.structuredContent as
                | { tableDbStatus?: TableDatabaseStatusSummary; analyzerStatus?: AnalyzerStatusSummary }
                | undefined;
              if (sc?.tableDbStatus || sc?.analyzerStatus) {
                setData((prev) =>
                  prev
                    ? {
                        ...prev,
                        ...(sc.tableDbStatus ? { tableDbStatus: sc.tableDbStatus } : {}),
                        ...(sc.analyzerStatus ? { analyzerStatus: sc.analyzerStatus } : {}),
                        ...(payload.enableDirectorMode ? { config: { ...prev.config, directorMode: true } } : {}),
                      }
                    : prev,
                );
              }
              setStatusMsg(msg || (res?.isError ? 'Failed to save configuration' : 'Memory / Planner settings saved'));
            };

            return (
              <>
                <div className="card-box" style={{ padding: '8px 10px' }}>
                  <div className="row-actions" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <button
                      className={`btn btn-xs ${memorySubTab === 'lore_notebook' ? 'btn-primary' : ''}`}
                      onClick={() => setMemorySubTab('lore_notebook')}
                    >
                      📓 AI Lore Notebook{aiLoreNotebookConfig.enabled ? ' ●' : ''}
                    </button>
                    <button
                      className={`btn btn-xs ${memorySubTab === 'table_db' ? 'btn-primary' : ''}`}
                      onClick={() => {
                        setMemorySubTab('table_db');
                        const app = appRef.current;
                        if (app) {
                          void callAppTool(app, 'story_app_get_table_db_status', {}).then((res) => {
                            const sc = res?.structuredContent as { tableDbStatus?: TableDatabaseStatusSummary } | undefined;
                            if (sc?.tableDbStatus) {
                              setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                            }
                          });
                        }
                      }}
                    >
                      🗄️ Table Database{tableDbEnabled ? ' ●' : ''}
                    </button>
                    <button
                      className={`btn btn-xs ${memorySubTab === 'plot_planner' ? 'btn-primary' : ''}`}
                      onClick={() => {
                        setMemorySubTab('plot_planner');
                        const app = appRef.current;
                        if (app && !data.tableDbStatus) {
                          void callAppTool(app, 'story_app_get_table_db_status', {}).then((res) => {
                            const sc = res?.structuredContent as { tableDbStatus?: TableDatabaseStatusSummary } | undefined;
                            if (sc?.tableDbStatus) {
                              setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                            }
                          });
                        }
                      }}
                    >
                      🎬 Plot Planner (QRF){plotActive ? ' ●' : ''}
                    </button>
                  </div>
                  <div className="muted" style={{ marginTop: 6, fontSize: 11.5 }}>
                    Chat history length is controlled strictly by <strong>Context Size (tokens)</strong> in Presets and manual <code>/hide</code> state.
                  </div>
                </div>

                {memorySubTab === 'lore_notebook' ? (
                  <AiLoreNotebookPanel
                    config={aiLoreNotebookConfig}
                    notebook={data.branchLoreNotebook ?? { content: '' }}
                    webSearchEnabled={Boolean(chatCompletionSettings.enableWebSearch)}
                    busy={Boolean(pendingSend)}
                    onUpdateConfig={async (patch) => {
                      await callTool('story_app_update_config', { aiLoreNotebook: patch });
                      setStatusMsg('AI Lore Notebook settings saved');
                      void refreshTokenReport();
                    }}
                    onSaveContent={async (content) => {
                      await callTool('story_app_save_lore_notebook', { content });
                      setStatusMsg(content.trim() ? 'AI Lore Notebook saved' : 'AI Lore Notebook cleared');
                      void refreshTokenReport();
                    }}
                  />
                ) : (
                  <TableDatabaseSettings
                    mode={memorySubTab}
                  status={data.tableDbStatus}
                  onSaveConfig={(payload) => updateTableDbConfig(payload)}
                  onRunFill={async (targetSheetKeys) => {
                    if (pendingSend) {
                      setStatusMsg('A story reply is generating; wait for it to finish before running a manual table update');
                      return;
                    }
                    const app = appRef.current;
                    if (!app) return;
                    const res = await callAppTool(
                      app,
                      'story_app_run_table_db',
                      { ...(targetSheetKeys ? { targetSheetKeys } : {}) },
                      { timeout: 185_000 },
                    );
                    const sc = res?.structuredContent as
                      | {
                          result?: {
                            ok?: boolean;
                            mode?: string;
                            summary?: string;
                            triggerPlaceholder?: string;
                          };
                          tableDbStatus?: TableDatabaseStatusSummary;
                        }
                      | undefined;
                    if (sc?.tableDbStatus) {
                      setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                    }
                    if (sc?.result?.ok && sc.result.mode === 'subagent' && sc.result.triggerPlaceholder) {
                      try {
                        await app.sendMessage({
                          role: 'user',
                          content: [{ type: 'text', text: sc.result.triggerPlaceholder }],
                        });
                      } catch {
                        // fallback: user can trigger manually
                      }
                    }
                    setStatusMsg(sc?.result?.summary || 'Table update triggered');
                  }}
                  onMutateRow={async (payload) => {
                    const app = appRef.current;
                    if (!app) return;
                    const res = await callAppTool(app, 'story_app_mutate_table_db_row', payload);
                    const sc = res?.structuredContent as
                      | { result?: { message?: string }; tableDbStatus?: TableDatabaseStatusSummary }
                      | undefined;
                    if (sc?.tableDbStatus) {
                      setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                    }
                    setStatusMsg(sc?.result?.message || 'Table updated');
                  }}
                  onImportTemplate={async (payload) => {
                    const app = appRef.current;
                    if (!app) return false;
                    const res = await callAppTool(app, 'story_app_import_table_db_template', payload);
                    const sc = res?.structuredContent as
                      | { result?: { ok?: boolean; templateName?: string; error?: string }; tableDbStatus?: TableDatabaseStatusSummary }
                      | undefined;
                    if (sc?.tableDbStatus) {
                      setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                    }
                    const ok = Boolean(!res?.isError && sc?.result?.ok);
                    setStatusMsg(
                      ok
                        ? `Template applied: ${sc?.result?.templateName}`
                        : (sc?.result?.error || 'Failed to import template'),
                    );
                    return ok;
                  }}
                  onExportTemplate={async (includeDataRows) => {
                    const app = appRef.current;
                    if (!app) return null;
                    const res = await callAppTool(app, 'story_app_export_table_db_template', { includeDataRows });
                    const sc = res?.structuredContent as { json?: string } | undefined;
                    setStatusMsg('Exported shujuku-compatible template JSON');
                    return sc?.json ?? null;
                  }}
                  onRefresh={async () => {
                    const app = appRef.current;
                    if (!app) return;
                    const res = await callAppTool(app, 'story_app_get_table_db_status', {});
                    const sc = res?.structuredContent as { tableDbStatus?: TableDatabaseStatusSummary } | undefined;
                    if (sc?.tableDbStatus) {
                      setData((prev) => (prev ? { ...prev, tableDbStatus: sc.tableDbStatus } : prev));
                    }
                  }}
                />
                )}
              </>
            );
          })()}

          {tab === 'state' && (() => {
            const sf = settingsFilter.trim().toLowerCase();
            const showSection = (keywords: string) => !sf || keywords.includes(sf);
            return (
            <>
              <div className="card-box" style={{ padding: '6px 10px' }}>
                <div className="row" style={{ gap: 6 }}>
                  <input
                    className="input"
                    style={{ flex: 1, fontSize: 12 }}
                    placeholder="🔍 Filter settings (theme, font, layout, colors, author's note, director, regex, IM, MVU)…"
                    value={settingsFilter}
                    onChange={(e) => setSettingsFilter(e.target.value)}
                  />
                  {settingsFilter && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => setSettingsFilter('')}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {showSection('appearance layout theme newspaper gazette broadsheet card drop caps font size scale color prose dialogue thought css studio format bar thinking') && (
              <div className="card-box">
                <div className="row">
                  <strong>Appearance &amp; Layout</strong>
                  <button
                    className="btn btn-xs"
                    onClick={() => {
                      setDraftUiScale(null);
                      setDraftFontSize(null);
                      setDraftLineHeight(null);
                      callTool('story_app_update_config', {
                        uiScale: 100,
                        proseFontSize: 14,
                        proseLineHeight: 1.7,
                        maxReadingWidth: 0,
                        fontFamily: 'gazette_serif',
                        chatLayoutMode: 'broadsheet',
                        dropCaps: true,
                        showFormatBar: false,
                      });
                    }}
                  >
                    Reset Defaults
                  </button>
                </div>
                <div className="row">
                  <span className="muted">Reading Layout Style</span>
                  <div style={{ display: 'inline-flex', gap: 4 }}>
                    <button
                      type="button"
                      className={`btn btn-xs${chatLayoutMode === 'broadsheet' ? ' btn-primary' : ''}`}
                      onClick={() => callTool('story_app_update_config', { chatLayoutMode: 'broadsheet' })}
                    >
                      📰 Novel Broadsheet
                    </button>
                    <button
                      type="button"
                      className={`btn btn-xs${chatLayoutMode === 'card' ? ' btn-primary' : ''}`}
                      onClick={() => callTool('story_app_update_config', { chatLayoutMode: 'card' })}
                    >
                      🃏 Card View
                    </button>
                  </div>
                </div>
                <div className="row">
                  <span className="muted">Editorial Drop-Caps (Opening Paragraph)</span>
                  <label className="st-switch">
                    <input
                      type="checkbox"
                      checked={dropCapsEnabled}
                      onChange={(e) =>
                        callTool('story_app_update_config', { dropCaps: e.target.checked })
                      }
                    />
                    <span className="st-slider" />
                  </label>
                </div>
                <div className="row">
                  <span className="muted">Compact Formatting Bar (&quot; &quot; / * * above input)</span>
                  <label className="st-switch">
                    <input
                      type="checkbox"
                      checked={showFormatBar}
                      onChange={(e) =>
                        callTool('story_app_update_config', { showFormatBar: e.target.checked })
                      }
                    />
                    <span className="st-slider" />
                  </label>
                </div>
                <div className="row">
                  <span className="muted">UI Scale: {uiScale}%</span>
                  <input
                    type="range"
                    min={80}
                    max={130}
                    step={5}
                    value={uiScale}
                    onChange={(e) => setDraftUiScale(Number(e.target.value))}
                    onPointerUp={() => {
                      if (draftUiScale !== null) {
                        const val = draftUiScale;
                        setDraftUiScale(null);
                        callTool('story_app_update_config', { uiScale: val });
                      }
                    }}
                    onKeyUp={() => {
                      if (draftUiScale !== null) {
                        const val = draftUiScale;
                        setDraftUiScale(null);
                        callTool('story_app_update_config', { uiScale: val });
                      }
                    }}
                  />
                </div>
                <div className="row">
                  <span className="muted">Prose Font Size: {proseFontSize}px</span>
                  <input
                    type="range"
                    min={12}
                    max={22}
                    step={1}
                    value={proseFontSize}
                    onChange={(e) => setDraftFontSize(Number(e.target.value))}
                    onPointerUp={() => {
                      if (draftFontSize !== null) {
                        const val = draftFontSize;
                        setDraftFontSize(null);
                        callTool('story_app_update_config', { proseFontSize: val });
                      }
                    }}
                    onKeyUp={() => {
                      if (draftFontSize !== null) {
                        const val = draftFontSize;
                        setDraftFontSize(null);
                        callTool('story_app_update_config', { proseFontSize: val });
                      }
                    }}
                  />
                </div>
                <div className="row">
                  <span className="muted">Line Height: {proseLineHeight.toFixed(1)}</span>
                  <input
                    type="range"
                    min={1.4}
                    max={2.2}
                    step={0.1}
                    value={proseLineHeight}
                    onChange={(e) => setDraftLineHeight(Number(Number(e.target.value).toFixed(1)))}
                    onPointerUp={() => {
                      if (draftLineHeight !== null) {
                        const val = draftLineHeight;
                        setDraftLineHeight(null);
                        callTool('story_app_update_config', { proseLineHeight: val });
                      }
                    }}
                    onKeyUp={() => {
                      if (draftLineHeight !== null) {
                        const val = draftLineHeight;
                        setDraftLineHeight(null);
                        callTool('story_app_update_config', { proseLineHeight: val });
                      }
                    }}
                  />
                </div>
                <div className="row">
                  <span className="muted">Show Model Thinking (💭 Thought Process)</span>
                  <label className="st-switch" title="Display collapsible Thought Process bar on assistant messages">
                    <input
                      type="checkbox"
                      checked={data.config.showModelThinking !== false}
                      onChange={(e) =>
                        void callTool('story_app_update_config', {
                          showModelThinking: e.target.checked,
                        })
                      }
                    />
                    <span className="st-slider" />
                  </label>
                </div>
                <div className="row">
                  <span className="muted">Reading Column Width</span>
                  <select
                    className="input"
                    style={{ width: 150 }}
                    value={maxReadingWidth}
                    onChange={(e) =>
                      callTool('story_app_update_config', {
                        maxReadingWidth: Number(e.target.value),
                      })
                    }
                  >
                    <option value={0}>Full Width (Auto)</option>
                    <option value={720}>Narrow (720px)</option>
                    <option value={860}>Standard (860px)</option>
                    <option value={1000}>Wide (1000px)</option>
                  </select>
                </div>
                <div className="row">
                  <span className="muted">Prose Font Family</span>
                  <select
                    className="input"
                    style={{ width: 205 }}
                    value={fontFamilyKey}
                    onChange={(e) =>
                      callTool('story_app_update_config', { fontFamily: e.target.value })
                    }
                  >
                    <option value="gazette_serif">Gazette Broadsheet Serif (Georgia)</option>
                    <option value="clean_sans">Clean Sans (Inter / System)</option>
                    <option value="segoe_ui">Segoe UI</option>
                    <option value="book_serif">Book Serif (Georgia)</option>
                    <option value="literary_serif">Literary Serif (Palatino)</option>
                    <option value="mono">Monospace (Consolas)</option>
                  </select>
                </div>

                <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--ink-border)' }}>
                  <div className="row">
                    <strong style={{ fontSize: 12 }}>Prose &amp; Dialogue Colors</strong>
                    <button
                      type="button"
                      className="btn btn-xs"
                      title="Reset custom colors to automatically follow the active theme's ink palette"
                      onClick={() =>
                        callTool('story_app_update_config', {
                          proseColor: '',
                          dialogueColor: '',
                          thoughtColor: '',
                          thoughtItalic: true,
                          singleQuoteColor: '',
                        })
                      }
                    >
                      Use Theme Ink
                    </button>
                  </div>
                  <div className="appearance-color-grid">
                    <label className="appearance-color-row">
                      <span>Narrator / Plain Prose</span>
                      <input
                        type="color"
                        value={proseColor}
                        onChange={(e) =>
                          callTool('story_app_update_config', { proseColor: e.target.value })
                        }
                      />
                    </label>
                    <label className="appearance-color-row">
                      <span>Spoken Dialogue (&quot;…&quot;)</span>
                      <input
                        type="color"
                        value={dialogueColor}
                        onChange={(e) =>
                          callTool('story_app_update_config', { dialogueColor: e.target.value })
                        }
                      />
                    </label>
                    <label className="appearance-color-row">
                      <span>Thoughts / Actions (*…*)</span>
                      <input
                        type="color"
                        value={thoughtColor}
                        onChange={(e) =>
                          callTool('story_app_update_config', { thoughtColor: e.target.value })
                        }
                      />
                    </label>
                    <label className="appearance-color-row">
                      <span>Single-Quote (&apos;…&apos;)</span>
                      <input
                        type="color"
                        value={singleQuoteColor}
                        onChange={(e) =>
                          callTool('story_app_update_config', { singleQuoteColor: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  <label className="st-setting-check" style={{ marginTop: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={thoughtItalic}
                      onChange={(e) =>
                        callTool('story_app_update_config', { thoughtItalic: e.target.checked })
                      }
                    />
                    <span>Italicize *thoughts / actions*</span>
                  </label>
                </div>

                <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--ink-border)' }}>
                  <UiStudioPanel
                    config={uiStudioConfig}
                    busy={Boolean(pendingSend)}
                    onUpdate={async (patch) => {
                      await callTool('story_app_update_config', { uiStudio: patch });
                      setStatusMsg('UI Studio theme updated');
                    }}
                  />
                </div>
              </div>
              )}

              {showSection('frontend helper scripts mvu variable tree stat_data basic status bar proxy host dom') && needsFrontend && (
                frontend ? (
                  <TavernFrontendHost
                    onApiProxy={handleApiProxy}
                    onExportFile={handleExportFile}
                    chatSlot={data.activeChatSlot}
                    activeGreetingIndex={greetingIndex}
                    frontend={frontend}
                    helperRuntimeReady={runtimeReady}
                    onRestartHelperRuntime={() => {
                      setRuntimeRevision((r) => r + 1);
                      setStatusMsg('Restarted background script runtime');
                    }}
                    statData={data.statData ?? {}}
                    scopedVariables={activeScopedVars}
                    userName={data.config.userName || 'User'}
                    storyTurns={turnsWithCachedStat}
                    regexScripts={data.activeDisplayRegexScripts ?? []}
                    onSendSlashOrMessage={(txt) => sendTextToChat(txt)}
                    onUpdateStatData={handleSilentStatUpdate}
                    onGetWorldbook={handleGetWorldbook}
                    onReplaceWorldbook={handleReplaceWorldbook}
                    onMutateMessages={handleMutateMessages}
                    onScriptError={handleScriptError}
                  />
                ) : (
                  <div className="card-box">
                    <div className="row">
                      <div>
                        <strong>Loading frontend assets &amp; helper scripts</strong>
                        <div className="muted">If it takes too long, click Reload.</div>
                      </div>
                      <button className="btn btn-primary" onClick={() => setFrontendRetry(n => n + 1)}>
                        Reload
                      </button>
                    </div>
                  </div>
                )
              )}

              {showSection('helper script errors') && scriptErrors.length > 0 && (
                <div className="card-box">
                  <details>
                    <summary className="row" style={{ cursor: 'pointer' }}>
                      <strong>⚠️ Helper Script Errors ({scriptErrors.length})</strong>
                      <button
                        className="btn btn-xs"
                        onClick={(e) => {
                          e.preventDefault();
                          setScriptErrors([]);
                        }}
                      >
                        Clear
                      </button>
                    </summary>
                    <div className="muted" style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5 }}>
                      {scriptErrors.map((err, idx) => (
                        <div key={idx} style={{ marginBottom: 4, wordBreak: 'break-word' }}>
                          <code>[{err.at}] {err.scriptName}</code>: {err.message}
                        </div>
                      ))}
                    </div>
                  </details>
                </div>
              )}

              {showSection('mvu variable tree stat_data basic status bar') && (
              <>
              <div className="card-box">
                <div className="row">
                  <strong>MVU Variable Tree (stat_data)</strong>
                  {mvuSchemaCount > 0 && (
                    <span className="badge">MVU Zod Schema Ready ({mvuSchemaCount})</span>
                  )}
                </div>
                <MvuTreeView data={data.statData ?? {}} />
              </div>

              <div className="card-box">
                <strong>Basic Status Bar</strong>
                <div className="muted">Time: {data.sessionState.timeOfDay || 'Unset'} · Location: {data.sessionState.location || 'Unset'}</div>
                <div className="muted">Mood: {data.sessionState.mood || 'Unset'} · Affection: {data.sessionState.affection}</div>
                <div className="muted">Outfit: {data.sessionState.outfit || 'Unset'}</div>
                {data.sessionState.inventory.length > 0 && (
                  <div className="muted">Inventory: {data.sessionState.inventory.join(', ')}</div>
                )}
                {data.sessionState.summary && (
                  <div className="muted">Summary: {data.sessionState.summary}</div>
                )}
              </div>
              </>
              )}

              {showSection('helper scripts proxy external api host dom') && (
              <>
              <label className="card-box proxy-setting">
                <input type="checkbox" checked={Boolean(data.config.allowHostDomHelperMount)}
                  onChange={e => void callTool('story_app_update_config', { allowHostDomHelperMount: e.currentTarget.checked })} />
                Allow helper scripts to mount interactive panels below chat (global; enable only for trusted scripts)
              </label>

              <label className="card-box proxy-setting">
                <input type="checkbox" checked={pendingProxySetting ?? Boolean(data.config.allowExternalApiProxy)}
                  disabled={pendingProxySetting !== null}
                  onChange={async e => {
                    const enabled = e.currentTarget.checked;
                    setPendingProxySetting(enabled);
                    try { await callTool('story_app_update_config', { allowExternalApiProxy: enabled }); }
                    finally { setPendingProxySetting(null); }
                  }} />
                Allow card scripts to proxy custom external model APIs (uses only endpoints you configure inside cards; does not use AGY quota)
              </label>
              </>
              )}

              {showSection('periodic analyzer dynamic archive memory') && (
              <PeriodicAnalyzerSettings
                status={data.analyzerStatus}
                onSaveConfig={async (payload) => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_update_analyzer_config', payload);
                  const sc = res?.structuredContent as
                    | { analyzerStatus?: AnalyzerStatusSummary; tableDbStatus?: TableDatabaseStatusSummary }
                    | undefined;
                  if (sc?.analyzerStatus || sc?.tableDbStatus) {
                    setData((prev) =>
                      prev
                        ? {
                            ...prev,
                            ...(sc.analyzerStatus ? { analyzerStatus: sc.analyzerStatus } : {}),
                            ...(sc.tableDbStatus ? { tableDbStatus: sc.tableDbStatus } : {}),
                          }
                        : prev,
                    );
                  }
                  setStatusMsg(res?.isError ? 'Failed to save periodic analyzer settings' : 'Periodic analyzer settings saved');
                }}
                onRunTasks={async (params) => {
                  if (pendingSend) {
                    setStatusMsg('A story reply is generating; wait for it to finish before triggering background analysis');
                    return;
                  }
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(
                    app,
                    'story_app_run_analyzer',
                    params as Record<string, unknown>,
                    { timeout: 185_000 },
                  );
                  const sc = res?.structuredContent as
                    | {
                        result?: {
                          ok?: boolean;
                          mode?: string;
                          summary?: string;
                          triggerPlaceholder?: string;
                        };
                        analyzerStatus?: AnalyzerStatusSummary;
                      }
                    | undefined;
                  if (sc?.analyzerStatus) {
                    setData((prev) => (prev ? { ...prev, analyzerStatus: sc.analyzerStatus } : prev));
                  }
                  if (sc?.result?.ok && sc.result.mode === 'subagent' && sc.result.triggerPlaceholder) {
                    try {
                      await app.sendMessage({
                        role: 'user',
                        content: [{ type: 'text', text: sc.result.triggerPlaceholder }],
                      });
                      setStatusMsg(sc.result.summary || 'Triggered subagent background archive analysis');
                    } catch {
                      setStatusMsg(
                        `${sc.result.summary || 'Subagent task queued'} (send in main chat: ${sc.result.triggerPlaceholder})`,
                      );
                    }
                  } else {
                    setStatusMsg(sc?.result?.summary || (res?.isError ? 'Analyzer run failed' : 'Analyzer run completed'));
                  }
                }}
                onRollback={async () => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_rollback_analyzer', {});
                  const sc = res?.structuredContent as
                    | { analyzerStatus?: AnalyzerStatusSummary }
                    | undefined;
                  if (sc?.analyzerStatus) {
                    setData((prev) => (prev ? { ...prev, analyzerStatus: sc.analyzerStatus } : prev));
                  }
                  setStatusMsg(res?.isError ? 'Rollback failed: no snapshot available' : 'Rolled back to previous archive snapshot');
                }}
                onFetchModels={async (params) => {
                  const app = appRef.current;
                  if (!app) return [];
                  const res = await callAppTool(
                    app,
                    'story_app_fetch_analyzer_models',
                    params as Record<string, unknown>,
                    { timeout: 35_000 },
                  );
                  const sc = res?.structuredContent as
                    | { ok?: boolean; models?: string[]; error?: string }
                    | undefined;
                  setStatusMsg(
                    sc?.ok
                      ? `Fetched ${sc.models?.length ?? 0} available models`
                      : `Failed to fetch models: ${sc?.error || 'check URL and API key'}`,
                  );
                  return sc?.models ?? [];
                }}
                onUpdateEntry={async (params) => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(
                    app,
                    'story_app_update_analyzer_entry',
                    params as Record<string, unknown>,
                  );
                  const sc = res?.structuredContent as
                    | { analyzerStatus?: AnalyzerStatusSummary }
                    | undefined;
                  if (sc?.analyzerStatus) {
                    setData((prev) => (prev ? { ...prev, analyzerStatus: sc.analyzerStatus } : prev));
                  }
                  setStatusMsg(params.deleteEntry ? 'Deleted dynamic archive entry' : 'Updated dynamic archive entry');
                }}
                onRefresh={async () => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_get_analyzer_status', {});
                  const sc = res?.structuredContent as
                    | { analyzerStatus?: AnalyzerStatusSummary }
                    | undefined;
                  if (sc?.analyzerStatus) {
                    setData((prev) => (prev ? { ...prev, analyzerStatus: sc.analyzerStatus } : prev));
                  }
                }}
                onEnableTableDb={async () => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_update_table_db_config', {
                    tableDatabase: { enabled: true },
                  });
                  const sc = res?.structuredContent as
                    | { tableDbStatus?: TableDatabaseStatusSummary; analyzerStatus?: AnalyzerStatusSummary }
                    | undefined;
                  if (sc?.tableDbStatus || sc?.analyzerStatus) {
                    setData((prev) =>
                      prev
                        ? {
                            ...prev,
                            ...(sc.tableDbStatus ? { tableDbStatus: sc.tableDbStatus } : {}),
                            ...(sc.analyzerStatus ? { analyzerStatus: sc.analyzerStatus } : {}),
                          }
                        : prev,
                    );
                  }
                  setStatusMsg('Enabled Table Database');
                }}
              />
              )}

              {showSection('sensitive word filter censor') && (
              <SensitiveFilterSettings
                config={data.config.sensitiveWordFilter}
                onSave={async (patch, toast) => {
                  const ok = await callTool('story_app_update_config', {
                    sensitiveWordFilter: patch,
                  });
                  if (ok && toast) {
                    setStatusMsg(toast);
                  }
                }}
                onPreview={async (text, draftConfig) => {
                  const app = appRef.current;
                  if (!app) return null;
                  const res = await callAppTool(app, 'story_app_preview_sensitive_filter', {
                    text,
                    config: draftConfig,
                  });
                  const sc = res?.structuredContent as SensitiveFilterPreviewResult | undefined;
                  return sc ?? null;
                }}
              />
              )}

              {showSection('prompt padding') && (
              <PromptPaddingSettings
                config={data.config.promptPadding}
                onSave={async (patch, toast) => {
                  const ok = await callTool('story_app_update_config', {
                    promptPadding: patch,
                  });
                  if (ok && toast) {
                    setStatusMsg(toast);
                  }
                }}
                onPreview={async (draftConfig) => {
                  const app = appRef.current;
                  if (!app) return null;
                  const res = await callAppTool(app, 'story_app_preview_prompt_padding', {
                    config: draftConfig,
                  });
                  const sc = res?.structuredContent as PromptPaddingPreviewResult | undefined;
                  return sc ?? null;
                }}
              />
              )}

              {showSection('im bridge telegram discord external chat') && (
              <ImBridgeSettings
                config={data.config.imBridge}
                status={data.imBridgeStatus}
                onSave={async (payload) => {
                  const ok = await callTool('story_app_update_im_bridge', payload as Record<string, unknown>);
                  if (ok) {
                    setStatusMsg('External IM Bridge settings saved');
                  }
                }}
                onTestSend={async () => {
                  const app = appRef.current;
                  if (!app) return;
                  const res = await callAppTool(app, 'story_app_im_test_send', {});
                  const sc = res?.structuredContent as
                    | { ok?: boolean; detail?: string; imBridgeStatus?: ImBridgeStatusSummary }
                    | undefined;
                  if (sc?.imBridgeStatus) {
                    setData((prev) => (prev ? { ...prev, imBridgeStatus: sc.imBridgeStatus } : prev));
                  }
                  setStatusMsg(sc?.detail ? `IM Test: ${sc.detail}` : res?.isError ? 'IM test send failed' : 'IM test message sent');
                }}
              />
              )}

              {showSection("author's note authors note pacing injection") && (
              <div className="card-box">
                <div className="row">
                  <strong>Author&apos;s Note</strong>
                  <label className="st-switch">
                    <input
                      type="checkbox"
                      checked={Boolean(data.config.authorsNoteEnabled)}
                      onChange={(e) =>
                        callTool('story_app_update_config', {
                          authorsNoteEnabled: e.target.checked,
                        })
                      }
                    />
                    <span className="st-slider" />
                  </label>
                </div>
                <div className="muted">
                  Inject short-term direction or style guidance without editing character cards or presets (appended at the end of chat history; supports macros and EJS).
                </div>
                <textarea
                  className="textarea"
                  placeholder="e.g., Keep the pacing warm and relaxed over the next few turns, focusing on sensory details and subtle expressions..."
                  value={authorsNoteDraft}
                  onChange={(e) => setAuthorsNoteDraft(e.target.value)}
                  onBlur={() =>
                    callTool('story_app_update_config', { authorsNote: authorsNoteDraft })
                  }
                />
              </div>
              )}

              {showSection('rendering world info regex xml tags visible messages cooldown') && (
              <div className="card-box">
                <strong>Rendering &amp; World Info Settings</strong>
                <div className="row">
                  <span className="muted">Enable Preset / Card Regex formatting (saved)</span>
                  <label className="st-switch">
                    <input
                      type="checkbox"
                      checked={enableRegexBeautify}
                      onChange={(e) =>
                        callTool('story_app_update_config', {
                          enableRegexBeautify: e.target.checked,
                        })
                      }
                    />
                    <span className="st-slider" />
                  </label>
                </div>
                <div className="row">
                  <div>
                    <div>Unmatched Custom Tag Fallback</div>
                    <div className="muted">
                      Author regex scripts always run first; this fallback applies only to custom XML tags left unmatched by any regex.
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 130, flexShrink: 0 }}
                    value={unknownTagMode}
                    onChange={(e) =>
                      callTool('story_app_update_config', {
                        unknownTagMode: e.target.value as 'fold' | 'keep' | 'hide',
                      })
                    }
                  >
                    <option value="fold">Auto-Fold (Recommended)</option>
                    <option value="keep">Keep Raw</option>
                    <option value="hide">Hide Silently</option>
                  </select>
                </div>
                <div className="row">
                  <span className="muted">Initial visible messages (also step size for loading earlier messages)</span>
                  <input
                    type="number"
                    className="input"
                    style={{ width: 72 }}
                    min={2}
                    max={200}
                    step={1}
                    value={visibleFloorLimitDraft}
                    onChange={(e) => setVisibleFloorLimitDraft(e.target.value)}
                    onBlur={() => {
                      const v = parseInt(visibleFloorLimitDraft, 10);
                      if (Number.isFinite(v)) {
                        const clamped = Math.max(2, Math.min(200, v));
                        setVisibleFloorLimitDraft(String(clamped));
                        if (clamped !== visibleFloorLimit) {
                          callTool('story_app_update_config', { visibleFloorLimit: clamped });
                        }
                      } else {
                        setVisibleFloorLimitDraft(String(visibleFloorLimit));
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                  />
                </div>
                <div className="row">
                  <span className="muted">World Info trigger cooldown turns (0 = trigger every match)</span>
                  <input
                    type="number"
                    className="input"
                    style={{ width: 72 }}
                    min={0}
                    max={50}
                    value={data.config.cooldownTurns}
                    onChange={(e) =>
                      callTool('story_app_update_config', {
                        cooldownTurns: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                  />
                </div>
              </div>
              )}

              {showSection('chat branches saves jsonl import') && activeCard && (data.chatSlots?.length ?? 0) > 0 && (
                <div className="card-box">
                  <div className="row">
                    <strong>Chat Branches &amp; Saves ({activeCard.name})</strong>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <label
                        className={`btn btn-xs${pendingSend ? ' is-disabled' : ''}`}
                        title="Import a SillyTavern .jsonl chat export into a new branch"
                      >
                        Import SillyTavern .jsonl
                        <input
                          type="file"
                          accept=".jsonl,application/x-ndjson,text/plain"
                          disabled={Boolean(pendingSend)}
                          style={{ display: 'none' }}
                          onChange={handleImportChatHistory}
                        />
                      </label>
                      <button
                        className="btn btn-xs btn-primary"
                        disabled={Boolean(pendingSend)}
                        onClick={async () => {
                          await callTool('story_app_new_chat_slot', {});
                          setStatusMsg('Started a new branch (previous branches preserved)');
                        }}
                      >
                        + New Branch
                      </button>
                    </div>
                  </div>
                  {(data.chatSlots ?? []).map((slot) => {
                    const isCurrent = (data.activeChatSlot || 'default') === slot.slotId;
                    return (
                      <div key={slot.slotId} className="row">
                        <span className={isCurrent ? '' : 'muted'}>
                          {isCurrent ? '● ' : ''}
                          {slot.label}
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {!isCurrent && (
                            <button
                              className="btn btn-xs"
                              disabled={Boolean(pendingSend)}
                              onClick={() =>
                                callTool('story_app_switch_chat_slot', { slotId: slot.slotId })
                              }
                            >
                              Switch
                            </button>
                          )}
                          {slot.slotId !== 'default' && (
                            <button
                              className="btn btn-xs btn-danger"
                              onClick={() =>
                                callTool('story_app_delete_chat_slot', { slotId: slot.slotId })
                              }
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {showSection('runtime architecture director mode subagent writer commit stop hook mcp') && (
              <div className="card-box">
                <strong>Runtime Architecture (Single-Window Director Mode)</strong>
                <div className="row">
                  <div>
                    <div>Single-Window Director Mode (Active · Recommended Default Agent + <code>/rp</code>)</div>
                    <div className="muted">
                      Zero main-window pollution; dispatches a fresh writer subagent each turn with cleanly assembled context and disposes it immediately after writing.
                    </div>
                  </div>
                  <span className="mem-badge full" style={{ flexShrink: 0 }}>
                    {data.config.directorSubagentType === 'self'
                      ? 'Built-in self'
                      : data.config.directorSubagentType === 'story-writer-enhanced'
                        ? 'Enhanced Writer'
                        : 'story-writer'}
                  </span>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div>
                    <div>Writer Subagent Type</div>
                    <div className="muted">
                      Defaults to the clean <code>story-writer</code> subagent (no jailbreak, no coding-assistant system prompt interference). Optionally switch to the Enhanced bundle (synced with analyzer) or built-in <code>self</code>.
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 'auto', minWidth: 210, flexShrink: 0 }}
                    value={data.config.directorSubagentType ?? 'story-writer'}
                    disabled={Boolean(pendingSend) || enhancedConfirmBusy || subagentSwitching}
                    onChange={(e) => {
                      void handleSelectDirectorSubagent(e.target.value);
                    }}
                  >
                    <option value="story-writer">story-writer (Default · Clean Isolated)</option>
                    <option value="story-writer-enhanced">Enhanced Subagent (With Jailbreak)</option>
                    <option value="self">Built-in self (Alternative)</option>
                  </select>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div>
                    <div>Subagent Commit Method</div>
                    <div className="muted">
                      Defaults to "Plain-Text Output + Stop Hook Auto-Commit": zero tool calls from the writer subagent — streams prose directly and commits to the side pane via the local Stop hook; or switch back to classic <code>story_commit_turn</code> MCP tool commits.
                    </div>
                  </div>
                  <select
                    className="input"
                    style={{ width: 'auto', minWidth: 210, flexShrink: 0 }}
                    value={data.config.writerCommitMode ?? 'plain_text_stop_hook'}
                    disabled={Boolean(pendingSend)}
                    onChange={async (e) => {
                      const nextMode =
                        e.target.value === 'mcp_tool'
                          ? 'mcp_tool'
                          : 'plain_text_stop_hook';
                      const ok = await callTool('story_app_update_config', {
                        writerCommitMode: nextMode,
                      });
                      setStatusMsg(
                        ok
                          ? nextMode === 'plain_text_stop_hook'
                            ? 'Switched to Plain-Text Output + Stop Hook Auto-Commit (Default · Zero Tool Calls)'
                            : 'Switched to MCP Tool Commit (story_commit_turn)'
                          : 'Failed to switch subagent commit method',
                      );
                    }}
                  >
                    <option value="plain_text_stop_hook">Plain-Text + Stop Hook Auto-Commit (Default)</option>
                    <option value="mcp_tool">MCP Tool Commit (Classic · story_commit_turn)</option>
                  </select>
                </div>
              </div>
              )}
            </>
            );
          })()}

          <div className="status-banner">{statusMsg}</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {manageChatsOpen && activeCard && (
        <ManageChatsModal
          cardName={activeCard.name}
          slots={data.chatSlots ?? []}
          activeSlotId={data.activeChatSlot || 'default'}
          lorebooks={data.lorebooks}
          activeChatLorebookIds={data.activeChatLorebookIds ?? []}
          busy={Boolean(pendingSend)}
          onSwitch={async (slotId) => {
            await callTool('story_app_switch_chat_slot', { slotId });
            setStatusMsg('Switched to selected chat');
            void refreshTokenReport();
          }}
          onRename={async (slotId, name) => {
            await callTool('story_app_rename_chat_slot', { slotId, name });
            setStatusMsg(`Renamed chat to "${name}"`);
          }}
          onDelete={async (slotId) => {
            await callTool('story_app_delete_chat_slot', { slotId });
            setStatusMsg('Deleted chat branch');
            void refreshTokenReport();
          }}
          onNewChat={async () => {
            await callTool('story_app_new_chat_slot', {});
            setStatusMsg('Started a new chat');
            void refreshTokenReport();
          }}
          onUploadJsonl={handleImportChatHistory}
          onBrowsePcJsonl={() => handleBrowseLocalFile('chat', { multiSelect: false })}
          onExportChat={handleExportChat}
          onOpenExportsFolder={openExportsFolder}
          onUpdateChatLorebooks={async (ids) => {
            await callTool('story_app_set_chat_lorebooks', { lorebookIds: ids });
            setStatusMsg(`Updated chat-linked World Info (${ids.length} active)`);
            void refreshTokenReport();
          }}
          onClose={() => setManageChatsOpen(false)}
        />
      )}
      {authorsNoteModalOpen && (
        <div className="st-modal-backdrop" onClick={() => setAuthorsNoteModalOpen(false)}>
          <div className="st-modal-card" style={{ width: 'min(480px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="st-modal-header">
              <strong>📝 Author&apos;s Note</strong>
              <button type="button" className="btn btn-xs" onClick={() => setAuthorsNoteModalOpen(false)}>
                ✕
              </button>
            </div>
            <div className="st-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label className="st-setting-check">
                <input
                  type="checkbox"
                  checked={authorsNoteEnabledDraft}
                  onChange={(e) => setAuthorsNoteEnabledDraft(e.target.checked)}
                />
                <span>Enable Author&apos;s Note injection (supports macros &amp; {'{{outlet::Name}}'})</span>
              </label>
              <textarea
                className="textarea"
                rows={6}
                placeholder="Write short-term pacing, tone, or scene steering instructions..."
                value={anModalDraft}
                onChange={(e) => setAnModalDraft(e.target.value)}
              />
              <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <button type="button" className="btn btn-xs" onClick={() => setAuthorsNoteModalOpen(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  onClick={async () => {
                    const ok = await callTool('story_app_update_config', {
                      authorsNote: anModalDraft,
                      authorsNoteEnabled: authorsNoteEnabledDraft,
                    });
                    if (ok) {
                      setAuthorsNoteModalOpen(false);
                      setStatusMsg("Saved Author's Note");
                      void refreshTokenReport();
                    }
                  }}
                >
                  Save Author&apos;s Note
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {linkingLoreCardId && (() => {
        const targetCard = data.cards.find((c) => c.id === linkingLoreCardId);
        if (!targetCard) return null;
        return (
          <CardLoreLinkModal
            card={targetCard}
            lorebooks={data.lorebooks}
            onSaveLinks={async (cardId, primaryLorebookId, additionalLorebookIds) => {
              const ok = await callTool('story_app_link_card_lorebooks', {
                cardId,
                primaryLorebookId,
                additionalLorebookIds,
              });
              if (ok) {
                setStatusMsg(`Updated linked World Info for ${targetCard.name}`);
                void refreshTokenReport();
              }
              return Boolean(ok);
            }}
            onExtractCardLore={async (cardId, linkAsPrimary) => {
              const ok = await callTool('story_app_extract_card_lore', {
                cardId,
                linkAsPrimary,
              });
              if (ok) {
                setStatusMsg(`Extracted embedded lore from ${targetCard.name}`);
                void refreshTokenReport();
              }
              return Boolean(ok);
            }}
            onClose={() => setLinkingLoreCardId(null)}
          />
        );
      })()}
      {activeWiModalOpen && (
        <ActiveWorldInfoModal
          items={tokenReport?.activeWorldInfo ?? []}
          totalTokens={tokenReport?.worldInfoTokens ?? 0}
          loading={tokenLoading}
          onRefresh={() => void refreshTokenReport()}
          onToggleEntry={handleToggleActiveWiEntry}
          onJumpToEdit={handleJumpToActiveWiEdit}
          onClose={() => setActiveWiModalOpen(false)}
        />
      )}
      {exportToast && (
        <div className="export-toast" role="status">
          <div className="export-toast-info">
            <span className="export-toast-file">✓ Saved: {exportToast.filename}</span>
            <span className="export-toast-path" title={exportToast.savedPath}>
              {exportToast.savedPath}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-xs btn-primary"
            onClick={() => void openExportsFolder()}
          >
            📂 Open Folder
          </button>
          <button
            type="button"
            className="btn btn-xs"
            aria-label="Dismiss export toast"
            onClick={() => setExportToast(null)}
          >
            ✕
          </button>
        </div>
      )}
      {itemizationModal.open && (
        <PromptItemizationModal
          loading={itemizationModal.loading}
          error={itemizationModal.error}
          snapshot={itemizationModal.snapshot}
          titleHint={itemizationModal.titleHint}
          onClose={() =>
            setItemizationModal({ open: false, loading: false, error: null, snapshot: null })
          }
        />
      )}
      {branchModal && (
        <div
          className="st-modal-backdrop"
          onClick={() => {
            if (!branchModal.busy) setBranchModal(null);
          }}
        >
          <div className="st-modal-card" style={{ width: 'min(400px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="st-modal-header">
              <strong>🔀 Branch from Message #{branchModal.messageId}</strong>
              <button
                type="button"
                className="btn btn-xs"
                disabled={branchModal.busy}
                onClick={() => setBranchModal(null)}
              >
                ✕
              </button>
            </div>
            <form
              className="st-modal-body"
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
              onSubmit={(e) => {
                e.preventDefault();
                void submitBranchFromMessage();
              }}
            >
              <div className="muted" style={{ fontSize: 12 }}>
                Clones Messages #0 through #{branchModal.messageId} (including swipes, hidden states, and prompt snapshots) into a new branch and switches to it immediately.
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="muted" style={{ fontSize: 11.5 }}>Branch Name (optional)</span>
                <input
                  type="text"
                  className="input"
                  autoFocus
                  placeholder={`Checkpoint #${branchModal.messageId}`}
                  value={branchModal.draftName}
                  disabled={branchModal.busy}
                  onChange={(e) =>
                    setBranchModal((prev) => (prev ? { ...prev, draftName: e.target.value } : null))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && !branchModal.busy) setBranchModal(null);
                  }}
                />
              </label>
              <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={branchModal.busy}
                  onClick={() => setBranchModal(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-xs btn-primary"
                  disabled={branchModal.busy}
                >
                  {branchModal.busy ? 'Creating Branch…' : 'Create & Switch Branch'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {editingCardId && (
        <CharacterCardEditor
          cardId={editingCardId}
          outletNames={data.outletNames ?? []}
          onClose={() => setEditingCardId(null)}
          onLoadDetails={loadCardDetails}
          onSaveFields={saveCardFields}
          onToggleLoreEntry={async (cardId, uid, entryKey, enabled) => {
            await callTool('story_app_toggle_card_lore_entry', { cardId, uid, entryKey, enabled });
          }}
          onReorderLoreEntries={async (cardId, orderedKeys, movedKey) => {
            await callTool('story_app_reorder_worldbook_entries', { cardId, orderedKeys, movedKey });
          }}
          onLoadEmbeddedEntry={(cardId, entryKey) => loadEditableWorldbook({ embeddedCardId: cardId, entryKey })}
          onSaveEmbeddedEntry={async (cardId, cardName, entryKey, document, revision) => {
            const nextRev = await persistWorldbook({ embeddedCardId: cardId, entryKey }, cardName, document, revision);
            invalidateWorldbookCache();
            void callTool('story_app_bootstrap', {});
            return nextRev;
          }}
          onLinkLorebooks={(id) => setLinkingLoreCardId(id)}
        />
      )}
      <InsertMessageModal
        target={insertModalTarget}
        charName={activeCard?.name ?? 'Character'}
        userName={data.config.userName || 'User'}
        busy={Boolean(pendingSend)}
        onClose={() => setInsertModalTarget(null)}
        onSubmit={handleInsertModalSubmit}
      />
    </div>
  );
}
