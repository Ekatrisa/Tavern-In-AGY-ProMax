import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  assembleChatCompletionMessages,
  assembleSessionStart,
  splitIntoInjectChunks,
} from '../src/core/prompt-assembler.js';
import { assembleDirectGenerationBundle } from '../src/agy/prompt-report.js';
import { resolveChatCompletionSettings } from '../src/core/chat-completion.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handlePreToolUse } from '../src/agy/hook-pre-tool-use.js';
import { handlePostToolUse } from '../src/agy/hook-post-tool-use.js';
import { handleStopHook } from '../src/agy/hook-stop.js';
import { isShortDeliveryReceipt } from '../src/agy/transcript-reader.js';
import { commitStoryTurn } from '../src/agy/commit-turn.js';
import { extractScratchpadUpdate, stripScratchpadUpdateTags } from '../src/core/scratchpad-utils.js';
import { detectInternalStateSection, styleNativeInternalStates } from '../src/core/internal-states-styler.js';
import {
  BUILT_IN_UI_THEMES,
  resolveUiStudioThemeCss,
  UI_SELECTOR_GUIDE_MD,
} from '../src/core/ui-studio-themes.js';
import {
  parseLorebookJson,
  collectOutletNames,
  mergeLorebooks,
  migrateLorebookV3Extensions,
  resolveStackedLorebooks,
  scanLorebooks,
  unescapeDoubleEscapedLoreContent,
  parseKeywordList,
  formatKeywordList,
  sortEntriesByOrder,
  recalculateOrdersAfterMove,
} from '../src/core/lorebook-engine.js';
import { foldUnknownCustomTags, resolveRegexScripts, splitFloorSegments } from '../src/core/regex-engine.js';
import { normalizePayloadText } from '../src/core/text-normalize.js';
import { proseTextToStMesHtml } from '../src/ui/sandbox-shim.js';
import {
  buildGeminiStructuredContents,
  buildGeminiThinkingConfig,
  buildOpenAiStructuredMessages,
  FLEX_MODE_TIMEOUT_MS,
  generateWithProfile,
  parseExtraBody,
  testConnectionProfile,
} from '../src/agy/connection-client.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import http from 'node:http';
import { ensureSystemMarkers, parsePresetJson, toSillyTavernPresetJson } from '../src/core/preset-parser.js';
import { StoryLogStore, sliceHistoryBeforeTargetTurn } from '../src/core/story-log.js';
import {
  STATIC_WRITER_DISPATCH_STOP_HOOK,
  clearTurnHandoff,
  formatStaticWriterDispatch,
} from '../src/core/story-turn-handoff.js';
import { TavernStorage } from '../src/core/storage.js';
import { buildPromptTokenReport, getOrReconstructPromptSnapshot } from '../src/agy/prompt-report.js';
import { formatRawPromptTranscript } from '../src/ui/PromptItemizationModal.js';
import { parseSillyTavernChatJsonl, parseSillyTavernChatJsonlStream } from '../src/core/st-chat-importer.js';
import {
  buildMessageIdMap,
  parseAddMessageCommand,
  parseDeleteCommand,
  parseHideCommand,
} from '../src/core/message-ids.js';
import { exportChatAsMarkdown, exportChatAsSillyTavernJsonl } from '../src/core/chat-exporter.js';
import { embedCardV2IntoPng, toCharacterCardV2Json } from '../src/core/card-exporter.js';
import { parseCharacterCardPng } from '../src/core/card-parser.js';
import { extractThinkingBlocks, stripThinkingBlocks } from '../src/core/thinking-utils.js';
import { estimateTokens, formatTokenCount } from '../src/core/tokenizer.js';
import {
  createDefaultState,
  resolveDirectorSubagentTypes,
  type CharacterCard,
  type SessionRuntime,
  type TavernConfig,
} from '../src/core/types.js';

function makeBaseCard(): CharacterCard {
  return {
    id: 'card-test',
    name: 'Alice',
    description: 'CHAR_DESC',
    personality: 'CHAR_PERS',
    scenario: 'CHAR_SCEN',
    firstMessage: 'Hello {{user}}!',
    alternateGreetings: ['Alt greeting 1'],
    messageExample: 'EXAMPLE_DIALOGUE',
    systemPrompt: '',
    postHistoryInstructions: '',
    creatorNotes: '',
    tags: [],
    importedAt: new Date().toISOString(),
  };
}

function makeBaseConfig(): TavernConfig {
  return {
    enabled: true,
    userName: 'Bob',
    userPersona: 'USER_PERSONA',
    activeCardId: 'card-test',
    activePresetId: 'preset-test',
    activeLorebookIds: [],
    cooldownTurns: 0,
    postHistoryRefreshInterval: 0,
    enablePostHistoryInjection: true,
    authorsNote: 'AN_BODY {{outlet::Notes}}',
    authorsNoteEnabled: true,
  };
}

function makeSession(): SessionRuntime {
  return {
    conversationId: 'test',
    turnCount: 0,
    state: createDefaultState(),
    variables: {},
    injectedLorebookTurns: {},
    lastPostHistoryTurn: 0,
    lastStateInjectedHash: '',
    recentMessages: [],
    latestOptions: [],
    updatedAt: new Date().toISOString(),
  };
}

describe('SillyTavern Chat Completion workflow', () => {
  it('routes all 8 World Info positions including Outlets and omits empty outlet blocks', () => {
    const lorebook = parseLorebookJson(
      {
        name: 'PositionsBook',
        entries: {
          '0': { uid: 0, comment: 'BeforeChar', constant: true, position: 0, order: 10, content: 'WI_BEFORE_CHAR' },
          '1': { uid: 1, comment: 'AfterChar', constant: true, position: 1, order: 10, content: 'WI_AFTER_CHAR' },
          '2': { uid: 2, comment: 'BeforeAN', constant: true, position: 2, order: 10, content: 'WI_BEFORE_AN' },
          '3': { uid: 3, comment: 'AfterAN', constant: true, position: 3, order: 10, content: 'WI_AFTER_AN' },
          '4': { uid: 4, comment: 'AtDepth', constant: true, position: 4, depth: 0, role: 0, order: 10, content: 'WI_AT_DEPTH0' },
          '5': { uid: 5, comment: 'BeforeEM', constant: true, position: 5, order: 10, content: 'WI_BEFORE_EM' },
          '6': { uid: 6, comment: 'AfterEM', constant: true, position: 6, order: 10, content: 'WI_AFTER_EM' },
          '7': { uid: 7, comment: 'OutletDyn2', constant: true, position: 7, order: 20, outletName: 'Dynamic', content: 'OUTLET_DYN_2' },
          '8': { uid: 8, comment: 'OutletDyn1', constant: true, position: 7, order: 10, extensions: { outlet_name: 'Dynamic' }, content: 'OUTLET_DYN_1' },
          '9': { uid: 9, comment: 'OutletNotes', constant: true, position: 7, order: 5, outletName: 'Notes', content: 'OUTLET_NOTE_HIT' },
          '10': { uid: 10, comment: 'UnusedOutlet', key: ['never_matches'], constant: false, position: 7, order: 1, outletName: 'Unused', content: 'SHOULD_NOT_APPEAR' },
        },
      },
      'PositionsBook',
      'book-pos',
    );

    expect(collectOutletNames([lorebook])).toEqual(['Dynamic', 'Notes', 'Unused']);

    const preset = parsePresetJson(
      {
        openai_max_context: 145000,
        openai_max_tokens: 5000,
        temperature: 0.85,
        prompts: [
          { identifier: 'worldInfoBefore', name: 'WI Before', marker: true },
          { identifier: 'charDescription', name: 'Char Desc', marker: true },
          { identifier: 'worldInfoAfter', name: 'WI After', marker: true },
          { identifier: 'dialogueExamples', name: 'Examples', marker: true },
          { identifier: 'dynOutlet', name: 'Dynamic Outlet', role: 'system', content: '{{outlet::Dynamic}}' },
          { identifier: 'emptyOutlet', name: 'Empty Outlet', role: 'system', content: '   {{outlet::Unused}}   ' },
          { identifier: 'chatHistory', name: 'Chat History', marker: true },
        ],
        prompt_order: [
          {
            character_id: 100001,
            order: [
              { identifier: 'worldInfoBefore', enabled: true },
              { identifier: 'charDescription', enabled: true },
              { identifier: 'worldInfoAfter', enabled: true },
              { identifier: 'dialogueExamples', enabled: true },
              { identifier: 'dynOutlet', enabled: true },
              { identifier: 'emptyOutlet', enabled: true },
              { identifier: 'chatHistory', enabled: true },
            ],
          },
        ],
      },
      'TestPreset',
      'preset-test',
    );

    const bundle = assembleSessionStart({
      config: makeBaseConfig(),
      card: makeBaseCard(),
      preset,
      lorebooks: [lorebook],
      session: makeSession(),
      currentUserInput: 'Hi Alice',
    });

    const msg = bundle.systemMessage;
    // Outlet entries sorted by order and injected strictly at {{outlet::Dynamic}} and {{outlet::Notes}}
    expect(msg).toContain('OUTLET_DYN_1\nOUTLET_DYN_2');
    expect(msg).toContain('AN_BODY OUTLET_NOTE_HIT');
    expect(msg).not.toContain('SHOULD_NOT_APPEAR');
    // Empty outlet block resolved to 0 tokens and omitted
    expect(bundle.tokenReport.promptTokens.emptyOutlet).toBe(0);
    expect(bundle.tokenReport.promptTokens.dynOutlet).toBeGreaterThan(0);
    // Example message lore wraps dialogueExamples
    expect(msg.indexOf('WI_BEFORE_EM')).toBeLessThan(msg.indexOf('EXAMPLE_DIALOGUE'));
    expect(msg.indexOf('EXAMPLE_DIALOGUE')).toBeLessThan(msg.indexOf('WI_AFTER_EM'));
    // Author's Note lore wraps AN_BODY
    expect(msg.indexOf('WI_BEFORE_AN')).toBeLessThan(msg.indexOf('AN_BODY OUTLET_NOTE_HIT'));
    expect(msg.indexOf('AN_BODY OUTLET_NOTE_HIT')).toBeLessThan(msg.indexOf('WI_AFTER_AN'));
    // Preset JSON export preserves samplers and prompt_order
    const exported = toSillyTavernPresetJson(preset);
    expect(exported.openai_max_context).toBe(145000);
    expect(exported.temperature).toBe(0.85);
    expect(Array.isArray(exported.prompts)).toBe(true);
  });

  it('enforces Context Size budget by trimming oldest history and excludes hidden messages', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-budget-'));
    try {
      const store = new StoryLogStore(tmpDir);
      const t1 = store.appendTurn('card-test', { userMessage: 'FIRST_OLD_TURN ' + 'word '.repeat(500), narrative: 'OLD_REPLY ' + 'text '.repeat(500) });
      const t2 = store.appendTurn('card-test', { userMessage: 'HIDDEN_USER', narrative: 'HIDDEN_AI' });
      store.setHidden('card-test', [
        { turnId: t2.turnId, part: 'user', hidden: true },
        { turnId: t2.turnId, part: 'assistant', hidden: true },
      ]);
      store.appendTurn('card-test', { userMessage: 'LATEST_USER', narrative: 'LATEST_REPLY' });
      const turns = store.readTurns('card-test');

      const config = makeBaseConfig();
      config.chatCompletion = { openai_max_context: 1200, openai_max_tokens: 100 };

      const bundle = assembleSessionStart({
        config,
        card: makeBaseCard(),
        preset: null,
        lorebooks: [],
        session: makeSession(),
        historyBuilder: (budget, opts) =>
          store.formatForForkResume(turns, 'Alice', 'Bob', {
            maxContextTokens: budget,
            namesBehavior: opts.namesBehavior,
          }),
      });

      expect(bundle.systemMessage).toContain('LATEST_REPLY');
      expect(bundle.systemMessage).not.toContain('HIDDEN_USER');
      expect(bundle.systemMessage).not.toContain('HIDDEN_AI');
      expect(bundle.systemMessage).not.toContain('FIRST_OLD_TURN');
      expect(bundle.tokenReport.contextSize).toBe(1200);
      expect(bundle.tokenReport.maxResponseTokens).toBe(100);
      expect(t1.index).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports /hide commands, Message ID mapping, swipes, and ST .jsonl preserveMessageIds import', () => {
    expect(parseHideCommand('/hide 3')).toEqual({ action: 'hide', range: [3, 3] });
    expect(parseHideCommand('/hide 10-4')).toEqual({ action: 'hide', range: [4, 10] });
    expect(parseHideCommand('/unhide 1-5')).toEqual({ action: 'unhide', range: [1, 5] });
    expect(parseHideCommand('/unhide')).toEqual({ action: 'unhide' });
    expect(parseHideCommand('hello')).toBeNull();
    expect(formatTokenCount(estimateTokens('Hello world'))).toMatch(/^\d+t$/);

    const jsonl = [
      JSON.stringify({ user_name: 'Bob', character_name: 'Alice' }),
      JSON.stringify({ name: 'Alice', is_user: false, is_system: false, mes: 'Hello {{user}}!' }),
      JSON.stringify({ name: 'Bob', is_user: true, is_system: true, mes: 'Hidden user msg' }),
      JSON.stringify({ name: 'Bob', is_user: true, is_system: false, mes: 'Visible user msg' }),
      JSON.stringify({
        name: 'Alice',
        is_user: false,
        is_system: false,
        mes: 'Swipe B',
        swipes: ['Swipe A', 'Swipe B'],
        swipe_id: 1,
      }),
    ].join('\n');

    const imported = parseSillyTavernChatJsonl(jsonl, {
      greetings: ['Hello {{user}}!'],
      preserveMessageIds: true,
    });
    expect(imported.greetingIndex).toBe(0);
    expect(imported.hiddenCount).toBe(1);
    expect(imported.swipeMessageCount).toBe(1);
    expect(imported.turns).toHaveLength(2);
    expect(imported.turns[0].userOnly).toBe(true);
    expect(imported.turns[0].userHidden).toBe(true);
    expect(imported.turns[1].swipes?.map((s) => s.narrative)).toEqual(['Swipe A', 'Swipe B']);
    expect(imported.turns[1].swipeId).toBe(1);

    const idMap = buildMessageIdMap(imported.turns, { hasOpening: true });
    expect(idMap.map((m) => [m.id, m.kind, m.hidden])).toEqual([
      [0, 'greeting', false],
      [1, 'user', true],
      [2, 'user', false],
      [3, 'assistant', false],
    ]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-swipes-'));
    try {
      const store = new StoryLogStore(tmpDir);
      const t = store.appendTurn('card-test', { userMessage: 'Hi', narrative: 'Reply 1' });
      store.rollbackToTurn('card-test', t.turnId, false, { keepAsSwipe: true });
      const t2 = store.appendTurn('card-test', { userMessage: 'Hi', narrative: 'Reply 2' });
      expect(t2.swipes?.map((s) => s.narrative)).toEqual(['Reply 1', 'Reply 2']);
      expect(t2.swipeId).toBe(1);
      const switched = store.selectSwipe('card-test', t2.turnId, 0);
      expect(switched[0].narrative).toBe('Reply 1');
      expect(switched[0].swipeId).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('prioritizes V2/V3 entry.extensions.* on import + migration and unescapes double-escaped newlines/quotes', () => {
    const v3Book = parseLorebookJson({
      name: 'V3CharBook',
      entries: [
        {
          id: 1,
          keys: ['hero'],
          comment: 'Dynamic Lore',
          content: 'Line 1\\nLine 2 with \\"quotes\\"',
          enabled: true,
          constant: false,
          position: 'after_char',
          insertion_order: 42,
          extensions: {
            position: 7,
            outlet_name: 'Dynamic',
            depth: 2,
            role: 1,
            selectiveLogic: 3,
            match_whole_words: true,
          },
        },
      ],
    });
    const entry = v3Book.entries[0];
    expect(entry.position).toBe('outlet');
    expect(entry.outletName).toBe('Dynamic');
    expect(entry.depth).toBe(2);
    expect(entry.role).toBe('user');
    expect(entry.selectiveLogic).toBe(3);
    expect(entry.matchWholeWords).toBe(true);
    expect(entry.content).toBe('Line 1\nLine 2 with "quotes"');

    const staleBook = {
      ...v3Book,
      entries: [
        {
          ...entry,
          position: 'after_char' as const,
          outletName: undefined,
          content: 'Alpha\\nBeta',
        },
      ],
    };
    const migrated = migrateLorebookV3Extensions(staleBook);
    expect(migrated.changed).toBe(true);
    expect(migrated.book.entries[0].position).toBe('outlet');
    expect(migrated.book.entries[0].outletName).toBe('Dynamic');
    expect(migrated.book.entries[0].content).toBe('Alpha\nBeta');
    expect(unescapeDoubleEscapedLoreContent('<% const x = a.split("\\n"); %>\nHello')).toBe(
      '<% const x = a.split("\\n"); %>\nHello',
    );
  });

  it('renders visual <details> inside custom XML tags and styles prose without breaking HTML attributes', () => {
    const raw =
      '<internal_states><details open><summary>Stats</summary><div style="color:gold" onclick="evil()">HP: 100</div></details></internal_states>';
    const folded = foldUnknownCustomTags(raw, 'fold');
    expect(folded).toContain('<details open><summary>Stats</summary>');
    expect(folded).not.toContain('&lt;details');
    expect(folded).not.toContain('onclick');
    const segs = splitFloorSegments(folded);
    expect(segs.some((s) => s.kind === 'html' && s.html.includes('<details open>'))).toBe(true);

    const html = proseTextToStMesHtml(
      'She said "Hello there," *smiling softly* in \'quiet\' tone <span style="color: #ff0">glow</span> <script>alert(1)</script>',
      true,
    );
    expect(html).toContain('<q>&quot;Hello there,&quot;</q>');
    expect(html).toContain('<em>smiling softly</em>');
    expect(html).toContain('<span class="st-single-quote">\'quiet\'</span>');
    expect(html).toContain('<span style="color: #ff0">glow</span>');
    expect(html).not.toContain('<script');
  });

  it('calls OpenAI-Compatible / LM Studio connection profile directly from Node', async () => {
    let seenBody: Record<string, unknown> | null = null;
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        seenBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'local-vibe-7b',
            choices: [{ message: { content: 'Rewritten with vivid style.' } }],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') throw new Error('unexpected addr');
      const result = await generateWithProfile(
        {
          id: 'test-lm',
          name: 'Local LM Studio',
          type: 'openai_compatible',
          baseUrl: `http://127.0.0.1:${addr.port}/v1`,
          modelId: 'local-vibe-7b',
        },
        { systemPrompt: 'Translate vibe.', userPrompt: 'hi there' },
      );
      expect(result.text).toBe('Rewritten with vivid style.');
      expect(result.model).toBe('local-vibe-7b');
      expect((seenBody as { messages?: unknown[] } | null)?.messages).toEqual([
        { role: 'system', content: 'Translate vibe.' },
        { role: 'user', content: 'hi there' },
      ]);
    } finally {
      srv.close();
    }
  });

  it('ensures all 8 ST pinned system markers, comma-parses regex keywords, auto-sorts WI orders, and inspects chatHistory post-regex', () => {
    // 1. System markers synthesized in exact prompt_order positions even when omitted from prompts[]
    const preset = parsePresetJson({
      prompts: [{ identifier: 'main', name: 'Main Prompt', role: 'system', content: 'SYSTEM' }],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: 'worldInfoBefore', enabled: true },
            { identifier: 'main', enabled: true },
            { identifier: 'chatHistory', enabled: true },
          ],
        },
      ],
    });
    expect(preset.prompts.map((p) => p.identifier)).toEqual(['worldInfoBefore', 'main', 'chatHistory']);
    expect(preset.prompts[0].marker).toBe(true);
    expect(preset.prompts[2].marker).toBe(true);
    const full = ensureSystemMarkers(preset.prompts);
    for (const id of [
      'worldInfoBefore',
      'personaDescription',
      'charDescription',
      'charPersonality',
      'scenario',
      'worldInfoAfter',
      'dialogueExamples',
      'chatHistory',
    ]) {
      expect(full.some((p) => p.identifier === id && p.marker)).toBe(true);
    }

    // 2. Comma-separated keywords preserving /regex,with,commas/gi and migrating newlines
    const keys = parseKeywordList('Them, /zomb(ie|ies){1,2}|undead,infected/gi, Yatsura\nlegacy_line');
    expect(keys).toEqual(['Them', '/zomb(ie|ies){1,2}|undead,infected/gi', 'Yatsura', 'legacy_line']);
    expect(formatKeywordList(keys)).toBe('Them, /zomb(ie|ies){1,2}|undead,infected/gi, Yatsura, legacy_line');

    // 3. Auto-sort by numeric order + midpoint recalculation on drag-and-drop
    const sorted = sortEntriesByOrder([
      { id: 'c', order: 200 },
      { id: 'a', order: 10 },
      { id: 'b', order: 50 },
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    // Move 'c' (200) between 'a' (10) and 'b' (50) -> order becomes 30
    const moved = [sorted[0], sorted[2], sorted[1]];
    expect(recalculateOrdersAfterMove(moved, 1)).toEqual([10, 30, 50]);

    // 4. Inspect -> chatHistory items reflect post-Prompt-Only-regex text and exclude hidden messages
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-inspect-'));
    try {
      const store = new StoryLogStore(tmpDir);
      const t1 = store.appendTurn('card-test', {
        userMessage: 'Hello there',
        narrative: '<think>secret</think>Visible reply 1',
      });
      const t2 = store.appendTurn('card-test', {
        userMessage: 'Hidden user',
        narrative: 'Hidden AI',
      });
      store.setHidden('card-test', [
        { turnId: t2.turnId, part: 'user', hidden: true },
        { turnId: t2.turnId, part: 'assistant', hidden: true },
      ]);
      const items = store.collectBudgetedHistoryItems(
        store.readTurns('card-test'),
        'Alice',
        'Bob',
        { hasOpening: true, openingText: 'Opening hello', greetingHidden: false },
        [
          {
            scriptName: 'Strip think',
            findRegex: '/<think>[\\s\\S]*?<\\/think>/g',
            replaceString: '',
            disabled: false,
            placement: [2],
            promptOnly: true,
            markdownOnly: false,
          },
        ],
      );
      expect(t1.index).toBe(1);
      expect(items.map((i) => [i.name, i.role, i.content])).toEqual([
        ['chatHistory-0', 'assistant', 'Opening hello'],
        ['chatHistory-1', 'user', 'Hello there'],
        ['chatHistory-2', 'assistant', 'Visible reply 1'],
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('captures ordered PromptSnapshot itemization, formats raw transcript with/without role headers, reconstructs historical prompts, and copies snapshots on branch fork', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-itemization-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      const card = makeBaseCard();
      card.embeddedLorebook = parseLorebookJson({
        name: 'CardBook',
        entries: [
          {
            uid: 1,
            keys: [],
            constant: true,
            enabled: true,
            position: 0,
            order: 10,
            comment: 'Before Lore',
            content: 'BEFORE_WORLD_LORE',
          },
          {
            uid: 2,
            keys: ['dragon'],
            constant: false,
            enabled: true,
            position: 7,
            outletName: 'Dynamic',
            order: 20,
            comment: 'Dragon Lore',
            content: 'DRAGON_OUTLET_LORE',
          },
        ],
      });
      const preset = parsePresetJson({
        prompts: [
          { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'MAIN_SYS_PROMPT' },
          { identifier: 'worldInfoBefore', name: 'Lorebook Before', marker: true },
          { identifier: 'charDescription', name: 'Char Description', marker: true },
          { identifier: 'personaDescription', name: 'Persona Description', marker: true },
          { identifier: 'chatHistory', name: 'Chat History', marker: true },
          {
            identifier: 'dynOutlet',
            name: 'Lorebook Dynamic',
            role: 'user',
            content: '{{outlet::Dynamic}}',
            injection_position: 1,
            injection_depth: 1,
            injection_order: 100,
          },
          {
            identifier: 'gmNote',
            name: 'GM Notebook',
            role: 'system',
            content: '<internal_gmnotebook>Keep tension high</internal_gmnotebook>',
            injection_position: 1,
            injection_depth: 0,
            injection_order: 100,
          },
        ],
        prompt_order: [
          {
            character_id: 100001,
            order: [
              { identifier: 'main', enabled: true },
              { identifier: 'worldInfoBefore', enabled: true },
              { identifier: 'charDescription', enabled: true },
              { identifier: 'personaDescription', enabled: true },
              { identifier: 'chatHistory', enabled: true },
              { identifier: 'dynOutlet', enabled: true },
              { identifier: 'gmNote', enabled: true },
            ],
          },
        ],
      });
      storage.saveCard(card);
      storage.savePreset(preset);
      storage.saveConfig({
        activeCardId: card.id,
        activePresetId: preset.id,
        userName: 'Bob',
        userPersona: 'USER_PERSONA_DESC',
        authorsNoteEnabled: true,
        authorsNote: 'AUTHORS_NOTE_STEERING',
      });

      const t1 = storyLog.appendTurn(card.id, {
        userMessage: 'Tell me about the dragon',
        narrative: 'The dragon sleeps beneath the mountain.',
      });
      const t2 = storyLog.appendTurn(card.id, {
        userMessage: 'I draw my sword near the dragon',
        narrative: 'Steel rings out in the cavern.',
      });

      // 1) Dynamic reconstruction for imported/older message t2 (without saved snapshot)
      const reconstructed = await getOrReconstructPromptSnapshot(storage, storyLog, {
        turnId: t2.turnId,
        messageId: 4,
      });
      expect(reconstructed).not.toBeNull();
      expect(reconstructed!.reconstructed).toBe(true);
      expect(reconstructed!.targetMessageId).toBe(4);

      const contents = reconstructed!.segments.map((s) => s.content);
      const idxMain = contents.findIndex((c) => c.includes('MAIN_SYS_PROMPT'));
      const idxWiBefore = contents.findIndex((c) => c.includes('BEFORE_WORLD_LORE'));
      const idxCharDesc = contents.findIndex((c) => c.includes('CHAR_DESC'));
      const idxHist1 = contents.findIndex((c) => c.includes('The dragon sleeps beneath the mountain.'));
      const idxDynOutlet = contents.findIndex((c) => c.includes('DRAGON_OUTLET_LORE'));
      const idxAn = contents.findIndex((c) => c.includes('AUTHORS_NOTE_STEERING'));
      const idxLatestUser = contents.findIndex((c) => c.includes('I draw my sword near the dragon'));
      const idxGmDepth0 = contents.findIndex((c) => c.includes('<internal_gmnotebook>'));

      // Exact SillyTavern sent order verified top-to-bottom:
      expect(idxMain).toBeGreaterThanOrEqual(0);
      expect(idxMain).toBeLessThan(idxWiBefore);
      expect(idxWiBefore).toBeLessThan(idxCharDesc);
      expect(idxCharDesc).toBeLessThan(idxHist1);
      expect(idxHist1).toBeLessThan(idxDynOutlet);
      expect(idxDynOutlet).toBeLessThan(idxAn);
      expect(idxAn).toBeLessThan(idxLatestUser);
      expect(idxLatestUser).toBeLessThan(idxGmDepth0);

      // Summary totals match exact category sum
      const sum = reconstructed!.summary;
      expect(sum.worldInfoTokens.before).toBeGreaterThan(0);
      expect(sum.worldInfoTokens.outlets).toBeGreaterThan(0);
      expect(sum.characterTokens.description).toBeGreaterThan(0);
      expect(sum.characterTokens.persona).toBeGreaterThan(0);
      expect(sum.authorsNoteTokens).toBeGreaterThan(0);
      expect(sum.depthPromptTokens).toBeGreaterThan(0);
      expect(sum.chatHistoryCount).toBe(4); // #0 greeting + t1 user + t1 ai + latest user input
      expect(
        sum.systemPresetTokens +
          sum.characterTokens.total +
          sum.worldInfoTokens.total +
          sum.chatHistoryTokens +
          sum.depthAndAnTokens,
      ).toBe(sum.totalTokens);

      // 2) Raw Prompt Transcript formatting (Role Headers ON vs OFF)
      const withHeaders = formatRawPromptTranscript(reconstructed!.segments, true);
      const withoutHeaders = formatRawPromptTranscript(reconstructed!.segments, false);
      expect(withHeaders).toContain('[SYSTEM]\nMAIN_SYS_PROMPT');
      expect(withHeaders).toContain('[USER]\nDRAGON_OUTLET_LORE');
      expect(withHeaders).toContain('[USER]\nI draw my sword near the dragon');
      expect(withoutHeaders).not.toContain('[SYSTEM]');
      expect(withoutHeaders).toContain('MAIN_SYS_PROMPT');
      expect(withoutHeaders).toContain('DRAGON_OUTLET_LORE');

      // 3) Saved snapshot persistence + copy on branch fork + live preview
      storage.savePromptSnapshot(card.id, t1.turnId, {
        ...reconstructed!,
        reconstructed: false,
        model: 'gemini-2.5-pro',
      });
      const loadedSaved = await getOrReconstructPromptSnapshot(storage, storyLog, {
        turnId: t1.turnId,
        messageId: 2,
      });
      expect(loadedSaved?.reconstructed).toBe(false);
      expect(loadedSaved?.model).toBe('gemini-2.5-pro');

      const copied = storage.copyPromptSnapshots(card.id, `${card.id}__slot_branch1`, [t1.turnId]);
      expect(copied).toBe(1);
      expect(storage.getPromptSnapshot(`${card.id}__slot_branch1`, t1.turnId)?.model).toBe('gemini-2.5-pro');

      const preview = await getOrReconstructPromptSnapshot(storage, storyLog, {
        previewInput: 'Preview dragon test',
      });
      expect(preview?.preview).toBe(true);
      expect(preview?.segments.some((s) => s.content.includes('Preview dragon test'))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports /del N preserving previous swipes, effective context budget, active WI matchedKeyword, V2 PNG/JSON card & chat exports, and strips <think> from history', () => {
    // 1) /del parser & swipe preservation
    expect(parseDeleteCommand('/del')).toEqual({ count: 1 });
    expect(parseDeleteCommand('/del 3')).toEqual({ count: 3 });
    expect(parseDeleteCommand('hello')).toBeNull();
    expect(() => parseDeleteCommand('/del 0')).toThrow();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-del-swipes-'));
    try {
      const store = new StoryLogStore(tmpDir);
      // Turn 1 with 2 swipes
      const t1a = store.appendTurn('card-test', { userMessage: 'First prompt', narrative: 'Swipe A' });
      store.rollbackToTurn('card-test', t1a.turnId, false, { keepAsSwipe: true });
      const t1b = store.appendTurn('card-test', { userMessage: 'First prompt', narrative: 'Swipe B' });
      expect(t1b.swipes?.map((s) => s.narrative)).toEqual(['Swipe A', 'Swipe B']);
      expect(t1b.swipeId).toBe(1);

      // Turn 2 (user + assistant)
      store.appendTurn('card-test', {
        userMessage: 'Second prompt',
        narrative: '<think>Internal thought</think>\nSecond reply',
        thought: 'Internal thought',
      });

      // Historical turns ALWAYS strip <think> even with zero regex scripts
      const histItems = store.collectBudgetedHistoryItems(store.readTurns('card-test'), 'Alice', 'Bob', {}, []);
      const secondReplyItem = histItems.find((x) => x.content.includes('Second reply'));
      expect(secondReplyItem?.content).toBe('Second reply');
      expect(secondReplyItem?.content).not.toContain('Internal thought');

      // `/del 1`: deletes only Second reply, leaving Second prompt as userOnly AND Turn 1 swipes intact
      const afterDel1 = store.deleteLastMessages('card-test', 1);
      expect(afterDel1.deletedCount).toBe(1);
      expect(afterDel1.turns).toHaveLength(2);
      expect(afterDel1.turns[1].userOnly).toBe(true);
      expect(afterDel1.turns[1].userMessage).toBe('Second prompt');
      expect(afterDel1.turns[0].swipes?.map((s) => s.narrative)).toEqual(['Swipe A', 'Swipe B']);
      expect(afterDel1.turns[0].swipeId).toBe(1);

      // `/del 1` again: deletes Second prompt, leaving Turn 1 and ALL of its < 1/2 > swipes 100% intact!
      const afterDel2 = store.deleteLastMessages('card-test', 1);
      expect(afterDel2.deletedCount).toBe(1);
      expect(afterDel2.turns).toHaveLength(1);
      expect(afterDel2.turns[0].swipes?.map((s) => s.narrative)).toEqual(['Swipe A', 'Swipe B']);
      expect(afterDel2.turns[0].swipeId).toBe(1);

      // Chat exporter (.jsonl & .md) preserves swipes and hidden flags
      const jsonl = exportChatAsSillyTavernJsonl({
        cardName: 'Alice',
        userName: 'Bob',
        openingText: 'Hello Bob!',
        greetingHidden: true,
        turns: store.readTurns('card-test'),
      });
      const reimported = parseSillyTavernChatJsonl(jsonl, { greetings: ['Hello Bob!'], preserveMessageIds: true });
      expect(reimported.greetingHidden).toBe(true);
      expect(reimported.turns[0].swipes?.map((s) => s.narrative)).toEqual(['Swipe A', 'Swipe B']);
      const md = exportChatAsMarkdown({
        cardName: 'Alice',
        userName: 'Bob',
        openingText: 'Hello Bob!',
        turns: store.readTurns('card-test'),
      });
      expect(md).toContain('# Alice — Chat Transcript');
      expect(md).toContain('Swipe B');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 2) Card V2 JSON + Embedded PNG round-trip
    const card = makeBaseCard();
    card.tags = ['fantasy', 'adventure'];
    card.embeddedLorebook = parseLorebookJson({
      name: 'AliceBook',
      entries: [
        { uid: 1, keys: ['dragon'], constant: false, enabled: true, position: 7, outletName: 'Dynamic', order: 15, comment: 'Dragon Entry', content: 'Fire breathing.' },
        { uid: 2, keys: [], constant: true, enabled: true, position: 0, order: 5, comment: 'Constant Entry', content: 'Always here.' },
      ],
    });
    const v2Json = toCharacterCardV2Json(card);
    expect(v2Json.spec).toBe('chara_card_v2');
    const pngBuf = embedCardV2IntoPng(card);
    const reparsed = parseCharacterCardPng(pngBuf, 'alice.png');
    expect(reparsed.name).toBe('Alice');
    expect(reparsed.tags).toEqual(['fantasy', 'adventure']);
    expect(reparsed.embeddedLorebook?.entries).toHaveLength(2);

    // 3) Effective Context Budget (145,000 - 6,000 = 139,000) + Active World Info matchedKeyword
    const bundle = assembleSessionStart({
      config: {
        ...makeBaseConfig(),
        chatCompletion: { openai_max_context: 145000, openai_max_tokens: 6000 },
      },
      card,
      preset: null,
      lorebooks: [],
      session: makeSession(),
      recentTurnTexts: ['We spotted a dragon above the peaks!'],
      omitDeliveryBlock: true,
    });
    expect(bundle.tokenReport.contextSize).toBe(145000);
    expect(bundle.tokenReport.maxResponseTokens).toBe(6000);
    expect(bundle.tokenReport.effectiveContextSize).toBe(139000);
    expect(bundle.promptSnapshot.summary.effectiveContextSize).toBe(139000);
    expect(bundle.tokenReport.activeWorldInfo).toHaveLength(2);
    const kwEntry = bundle.tokenReport.activeWorldInfo.find((e) => e.comment === 'Dragon Entry');
    expect(kwEntry?.strategy).toBe('keyword');
    expect(kwEntry?.matchedKeyword).toBe('dragon');
    expect(kwEntry?.outletName).toBe('Dynamic');
    const constEntry = bundle.tokenReport.activeWorldInfo.find((e) => e.comment === 'Constant Entry');
    expect(constEntry?.strategy).toBe('constant');

    // 4) Thinking utilities
    expect(extractThinkingBlocks('<think>plan A</think>\nFinal prose')).toEqual({
      thought: 'plan A',
      cleaned: 'Final prose',
    });
    expect(stripThinkingBlocks('<thinking>secret</thinking>\nClean text')).toBe('Clean text');
  });

  it('streams .jsonl chats from disk, stacks Global+Card+Chat lorebooks, merges books, and enforces Global WI Settings & Sticky/Cooldown/Delay/Trigger%', async () => {
    // 1) Streaming .jsonl parser from disk
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-stream-wi-'));
    try {
      const jsonlPath = path.join(tmpDir, 'large-chat.jsonl');
      const lines = [
        JSON.stringify({ user_name: 'Bob', character_name: 'Alice', create_date: '2026-01-01' }),
        JSON.stringify({ name: 'Alice', is_user: false, is_system: false, mes: 'Hello Bob!' }),
        JSON.stringify({ name: 'Bob', is_user: true, is_system: false, mes: 'Hi Alice' }),
        JSON.stringify({
          name: 'Alice',
          is_user: false,
          is_system: false,
          mes: 'Reply V2',
          swipe_id: 1,
          swipes: ['Reply V1', 'Reply V2'],
        }),
      ];
      fs.writeFileSync(jsonlPath, lines.join('\n') + '\n', 'utf8');
      const streamed = await parseSillyTavernChatJsonlStream(jsonlPath, {
        greetings: ['Hello Bob!'],
        preserveMessageIds: true,
      });
      expect(streamed.greetingIndex).toBe(0);
      expect(streamed.turns).toHaveLength(1);
      expect(streamed.turns[0].swipes?.map((s) => s.narrative)).toEqual(['Reply V1', 'Reply V2']);
      expect(streamed.turns[0].swipeId).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 2) Stacked lorebooks (Card Primary + Additional + Chat + Global) + Merge
    const bookCardPrimary = parseLorebookJson({
      name: 'CardPrimary',
      entries: [{ uid: 1, keys: ['cat'], order: 10, content: 'PRIMARY_CAT_LORE', enabled: true }],
    }, 'CardPrimary', 'book-card-primary');
    const bookCardExtra = parseLorebookJson({
      name: 'CardExtra',
      entries: [{ uid: 1, keys: ['wolf'], order: 20, content: 'EXTRA_WOLF_LORE', enabled: true }],
    }, 'CardExtra', 'book-card-extra');
    const bookChat = parseLorebookJson({
      name: 'ChatBook',
      entries: [{ uid: 1, keys: ['tavern'], order: 30, content: 'CHAT_TAVERN_LORE', enabled: true }],
    }, 'ChatBook', 'book-chat');
    const bookGlobal = parseLorebookJson({
      name: 'GlobalBook',
      entries: [{ uid: 1, keys: ['cat'], order: 99, content: 'GLOBAL_CAT_LORE', enabled: true }],
    }, 'GlobalBook', 'book-global');
    const byId = new Map([
      [bookCardPrimary.id, bookCardPrimary],
      [bookCardExtra.id, bookCardExtra],
      [bookChat.id, bookChat],
      [bookGlobal.id, bookGlobal],
    ]);

    const card = makeBaseCard();
    card.primaryLorebookId = bookCardPrimary.id;
    card.additionalLorebookIds = [bookCardExtra.id];
    const cfg = {
      ...makeBaseConfig(),
      activeLorebookIds: [bookGlobal.id],
      chatLorebookIds: { 'card-test': [bookChat.id] },
    };
    const stacked = resolveStackedLorebooks({
      card,
      config: cfg,
      storyKey: 'card-test',
      getLorebook: (id) => byId.get(id) ?? null,
    });
    expect(stacked.lorebooks.map((b) => b.id)).toEqual([
      'book-card-primary',
      'book-card-extra',
      'book-chat',
      'book-global',
    ]);
    expect(stacked.bookSources['book-card-primary']).toBe('character');
    expect(stacked.bookSources['book-chat']).toBe('chat');
    expect(stacked.bookSources['book-global']).toBe('global');

    const merged = mergeLorebooks([bookCardPrimary, bookCardExtra], 'Combined Animals');
    expect(merged.name).toBe('Combined Animals');
    expect(merged.entries).toHaveLength(2);
    expect(new Set(merged.entries.map((e) => e.uid)).size).toBe(2);

    // 3) Global WI Settings: Whole-word matching + Insertion Strategy + Budget Overflow
    const wholeWordScan = scanLorebooks([bookCardPrimary], {
      recentMessages: ['A caterpillar crawled by.'],
      currentTurn: 1,
      cooldownTurns: 0,
      injectedLorebookTurns: {},
      globalSettings: { matchWholeWords: true, scanDepth: 5 },
    });
    expect(wholeWordScan.triggered).toHaveLength(0);

    const charFirstScan = scanLorebooks([bookCardPrimary, bookGlobal], {
      recentMessages: ['A stray cat entered.'],
      currentTurn: 1,
      cooldownTurns: 0,
      injectedLorebookTurns: {},
      bookSources: stacked.bookSources,
      globalSettings: { insertionStrategy: 'character_first', matchWholeWords: true, budgetCap: 10 },
    });
    // Character Lore First prioritizes CardPrimary over GlobalBook even though GlobalBook has higher order
    expect(charFirstScan.triggered.map((t) => t.bookId)).toEqual(['book-card-primary']);
    expect(charFirstScan.budgetOverflow).toBe(true);

    // 4) Timed Effects: Delay, Sticky, Cooldown, and Trigger % = 0
    const timedBook = parseLorebookJson({
      name: 'TimedBook',
      entries: [
        { uid: 1, keys: ['storm'], content: 'STORM_LORE', sticky: 2, cooldown: 2, delay: 2, probability: 100, enabled: true },
        { uid: 2, keys: ['never'], content: 'NEVER_LORE', probability: 0, enabled: true },
      ],
    }, 'TimedBook', 'book-timed');

    // Turn 1: blocked by Delay=2
    const turn1 = scanLorebooks([timedBook], {
      recentMessages: ['A storm approaches and never stops.'],
      currentTurn: 1,
      cooldownTurns: 0,
      injectedLorebookTurns: {},
      globalSettings: { scanDepth: 5 },
      deterministicProbability: true,
    });
    expect(turn1.triggered).toHaveLength(0);

    // Turn 2: Delay satisfied -> triggers & sets sticky until turn 4, cooldown until turn 6
    const turn2 = scanLorebooks([timedBook], {
      recentMessages: ['A storm approaches and never stops.'],
      currentTurn: 2,
      cooldownTurns: 0,
      injectedLorebookTurns: {},
      globalSettings: { scanDepth: 5 },
      deterministicProbability: true,
    });
    expect(turn2.triggered.map((x) => x.entry.uid)).toEqual(['1']);
    expect(turn2.nextTimedState['book-timed:1']).toEqual({ stickyUntilTurn: 4, cooldownUntilTurn: 6 });

    // Turn 3: keyword absent, but STILL active via Sticky!
    const turn3 = scanLorebooks([timedBook], {
      recentMessages: ['Quiet sunny day.'],
      currentTurn: 3,
      cooldownTurns: 0,
      injectedLorebookTurns: {},
      globalSettings: { scanDepth: 5 },
      lorebookTimedState: turn2.nextTimedState,
    });
    expect(turn3.triggered.map((x) => x.entry.uid)).toEqual(['1']);
    expect(turn3.triggered[0].matchedKeyword).toContain('Sticky');

    // Turn 5: Sticky expired (4), Cooldown active until 6 -> blocked even when keyword reappears!
    const turn5 = scanLorebooks([timedBook], {
      recentMessages: ['Another storm hits!'],
      currentTurn: 5,
      cooldownTurns: 0,
      injectedLorebookTurns: {},
      globalSettings: { scanDepth: 5 },
      lorebookTimedState: turn2.nextTimedState,
    });
    expect(turn5.triggered).toHaveLength(0);
    expect(turn5.skippedByCooldown).toContain('book-timed:1');
  });

  it('enforces Enable Web Search firewall on story-writer and passes Google Search tool on AI Studio & Vertex AI only when ON', async () => {
    // 1) Defaults to OFF and round-trips through ST preset JSON
    const defSettings = resolveChatCompletionSettings(null, null);
    expect(defSettings.enableWebSearch).toBe(false);

    const parsedPreset = parsePresetJson({
      enable_web_search: true,
      prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'Sys' }],
    });
    expect(resolveChatCompletionSettings(null, parsedPreset.samplingMeta).enableWebSearch).toBe(true);
    const exportedJson = toSillyTavernPresetJson(parsedPreset) as Record<string, unknown>;
    expect(exportedJson.enable_web_search).toBe(true);

    // 2) PreToolUse firewall on story-writer subagent
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-websearch-fw-'));
    try {
      const storage = new TavernStorage(tmpDir);
      storage.saveConfig({ enabled: true, activeCardId: 'card-test' });
      const childSession = storage.getSession('writer-sub-1');
      childSession.isWriterSubagent = true;
      storage.saveSession(childSession);
      const baseWriterPayload = {
        conversationId: 'writer-sub-1',
        rootConversationId: 'root-conv-1',
      };

      // When web search is OFF: both PC tools AND search_web are blocked
      const offRead = handlePreToolUse({ ...baseWriterPayload, toolCall: { name: 'read_file', args: {} } }, storage);
      expect(offRead.decision).toBe('deny');
      const offCmd = handlePreToolUse({ ...baseWriterPayload, toolCall: { name: 'run_command', args: {} } }, storage);
      expect(offCmd.decision).toBe('deny');
      const offSearch = handlePreToolUse({ ...baseWriterPayload, toolCall: { name: 'search_web', args: {} } }, storage);
      expect(offSearch.decision).toBe('deny');

      // When web search is ON: search_web is permitted, PC file/edit/terminal tools stay STRICTLY forbidden
      storage.saveConfig({ chatCompletion: { enable_web_search: true } });
      const onSearch = handlePreToolUse({ ...baseWriterPayload, toolCall: { name: 'search_web', args: {} } }, storage);
      expect(onSearch.decision).toBe('allow');
      const onRead = handlePreToolUse({ ...baseWriterPayload, toolCall: { name: 'read_file', args: {} } }, storage);
      expect(onRead.decision).toBe('deny');
      const onWrite = handlePreToolUse({ ...baseWriterPayload, toolCall: { name: 'write_file', args: {} } }, storage);
      expect(onWrite.decision).toBe('deny');
      const onCmd = handlePreToolUse({ ...baseWriterPayload, toolCall: { name: 'run_command', args: {} } }, storage);
      expect(onCmd.decision).toBe('deny');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 3) Google AI Studio & Vertex AI payload injects tools: [{ googleSearch: {} }] ONLY when enableWebSearch: true
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: { body?: string }) => {
      if (init?.body) capturedBodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'Grounded reply' }] } }],
        }),
        text: async () => '',
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await generateWithProfile(
        { id: 'ai', name: 'AI Studio', type: 'google_ai_studio', apiKey: 'k', modelId: 'gemini-2.5-pro' },
        { systemPrompt: 'sys', userPrompt: 'hi', enableWebSearch: true },
      );
      await generateWithProfile(
        { id: 'ai', name: 'AI Studio', type: 'google_ai_studio', apiKey: 'k', modelId: 'gemini-2.5-pro' },
        { systemPrompt: 'sys', userPrompt: 'hi', enableWebSearch: false },
      );
      await generateWithProfile(
        {
          id: 'vx',
          name: 'Vertex',
          type: 'vertex_ai',
          projectId: 'proj',
          location: 'us-central1',
          bearerToken: 'tok',
          modelId: 'gemini-2.5-pro',
        },
        { systemPrompt: 'sys', userPrompt: 'hi', enableWebSearch: true },
      );
      expect(capturedBodies[0].tools).toEqual([{ googleSearch: {} }]);
      expect(capturedBodies[1].tools).toBeUndefined();
      expect(capturedBodies[2].tools).toEqual([{ googleSearch: {} }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('places AI Lore Notebook below Chat History for KV-cache stability, expands {{scratchpad}}, intercepts <scratchpad_update>, and clones on branch fork', async () => {
    // 1) Marker order: aiLoreNotebook sits immediately below chatHistory
    const markers = ensureSystemMarkers([]);
    const idxHist = markers.findIndex((m) => m.identifier === 'chatHistory');
    const idxNote = markers.findIndex((m) => m.identifier === 'aiLoreNotebook');
    expect(idxHist).toBeGreaterThanOrEqual(0);
    expect(idxNote).toBe(idxHist + 1);

    // 2) Extraction & stripping helpers
    const extracted = extractScratchpadUpdate(
      'She drew her blade.\n<scratchpad_update>\nVol 7 Cheat Sheet:\n- Villain weakness: silver\n</scratchpad_update>\n',
    );
    expect(extracted.updatedNotebook).toContain('Villain weakness: silver');
    expect(extracted.cleaned).toBe('She drew her blade.');
    expect(stripScratchpadUpdateTags('A\n<scratchpad_update>B</scratchpad_update>\nC')).toBe('A\n\nC');

    // 3) Prompt assembly places notebook BELOW Chat History & injects KV-cache self-update instructions only when allowAiSelfUpdates is ON
    const preset = parsePresetJson({
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: 'SYS_TOP' },
        { identifier: 'chatHistory', name: 'Chat History', marker: true },
        { identifier: 'aiLoreNotebook', name: 'AI Lore Notebook', marker: true },
        { identifier: 'macroCheck', name: 'Macro', role: 'system', content: 'MACRO={{scratchpad}}' },
      ],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: 'main', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'aiLoreNotebook', enabled: true },
            { identifier: 'macroCheck', enabled: true },
          ],
        },
      ],
    });
    const baseCfg: TavernConfig = {
      ...makeBaseConfig(),
      chatCompletion: { enable_web_search: true },
      aiLoreNotebook: { enabled: true, allowAiSelfUpdates: true, targetTokenBudget: 2000 },
    };
    const bundle = assembleSessionStart({
      config: baseCfg,
      card: makeBaseCard(),
      preset,
      lorebooks: [],
      session: makeSession(),
      resumedStoryBlock: 'HISTORY_LINE_1',
      loreNotebookText: 'VOL7_CHEAT_SHEET',
      omitDeliveryBlock: false,
    });
    const histPos = bundle.systemMessage.indexOf('HISTORY_LINE_1');
    const notePos = bundle.systemMessage.indexOf('VOL7_CHEAT_SHEET');
    expect(histPos).toBeGreaterThan(-1);
    expect(notePos).toBeGreaterThan(histPos);
    expect(bundle.systemMessage).toContain('MACRO=VOL7_CHEAT_SHEET');
    expect(bundle.systemMessage).toContain('<scratchpad_update>');
    expect(bundle.systemMessage).toContain('search_web');
    expect(bundle.tokenReport.promptTokens.aiLoreNotebook).toBeGreaterThan(0);

    // Read-only mode omits <scratchpad_update> self-update instructions
    const readOnlyBundle = assembleSessionStart({
      config: {
        ...baseCfg,
        aiLoreNotebook: { enabled: true, allowAiSelfUpdates: false, targetTokenBudget: 2000 },
      },
      card: makeBaseCard(),
      preset,
      lorebooks: [],
      session: makeSession(),
      resumedStoryBlock: 'HISTORY_LINE_1',
      loreNotebookText: 'VOL7_CHEAT_SHEET',
      omitDeliveryBlock: true,
    });
    expect(readOnlyBundle.systemMessage).toContain('VOL7_CHEAT_SHEET');
    expect(readOnlyBundle.systemMessage).not.toContain('<scratchpad_update>');

    // 4) commitStoryTurn intercepts <scratchpad_update>, saves to branch notebook, strips from saved prose, and clones on fork
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-lore-notebook-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      const card = makeBaseCard();
      storage.saveCard(card);
      storage.saveConfig({
        enabled: true,
        activeCardId: card.id,
        aiLoreNotebook: { enabled: true, allowAiSelfUpdates: true, targetTokenBudget: 2000 },
      });

      const res = await commitStoryTurn(
        {
          userMessage: 'We enter the citadel.',
          narrative: 'Cold wind howled across the ramparts.\n\n<scratchpad_update>Citadel Boss: immune to fire.</scratchpad_update>',
        },
        storage,
        storyLog,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.turn.narrative).toBe('Cold wind howled across the ramparts.');
        expect(res.turn.narrative).not.toContain('<scratchpad_update>');
        expect(res.turn.displayNarrative ?? '').not.toContain('<scratchpad_update>');
      }
      const saved = storage.getBranchLoreNotebook(card.id);
      expect(saved.content).toBe('Citadel Boss: immune to fire.');
      expect(saved.lastUpdatedMessageId).toBe(2); // #0 greeting, #1 user, #2 assistant

      // Branch fork copies notebook cleanly
      storage.copyBranchLoreNotebook(card.id, `${card.id}__slot_fork`);
      expect(storage.getBranchLoreNotebook(`${card.id}__slot_fork`).content).toBe('Citadel Boss: immune to fire.');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('natively styles <internal_states>, detects all 10 data-sections, formats .tis-row & .tis-scene-header, normalizes legacy styles, and resolves all 5 UI Studio themes', () => {
    // 1) All 10 section detections
    expect(detectInternalStateSection('👥 NPC Registry')).toBe('npc');
    expect(detectInternalStateSection('💭 Character Inner Thoughts')).toBe('thoughts');
    expect(detectInternalStateSection('❤️ Bonds & Affection')).toBe('bonds');
    expect(detectInternalStateSection('🎒 Inventory & Gear')).toBe('inventory');
    expect(detectInternalStateSection('🎲 D&D Combat & Rolls')).toBe('dnd');
    expect(detectInternalStateSection('🌍 World Simulation')).toBe('worldsim');
    expect(detectInternalStateSection('🔫 Chekhov Foreshadowing')).toBe('chekhov');
    expect(detectInternalStateSection('📓 GM Notebook')).toBe('gm');
    expect(detectInternalStateSection('⚛️ Physics & Momentum')).toBe('physics');
    expect(detectInternalStateSection('Miscellaneous Notes')).toBe('generic');

    // 2) Full native HTML transform: scene header + outer/inner details + dash rows + legacy style stripping
    const raw = [
      '[ 🕰️ 21:45 | 📅 Oct 12 | 📍 Neon Alley ]',
      'Rain hissed against the asphalt.',
      '<internal_states>',
      '<details style="background:red"><summary style="color:yellow">Internal States</summary>',
      '<details><summary>👥 NPC Registry</summary>',
      '- <b>Rei</b> | <span style="color:lime">Watching from the rooftop</span>',
      '- <b>Ken</b> | Reloading sidearm',
      '</details>',
      '<details><summary>📓 GM Notebook</summary>',
      '- <b>Pacing</b> | Escalate ambush next turn',
      '</details>',
      '</details>',
      '</internal_states>',
    ].join('\n');

    const styled = styleNativeInternalStates(raw, { normalizeLegacyInlineStyles: true });
    expect(styled).toContain('class="tis-scene-header"');
    expect(styled).toContain('class="tis-internal-states"');
    expect(styled).toContain('class="tis-outer-details"');
    expect(styled).toContain('class="tis-outer-summary"');
    expect(styled).toContain('class="tis-section" data-section="npc"');
    expect(styled).toContain('class="tis-section" data-section="gm"');
    expect(styled).toContain('<div class="tis-row"><b>Rei</b> <span class="tis-sep">|</span> <span>Watching from the rooftop</span></div>');
    expect(styled).not.toContain('background:red');
    expect(styled).not.toContain('color:yellow');
    expect(styled).not.toContain('color:lime');

    // With normalizeLegacyInlineStyles: false, existing inline styles on inner tags are preserved
    const preserved = styleNativeInternalStates(raw, { normalizeLegacyInlineStyles: false });
    expect(preserved).toContain('color:lime');

    // 3) UI Studio themes & selector guide (2 Vintage Newspaper editions + 5 classic themes = 7)
    expect(BUILT_IN_UI_THEMES).toHaveLength(7);
    expect(BUILT_IN_UI_THEMES.map((t) => t.id)).toContain('aged-sepia-gazette');
    expect(BUILT_IN_UI_THEMES.map((t) => t.id)).toContain('midnight-noir-press');
    for (const theme of BUILT_IN_UI_THEMES) {
      const css = resolveUiStudioThemeCss({
        activeThemeId: theme.id,
        customCss: '.tis-test-custom { color: cyan; }',
        normalizeLegacyInlineStyles: true,
        savedPresets: [],
      });
      expect(css).toContain('.tis-internal-states');
      expect(css).toContain('.tis-test-custom { color: cyan; }');
    }
    expect(UI_SELECTOR_GUIDE_MD).toContain('tis-internal-states');
    expect(UI_SELECTOR_GUIDE_MD).toContain('.tis-scene-header');
    expect(UI_SELECTOR_GUIDE_MD).toContain('.tis-pop-graphics');
    expect(UI_SELECTOR_GUIDE_MD).toContain('`gm`');
  });

  it('omits fake <think> prompt & [Response Length Limit], deduplicates clean English delivery, gates optional tags, and requests native API thoughts', async () => {
    const cleanCard = makeBaseCard();
    const session = makeSession();
    session.isWriterSubagent = true;
    const bundle = assembleSessionStart({
      config: {
        ...makeBaseConfig(),
        directorMode: true,
        writerCommitMode: 'plain_text_stop_hook',
        showModelThinking: true,
        chatCompletion: { openai_max_context: 145000, openai_max_tokens: 5000 },
      },
      card: cleanCard,
      preset: null,
      lorebooks: [],
      session,
      omitDeliveryBlock: false,
    });

    // 1) Zero fake <think> prompt, zero [Response Length Limit], zero [Story Panel Delivery] meta-boilerplate in plain-text mode
    expect(bundle.systemMessage).not.toContain('Wrap your brief internal');
    expect(bundle.systemMessage).not.toContain('<think>');
    expect(bundle.systemMessage).not.toContain('[Response Length Limit]');
    expect(bundle.systemMessage).not.toContain('[Story Panel Delivery]');
    expect(bundle.systemMessage).not.toContain('story_commit_turn');
    expect(bundle.systemMessage).not.toContain('Stop hook');
    expect(bundle.systemMessage).not.toContain('<StatusPlaceHolderImpl/>');
    expect(bundle.systemMessage).not.toContain('<memory_summary>');
    // Effective budget still reserves maxResponseTokens (145k - 5k = 140k)
    expect(bundle.tokenReport.effectiveContextSize).toBe(140000);
    expect(bundle.promptSnapshot.segments.some((s) => s.label === 'Response Length Limit')).toBe(false);
    expect(bundle.promptSnapshot.segments.some((s) => s.label === 'Story Panel Delivery')).toBe(false);

    // 1b) Agent routing: tool-free story-writer by default, story-writer-web ONLY when Enable Web Search is ON
    expect(resolveDirectorSubagentTypes('story-writer', { enableWebSearch: false }).writerType).toBe('story-writer');
    expect(resolveDirectorSubagentTypes('story-writer', { enableWebSearch: true }).writerType).toBe('story-writer-web');
    expect(resolveDirectorSubagentTypes('story-writer-enhanced', { enableWebSearch: false }).writerType).toBe('story-writer-enhanced');
    expect(resolveDirectorSubagentTypes('story-writer-enhanced', { enableWebSearch: true }).writerType).toBe('story-writer-enhanced-web');

    // 1c) Post-delete trailing User message completion: appendTurn attaches AI reply in-place without duplicating user message
    const tmpTrailing = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-trailing-user-'));
    try {
      const store = new StoryLogStore(tmpTrailing);
      store.appendTurn('card-test', { userMessage: 'First move', narrative: 'First reply' });
      store.appendTurn('card-test', { userMessage: 'Second move', narrative: 'Second reply' });
      store.deleteLastMessages('card-test', 1); // leaves trailing userOnly turn #2
      const afterDel = store.readTurns('card-test');
      expect(afterDel).toHaveLength(2);
      expect(afterDel[1].userOnly).toBe(true);
      expect(afterDel[1].userMessage).toBe('Second move');
      const prevUserTurnId = afterDel[1].turnId;

      const completed = store.appendTurn('card-test', { userMessage: 'Second move', narrative: 'Fresh second reply' });
      const afterReply = store.readTurns('card-test');
      expect(afterReply).toHaveLength(2);
      expect(afterReply[1].userOnly).toBeUndefined();
      expect(afterReply[1].userMessage).toBe('Second move');
      expect(afterReply[1].narrative).toBe('Fresh second reply');
      expect(completed.turnId).not.toBe(prevUserTurnId);
    } finally {
      fs.rmSync(tmpTrailing, { recursive: true, force: true });
    }

    // 2) Direct API connections pass includeThoughts via thinkingConfig and maxOutputTokens via generationConfig
    const captured: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: { body?: string }) => {
      if (init?.body) captured.push(JSON.parse(init.body) as Record<string, unknown>);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'Native model summary', thought: true },
                  { text: 'Clean prose reply' },
                ],
              },
            },
          ],
        }),
        text: async () => '',
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const resOn = await generateWithProfile(
        { id: 'ai', name: 'AI Studio', type: 'google_ai_studio', apiKey: 'k', modelId: 'gemini-2.5-pro', thinkingLevel: 'medium' },
        { systemPrompt: 'sys', userPrompt: 'hi', maxTokens: 5000, includeThoughts: true },
      );
      expect(resOn.thought).toBe('Native model summary');
      expect(resOn.text).toBe('Clean prose reply');
      const genOn = captured[0].generationConfig as Record<string, unknown>;
      expect(genOn.maxOutputTokens).toBe(5000);
      expect((genOn.thinkingConfig as Record<string, unknown>).includeThoughts).toBe(true);

      await generateWithProfile(
        { id: 'ai', name: 'AI Studio', type: 'google_ai_studio', apiKey: 'k', modelId: 'gemini-2.5-pro', thinkingLevel: 'medium' },
        { systemPrompt: 'sys', userPrompt: 'hi', maxTokens: 5000, includeThoughts: false },
      );
      const genOff = captured[1].generationConfig as Record<string, unknown>;
      expect((genOff.thinkingConfig as Record<string, unknown>).includeThoughts).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('v2.0: preserves config.json on partial/undefined saves, prunes 0t stubs, supports manual message/swipe insertion & /addas /adduser, and computes visual Context Cutoff boundary', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-v2-qol-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const card = makeBaseCard();
      storage.saveCard(card);
      storage.saveConfig({ enabled: true, activeCardId: card.id, userName: 'Arthur' });

      // 1) Partial save with undefined core keys MUST NOT overwrite enabled: true or directorMode
      storage.saveConfig({
        userName: 'Elena',
        enabled: undefined as unknown as boolean,
        directorMode: undefined as unknown as boolean,
      });
      const reloadedCfg = storage.getConfig();
      expect(reloadedCfg.enabled).toBe(true);
      expect(reloadedCfg.activeCardId).toBe(card.id);
      expect(reloadedCfg.userName).toBe('Elena');

      // 2) Manual message & swipe insertion + /addas /adduser command parser
      expect(parseAddMessageCommand('/addas The rain lashed the cobblestones.')).toEqual({
        role: 'assistant',
        text: 'The rain lashed the cobblestones.',
      });
      expect(parseAddMessageCommand('/adduser I step beneath the awning.')).toEqual({
        role: 'user',
        text: 'I step beneath the awning.',
      });
      expect(parseAddMessageCommand('Just normal dialogue')).toBeNull();

      const log = new StoryLogStore(tmpDir);
      // Append combined turn, then insert below user (splits turn), insert below greeting, and paste swipe
      const t1 = log.appendTurn(card.id, { userMessage: 'Hello there', narrative: 'Good evening.' });
      const belowUser = log.insertManualMessage(card.id, {
        role: 'assistant',
        text: 'Inserted between user and original reply.',
        afterTurnId: t1.turnId,
        afterPart: 'user',
      });
      expect(belowUser.turns).toHaveLength(3);
      expect(belowUser.turns[0].userOnly).toBe(true);
      expect(belowUser.turns[0].userMessage).toBe('Hello there');
      expect(belowUser.turns[1].narrative).toBe('Inserted between user and original reply.');
      expect(belowUser.turns[2].narrative).toBe('Good evening.');

      const belowGreeting = log.insertManualMessage(card.id, {
        role: 'user',
        text: 'Inserted right after greeting #0.',
        userName: 'Elena',
        afterTurnId: '__greeting__',
      });
      expect(belowGreeting.turns[0].userMessage).toBe('Inserted right after greeting #0.');

      const targetAiTurn = belowGreeting.turns[2];
      const swiped = log.addManualSwipe(card.id, targetAiTurn.turnId, {
        text: 'Alternative pasted swipe prose.',
      });
      expect(swiped.updatedTurn.swipes).toHaveLength(2);
      expect(swiped.updatedTurn.swipeId).toBe(1);
      expect(swiped.updatedTurn.narrative).toBe('Alternative pasted swipe prose.');

      // 3) Prune 0t empty assistant stubs & reject 0t commits
      log.appendTurn(card.id, { userMessage: 'Stuck prompt', narrative: '   ' });
      log.appendTurn(card.id, { narrative: '   ' });
      const pruned = log.pruneEmptyAssistantStubs(card.id);
      expect(pruned).toBe(2);
      const afterPrune = log.readTurns(card.id);
      expect(afterPrune.at(-1)?.userOnly).toBe(true);
      expect(afterPrune.at(-1)?.userMessage).toBe('Stuck prompt');

      const emptyCommit = await commitStoryTurn({ narrative: '   ' }, storage, log);
      expect(emptyCommit.ok).toBe(false);

      // 4) Visual Context Cutoff Divider calculation when history exceeds budget
      const cutoffLog = new StoryLogStore(tmpDir);
      const longChunk = 'The antique printing press clattered rhythmically through the misty London night. '.repeat(20);
      for (let i = 1; i <= 6; i++) {
        cutoffLog.appendTurn('cutoff-story', {
          userMessage: `Question ${i}: ${longChunk}`,
          narrative: `Answer ${i}: ${longChunk}`,
        });
      }
      const cutoffCard = { ...card, id: 'cutoff-story' };
      storage.saveCard(cutoffCard);
      storage.saveConfig({
        enabled: true,
        activeCardId: 'cutoff-story',
        chatCompletion: { openai_max_context: 1800, openai_max_tokens: 400 },
      });
      const report = await buildPromptTokenReport(storage, cutoffLog);
      expect(report.trimmedHistoryCount ?? 0).toBeGreaterThan(0);
      expect(report.contextCutoffMessageId).not.toBeNull();
      expect(typeof report.contextCutoffMessageId).toBe('number');
      expect((report.contextCutoffMessageId ?? 0)).toBeGreaterThan(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sanitizes Gemini payloads, supports native Flex mode (serviceTier + header + 15m timeout), deep-merges Extra Body, strips Exclude Keys, and returns detailed Test Connection status', async () => {
    // 1) Extra Body JSON + YAML parsing
    expect(parseExtraBody('{"service_tier":"flex","generationConfig":{"seed":7}}')).toEqual({
      service_tier: 'flex',
      generationConfig: { seed: 7 },
    });
    expect(
      parseExtraBody('# comment\nservice_tier: flex\ngenerationConfig:\n  seed: 42\n  candidateCount: 1\n'),
    ).toEqual({
      service_tier: 'flex',
      generationConfig: { seed: 42, candidateCount: 1 },
    });

    // 2) Mock fetch & spy on setTimeout to verify 15-min Flex timeout, headers, sanitized Gemini payload, Extra Body, Exclude Keys
    const capturedCalls: Array<{
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];
    const timeoutSpies: number[] = [];
    const origSetTimeout = globalThis.setTimeout;
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, delay?: number, ...rest: unknown[]) => {
      if (typeof delay === 'number') timeoutSpies.push(delay);
      return origSetTimeout(fn, delay, ...(rest as []));
    }) as typeof setTimeout);

    const fetchMock = vi.fn(async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      const parsedBody = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      capturedCalls.push({
        url: String(url),
        headers: init?.headers ?? {},
        body: parsedBody,
      });
      if (String(url).includes('max-tokens-empty')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => '',
          json: async () => ({
            candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ thought: true, text: 'thinking...' }] } }],
          }),
        };
      }
      if (String(url).includes('blocked-model')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => '',
          json: async () => ({
            promptFeedback: { blockReason: 'SAFETY' },
            candidates: [],
          }),
        };
      }
      if (String(url).includes('fail-model')) {
        return {
          ok: false,
          status: 400,
          headers: new Headers(),
          text: async () =>
            JSON.stringify({
              error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' },
            }),
          json: async () => ({}),
        };
      }
      if (String(url).includes('/chat/completions')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => '',
          json: async () => ({
            model: 'local-qwen',
            service_tier: 'flex',
            choices: [{ message: { content: 'OpenAI reply' } }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'x-gemini-service-tier': 'flex' }),
        text: async () => '',
        json: async () => ({
          serviceTier: 'flex',
          candidates: [{ content: { parts: [{ text: 'Gemini Flex OK' }] } }],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      // A) Google AI Studio with Flex via Extra Body YAML + unsupported penalty keys + excludeBodyKeys
      const flexRes = await generateWithProfile(
        {
          id: 'g-flex',
          name: 'Gemini Flex',
          type: 'google_ai_studio',
          apiKey: 'AIzaTest',
          modelId: 'gemini-2.5-pro',
          serviceTier: 'standard',
          extraBody: 'service_tier: flex\nfrequencyPenalty: 0.9\npresence_penalty: 0.8\nminP: 0.05\ngenerationConfig:\n  seed: 99\n  topA: 0.2',
          excludeBodyKeys: 'top_k, temperature',
        },
        {
          systemPrompt: 'sys',
          userPrompt: 'hello',
          temperature: 0.8,
          topK: 40,
          topP: 0.95,
          frequencyPenalty: 0.5,
          presencePenalty: 0.4,
          repetitionPenalty: 1.1,
          minP: 0.05,
          topA: 0.1,
        },
      );
      expect(flexRes.text).toBe('Gemini Flex OK');
      expect(flexRes.serviceTier).toBe('flex');
      const call0 = capturedCalls[0];
      expect(call0.body.serviceTier).toBe('flex');
      expect(call0.body.service_tier).toBeUndefined();
      expect(call0.headers['x-gemini-service-tier']).toBe('flex');
      expect(timeoutSpies).toContain(FLEX_MODE_TIMEOUT_MS);
      const genCfg0 = call0.body.generationConfig as Record<string, unknown>;
      expect(genCfg0.seed).toBe(99);
      expect(genCfg0.topP).toBe(0.95);
      // Excluded keys stripped from generationConfig
      expect(genCfg0.topK).toBeUndefined();
      expect(genCfg0.temperature).toBeUndefined();
      // Unsupported Gemini penalty/sampler keys NEVER sent anywhere
      expect(JSON.stringify(call0.body)).not.toMatch(/frequencyPenalty|presencePenalty|repetitionPenalty|minP|topA|frequency_penalty|presence_penalty/);

      // B) Vertex AI with dropdown serviceTier: 'flex'
      await generateWithProfile(
        {
          id: 'vx-flex',
          name: 'Vertex Flex',
          type: 'vertex_ai',
          projectId: 'my-proj',
          location: 'us-central1',
          bearerToken: 'ya29.test',
          modelId: 'gemini-2.5-flash',
          serviceTier: 'flex',
        },
        { systemPrompt: 'sys', userPrompt: 'hi' },
      );
      expect(capturedCalls[1].body.serviceTier).toBe('flex');
      expect(capturedCalls[1].headers['x-gemini-service-tier']).toBe('flex');

      // C) OpenAI-compatible keeps raw snake_case `service_tier` intact and strips excludeBodyKeys
      await generateWithProfile(
        {
          id: 'oa-1',
          name: 'Local',
          type: 'openai_compatible',
          baseUrl: 'http://localhost:1234/v1',
          modelId: 'local-qwen',
          extraBody: 'service_tier: flex\nrepeat_penalty: 1.08',
          excludeBodyKeys: 'frequency_penalty, presence_penalty',
        },
        {
          systemPrompt: 'sys',
          userPrompt: 'hi',
          temperature: 0.7,
          frequencyPenalty: 0.4,
          presencePenalty: 0.3,
        },
      );
      expect(capturedCalls[2].body.service_tier).toBe('flex');
      expect(capturedCalls[2].body.repeat_penalty).toBe(1.08);
      expect(capturedCalls[2].body.frequency_penalty).toBeUndefined();
      expect(capturedCalls[2].body.presence_penalty).toBeUndefined();
      expect(capturedCalls[2].body.temperature).toBe(0.7);

      // D) testConnectionProfile sends maxTokens=1024 (room for thinking models), returns model/latency/tier on 200,
      //    exact HTTP status + error on 400, and exact finishReason / blockReason on empty responses
      const okTest = await testConnectionProfile({
        id: 'g-ok',
        name: 'Gemini OK',
        type: 'google_ai_studio',
        apiKey: 'AIzaTest',
        modelId: 'gemini-2.5-pro',
        thinkingLevel: 'medium',
        serviceTier: 'flex',
      });
      expect(okTest.ok).toBe(true);
      expect(okTest.model).toBe('gemini-2.5-pro');
      expect(okTest.serviceTier).toBe('flex');
      expect(okTest.httpStatus).toBe(200);
      expect(okTest.message).toContain('gemini-2.5-pro');
      expect(okTest.message).toContain('tier: flex');
      const okTestCall = capturedCalls[capturedCalls.length - 1];
      expect((okTestCall.body.generationConfig as Record<string, unknown>).maxOutputTokens).toBe(1024);

      const oaTest = await testConnectionProfile({
        id: 'oa-test',
        name: 'Local Test',
        type: 'openai_compatible',
        baseUrl: 'http://localhost:1234/v1',
        modelId: 'local-qwen',
      });
      expect(oaTest.ok).toBe(true);
      expect(capturedCalls[capturedCalls.length - 1].body.max_tokens).toBe(1024);

      const maxTokErr = await testConnectionProfile({
        id: 'g-maxtok',
        name: 'Gemini MaxTok',
        type: 'google_ai_studio',
        apiKey: 'AIzaTest',
        modelId: 'max-tokens-empty',
      });
      expect(maxTokErr.ok).toBe(false);
      expect(maxTokErr.message).toContain('finishReason: MAX_TOKENS');

      const blockErr = await testConnectionProfile({
        id: 'vx-block',
        name: 'Vertex Block',
        type: 'vertex_ai',
        projectId: 'my-proj',
        location: 'us-central1',
        bearerToken: 'ya29.test',
        modelId: 'blocked-model',
      });
      expect(blockErr.ok).toBe(false);
      expect(blockErr.message).toContain('blockReason: SAFETY');

      const errTest = await testConnectionProfile({
        id: 'g-err',
        name: 'Gemini Fail',
        type: 'google_ai_studio',
        apiKey: 'bad',
        modelId: 'fail-model',
      });
      expect(errTest.ok).toBe(false);
      expect(errTest.httpStatus).toBe(400);
      expect(errTest.message).toContain('400');
      expect(errTest.message).toContain('API key not valid');
    } finally {
      setTimeoutSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('assembles true structured multi-turn payloads (systemInstruction + alternating contents[]/messages[] with @ Depth N) and streams live SSE thoughts + prose on Gemini & OpenAI-compat', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-struct-stream-'));
    try {
      const log = new StoryLogStore(tmpDir);
      log.appendTurn('card-struct', {
        userMessage: 'I step into the lantern-lit bookshop.',
        narrative: 'The brass bell chimes overhead as Mara glances up from her ledger.',
      });
      const turns = log.readTurns('card-struct');
      const card = { ...makeBaseCard(), id: 'card-struct', name: 'Mara', firstMessage: 'Rain taps on the shop window.' };
      const preset = parsePresetJson({
        prompts: [
          { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'STATIC_MAIN_PROMPT', enabled: true },
          { identifier: 'worldInfoBefore', name: 'World Info (before)', role: 'system', marker: true, enabled: true },
          { identifier: 'charDescription', name: 'Char Description', role: 'system', marker: true, enabled: true },
          { identifier: 'chatHistory', name: 'Chat History', role: 'system', marker: true, enabled: true },
          {
            identifier: 'depth1-dynamic',
            name: 'Dynamic Outlet @1',
            role: 'user',
            injection_position: 1,
            injection_depth: 1,
            injection_order: 100,
            content: 'OUTLET_AT_DEPTH_1',
            enabled: true,
          },
          {
            identifier: 'depth0-gm',
            name: 'GM Notebook @0',
            role: 'system',
            injection_position: 1,
            injection_depth: 0,
            injection_order: 100,
            content: '<internal_gmnotebook>DEPTH_0_REMINDER</internal_gmnotebook>',
            enabled: true,
          },
        ],
      });

      const structured = assembleChatCompletionMessages({
        config: {
          ...makeBaseConfig(),
          activeCardId: card.id,
          aiLoreNotebook: { enabled: true, allowAiSelfUpdates: false, targetTokenBudget: 2000 },
        },
        card,
        preset,
        lorebooks: [],
        session: makeSession(),
        historyItemsBuilder: (budget, opts) =>
          log.collectBudgetedHistoryItems(turns, card.name, 'User', {
            maxContextTokens: budget,
            namesBehavior: opts.namesBehavior,
            hasOpening: true,
            openingText: card.firstMessage,
          }),
        currentUserInput: 'I ask Mara about the missing folio.',
        loreNotebookText: 'NOTEBOOK_ARC_FACT',
      });

      // 1) systemInstruction contains strictly static pre-history prompts — NEVER Chat History or ### Turn N!
      expect(structured.systemInstruction).toContain('STATIC_MAIN_PROMPT');
      expect(structured.systemInstruction).not.toContain('I step into the lantern-lit bookshop.');
      expect(structured.systemInstruction).not.toContain('The brass bell chimes overhead');
      expect(structured.systemInstruction).not.toContain('### Turn');

      // 2) Gemini structured contents[] preserves alternating real turns + exact @ Depth 1 / @ Depth 0 ordering
      const geminiBuilt = buildGeminiStructuredContents(structured);
      expect(geminiBuilt.systemInstructionText).toContain('STATIC_MAIN_PROMPT');
      expect(geminiBuilt.contents.length).toBeGreaterThanOrEqual(4);
      // Opening #0 (model) -> User #1 (user) -> AI #2 (model) -> separate user entries: Notebook, Depth 1, Latest User #3, Depth 0
      expect(geminiBuilt.contents[0].role).toBe('model');
      expect(geminiBuilt.contents[0].parts[0].text).toContain('Rain taps on the shop window.');
      expect(geminiBuilt.contents[1].role).toBe('user');
      expect(geminiBuilt.contents[1].parts[0].text).toContain('I step into the lantern-lit bookshop.');
      expect(geminiBuilt.contents[2].role).toBe('model');
      expect(geminiBuilt.contents[2].parts[0].text).toContain('The brass bell chimes overhead');
      const gemTexts = geminiBuilt.contents.map((c) => c.parts[0].text);
      const gemNotebookIdx = gemTexts.findIndex((t) => t.includes('NOTEBOOK_ARC_FACT'));
      const gemOutletIdx = gemTexts.findIndex((t) => t.includes('OUTLET_AT_DEPTH_1'));
      const gemLatestUserIdx = gemTexts.findIndex((t) => t.includes('I ask Mara about the missing folio.'));
      const gemDepth0Idx = gemTexts.findIndex((t) => t.includes('DEPTH_0_REMINDER'));
      expect(gemNotebookIdx).toBeGreaterThan(2);
      expect(gemOutletIdx).toBeGreaterThan(2);
      expect(gemLatestUserIdx).toBeGreaterThan(gemNotebookIdx);
      expect(gemLatestUserIdx).toBeGreaterThan(gemOutletIdx);
      expect(gemDepth0Idx).toBeGreaterThan(gemLatestUserIdx);
      expect(gemLatestUserIdx).not.toBe(gemDepth0Idx);

      // 3) OpenAI structured messages[] preserves leading system + real assistant/user turns + Depth 0 tail
      const oaMessages = buildOpenAiStructuredMessages(structured);
      expect(oaMessages[0].role).toBe('system');
      expect(oaMessages[0].content).toContain('STATIC_MAIN_PROMPT');
      expect(oaMessages[0].content).not.toContain('The brass bell chimes overhead');
      expect(oaMessages.some((m) => m.role === 'assistant' && m.content.includes('The brass bell chimes overhead'))).toBe(true);
      expect(oaMessages.some((m) => m.role === 'user' && m.content.includes('I step into the lantern-lit bookshop.'))).toBe(true);
      const latestUserIdx = oaMessages.findIndex((m) => m.role === 'user' && m.content.includes('I ask Mara about the missing folio.'));
      const depth0Idx = oaMessages.findIndex((m) => m.content.includes('DEPTH_0_REMINDER'));
      expect(latestUserIdx).toBeGreaterThan(0);
      expect(depth0Idx).toBeGreaterThan(latestUserIdx);

      // 4) Live SSE Streaming on Google AI Studio (:streamGenerateContent?alt=sse + Flex) & OpenAI-Compat (stream: true)
      const makeSseStream = (chunks: string[]) => {
        const encoder = new TextEncoder();
        return new ReadableStream<Uint8Array>({
          start(controller) {
            for (const c of chunks) controller.enqueue(encoder.encode(c));
            controller.close();
          },
        });
      };

      const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
          const urlStr = String(url);
          capturedRequests.push({
            url: urlStr,
            headers: init?.headers ?? {},
            body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {},
          });
          if (urlStr.includes(':streamGenerateContent')) {
            return new Response(
              makeSseStream([
                `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: 'Plan: ' }] } }] })}\n\n`,
                `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: 'reveal the ledger.' }] } }] })}\n\n`,
                `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Mara slid ' }] } }] })}\n\n`,
                `data: ${JSON.stringify({ serviceTier: 'flex', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'the folio across.' }] } }] })}\n\n`,
              ]),
              { status: 200, headers: { 'Content-Type': 'text/event-stream', 'x-gemini-service-tier': 'flex' } },
            );
          }
          return new Response(
            makeSseStream([
              `data: ${JSON.stringify({ model: 'qwen3-local', choices: [{ delta: { reasoning_content: 'Check tone. ' } }] })}\n\n`,
              `data: ${JSON.stringify({ model: 'qwen3-local', choices: [{ delta: { content: 'She whispered, ' } }] })}\n\n`,
              `data: ${JSON.stringify({ model: 'qwen3-local', choices: [{ delta: { content: '"Take this."' } }] })}\n\n`,
              'data: [DONE]\n\n',
            ]),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          );
        }),
      );

      try {
        const geminiDeltas: Array<{ fullProse: string; fullThought: string }> = [];
        const gemStreamRes = await generateWithProfile(
          {
            id: 'g-stream',
            name: 'Gemini Flex Stream',
            type: 'google_ai_studio',
            apiKey: 'AIzaTest',
            modelId: 'gemini-2.5-pro',
            thinkingLevel: 'medium',
            serviceTier: 'flex',
          },
          {
            systemPrompt: '',
            userPrompt: 'I ask Mara about the missing folio.',
            structuredPayload: structured,
            stream: true,
            includeThoughts: true,
            onDelta: (d) => geminiDeltas.push({ fullProse: d.fullProse, fullThought: d.fullThought }),
          },
        );
        expect(capturedRequests[0].url).toContain(':streamGenerateContent?alt=sse');
        expect(capturedRequests[0].headers['x-gemini-service-tier']).toBe('flex');
        expect(capturedRequests[0].body.serviceTier).toBe('flex');
        expect(Array.isArray(capturedRequests[0].body.contents)).toBe(true);
        expect((capturedRequests[0].body.contents as unknown[]).length).toBeGreaterThanOrEqual(4);
        expect(geminiDeltas.length).toBe(4);
        expect(geminiDeltas[1].fullThought).toBe('Plan: reveal the ledger.');
        expect(gemStreamRes.thought).toBe('Plan: reveal the ledger.');
        expect(gemStreamRes.text).toBe('Mara slid the folio across.');
        expect(gemStreamRes.serviceTier).toBe('flex');

        const oaDeltas: Array<{ fullProse: string; fullThought: string }> = [];
        const oaStreamRes = await generateWithProfile(
          {
            id: 'oa-stream',
            name: 'LM Studio Stream',
            type: 'openai_compatible',
            baseUrl: 'http://localhost:1234/v1',
            modelId: 'qwen3-local',
          },
          {
            systemPrompt: '',
            userPrompt: 'I ask Mara about the missing folio.',
            structuredPayload: structured,
            stream: true,
            includeThoughts: true,
            onDelta: (d) => oaDeltas.push({ fullProse: d.fullProse, fullThought: d.fullThought }),
          },
        );
        expect(capturedRequests[1].body.stream).toBe(true);
        expect(Array.isArray(capturedRequests[1].body.messages)).toBe(true);
        expect((capturedRequests[1].body.messages as unknown[]).length).toBeGreaterThanOrEqual(4);
        expect(oaDeltas.length).toBe(3);
        expect(oaStreamRes.thought).toBe('Check tone.');
        expect(oaStreamRes.text).toBe('She whispered, "Take this."');
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('normalizes \\r\\n and double-escaped \\\\n, removes fake --- dividers, emits distinct Gemini systemInstruction.parts when squash is OFF, and runs Prompt-Only regexes at exact Depth on structured contents[]', async () => {
    // 1) Unit checks on normalizePayloadText
    expect(
      normalizePayloadText(
        'Line A\r\n<internal_states><details><summary>NPC</summary>\\n- <b>Mara</b> | alert\\nLine 2</details></internal_states>',
      ),
    ).toBe('Line A\n<internal_states><details><summary>NPC</summary>\n- <b>Mara</b> | alert\nLine 2</details></internal_states>');
    // Preserves inline/fenced code, EJS templates, and Windows paths
    expect(normalizePayloadText('Path C:\\new\\notes and `a\\nb`')).toBe('Path C:\\new\\notes and `a\\nb`');
    expect(normalizePayloadText('<% const x = s.split("\\n"); %>\r\nOK')).toBe('<% const x = s.split("\\n"); %>\nOK');

    // 2) Imported .jsonl turns normalize \r\n and double-escaped \\n inside <internal_states>
    const jsonlRaw = [
      JSON.stringify({ user_name: 'Alex', character_name: 'Mara' }),
      JSON.stringify({ name: 'Alex', is_user: true, mes: 'Hello\r\nWorld' }),
      JSON.stringify({
        name: 'Mara',
        is_user: false,
        mes: 'Prose line 1\r\nProse line 2\r\n<internal_states>\\n- <b>Mood</b> | calm\\n</internal_states>',
      }),
    ].join('\n');
    const imported = parseSillyTavernChatJsonl(jsonlRaw, { preserveMessageIds: true });
    expect(imported.turns[0].userMessage).toBe('Hello\nWorld');
    expect(imported.turns[0].narrative).toBe(
      'Prose line 1\nProse line 2\n<internal_states>\n- <b>Mood</b> | calm\n</internal_states>',
    );
    expect(imported.turns[0].narrative).not.toContain('\r');
    expect(imported.turns[0].narrative).not.toContain('\\n');

    // 3) Structured payload: zero --- dividers, clean \n, squash OFF -> multiple systemInstruction.parts[],
    //    squash ON -> single \n\n-joined part, AND Prompt-Only regexes (minDepth: 1) strip GFX wrappers on prior AI + Greeting #0!
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-payload-clean-'));
    try {
      const log = new StoryLogStore(tmpDir);
      log.appendTurn('card-clean', {
        userMessage: 'I check the notice board.\r\nAny news?',
        narrative:
          '<div style="color:red;border:1px solid gold">GFX_BANNER_OLD</div>\r\nMara points to the parchment.\r\n<internal_states>\\n- <b>Mara</b> | watching\\n</internal_states>',
      });
      const turns = log.readTurns('card-clean');

      const card = {
        ...makeBaseCard(),
        id: 'card-clean',
        name: 'Mara',
        description: 'Shopkeeper\r\nKeeper of forbidden folios.',
        personality: 'Sharp\r\nObservant',
        firstMessage: '<div style="background:#000">GREETING_GFX</div>\r\nWelcome inside.',
        regexScripts: [
          {
            id: 'card-display-only',
            scriptName: 'Display Only Decoration',
            findRegex: '/Mara/g',
            replaceString: 'DISPLAY_SHOULD_NOT_RUN_ON_PROMPT',
            disabled: false,
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
          },
        ],
      };

      const lorebook = parseLorebookJson({
        name: 'CleanBook',
        entries: [
          {
            id: 1,
            keys: [],
            comment: 'World Rules',
            content: 'Rule 1\r\nRule 2\\nRule 3',
            enabled: true,
            constant: true,
            position: 'before_char',
            insertion_order: 10,
          },
        ],
      });

      const preset = parsePresetJson({
        prompts: [
          { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'MAIN_LINE_1\r\nMAIN_LINE_2', enabled: true },
          { identifier: 'worldInfoBefore', name: 'Lorebook Before', role: 'system', marker: true, enabled: true },
          { identifier: 'charDescription', name: 'Char Description', role: 'system', marker: true, enabled: true },
          { identifier: 'charPersonality', name: 'Char Personality', role: 'system', marker: true, enabled: true },
          { identifier: 'chatHistory', name: 'Chat History', role: 'system', marker: true, enabled: true },
        ],
        extensions: {
          regex_scripts: [
            {
              id: 'ff5-gfx-stripper',
              scriptName: 'FF5 - GFX Stripper',
              findRegex: '/<div\\s+style="[^"]*">[\\s\\S]*?<\\/div>\\s*/gi',
              replaceString: '',
              disabled: false,
              placement: [2],
              markdownOnly: false,
              promptOnly: true,
              minDepth: '1',
            },
            {
              id: 'user-depth0-clean',
              scriptName: 'User Tag Strip Depth 0',
              findRegex: '/\\[OOC:[^\\]]*\\]/gi',
              replaceString: '',
              disabled: false,
              placement: [1],
              markdownOnly: false,
              promptOnly: true,
              minDepth: 0,
              maxDepth: 0,
            },
          ],
        },
      });

      const activeRegex = resolveRegexScripts([], preset, card);
      const pendingUser = 'I ask about the ledger. [OOC: strip me]\r\nPlease show it.';

      const buildForSquash = (squashSystemMessages: boolean) =>
        assembleChatCompletionMessages({
          config: {
            ...makeBaseConfig(),
            activeCardId: card.id,
          },
          card,
          preset: {
            ...preset,
            samplingMeta: {
              ...(preset.samplingMeta ?? {}),
              squash_system_messages: squashSystemMessages,
            },
          },
          lorebooks: [lorebook],
          session: makeSession(),
          historyItemsBuilder: (budget, opts) =>
            log.collectBudgetedHistoryItems(
              turns,
              card.name,
              'User',
              {
                maxContextTokens: budget,
                namesBehavior: opts.namesBehavior,
                hasOpening: true,
                openingText: card.firstMessage,
                initialDepth: 1,
              },
              activeRegex,
            ),
          currentUserInput: pendingUser,
          regexScripts: activeRegex,
        });

      const unsquashed = buildForSquash(false);
      // Zero artificial --- dividers & zero \r or double-escaped \n anywhere
      expect(unsquashed.systemInstruction).not.toContain('\n---\n');
      expect(unsquashed.systemInstruction).not.toContain('\r');
      expect(unsquashed.systemInstruction).not.toContain('\\n');
      expect(unsquashed.systemInstructionParts.length).toBeGreaterThanOrEqual(4);
      expect(unsquashed.systemInstructionParts[0]).toBe('MAIN_LINE_1\nMAIN_LINE_2');
      expect(unsquashed.systemInstructionParts[1]).toBe('Rule 1\nRule 2\nRule 3');

      // Gemini with squash OFF: distinct systemInstruction.parts[] entries
      const gemUnsquashed = buildGeminiStructuredContents(unsquashed);
      expect(gemUnsquashed.systemInstructionParts.length).toBe(unsquashed.systemInstructionParts.length);
      expect(gemUnsquashed.systemInstructionParts.map((p) => p.text)).toEqual(unsquashed.systemInstructionParts);

      // OpenAI with squash OFF: separate leading role: "system" messages (matching systemInstructionParts)
      const countLeadingSystem = (msgs: Array<{ role: string }>) => {
        let count = 0;
        for (const m of msgs) {
          if (m.role !== 'system') break;
          count += 1;
        }
        return count;
      };
      const oaUnsquashed = buildOpenAiStructuredMessages(unsquashed);
      expect(countLeadingSystem(oaUnsquashed)).toBe(unsquashed.systemInstructionParts.length);

      // Prompt-Only regexes executed on Greeting #0, prior AI turn (depth 1!), AND current user turn (depth 0)!
      const allContentText = gemUnsquashed.contents.map((c) => c.parts[0].text).join('\n===\n');
      expect(allContentText).not.toContain('GREETING_GFX');
      expect(allContentText).not.toContain('GFX_BANNER_OLD');
      expect(allContentText).not.toContain('[OOC: strip me]');
      expect(allContentText).not.toContain('DISPLAY_SHOULD_NOT_RUN_ON_PROMPT');
      expect(allContentText).not.toContain('\r');
      expect(allContentText).not.toContain('\\n');
      expect(allContentText).toContain('Welcome inside.');
      expect(allContentText).toContain('Mara points to the parchment.');
      expect(allContentText).toContain('- <b>Mara</b> | watching');
      expect(allContentText).toContain('I ask about the ledger.');

      // Squash ON: single \n\n-joined systemInstruction part (and single leading OpenAI system message) with zero ---
      const squashed = buildForSquash(true);
      const gemSquashed = buildGeminiStructuredContents(squashed);
      expect(gemSquashed.systemInstructionParts.length).toBe(1);
      expect(gemSquashed.systemInstructionParts[0].text).toContain('MAIN_LINE_1\nMAIN_LINE_2\n\nRule 1\nRule 2\nRule 3');
      expect(gemSquashed.systemInstructionParts[0].text).not.toContain('---');

      const oaSquashed = buildOpenAiStructuredMessages(squashed);
      expect(countLeadingSystem(oaSquashed)).toBe(1);

      // Verify actual JSON body sent to Google AI Studio emits multi-part systemInstruction.parts[] when squash is OFF
      let sentBody: Record<string, unknown> | null = null;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: unknown, init?: { body?: string }) => {
          sentBody = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
          return new Response(
            JSON.stringify({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Clean reply.' }] } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );
      try {
        await generateWithProfile(
          {
            id: 'g-parts',
            name: 'AI Studio Parts',
            type: 'google_ai_studio',
            apiKey: 'AIzaTest',
            modelId: 'gemini-2.5-flash',
          },
          {
            systemPrompt: '',
            userPrompt: pendingUser,
            structuredPayload: unsquashed,
            includeThoughts: false,
          },
        );
        const sysInst = (sentBody as { systemInstruction?: { parts?: Array<{ text: string }> } } | null)?.systemInstruction;
        expect(sysInst?.parts?.length).toBe(unsquashed.systemInstructionParts.length);
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps Gemini consecutive user entries separate, detects Gemini 4+ thinkingLevel, fixes OpenAI semi/strict roles, moves AI Lore Notebook rules into static pre-history, and hardens story-writer & WI scanning', () => {
    // 1) Task 1: Gemini contents[] keeps consecutive user entries distinct (Depth-1 lore, player turn, Depth-0 directives NOT collapsed)
    const gemBuilt = buildGeminiStructuredContents({
      systemInstruction: 'SYS_MAIN',
      systemInstructionParts: ['SYS_MAIN'],
      preHistoryMessages: [{ role: 'system', content: 'SYS_MAIN' }],
      messages: [
        { role: 'assistant', content: 'Opening scene.' },
        { role: 'assistant', content: 'Adjacent assistant continuation.' },
        { role: 'system', content: 'DEPTH_1_LORE' },
        { role: 'user', content: 'PLAYER_TURN_INPUT', isCurrentUserInput: true },
        { role: 'system', content: '<internal_gmnotebook>DEPTH_0_DIRECTIVE</internal_gmnotebook>' },
        { role: 'system', content: '<narrative_seed>TRAILING_DIRECTIVE</narrative_seed>' },
      ],
      squashSystemMessages: false,
    });
    // Adjacent assistant messages merge into one model turn; consecutive user/system entries stay distinct!
    expect(gemBuilt.contents.length).toBe(5);
    expect(gemBuilt.contents[0]).toEqual({
      role: 'model',
      parts: [{ text: 'Opening scene.\n\nAdjacent assistant continuation.' }],
    });
    expect(gemBuilt.contents[1]).toEqual({ role: 'user', parts: [{ text: 'DEPTH_1_LORE' }] });
    expect(gemBuilt.contents[2]).toEqual({ role: 'user', parts: [{ text: 'PLAYER_TURN_INPUT' }] });
    expect(gemBuilt.contents[3]).toEqual({
      role: 'user',
      parts: [{ text: '<internal_gmnotebook>DEPTH_0_DIRECTIVE</internal_gmnotebook>' }],
    });
    expect(gemBuilt.contents[4]).toEqual({
      role: 'user',
      parts: [{ text: '<narrative_seed>TRAILING_DIRECTIVE</narrative_seed>' }],
    });

    // 2) Task 2: Gemini 3 / 4+ use thinkingLevel (never thinkingBudget), while 2.5 keeps thinkingBudget
    expect(buildGeminiThinkingConfig('gemini-4-carbon', 'medium', true)).toEqual({
      thinkingLevel: 'MEDIUM',
      includeThoughts: true,
    });
    expect(buildGeminiThinkingConfig('gemini-4-argon', 'high', true)).toEqual({
      thinkingLevel: 'HIGH',
      includeThoughts: true,
    });
    expect(buildGeminiThinkingConfig('gemini-4-carbon', undefined, true)).toEqual({
      includeThoughts: true,
    });
    expect(buildGeminiThinkingConfig('gemini-10-ultra', 'low', false)).toEqual({
      thinkingLevel: 'LOW',
      includeThoughts: false,
    });
    expect(buildGeminiThinkingConfig('gemini-2.5-pro', 'medium', true)).toEqual({
      thinkingBudget: 8192,
      includeThoughts: true,
    });

    // 3) Task 3: OpenAI-compatible Prompt Post-Processing (`semi` | `strict` | `none`)
    const oaFixture = {
      systemInstruction: 'SYS_A\n\nSYS_B',
      systemInstructionParts: ['SYS_A', 'SYS_B'],
      preHistoryMessages: [
        { role: 'system' as const, content: 'SYS_A' },
        { role: 'system' as const, content: 'SYS_B' },
      ],
      messages: [
        { role: 'assistant' as const, content: 'Greeting #0.' },
        { role: 'system' as const, content: 'DEPTH_1_LORE' },
        { role: 'user' as const, content: 'Hello Mara!', isCurrentUserInput: true },
        { role: 'system' as const, content: '<narrative_seed>DEPTH_0_RULE</narrative_seed>' },
      ],
      squashSystemMessages: false,
    };

    // `semi` (default) with squash OFF: preserves separate leading system messages, converts mid-chat & trailing system -> user, keeps consecutive user separate
    const semiUnsquashed = buildOpenAiStructuredMessages(oaFixture, undefined, 'semi');
    expect(semiUnsquashed.map((m) => m.role)).toEqual(['system', 'system', 'assistant', 'user', 'user', 'user']);
    expect(semiUnsquashed[semiUnsquashed.length - 1].role).toBe('user');
    expect(semiUnsquashed.slice(2).every((m) => m.role !== 'system')).toBe(true);

    // `semi` with squash ON: squashes leading system messages into index 0
    const semiSquashed = buildOpenAiStructuredMessages({ ...oaFixture, squashSystemMessages: true }, undefined, 'semi');
    expect(semiSquashed.map((m) => m.role)).toEqual(['system', 'assistant', 'user', 'user', 'user']);
    expect(semiSquashed[0].content).toBe('SYS_A\n\nSYS_B');

    // `strict`: single leading system, prepends [Start Roleplay] before opening assistant, merges consecutive user turns with <current_user_input> fence
    const strictMsgs = buildOpenAiStructuredMessages(oaFixture, undefined, 'strict');
    expect(strictMsgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(strictMsgs[0].content).toBe('SYS_A\n\nSYS_B');
    expect(strictMsgs[1].content).toBe('[Start Roleplay]');
    expect(strictMsgs[2].content).toBe('Greeting #0.');
    expect(strictMsgs[3].content).toContain('DEPTH_1_LORE');
    expect(strictMsgs[3].content).toContain('<current_user_input>\nHello Mara!\n</current_user_input>');
    expect(strictMsgs[3].content).toContain('<narrative_seed>DEPTH_0_RULE</narrative_seed>');
    // Wire messages must never leak internal flags
    expect('isCurrentUserInput' in strictMsgs[3]).toBe(false);

    // 4) Task 4: AI Lore Notebook rules live in static pre-history systemInstruction (never after <narrative_seed>), zero engineering jargon, no web-search phrasing when web search OFF
    const presetWithSeed = parsePresetJson({
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: 'MAIN_SYS', enabled: true },
        { identifier: 'chatHistory', name: 'Chat History', role: 'system', marker: true, enabled: true },
        {
          identifier: 'seed-d0',
          name: 'Narrative Seed',
          role: 'system',
          injection_position: 1,
          injection_depth: 0,
          injection_order: 100,
          content: '<narrative_seed>END_OF_PROMPT_ANCHOR</narrative_seed>',
          enabled: true,
        },
      ],
    });
    const nbNoWeb = assembleSessionStart({
      config: {
        ...makeBaseConfig(),
        chatCompletion: { enable_web_search: false },
        aiLoreNotebook: { enabled: true, allowAiSelfUpdates: true, targetTokenBudget: 2000 },
      },
      card: makeBaseCard(),
      preset: presetWithSeed,
      lorebooks: [],
      session: makeSession(),
      resumedStoryBlock: 'PRIOR_HISTORY',
      currentUserInput: 'Tell me about the ancient relic.',
      omitDeliveryBlock: true,
    });
    expect(nbNoWeb.chatCompletion.systemInstruction).toContain('<scratchpad_update>');
    expect(nbNoWeb.chatCompletion.systemInstruction).toContain('deep-canon');
    expect(nbNoWeb.chatCompletion.systemInstruction).toContain('<internal_states>');
    expect(nbNoWeb.chatCompletion.systemInstruction).not.toMatch(/KV-CACHE|Target Budget|automatically saved and stripped|search findings|web-search/i);
    // Must NOT appear after <narrative_seed> in either flat systemMessage or chatCompletion.messages
    const flatSeedIdx = nbNoWeb.systemMessage.indexOf('END_OF_PROMPT_ANCHOR');
    const flatRuleIdx = nbNoWeb.systemMessage.indexOf('<scratchpad_update>');
    expect(flatRuleIdx).toBeGreaterThan(-1);
    expect(flatRuleIdx).toBeLessThan(flatSeedIdx);
    expect(nbNoWeb.chatCompletion.messages.some((m) => m.content.includes('<scratchpad_update>'))).toBe(false);

    // 5) Task 5 & 6: story-writer SessionStart sets isWriterSubagent=true before assembleSessionStart,
    //    injects zero MCP/Story Panel Delivery text in plain_text_stop_hook mode, fences <current_user_input>,
    //    splices Depth >= 1 into flattened history, and applies Prompt-Only regexes to WI scanning!
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-writer-hygiene-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      const card = {
        ...makeBaseCard(),
        id: 'card-writer-clean',
        name: 'Mara',
        firstMessage: 'Opening greeting.',
      };
      const lorebook = parseLorebookJson({
        name: 'GhostCheckBook',
        entries: [
          {
            id: 1,
            keys: ['GHOST_NPC_NAME'],
            comment: 'Ghost NPC Entry',
            content: 'SHOULD_NOT_GHOST_TRIGGER',
            enabled: true,
            constant: false,
            position: 'before_char',
            insertion_order: 10,
          },
          {
            id: 2,
            keys: ['REAL_PROSE_KEY'],
            comment: 'Real Prose Entry',
            content: 'REAL_PROSE_LORE_TRIGGERED',
            enabled: true,
            constant: false,
            position: 'before_char',
            insertion_order: 20,
          },
        ],
      });
      const preset = parsePresetJson({
        prompts: [
          { identifier: 'main', name: 'Main', role: 'system', content: 'STATIC_SYS', enabled: true },
          { identifier: 'worldInfoBefore', name: 'Lorebook Before', role: 'system', marker: true, enabled: true },
          { identifier: 'chatHistory', name: 'Chat History', role: 'system', marker: true, enabled: true },
          {
            identifier: 'depth2-anchor',
            name: 'Depth 2 Anchor',
            role: 'system',
            injection_position: 1,
            injection_depth: 2,
            injection_order: 100,
            content: 'SPLICED_AT_DEPTH_2',
            enabled: true,
          },
        ],
        extensions: {
          regex_scripts: [
            {
              id: 'strip-old-states',
              scriptName: 'Strip Old Internal States',
              findRegex: '/<internal_states>[\\s\\S]*?<\\/internal_states>/gi',
              replaceString: '',
              disabled: false,
              placement: [2],
              markdownOnly: false,
              promptOnly: true,
              minDepth: 1,
            },
          ],
        },
      });

      storage.saveCard(card);
      storage.savePreset(preset);
      storage.saveLorebook(lorebook);
      storage.saveConfig({
        enabled: true,
        directorMode: true,
        writerCommitMode: 'plain_text_stop_hook',
        activeCardId: card.id,
        activePresetId: preset.id,
        activeLorebookIds: [lorebook.id],
      });

      const storyKey = card.id;
      storyLog.appendTurn(storyKey, {
        userMessage: 'Earlier user turn mentioning REAL_PROSE_KEY.',
        narrative: 'Earlier AI prose.\n<internal_states>GHOST_NPC_NAME was here</internal_states>',
      });

      const shared = storage.getSession('default');
      shared.pendingDirectorInput = 'My latest action.';
      shared.pendingDirectorInputAt = Date.now();
      storage.saveSession(shared);

      const hookOut = handleSessionStart(
        { conversationId: 'conv-writer-clean', rootConversationId: 'conv-root', lastUserInput: 'Continue.' },
        storage,
      );
      const childSession = storage.getSession('conv-writer-clean');
      expect(childSession.isWriterSubagent).toBe(true);

      const injected = (hookOut.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n');
      // Zero MCP / tool-call delivery leakage in plain_text_stop_hook mode
      expect(injected).not.toContain('[Story Panel Delivery]');
      expect(injected).not.toContain('call_mcp_tool');
      expect(injected).not.toContain('story_commit_turn');
      // Fenced <current_user_input>
      expect(injected).toContain('<current_user_input>\n[Current Turn User Input]\nMy latest action.\n</current_user_input>');
      // Depth 2 spliced BEFORE the last historical AI message (and AFTER the earlier user turn)!
      const earlierUserIdx = injected.indexOf('Earlier user turn mentioning REAL_PROSE_KEY.');
      const depth2Idx = injected.indexOf('SPLICED_AT_DEPTH_2');
      const earlierAiIdx = injected.indexOf('Earlier AI prose.');
      expect(earlierUserIdx).toBeGreaterThan(-1);
      expect(depth2Idx).toBeGreaterThan(earlierUserIdx);
      expect(earlierAiIdx).toBeGreaterThan(depth2Idx);
      // Prompt-Only regex stripped <internal_states> BEFORE WI scan -> no ghost trigger, while real prose triggers!
      expect(injected).not.toContain('SHOULD_NOT_GHOST_TRIGGER');
      expect(injected).toContain('REAL_PROSE_LORE_TRIGGERED');

      // Task 6.2: hooks.json PreToolUse matcher covers mcp_tavern-in-agy_.*
      const hooksJson = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), 'plugin', 'hooks.json'), 'utf8'),
      ) as { 'tavern-rp-context': { PreToolUse: Array<{ matcher: string }> } };
      expect(hooksJson['tavern-rp-context'].PreToolUse[0].matcher).toContain('mcp_tavern-in-agy_.*');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists userOnly turns across cancel/error without losing swipes, deduplicates trailing userOnly turns, formats unnumbered flat turns & clean chunk boundaries, and serializes OpenAI reasoning_effort + promptPostProcessing', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-ux-stream-fixes-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      const card = {
        ...makeBaseCard(),
        id: 'card-ux-fixes',
        name: 'Mara',
        firstMessage: 'UNIQUE_OPENING_GREETING_SHOULD_HIDE',
      };
      const preset = parsePresetJson({
        prompts: [
          { identifier: 'main', name: 'Main', role: 'system', content: 'STATIC_SYS', enabled: true },
          { identifier: 'chatHistory', name: 'Chat History', role: 'system', marker: true, enabled: true },
        ],
      });
      storage.saveCard(card);
      storage.savePreset(preset);
      storage.saveConfig({
        enabled: true,
        directorMode: true,
        writerCommitMode: 'plain_text_stop_hook',
        activeCardId: card.id,
        activePresetId: preset.id,
        hiddenGreetings: { [card.id]: true },
      });

      // 1) Task 1: Immediate userOnly persistence survives pruneEmptyAssistantStubs & attaches reply without duplicating turn
      storyLog.appendTurn(card.id, { userMessage: 'First turn.', narrative: 'First reply.' });
      storyLog.appendTurn(card.id, { userMessage: 'UNIQUE_RETRY_USER_INPUT', narrative: '', userOnly: true });
      storyLog.pruneEmptyAssistantStubs(card.id);
      expect(storyLog.readTurns(card.id).length).toBe(2);
      expect(storyLog.readTurns(card.id)[1].userOnly).toBe(true);

      // 2) Task 2 & Task 3: assembleDirectGenerationBundle & handleSessionStart deduplicate trailing userOnly turn,
      //    omit hidden Turn #0, and emit clean unnumbered <user_turn> / <assistant_turn> blocks!
      const directBundle = await assembleDirectGenerationBundle(storage, storyLog, {
        pendingInput: 'UNIQUE_RETRY_USER_INPUT',
        omitDeliveryBlock: true,
      });
      expect(directBundle).not.toBeNull();
      const flatDirect = directBundle!.bundle.systemMessage;
      // Appears ONCE in <current_user_input>, NEVER duplicated in prior history!
      expect(flatDirect.split('UNIQUE_RETRY_USER_INPUT').length - 1).toBe(1);
      expect(directBundle!.bundle.chatCompletion.messages.filter((m) => m.content.includes('UNIQUE_RETRY_USER_INPUT')).length).toBe(1);
      // Hidden greeting omitted and zero raw ### Turn / [Turn #0 headers
      expect(flatDirect).not.toContain('UNIQUE_OPENING_GREETING_SHOULD_HIDE');
      expect(flatDirect).not.toMatch(/###\s*(?:Turn|Message)\b|\[Turn #0/i);
      expect(flatDirect).toContain('<user_turn>\nFirst turn.\n</user_turn>');
      expect(flatDirect).toContain('<assistant_turn>\nFirst reply.\n</assistant_turn>');
      expect(flatDirect).toContain('<current_user_input>\n[Current Turn User Input]\nUNIQUE_RETRY_USER_INPUT\n</current_user_input>');

      const shared = storage.getSession('default');
      shared.pendingDirectorInput = 'UNIQUE_RETRY_USER_INPUT';
      shared.pendingDirectorInputAt = Date.now();
      storage.saveSession(shared);
      const hookOut = handleSessionStart(
        { conversationId: 'conv-writer-dedup', rootConversationId: 'conv-root', lastUserInput: 'Continue.' },
        storage,
      );
      const hookInjected = (hookOut.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n\n');
      expect(hookInjected.split('UNIQUE_RETRY_USER_INPUT').length - 1).toBe(1);
      expect(hookInjected).not.toContain('UNIQUE_OPENING_GREETING_SHOULD_HIDE');
      expect(hookInjected).toContain('<user_turn>\nFirst turn.\n</user_turn>');
      expect(hookInjected).toContain('<assistant_turn>\nFirst reply.\n</assistant_turn>');

      // Completing the trailing userOnly turn attaches narrative onto Turn #2 without duplicating it
      const commitRes = await commitStoryTurn(
        { userMessage: 'UNIQUE_RETRY_USER_INPUT', narrative: 'Second reply v1.' },
        storage,
        storyLog,
      );
      expect(commitRes.ok).toBe(true);
      const afterCommit = storyLog.readTurns(card.id);
      expect(afterCommit.length).toBe(2);
      expect(afterCommit[1].userOnly).toBeUndefined();
      expect(afterCommit[1].narrative).toBe('Second reply v1.');

      // Swipe regeneration with immediate userOnly persistence preserves stashed swipes!
      storyLog.rollbackToTurn(card.id, afterCommit[1].turnId, false, { keepAsSwipe: true });
      storyLog.appendTurn(card.id, { userMessage: 'UNIQUE_RETRY_USER_INPUT', narrative: '', userOnly: true });
      expect(storyLog.hasPendingSwipe(card.id)).toBe(true);
      const swipedTurn = storyLog.appendTurn(card.id, {
        userMessage: 'UNIQUE_RETRY_USER_INPUT',
        narrative: 'Second reply v2.',
      });
      expect(swipedTurn.swipes?.map((s) => s.narrative)).toEqual(['Second reply v1.', 'Second reply v2.']);
      expect(swipedTurn.swipeId).toBe(1);

      // Cancel during swipe regeneration restores stashed swipes cleanly over the trailing userOnly turn
      storyLog.rollbackToTurn(card.id, swipedTurn.turnId, false, { keepAsSwipe: true });
      storyLog.appendTurn(card.id, { userMessage: 'UNIQUE_RETRY_USER_INPUT', narrative: '', userOnly: true });
      const restored = storyLog.restorePendingSwipe(card.id);
      expect(restored.length).toBe(2);
      expect(restored[1].swipes?.length).toBe(2);
      expect(restored[1].narrative).toBe('Second reply v2.');

      // 3) Task 3.3: splitIntoInjectChunks splits cleanly on </assistant_turn> / </user_turn> boundaries
      const turnA = `<user_turn>\n${'A'.repeat(180)}\n</user_turn>`;
      const turnB = `<assistant_turn>\n${'B'.repeat(180)}\n</assistant_turn>`;
      const turnC = `<user_turn>\n${'C'.repeat(180)}\n</user_turn>`;
      const chunks = splitIntoInjectChunks([turnA, turnB, turnC].join('\n\n'), 260);
      expect(chunks).toEqual([turnA, turnB, turnC]);

      // 4) Tasks 6 & 7: OpenAI-compatible `reasoning_effort` (included when set, omitted when Default/Auto) + `promptPostProcessing`
      const sentBodies: Array<Record<string, unknown>> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: unknown, init?: { body?: string }) => {
          sentBodies.push(init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {});
          return new Response(
            JSON.stringify({
              model: 'deepseek-r1-local',
              choices: [{ message: { reasoning_content: 'Deep thought.', content: 'Final answer.' } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );
      try {
        // Explicit reasoningEffort + strict post-processing
        const resWithEffort = await generateWithProfile(
          {
            id: 'oa-effort',
            name: 'Local Reasoning',
            type: 'openai_compatible',
            baseUrl: 'http://localhost:1234/v1',
            modelId: 'deepseek-r1-local',
            reasoningEffort: 'high',
            promptPostProcessing: 'strict',
          },
          {
            systemPrompt: '',
            userPrompt: 'UNIQUE_RETRY_USER_INPUT',
            structuredPayload: directBundle!.bundle.chatCompletion,
            includeThoughts: true,
          },
        );
        expect(sentBodies[0].reasoning_effort).toBe('high');
        expect(resWithEffort.thought).toBe('Deep thought.');
        expect(resWithEffort.text).toBe('Final answer.');

        // Default/Auto (undefined reasoningEffort): MUST omit reasoning_effort completely!
        await generateWithProfile(
          {
            id: 'oa-default',
            name: 'Local Default',
            type: 'openai_compatible',
            baseUrl: 'http://localhost:1234/v1',
            modelId: 'llama-3-8b',
          },
          {
            systemPrompt: '',
            userPrompt: 'UNIQUE_RETRY_USER_INPUT',
            structuredPayload: directBundle!.bundle.chatCompletion,
            includeThoughts: false,
          },
        );
        expect('reasoning_effort' in sentBodies[1]).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sanitizes invoke_subagent Subagents[] array in PreToolUse, respects Subagents[] in PostToolUse, and tracks targetTurnId across SessionStart/Stop for edit-regen & swipe deduplication', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-subagents-target-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      const card = {
        ...makeBaseCard(),
        id: 'card-subagents-test',
        name: 'Mara',
        firstMessage: 'Opening greeting.',
      };
      const preset = parsePresetJson({
        prompts: [
          { identifier: 'main', name: 'Main', role: 'system', content: 'STATIC_SYS', enabled: true },
          { identifier: 'chatHistory', name: 'Chat History', role: 'system', marker: true, enabled: true },
        ],
      });
      storage.saveCard(card);
      storage.savePreset(preset);
      storage.saveConfig({
        enabled: true,
        directorMode: true,
        writerCommitMode: 'plain_text_stop_hook',
        activeCardId: card.id,
        activePresetId: preset.id,
      });

      // 1) Task 1: PreToolUse sanitizes Antigravity's `{ Subagents: [...] }` array schema while preserving
      //    TypeName, Workspace, Model, and non-writer entries!
      const preBatch = handlePreToolUse(
        {
          conversationId: 'conv-root',
          rootConversationId: 'conv-root',
          toolCall: {
            name: 'invoke_subagent',
            args: {
              Subagents: [
                {
                  TypeName: 'story-writer',
                  Role: 'Custom Ad-Lib Role #99',
                  Prompt: 'LEAKED_PARENT_THREAD_HISTORY_AND_DELETED_BRANCH_SUMMARY',
                  Workspace: 'inherit',
                  Model: 'inherit',
                },
                {
                  TypeName: 'story-analyzer',
                  Role: 'Story Background Analyzer',
                  Prompt: 'Keep analyzer prompt intact.',
                },
              ],
            },
          },
        },
        storage,
      );
      expect(preBatch.decision).toBe('allow');
      expect(preBatch.overwrite).toBeDefined();
      const rewritten = (preBatch.overwrite as { Subagents?: Array<Record<string, unknown>> }).Subagents;
      expect(Array.isArray(rewritten)).toBe(true);
      expect(rewritten).toHaveLength(2);
      expect(rewritten![0]).toEqual({
        TypeName: 'story-writer',
        Role: 'Narrator',
        Prompt: STATIC_WRITER_DISPATCH_STOP_HOOK,
        Workspace: 'inherit',
        Model: 'inherit',
      });
      // Non-writer entry untouched
      expect(rewritten![1]).toEqual({
        TypeName: 'story-analyzer',
        Role: 'Story Background Analyzer',
        Prompt: 'Keep analyzer prompt intact.',
      });

      // Lowercase `subagents` array also sanitized cleanly
      const preLower = handlePreToolUse(
        {
          conversationId: 'conv-root',
          rootConversationId: 'conv-root',
          toolCall: {
            name: 'invoke_subagent',
            args: {
              subagents: [
                {
                  typeName: 'story-writer-web',
                  role: 'Leaked Role',
                  prompt: 'Leaked web prompt',
                  workspace: 'inherit',
                },
              ],
            },
          },
        },
        storage,
      );
      expect(preLower.decision).toBe('allow');
      expect((preLower.overwrite as { subagents?: Array<Record<string, unknown>> }).subagents?.[0]).toEqual({
        typeName: 'story-writer-web',
        role: 'Narrator',
        prompt: STATIC_WRITER_DISPATCH_STOP_HOOK,
        workspace: 'inherit',
      });

      // Legacy flat schema still works as fallback
      const preFlat = handlePreToolUse(
        {
          conversationId: 'conv-root',
          rootConversationId: 'conv-root',
          toolCall: {
            name: 'invoke_subagent',
            args: {
              TypeName: 'story-writer',
              Role: 'Turn 42 Narrator',
              Prompt: 'State sync turn 42',
            },
          },
        },
        storage,
      );
      expect(preFlat.decision).toBe('allow');
      expect(preFlat.overwrite).toEqual({ Role: 'Narrator', Prompt: STATIC_WRITER_DISPATCH_STOP_HOOK });

      // PostToolUse ignores non-writer `Subagents[]` so story-analyzer never hijacks activeWriterConversationId
      const sharedBefore = storage.getSession('default');
      sharedBefore.activeWriterConversationId = 'writer-existing';
      storage.saveSession(sharedBefore);
      handlePostToolUse(
        {
          conversationId: 'conv-root',
          rootConversationId: 'conv-root',
          toolCall: {
            name: 'invoke_subagent',
            args: { Subagents: [{ TypeName: 'story-analyzer', Role: 'Analyzer', Prompt: 'Analyze' }] },
          },
          toolResponse: { results: [{ conversationId: 'analyzer-child-1' }] },
        },
        storage,
      );
      expect(storage.getSession('default').activeWriterConversationId).toBe('writer-existing');

      // PostToolUse extracts conversationId from `Subagents[]` array response when target IS story-writer
      handlePostToolUse(
        {
          conversationId: 'conv-root',
          rootConversationId: 'conv-root',
          toolCall: {
            name: 'invoke_subagent',
            args: { Subagents: [{ TypeName: 'story-writer', Role: 'Narrator', Prompt: 'Continue.' }] },
          },
          toolResponse: { results: [{ conversationId: 'writer-child-2' }] },
        },
        storage,
      );
      expect(storage.getSession('default').activeWriterConversationId).toBe('writer-child-2');

      // 2) Task 3: Explicit `targetTurnId` tracks edit-and-regenerate / swipe target across SessionStart -> Stop
      //    so historyTurns is sliced strictly BEFORE target T (zero duplication of obsolete T or edited input)
      //    and Stop commits the new narrative directly onto T without duplicating it!
      const t1 = storyLog.appendTurn(card.id, { userMessage: 'Turn 1 user.', narrative: 'Turn 1 reply.' });
      const t2 = storyLog.appendTurn(card.id, {
        userMessage: 'OBSOLETE_TURN_2_USER_TEXT',
        narrative: 'OBSOLETE_TURN_2_AI_REPLY',
      });
      expect(t1.index).toBe(1);
      expect(t2.index).toBe(2);

      // assembleDirectGenerationBundle with targetTurnId slices strictly before t2
      const directEdit = await assembleDirectGenerationBundle(storage, storyLog, {
        pendingInput: 'EDITED_TURN_2_USER_TEXT',
        targetTurnId: t2.turnId,
        omitDeliveryBlock: true,
      });
      expect(directEdit!.bundle.systemMessage).toContain('Turn 1 reply.');
      expect(directEdit!.bundle.systemMessage).not.toContain('OBSOLETE_TURN_2_USER_TEXT');
      expect(directEdit!.bundle.systemMessage).not.toContain('OBSOLETE_TURN_2_AI_REPLY');
      expect(directEdit!.bundle.systemMessage.split('EDITED_TURN_2_USER_TEXT').length - 1).toBe(1);

      // Director Mode SessionStart + Stop with pendingDirectorTargetTurnId
      const sharedDir = storage.getSession('default');
      sharedDir.pendingDirectorInput = 'EDITED_TURN_2_USER_TEXT';
      sharedDir.pendingDirectorInputAt = Date.now();
      sharedDir.pendingDirectorTargetTurnId = t2.turnId;
      sharedDir.activeTargetTurnId = t2.turnId;
      sharedDir.lastUserInputForCommit = 'EDITED_TURN_2_USER_TEXT';
      sharedDir.lastIssuedCommitId = undefined;
      storage.saveSession(sharedDir);

      const startOut = handleSessionStart(
        { conversationId: 'conv-writer-edit-regen', rootConversationId: 'conv-root', lastUserInput: 'Continue.' },
        storage,
      );
      const startInjected = (startOut.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n\n');
      expect(startInjected).toContain('Turn 1 reply.');
      expect(startInjected).not.toContain('OBSOLETE_TURN_2_USER_TEXT');
      expect(startInjected).not.toContain('OBSOLETE_TURN_2_AI_REPLY');
      expect(startInjected.split('EDITED_TURN_2_USER_TEXT').length - 1).toBe(1);
      expect(storage.getSession('conv-writer-edit-regen').writerTargetTurnId).toBe(t2.turnId);

      // Stop hook commits directly onto t2 in-place (still 2 total turns, zero duplicate turn!)
      await handleStopHook(
        {
          conversationId: 'conv-writer-edit-regen',
          rootConversationId: 'conv-root',
          lastAssistantMessage: 'FRESH_REGENERATED_REPLY_FOR_TURN_2',
        },
        storage,
      );
      const finalTurns = storyLog.readTurns(card.id);
      expect(finalTurns.length).toBe(2);
      expect(finalTurns[1].userMessage).toBe('EDITED_TURN_2_USER_TEXT');
      expect(finalTurns[1].narrative).toBe('FRESH_REGENERATED_REPLY_FOR_TURN_2');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('uses a completely neutral, tag-agnostic writer dispatch and minimal agent framing', () => {
    const dispatch = formatStaticWriterDispatch('plain_text_stop_hook');
    expect(dispatch).toBe('Purpose: Creative writing. Continue the story.');
    expect(dispatch).toBe(STATIC_WRITER_DISPATCH_STOP_HOOK);

    const xmlTag = /<[a-z_][a-z0-9_-]*>/i;
    const pinkElephant = /\b(subagent|parent|caller|delegated|relay|meta|job)\b/i;
    const negativeRule = /\b(don't|do not|never)\b/i;
    expect(dispatch).not.toMatch(xmlTag);
    expect(dispatch).not.toMatch(pinkElephant);
    expect(dispatch).not.toMatch(negativeRule);

    const pureAgentFiles = ['plugin/agents/story-writer.md', 'plugin/agents/story-writer-web.md'];
    const enhancedAgentFiles = ['plugin/agents/story-writer-enhanced.md', 'plugin/agents/story-writer-enhanced-web.md'];
    for (const relPath of [...pureAgentFiles, ...enhancedAgentFiles]) {
      const raw = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      expect(fmMatch).toBeTruthy();
      const fm = fmMatch![1];
      expect(fm).toContain('excludeDefaultComponents: true');
      // Model must either be omitted (default inherit) or explicitly `model: inherit`
      const modelLine = fm.match(/^model:\s*(.+)$/m);
      if (modelLine) {
        expect(modelLine[1].trim()).toBe('inherit');
      }
    }
    for (const relPath of pureAgentFiles) {
      const raw = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      const body = raw.replace(/^---[\s\S]*?---\s*/, '').trim();
      expect(body).toContain('Purpose: Creative writing. Continue the story.');
      expect(body).toContain('plain assistant text');
      expect(body).toContain('"Done."');
      expect(body).not.toMatch(xmlTag);
      expect(body).not.toMatch(pinkElephant);
      expect(body).not.toMatch(negativeRule);
    }
    for (const relPath of enhancedAgentFiles) {
      const raw = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      const body = raw.replace(/^---[\s\S]*?---\s*/, '').trim();
      const lastParagraph = body.split(/\r?\n\r?\n/).pop() ?? '';
      expect(body).toContain('Purpose: Creative writing. Continue the story.');
      expect(lastParagraph).toContain('plain assistant text');
      expect(lastParagraph).toContain('"Done."');
      expect(body).not.toMatch(xmlTag);
      expect(body).not.toMatch(pinkElephant);
      expect(lastParagraph).not.toMatch(negativeRule);
    }
    // story-director.md stays synced with STATIC_WRITER_DISPATCH_STOP_HOOK
    const directorMd = fs.readFileSync(path.resolve(process.cwd(), 'plugin/agents/story-director.md'), 'utf8');
    expect(directorMd).toContain(`Prompt: "${STATIC_WRITER_DISPATCH_STOP_HOOK}"`);
  });

  it('rewinds strictly before target turn on parallel swipes (standard & paired userOnly), across External API and Director Mode, and clears handoff on delete', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-parallel-swipe-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      const card = {
        id: 'card-swipe-branch',
        name: 'Lyra',
        description: 'A quick-witted navigator.',
        personality: 'Sharp',
        scenario: 'Bridge deck',
        firstMessage: 'Chart table is ready.',
        messageExample: '',
        systemPrompt: '',
        postHistoryInstructions: '',
        creatorNotes: '',
        tags: [],
        importedAt: new Date().toISOString(),
      };
      storage.saveCard(card);
      storage.saveConfig({
        enabled: true,
        activeCardId: card.id,
        userName: 'Alex',
        userPersona: 'Captain',
        directorMode: true,
        writerCommitMode: 'plain_text_stop_hook',
      });

      // 1) Standard combined turn swipe: Swipe 1 MUST NOT see Swipe 0 or duplicate userMessage, and appends to swipes[]
      const t1 = storyLog.appendTurn(card.id, { userMessage: 'Check radar.', narrative: 'Radar is clear.' });
      const t2 = storyLog.appendTurn(card.id, {
        userMessage: 'SWIPE_TARGET_USER_LINE',
        narrative: 'SWIPE_ZERO_ORIGINAL_PROSE',
      });

      // External API bundle via assembleDirectGenerationBundle
      const extSwipeBundle = await assembleDirectGenerationBundle(storage, storyLog, {
        pendingInput: t2.userMessage,
        targetTurnId: t2.turnId,
        omitDeliveryBlock: true,
      });
      expect(extSwipeBundle!.bundle.systemMessage).toContain('Radar is clear.');
      expect(extSwipeBundle!.bundle.systemMessage).not.toContain('SWIPE_ZERO_ORIGINAL_PROSE');
      expect(extSwipeBundle!.bundle.systemMessage.split('SWIPE_TARGET_USER_LINE').length - 1).toBe(1);
      const extHistoryTexts = extSwipeBundle!.bundle.chatCompletion.messages.map((m) => m.content).join('\n');
      expect(extHistoryTexts).not.toContain('SWIPE_ZERO_ORIGINAL_PROSE');
      expect(extHistoryTexts.split('SWIPE_TARGET_USER_LINE').length - 1).toBe(1);

      // Commit External API swipe onto t2 -> appends Swipe 1 while keeping Swipe 0 intact
      await commitStoryTurn(
        {
          userInput: t2.userMessage,
          narrative: 'SWIPE_ONE_EXTERNAL_PROSE',
          targetTurnId: t2.turnId,
          isSwipe: true,
        },
        storage,
        storyLog,
      );
      let turns = storyLog.readTurns(card.id);
      expect(turns).toHaveLength(2);
      expect(turns[1].turnId).toBe(t2.turnId);
      expect(turns[1].swipes?.map((s) => s.narrative)).toEqual([
        'SWIPE_ZERO_ORIGINAL_PROSE',
        'SWIPE_ONE_EXTERNAL_PROSE',
      ]);
      expect(turns[1].swipeId).toBe(1);
      expect(turns[1].narrative).toBe('SWIPE_ONE_EXTERNAL_PROSE');

      // Director Mode (`story-writer`) swipe via SessionStart + Stop
      const sharedDir = storage.getSession('default');
      sharedDir.pendingDirectorInput = t2.userMessage;
      sharedDir.pendingDirectorInputAt = Date.now();
      sharedDir.pendingDirectorTargetTurnId = t2.turnId;
      sharedDir.pendingDirectorIsSwipe = true;
      sharedDir.activeTargetTurnId = t2.turnId;
      sharedDir.activeIsSwipe = true;
      sharedDir.lastUserInputForCommit = t2.userMessage;
      sharedDir.lastIssuedCommitId = undefined;
      storage.saveSession(sharedDir);

      const startDir = handleSessionStart(
        {
          conversationId: 'conv-writer-swipe-2',
          rootConversationId: 'conv-root',
          lastUserInput: STATIC_WRITER_DISPATCH_STOP_HOOK,
        },
        storage,
      );
      const startText = (startDir.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n\n');
      expect(startText).toContain('Radar is clear.');
      expect(startText).not.toContain('SWIPE_ZERO_ORIGINAL_PROSE');
      expect(startText).not.toContain('SWIPE_ONE_EXTERNAL_PROSE');
      expect(startText.split('SWIPE_TARGET_USER_LINE').length - 1).toBe(1);
      expect(storage.getSession('conv-writer-swipe-2').writerIsSwipe).toBe(true);

      await handleStopHook(
        {
          conversationId: 'conv-writer-swipe-2',
          rootConversationId: 'conv-root',
          lastAssistantMessage: 'SWIPE_TWO_DIRECTOR_PROSE',
        },
        storage,
      );
      turns = storyLog.readTurns(card.id);
      expect(turns).toHaveLength(2);
      expect(turns[1].turnId).toBe(t2.turnId);
      expect(turns[1].swipes?.map((s) => s.narrative)).toEqual([
        'SWIPE_ZERO_ORIGINAL_PROSE',
        'SWIPE_ONE_EXTERNAL_PROSE',
        'SWIPE_TWO_DIRECTOR_PROSE',
      ]);
      expect(turns[1].swipeId).toBe(2);
      expect(turns[1].narrative).toBe('SWIPE_TWO_DIRECTOR_PROSE');

      // 2) Paired separate userOnly turn + assistant-only turn (e.g. SillyTavern .jsonl import):
      //    swiping assistant-only t4 MUST exclude BOTH paired userOnly t3 and t4's Swipe 0 from history,
      //    pass t3's userMessage strictly once, and commit Swipe 1 onto t4 without duplicating t3's userMessage!
      const t3UserOnly = {
        turnId: 'turn-paired-user-3',
        index: 3,
        userMessage: 'PAIRED_JSONL_USER_PROMPT',
        narrative: '',
        userOnly: true as const,
        createdAt: new Date().toISOString(),
      };
      const t4AssistantOnly = {
        turnId: 'turn-paired-asst-4',
        index: 4,
        narrative: 'PAIRED_SWIPE_ZERO_PROSE',
        createdAt: new Date().toISOString(),
      };
      storyLog.replaceTurns(card.id, [...storyLog.readTurns(card.id), t3UserOnly, t4AssistantOnly]);
      const turnsBeforePairedSwipe = storyLog.readTurns(card.id);
      expect(turnsBeforePairedSwipe[2].userOnly).toBe(true);
      expect(turnsBeforePairedSwipe[3].userMessage).toBeUndefined();

      const sliced = sliceHistoryBeforeTargetTurn(storyLog.readTurns(card.id), t4AssistantOnly.turnId);
      expect(sliced.historyTurns.map((x) => x.turnId)).toEqual([t1.turnId, t2.turnId]);
      expect(sliced.effectiveUserInput).toBe('PAIRED_JSONL_USER_PROMPT');

      const pairedBundle = await assembleDirectGenerationBundle(storage, storyLog, {
        pendingInput: 'PAIRED_JSONL_USER_PROMPT',
        targetTurnId: t4AssistantOnly.turnId,
        omitDeliveryBlock: true,
      });
      expect(pairedBundle!.bundle.systemMessage).not.toContain('PAIRED_SWIPE_ZERO_PROSE');
      expect(pairedBundle!.bundle.systemMessage.split('PAIRED_JSONL_USER_PROMPT').length - 1).toBe(1);

      await commitStoryTurn(
        {
          userInput: 'PAIRED_JSONL_USER_PROMPT',
          narrative: 'PAIRED_SWIPE_ONE_PROSE',
          targetTurnId: t4AssistantOnly.turnId,
          isSwipe: true,
        },
        storage,
        storyLog,
      );
      turns = storyLog.readTurns(card.id);
      expect(turns).toHaveLength(4);
      expect(turns[2].turnId).toBe(t3UserOnly.turnId);
      expect(turns[2].userOnly).toBe(true);
      expect(turns[3].turnId).toBe(t4AssistantOnly.turnId);
      expect(turns[3].userMessage).toBeUndefined();
      expect(turns[3].swipes?.map((s) => s.narrative)).toEqual([
        'PAIRED_SWIPE_ZERO_PROSE',
        'PAIRED_SWIPE_ONE_PROSE',
      ]);
      expect(turns[3].swipeId).toBe(1);

      // 3) clearTurnHandoff wipes stale swipe & target handoff state (used by delete handlers)
      const dirty = storage.getSession('default');
      dirty.pendingDirectorInput = 'STALE_INPUT';
      dirty.stagedTargetTurnId = t4AssistantOnly.turnId;
      dirty.stagedIsSwipe = true;
      dirty.pendingDirectorTargetTurnId = t4AssistantOnly.turnId;
      dirty.pendingDirectorIsSwipe = true;
      dirty.activeTargetTurnId = t4AssistantOnly.turnId;
      dirty.activeIsSwipe = true;
      clearTurnHandoff(dirty);
      expect(dirty.pendingDirectorInput).toBeUndefined();
      expect(dirty.stagedTargetTurnId).toBeUndefined();
      expect(dirty.stagedIsSwipe).toBeUndefined();
      expect(dirty.pendingDirectorTargetTurnId).toBeUndefined();
      expect(dirty.pendingDirectorIsSwipe).toBeUndefined();
      expect(dirty.activeTargetTurnId).toBeUndefined();
      expect(dirty.activeIsSwipe).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes full Swipe 0 -> Swipe 1 -> Swipe 2 & Canceled Swipe lifecycles across Layout A (Combined), Layout B (ST Split Floors), Layout C (Empty-Input Swipe), and safety-net fallback on both External API and Director Mode', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-swipe-e2e-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      const card = {
        id: 'card-swipe-e2e',
        name: 'Rias',
        description: 'Club president.',
        personality: 'Composed',
        scenario: 'Clubroom',
        firstMessage: 'Welcome back to the clubroom.',
        messageExample: '',
        systemPrompt: '',
        postHistoryInstructions: '',
        creatorNotes: '',
        tags: [],
        importedAt: new Date().toISOString(),
      };
      storage.saveCard(card);
      storage.saveConfig({
        enabled: true,
        activeCardId: card.id,
        userName: 'Issei',
        userPersona: 'Student',
        directorMode: true,
        writerCommitMode: 'plain_text_stop_hook',
      });
      const rootConvId = 'director-root-swipe-e2e';
      const rootSession = storage.getSession(rootConvId);
      rootSession.rpModeActive = true;
      storage.saveSession(rootSession);

      const countOccurrences = (haystack: string, needle: string) =>
        needle ? haystack.split(needle).length - 1 : 0;

      // =========================================================================
      // LAYOUT A: Combined Turn ({ userMessage: 'Asking for money...', narrative: 'Swipe 0 Germany->Kuoh' })
      // =========================================================================
      storyLog.replaceTurns(card.id, [
        {
          turnId: 't1',
          index: 1,
          userMessage: 'Earlier check-in.',
          narrative: 'Earlier reply stays in history.',
          createdAt: new Date().toISOString(),
        },
        {
          turnId: 't2',
          index: 2,
          userMessage: 'Asking for money...',
          narrative: 'Swipe 0 Germany->Kuoh',
          createdAt: new Date().toISOString(),
        },
      ]);

      // A1) External API Swipe 1: Swipe 0 absent from prompt, user prompt appears strictly ONCE, turn count unchanged
      const extA1 = await assembleDirectGenerationBundle(storage, storyLog, {
        pendingInput: 'Asking for money...',
        targetTurnId: 't2',
        omitDeliveryBlock: true,
      });
      const extA1Chat = extA1!.bundle.chatCompletion.messages.map((m) => m.content).join('\n');
      expect(extA1!.bundle.systemMessage).toContain('Earlier reply stays in history.');
      expect(extA1!.bundle.systemMessage).not.toContain('Swipe 0 Germany->Kuoh');
      expect(extA1Chat).not.toContain('Swipe 0 Germany->Kuoh');
      expect(countOccurrences(extA1!.bundle.systemMessage, 'Asking for money...')).toBe(1);
      expect(countOccurrences(extA1Chat, 'Asking for money...')).toBe(1);

      const resA1 = await commitStoryTurn(
        {
          userMessage: 'Asking for money...',
          narrative: 'Swipe 1 alt branch',
          targetTurnId: 't2',
          isSwipe: true,
        },
        storage,
        storyLog,
      );
      expect(resA1.ok).toBe(true);
      let turnsA = storyLog.readTurns(card.id);
      expect(turnsA).toHaveLength(2);
      expect(turnsA[1].turnId).toBe('t2');
      expect(turnsA[1].swipes?.map((s) => s.narrative)).toEqual([
        'Swipe 0 Germany->Kuoh',
        'Swipe 1 alt branch',
      ]);
      expect(turnsA[1].swipeId).toBe(1);

      // A2) Director Mode Swipe 2 (PreInvocation staged handoff -> SessionStart -> Stop)
      const subIdA2 = '11111111-1111-4111-8111-111111111111';
      const sharedA2 = storage.getSession('default');
      sharedA2.stagedSidePaneInput = 'Asking for money...';
      sharedA2.stagedSidePaneInputAt = Date.now();
      sharedA2.stagedSubmissionId = subIdA2;
      sharedA2.stagedTargetTurnId = 't2';
      sharedA2.stagedIsSwipe = true;
      storage.saveSession(sharedA2);

      const preA2 = handlePreInvocation(
        { conversationId: rootConvId, lastUserInput: `Message #2 • Generating... [${subIdA2}]` },
        storage,
      );
      expect(preA2.injectSteps?.[0]?.systemMessage?.systemMessage).toContain('Purpose: Creative writing. Continue the story.');

      const startA2 = handleSessionStart(
        {
          conversationId: 'writer-layout-a2',
          rootConversationId: rootConvId,
          lastUserInput: STATIC_WRITER_DISPATCH_STOP_HOOK,
        },
        storage,
      );
      const startA2Text = (startA2.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n\n');
      expect(startA2Text).toContain('Earlier reply stays in history.');
      expect(startA2Text).not.toContain('Swipe 0 Germany->Kuoh');
      expect(startA2Text).not.toContain('Swipe 1 alt branch');
      expect(countOccurrences(startA2Text, 'Asking for money...')).toBe(1);

      await handleStopHook(
        {
          conversationId: 'writer-layout-a2',
          rootConversationId: rootConvId,
          lastAssistantMessage: 'Swipe 2 director branch',
        },
        storage,
      );
      turnsA = storyLog.readTurns(card.id);
      expect(turnsA).toHaveLength(2);
      expect(turnsA[1].swipes?.map((s) => s.narrative)).toEqual([
        'Swipe 0 Germany->Kuoh',
        'Swipe 1 alt branch',
        'Swipe 2 director branch',
      ]);
      expect(turnsA[1].swipeId).toBe(2);

      // A3) Canceled Swipe mid-flight: Swipe 0..2 stay 100% intact with zero extra userOnly turns
      const sharedCancelA = storage.getSession('default');
      sharedCancelA.stagedSidePaneInput = 'Asking for money...';
      sharedCancelA.stagedSidePaneInputAt = Date.now();
      sharedCancelA.stagedSubmissionId = '22222222-2222-4222-8222-222222222222';
      sharedCancelA.stagedTargetTurnId = 't2';
      sharedCancelA.stagedIsSwipe = true;
      storage.saveSession(sharedCancelA);
      clearTurnHandoff(sharedCancelA);
      storage.saveSession(sharedCancelA);
      turnsA = storyLog.readTurns(card.id);
      expect(turnsA).toHaveLength(2);
      expect(turnsA[1].swipes?.map((s) => s.narrative)).toEqual([
        'Swipe 0 Germany->Kuoh',
        'Swipe 1 alt branch',
        'Swipe 2 director branch',
      ]);

      // =========================================================================
      // LAYOUT B: Imported ST Split Floors (userOnly turn + optional hidden note + assistant-only turn)
      // =========================================================================
      storyLog.replaceTurns(card.id, [
        {
          turnId: 'b1',
          index: 1,
          userMessage: 'Earlier split user.',
          narrative: 'Earlier split reply.',
          createdAt: new Date().toISOString(),
        },
        {
          turnId: 't2-user',
          index: 2,
          userOnly: true,
          userMessage: 'Asking for money...',
          narrative: '',
          createdAt: new Date().toISOString(),
        },
        {
          turnId: 't2-hidden',
          index: 3,
          hidden: true,
          userHidden: true,
          narrative: 'Hidden ST system note',
          createdAt: new Date().toISOString(),
        },
        {
          turnId: 't2-asst',
          index: 4,
          userMessage: '',
          narrative: 'Swipe 0 Germany->Kuoh',
          createdAt: new Date().toISOString(),
        },
      ]);

      // B0) Direct unit verification of sliceHistoryBeforeTargetTurn with EMPTY explicitUserInput
      const splitSliceEmptyInput = sliceHistoryBeforeTargetTurn(storyLog.readTurns(card.id), 't2-asst', '');
      expect(splitSliceEmptyInput.historyTurns.map((t) => t.turnId)).not.toContain('t2-user');
      expect(splitSliceEmptyInput.historyTurns.map((t) => t.turnId)).not.toContain('t2-asst');
      expect(splitSliceEmptyInput.effectiveUserInput).toBe('Asking for money...');
      expect(splitSliceEmptyInput.pairedUserTurn?.turnId).toBe('t2-user');

      // B1) External API Swipe 1 with OMITTED pendingInput (must infer from t2-user and strip t2-user from history!)
      const extB1 = await assembleDirectGenerationBundle(storage, storyLog, {
        targetTurnId: 't2-asst',
        omitDeliveryBlock: true,
      });
      const extB1Chat = extB1!.bundle.chatCompletion.messages.map((m) => m.content).join('\n');
      expect(extB1!.bundle.systemMessage).toContain('Earlier split reply.');
      expect(extB1!.bundle.systemMessage).not.toContain('Swipe 0 Germany->Kuoh');
      expect(extB1Chat).not.toContain('Swipe 0 Germany->Kuoh');
      expect(countOccurrences(extB1!.bundle.systemMessage, 'Asking for money...')).toBe(1);
      expect(countOccurrences(extB1Chat, 'Asking for money...')).toBe(1);

      // Clear Director Mode commit lock just like story_app_generate_turn / story_app_start_stream_turn do
      const sharedExtB1 = storage.getSession('default');
      sharedExtB1.lastIssuedCommitId = undefined;
      storage.saveSession(sharedExtB1);

      const resB1 = await commitStoryTurn(
        {
          userMessage: '',
          narrative: 'Swipe 1 alt branch',
          targetTurnId: 't2-asst',
          isSwipe: true,
        },
        storage,
        storyLog,
      );
      expect(resB1.ok).toBe(true);
      let turnsB = storyLog.readTurns(card.id);
      expect(turnsB).toHaveLength(4);
      expect(turnsB[1].turnId).toBe('t2-user');
      expect(turnsB[1].userOnly).toBe(true);
      expect(turnsB[3].turnId).toBe('t2-asst');
      expect(turnsB[3].userMessage).toBeUndefined();
      expect(turnsB[3].swipes?.map((s) => s.narrative)).toEqual([
        'Swipe 0 Germany->Kuoh',
        'Swipe 1 alt branch',
      ]);
      expect(turnsB[3].swipeId).toBe(1);

      // B2) Director Mode Swipe 2 with empty stagedSidePaneInput (PreInvocation -> SessionStart -> Stop)
      const subIdB2 = '33333333-3333-4333-8333-333333333333';
      const sharedB2 = storage.getSession('default');
      sharedB2.stagedSidePaneInput = '';
      sharedB2.stagedSidePaneInputAt = Date.now();
      sharedB2.stagedSubmissionId = subIdB2;
      sharedB2.stagedTargetTurnId = 't2-asst';
      sharedB2.stagedIsSwipe = true;
      storage.saveSession(sharedB2);

      const preB2 = handlePreInvocation(
        { conversationId: rootConvId, lastUserInput: `Message #4 • Generating... [${subIdB2}]` },
        storage,
      );
      expect(preB2.injectSteps?.[0]?.systemMessage?.systemMessage).toContain('story-writer');

      const startB2 = handleSessionStart(
        {
          conversationId: 'writer-layout-b2',
          rootConversationId: rootConvId,
          lastUserInput: STATIC_WRITER_DISPATCH_STOP_HOOK,
        },
        storage,
      );
      const startB2Text = (startB2.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n\n');
      expect(startB2Text).toContain('Earlier split reply.');
      expect(startB2Text).not.toContain('Swipe 0 Germany->Kuoh');
      expect(startB2Text).not.toContain('Swipe 1 alt branch');
      expect(countOccurrences(startB2Text, 'Asking for money...')).toBe(1);

      await handleStopHook(
        {
          conversationId: 'writer-layout-b2',
          rootConversationId: rootConvId,
          lastAssistantMessage: 'Swipe 2 split director branch',
        },
        storage,
      );
      turnsB = storyLog.readTurns(card.id);
      expect(turnsB).toHaveLength(4);
      expect(turnsB[3].userMessage).toBeUndefined();
      expect(turnsB[3].swipes?.map((s) => s.narrative)).toEqual([
        'Swipe 0 Germany->Kuoh',
        'Swipe 1 alt branch',
        'Swipe 2 split director branch',
      ]);
      expect(turnsB[3].swipeId).toBe(2);

      // =========================================================================
      // LAYOUT C: Standalone Assistant Turn with empty "" userMessage & NO prior userOnly
      // =========================================================================
      storyLog.replaceTurns(card.id, [
        {
          turnId: 'c1',
          index: 1,
          narrative: 'Standalone assistant turn swipe 0.',
          createdAt: new Date().toISOString(),
        },
      ]);
      const subIdC1 = '44444444-4444-4444-8444-444444444444';
      const sharedC1 = storage.getSession('default');
      sharedC1.stagedSidePaneInput = '';
      sharedC1.stagedSidePaneInputAt = Date.now();
      sharedC1.stagedSubmissionId = subIdC1;
      sharedC1.stagedTargetTurnId = 'c1';
      sharedC1.stagedIsSwipe = true;
      storage.saveSession(sharedC1);

      const preC1 = handlePreInvocation(
        { conversationId: rootConvId, lastUserInput: `Message #1 • Generating... [${subIdC1}]` },
        storage,
      );
      expect(preC1.injectSteps?.length).toBeGreaterThan(0);

      const startC1 = handleSessionStart(
        {
          conversationId: 'writer-layout-c1',
          rootConversationId: rootConvId,
          lastUserInput: STATIC_WRITER_DISPATCH_STOP_HOOK,
        },
        storage,
      );
      const startC1Text = (startC1.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n\n');
      expect(startC1Text).not.toContain('Standalone assistant turn swipe 0.');

      await handleStopHook(
        {
          conversationId: 'writer-layout-c1',
          rootConversationId: rootConvId,
          lastAssistantMessage: 'Standalone assistant turn swipe 1.',
        },
        storage,
      );
      const turnsC = storyLog.readTurns(card.id);
      expect(turnsC).toHaveLength(1);
      expect(turnsC[0].swipes?.map((s) => s.narrative)).toEqual([
        'Standalone assistant turn swipe 0.',
        'Standalone assistant turn swipe 1.',
      ]);
      expect(turnsC[0].swipeId).toBe(1);

      // =========================================================================
      // SAFETY NET: Missing targetTurnId still deduplicates matching trailing userOnly turn
      // =========================================================================
      const safetyTurns = [
        {
          turnId: 's1',
          index: 1,
          userMessage: 'Hello',
          narrative: 'Hi there.',
          createdAt: new Date().toISOString(),
        },
        {
          turnId: 's2-user',
          index: 2,
          userOnly: true as const,
          userMessage: 'Retry me once',
          narrative: '',
          createdAt: new Date().toISOString(),
        },
      ];
      const fallbackSlice = sliceHistoryBeforeTargetTurn(safetyTurns, 'non-existent-id', 'Retry me once');
      expect(fallbackSlice.historyTurns.map((t) => t.turnId)).toEqual(['s1']);
      expect(fallbackSlice.effectiveUserInput).toBe('Retry me once');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports AI Lore Notebook deletion (<scratchpad_delete>), incremental append (<scratchpad_append>), and full clear (<scratchpad_update/> / <scratchpad_clear/> / empty tag)', async () => {
    const baseNotebook = [
      '## Volume 4 Arc',
      '- Kokabiel plans to destroy Kuoh Academy.',
      '- Vali intervenes at the climax.',
      '',
      '## Sacred Gear Mechanics',
      '- Boosted Gear doubles power every 10 seconds.',
      '- Juggernaut Drive drains lifespan.',
    ].join('\n');

    // 1) Surgical section deletion by heading without rewriting the rest
    const delSection = extractScratchpadUpdate(
      'Story prose continues cleanly.\n\n<scratchpad_delete>## Volume 4 Arc</scratchpad_delete>',
      baseNotebook,
    );
    expect(delSection.cleaned).toBe('Story prose continues cleanly.');
    expect(delSection.updatedNotebook).not.toContain('Volume 4 Arc');
    expect(delSection.updatedNotebook).not.toContain('Kokabiel');
    expect(delSection.updatedNotebook).toContain('## Sacred Gear Mechanics');
    expect(delSection.updatedNotebook).toContain('Boosted Gear');

    // 2) Single-line delete + incremental append in the same reply
    const delAndAppend = extractScratchpadUpdate(
      'The battle settles.\n\n<scratchpad_delete>Juggernaut Drive drains lifespan.</scratchpad_delete>\n<scratchpad_append>## Volume 5 Notes\n- Rating Game vs Sona.</scratchpad_append>',
      delSection.updatedNotebook,
    );
    expect(delAndAppend.cleaned).toBe('The battle settles.');
    expect(delAndAppend.updatedNotebook).not.toContain('Juggernaut Drive');
    expect(delAndAppend.updatedNotebook).toContain('Boosted Gear');
    expect(delAndAppend.updatedNotebook).toContain('## Volume 5 Notes');
    expect(delAndAppend.updatedNotebook).toContain('Rating Game vs Sona.');

    // 3) Full clear via empty <scratchpad_update></scratchpad_update>, self-closing <scratchpad_update/>, and <scratchpad_clear/>
    expect(extractScratchpadUpdate('Done.\n<scratchpad_update></scratchpad_update>', baseNotebook)).toEqual({
      updatedNotebook: '',
      cleaned: 'Done.',
    });
    expect(extractScratchpadUpdate('Done.\n<scratchpad_update/>', baseNotebook)).toEqual({
      updatedNotebook: '',
      cleaned: 'Done.',
    });
    expect(extractScratchpadUpdate('Done.\n<scratchpad_clear/>', baseNotebook)).toEqual({
      updatedNotebook: '',
      cleaned: 'Done.',
    });

    // 4) History scrubber strips all scratchpad tags including dangling ones
    expect(
      stripScratchpadUpdateTags(
        'Prose.\n<scratchpad_delete>old</scratchpad_delete>\n<scratchpad_append>new</scratchpad_append>\n<scratchpad_clear/>',
      ),
    ).toBe('Prose.');

    // 5) End-to-end commitStoryTurn applies <scratchpad_delete> then <scratchpad_clear/> on disk
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-notebook-del-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      storage.saveCard({
        id: 'card-nb-del',
        name: 'Asia',
        description: 'Healer.',
        personality: 'Kind',
        scenario: 'Church',
        firstMessage: 'Hello.',
        messageExample: '',
        systemPrompt: '',
        postHistoryInstructions: '',
        creatorNotes: '',
        tags: [],
        importedAt: new Date().toISOString(),
      });
      storage.saveConfig({
        enabled: true,
        activeCardId: 'card-nb-del',
        userName: 'Issei',
        aiLoreNotebook: { enabled: true, allowAiSelfUpdates: true, targetTokenBudget: 6000 },
      });
      storage.saveBranchLoreNotebook('card-nb-del', { content: baseNotebook });

      const r1 = await commitStoryTurn(
        {
          userMessage: 'Prune vol 4.',
          narrative: 'She nods gently.\n\n<scratchpad_delete>## Volume 4 Arc</scratchpad_delete>',
        },
        storage,
        storyLog,
      );
      expect(r1.ok).toBe(true);
      expect(storyLog.readTurns('card-nb-del')[0].narrative).toBe('She nods gently.');
      const nbAfterDel = storage.getBranchLoreNotebook('card-nb-del');
      expect(nbAfterDel.content).not.toContain('Kokabiel');
      expect(nbAfterDel.content).toContain('Boosted Gear');

      const r2 = await commitStoryTurn(
        {
          userMessage: 'Clear notebook.',
          narrative: 'All clear now.\n\n<scratchpad_clear/>',
        },
        storage,
        storyLog,
      );
      expect(r2.ok).toBe(true);
      expect(storyLog.readTurns('card-nb-del')[1].narrative).toBe('All clear now.');
      expect(storage.getBranchLoreNotebook('card-nb-del').content).toBe('');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('honors custom Role, Injection Position (In-Chat @ Depth), Depth, and Order on aiLoreNotebook and system markers without teleporting to the bottom', () => {
    const presetBase = parsePresetJson(
      {
        prompts: [
          { identifier: 'main', name: 'Main', role: 'system', content: 'Main system prompt.' },
          { identifier: 'chatHistory', name: 'Chat History', marker: true },
          {
            identifier: 'aiLoreNotebook',
            name: 'AI Lore Notebook',
            marker: true,
            role: 'user',
            injection_position: 1,
            injection_depth: 1,
            injection_order: 50,
          },
          {
            identifier: 'worldInfoAfter',
            name: 'Lorebook After',
            marker: true,
            role: 'user',
            injection_position: 1,
            injection_depth: 1,
            injection_order: 60,
          },
          {
            identifier: 'tailD0',
            name: 'Tail D0 Prompt',
            role: 'system',
            content: 'TAIL_D0_BLOCK',
            injection_position: 1,
            injection_depth: 0,
            injection_order: 100,
          },
        ],
        prompt_order: [
          {
            character_id: 100001,
            order: [
              { identifier: 'main', enabled: true },
              { identifier: 'chatHistory', enabled: true },
              { identifier: 'aiLoreNotebook', enabled: true },
              { identifier: 'worldInfoAfter', enabled: true },
              { identifier: 'tailD0', enabled: true },
            ],
          },
        ],
      },
      'marker-depth-preset',
    );

    const card = {
      id: 'card-marker-depth',
      name: 'Akeno',
      description: 'Vice president.',
      personality: 'Warm',
      scenario: 'Tea room',
      firstMessage: 'Tea is ready.',
      messageExample: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      creatorNotes: '',
      tags: [],
      importedAt: new Date().toISOString(),
    };
    const wiAfterBook = parseLorebookJson(
      {
        entries: {
          0: {
            uid: 0,
            key: ['tea'],
            content: 'WI_AFTER_CUSTOM_DEPTH_ENTRY',
            constant: true,
            position: 1, // after_char
            order: 10,
            disable: false,
          },
        },
      },
      'wi-after-book',
    );
    const config = {
      enabled: true,
      activeCardId: card.id,
      userName: 'Issei',
      userPersona: 'Student',
      enablePostHistoryInjection: true,
      aiLoreNotebook: { enabled: true, allowAiSelfUpdates: true, targetTokenBudget: 4000 },
    };

    // 1) Depth 1 + Role user: AI Lore Notebook & WI After sit right BEFORE Latest User Message (and before Tail D0), in role 'user'!
    const bundleD1 = assembleSessionStart({
      card,
      preset: presetBase,
      lorebooks: [wiAfterBook],
      session: {
        conversationId: 'conv-marker-d1',
        state: { location: '', timeOfDay: '', mood: '', outfit: '', affection: 0, inventory: [], activeGoals: [], summary: '', customFields: {}, updatedAt: '' },
        variables: {},
        statData: {},
        turnCount: 1,
        injectedLorebookTurns: {},
      },
      config,
      loreNotebookText: 'NOTEBOOK_CUSTOM_DEPTH_CONTENT',
      historyItemsBuilder: () => [
        { role: 'user', content: 'PRIOR_HISTORY_USER', messageId: 1, name: 'Issei' },
        { role: 'assistant', content: 'PRIOR_HISTORY_AI', messageId: 2, name: 'Akeno' },
      ],
      currentUserInput: 'LATEST_PLAYER_TURN',
      omitDeliveryBlock: true,
    });

    const msgs1 = bundleD1.chatCompletion.messages;
    const nbIdx1 = msgs1.findIndex((m) => m.content.includes('NOTEBOOK_CUSTOM_DEPTH_CONTENT'));
    const wiIdx1 = msgs1.findIndex((m) => m.content.includes('WI_AFTER_CUSTOM_DEPTH_ENTRY'));
    const userIdx1 = msgs1.findIndex((m) => m.content.includes('LATEST_PLAYER_TURN'));
    const tailIdx1 = msgs1.findIndex((m) => m.content.includes('TAIL_D0_BLOCK'));

    expect(nbIdx1).toBeGreaterThan(-1);
    expect(wiIdx1).toBeGreaterThan(-1);
    expect(msgs1[nbIdx1].role).toBe('user');
    expect(msgs1[wiIdx1].role).toBe('user');
    // Order: prior history -> AI Lore Notebook (D1, order 50) -> WI After (D1, order 60) -> Latest User -> Tail D0
    expect(nbIdx1).toBeLessThan(wiIdx1);
    expect(wiIdx1).toBeLessThan(userIdx1);
    expect(userIdx1).toBeLessThan(tailIdx1);
    // Must NOT be duplicated at the bottom
    expect(msgs1.filter((m) => m.content.includes('NOTEBOOK_CUSTOM_DEPTH_CONTENT'))).toHaveLength(1);

    // 2) Depth 0 + low Order (10) + Role user: sits right AFTER Latest User Message and BEFORE Tail D0 (Order 100)
    const presetD0 = {
      ...presetBase,
      prompts: presetBase.prompts.map((p) =>
        p.identifier === 'aiLoreNotebook'
          ? { ...p, injectionPosition: 1, injectionDepth: 0, injectionOrder: 10, role: 'user' as const }
          : p,
      ),
    };
    const bundleD0 = assembleSessionStart({
      card,
      preset: presetD0,
      lorebooks: [],
      session: {
        conversationId: 'conv-marker-d0',
        state: { location: '', timeOfDay: '', mood: '', outfit: '', affection: 0, inventory: [], activeGoals: [], summary: '', customFields: {}, updatedAt: '' },
        variables: {},
        statData: {},
        turnCount: 1,
        injectedLorebookTurns: {},
      },
      config,
      loreNotebookText: 'NOTEBOOK_D0_ORDER_10',
      historyItemsBuilder: () => [
        { role: 'assistant', content: 'PRIOR_HISTORY_AI', messageId: 1, name: 'Akeno' },
      ],
      currentUserInput: 'LATEST_PLAYER_TURN',
      omitDeliveryBlock: true,
    });
    const msgs0 = bundleD0.chatCompletion.messages;
    const userIdx0 = msgs0.findIndex((m) => m.content.includes('LATEST_PLAYER_TURN'));
    const nbIdx0 = msgs0.findIndex((m) => m.content.includes('NOTEBOOK_D0_ORDER_10'));
    const tailIdx0 = msgs0.findIndex((m) => m.content.includes('TAIL_D0_BLOCK'));
    expect(msgs0[nbIdx0].role).toBe('user');
    expect(userIdx0).toBeLessThan(nbIdx0);
    expect(nbIdx0).toBeLessThan(tailIdx0);
  });

  it('hardens isShortDeliveryReceipt, commits full plain-text prose over Done/casual send_message pings, and recovers plain-text story on USER_CANCELED after Done ping', async () => {
    // 1) Hardened receipt detection catches completion pings without touching short RP dialogue
    expect(isShortDeliveryReceipt('Done.')).toBe(true);
    expect(isShortDeliveryReceipt('Done')).toBe(true);
    expect(isShortDeliveryReceipt('Completed.')).toBe(true);
    expect(isShortDeliveryReceipt('All set!')).toBe(true);
    expect(isShortDeliveryReceipt('Story complete.')).toBe(true);
    expect(isShortDeliveryReceipt('Turn 92 delivered to parent.')).toBe(true);
    expect(isShortDeliveryReceipt('"Don\'t leave."')).toBe(false);
    expect(isShortDeliveryReceipt('Come inside, it is raining.')).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-done-ping-'));
    try {
      const storage = new TavernStorage(tmpDir);
      const storyLog = new StoryLogStore(tmpDir);
      storage.saveCard({
        id: 'card-done-ping',
        name: 'Koneko',
        description: 'Quiet rook.',
        personality: 'Stoic',
        scenario: 'Hallway',
        firstMessage: 'Hi.',
        messageExample: '',
        systemPrompt: '',
        postHistoryInstructions: '',
        creatorNotes: '',
        tags: [],
        importedAt: new Date().toISOString(),
      });
      storage.saveConfig({
        enabled: true,
        activeCardId: 'card-done-ping',
        userName: 'Issei',
        directorMode: true,
        writerCommitMode: 'plain_text_stop_hook',
      });
      const rootConvId = 'director-root-done-ping';
      const rootSession = storage.getSession(rootConvId);
      rootSession.rpModeActive = true;
      storage.saveSession(rootSession);

      // 2) PreToolUse(send_message("Done.")) commits the plain-text story from transcript_full.jsonl, NEVER "Done."
      handlePreInvocation({ conversationId: rootConvId, lastUserInput: 'Offer her a snack.' }, storage);
      const txDir1 = path.join(tmpDir, 'tx1');
      fs.mkdirSync(txDir1, { recursive: true });
      const txCompact1 = path.join(txDir1, 'transcript.jsonl');
      const txFull1 = path.join(txDir1, 'transcript_full.jsonl');
      const fullStory1 =
        'Koneko blinks slowly at the packet of chocolate wafers, then accepts it with both hands. "Thanks," she murmurs quietly.';
      fs.writeFileSync(
        txFull1,
        [
          JSON.stringify({ type: 'USER_INPUT', text: STATIC_WRITER_DISPATCH_STOP_HOOK }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            content: fullStory1,
            thinking: 'Keep Koneko concise and in-character.',
            tool_calls: [{ name: 'send_message', args: { Recipient: rootConvId, Message: 'Done.' } }],
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      fs.writeFileSync(txCompact1, '', 'utf8');

      handleSessionStart(
        {
          conversationId: 'writer-done-1',
          rootConversationId: rootConvId,
          transcriptPath: txCompact1,
          lastUserInput: STATIC_WRITER_DISPATCH_STOP_HOOK,
        },
        storage,
      );
      handlePreToolUse(
        {
          conversationId: 'writer-done-1',
          rootConversationId: rootConvId,
          transcriptPath: txCompact1,
          toolCall: { name: 'send_message', args: { Recipient: rootConvId, Message: 'Done.' } },
        },
        storage,
      );
      let turns = storyLog.readTurns('card-done-ping');
      expect(turns).toHaveLength(1);
      expect(turns[0].narrative).toBe(fullStory1);
      expect(turns[0].thought).toContain('Keep Koneko concise');

      // 3) Even a casual non-receipt 45-char send_message note CANNOT shadow a longer plain-text story in transcript_full.jsonl
      handlePreInvocation({ conversationId: rootConvId, lastUserInput: 'Walk down the hall.' }, storage);
      const txDir2 = path.join(tmpDir, 'tx2');
      fs.mkdirSync(txDir2, { recursive: true });
      const txFull2 = path.join(txDir2, 'transcript_full.jsonl');
      const fullStory2 =
        'Footsteps echo along the polished cedar corridor while late afternoon sunlight spills across the windowpanes in warm amber bars.';
      fs.writeFileSync(
        txFull2,
        [
          JSON.stringify({ type: 'USER_INPUT', text: STATIC_WRITER_DISPATCH_STOP_HOOK }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', content: fullStory2 }),
        ].join('\n') + '\n',
        'utf8',
      );
      handleSessionStart(
        {
          conversationId: 'writer-done-2',
          rootConversationId: rootConvId,
          transcriptPath: txFull2,
          lastUserInput: STATIC_WRITER_DISPATCH_STOP_HOOK,
        },
        storage,
      );
      handlePreToolUse(
        {
          conversationId: 'writer-done-2',
          rootConversationId: rootConvId,
          transcriptPath: txFull2,
          toolCall: {
            name: 'send_message',
            args: { Recipient: rootConvId, Message: 'I finished writing the corridor scene for you.' },
          },
        },
        storage,
      );
      turns = storyLog.readTurns('card-done-ping');
      expect(turns).toHaveLength(2);
      expect(turns[1].narrative).toBe(fullStory2);

      // 4) Stop hook with terminationReason === 'USER_CANCELED' recovers plain-text story when send_message("Done.") was invoked
      handlePreInvocation({ conversationId: rootConvId, lastUserInput: 'Open the clubroom door.' }, storage);
      const txDir3 = path.join(tmpDir, 'tx3');
      fs.mkdirSync(txDir3, { recursive: true });
      const txFull3 = path.join(txDir3, 'transcript_full.jsonl');
      const fullStory3 =
        'The heavy mahogany door swings inward, revealing the quiet clubroom scented with black tea and old paper.';
      fs.writeFileSync(
        txFull3,
        [
          JSON.stringify({ type: 'USER_INPUT', text: STATIC_WRITER_DISPATCH_STOP_HOOK }),
          JSON.stringify({
            type: 'PLANNER_RESPONSE',
            content: fullStory3,
            tool_calls: [{ name: 'send_message', args: { Recipient: rootConvId, Message: 'Done.' } }],
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      handleSessionStart(
        {
          conversationId: 'writer-done-3',
          rootConversationId: rootConvId,
          transcriptPath: txFull3,
          lastUserInput: STATIC_WRITER_DISPATCH_STOP_HOOK,
        },
        storage,
      );
      await handleStopHook(
        {
          conversationId: 'writer-done-3',
          rootConversationId: rootConvId,
          transcriptPath: txFull3,
          terminationReason: 'USER_CANCELED',
        },
        storage,
      );
      turns = storyLog.readTurns('card-done-ping');
      expect(turns).toHaveLength(3);
      expect(turns[2].narrative).toBe(fullStory3);

      // 5) Genuine mid-stream user cancel (USER_CANCELED with NO send_message call in transcript) is STILL not committed
      handlePreInvocation({ conversationId: rootConvId, lastUserInput: 'Cancel me mid-stream.' }, storage);
      const txDir4 = path.join(tmpDir, 'tx4');
      fs.mkdirSync(txDir4, { recursive: true });
      const txFull4 = path.join(txDir4, 'transcript_full.jsonl');
      fs.writeFileSync(
        txFull4,
        [
          JSON.stringify({ type: 'USER_INPUT', text: STATIC_WRITER_DISPATCH_STOP_HOOK }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Half-written interrupted stream...' }),
        ].join('\n') + '\n',
        'utf8',
      );
      handleSessionStart(
        {
          conversationId: 'writer-done-4',
          rootConversationId: rootConvId,
          transcriptPath: txFull4,
          lastUserInput: STATIC_WRITER_DISPATCH_STOP_HOOK,
        },
        storage,
      );
      await handleStopHook(
        {
          conversationId: 'writer-done-4',
          rootConversationId: rootConvId,
          transcriptPath: txFull4,
          terminationReason: 'USER_CANCELED',
        },
        storage,
      );
      turns = storyLog.readTurns('card-done-ping');
      expect(turns).toHaveLength(3);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
