import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore } from '../src/core/story-log.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { buildChatRows } from '../src/ui/chat-rows.js';
import { stageImInboundTurn } from '../src/agy/im-dispatcher.js';
import { countStoryFloors } from '../src/core/memory-engine.js';

describe('player personas through the side-pane MCP bridge', () => {
  let client: Client;
  let serverModule: typeof import('../src/agy/mcp-server.js');
  let dataDir: string;
  let storage: TavernStorage;
  const action = 'story_app_user_personas';
  const create = { type: 'create', name: ' 林溪 ', description: '人设乙：灯塔管理员' };

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-personas-'));
    vi.resetModules();
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', fileURLToPath(new URL('../src/ui/index.html', import.meta.url)));
    storage = new TavernStorage(dataDir);
    storage.saveCard({
      id: 'hero', name: '书店', description: '{{user}}：{{persona}}', personality: '', scenario: '',
      firstMessage: '欢迎 {{user}}', messageExample: '', systemPrompt: '', postHistoryInstructions: '',
      creatorNotes: '', tags: [], importedAt: new Date().toISOString(),
    });
    storage.saveConfig({
      userName: '沈砚', userPersona: '人设甲：画家\n喜欢看海', activeCardId: 'hero', directorMode: false, enabled: true,
    });
    serverModule = await import('../src/agy/mcp-server.js');
    client = new Client({ name: 'personas-test', version: '1' });
    const [host, app] = InMemoryTransport.createLinkedPair();
    await serverModule.server.connect(host);
    await client.connect(app);
    routeAppToolCalls(client);
  });
  afterEach(async () => {
    await client?.close();
    await serverModule?.server.close();
    vi.unstubAllEnvs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent as Record<string, any>;
  }

  it('reads old settings without a write and persists selection, edits and deletion across reloads', async () => {
    const original = await call(action);
    expect(storage.getConfig().userPersonas).toBeUndefined();
    expect(original.profiles).toEqual([{ id: original.activeId, name: '沈砚', description: '人设甲：画家\n喜欢看海' }]);
    const added = await call(action, { revision: original.revision, change: create });
    expect(added.profiles).toHaveLength(2);
    const fresh = new TavernStorage(dataDir).getConfig();
    expect(fresh).toMatchObject({
      userName: '林溪', userPersona: create.description, legacyUserName: '沈砚',
      userPersonas: { activeId: added.activeId }, activeCardId: 'hero',
    });
    expect(JSON.stringify(await call('story_app_bootstrap'))).not.toContain('人设甲');
    const edited = await call(action, {
      revision: added.revision, change: { type: 'edit', id: original.activeId, name: '沈文', description: '作家' },
    });
    expect(storage.getConfig().userName).toBe('林溪');
    const switched = await call(action, { revision: edited.revision, change: { type: 'activate', id: original.activeId } });
    expect(storage.getConfig()).toMatchObject({ userName: '沈文', userPersona: '作家' });
    await call(action, { revision: switched.revision, change: { type: 'delete', id: added.activeId } });
    storage.saveConfig({ userPersona: '旧版修改' });
    expect((await call(action)).profiles).toEqual([{ id: original.activeId, name: '沈文', description: '旧版修改' }]);
  });

  it('switches personas without invalidating the global helper list, and keeps inactive profiles out of bootstrap', async () => {
    const imported = await call('story_app_import_helper_script', {
      filename: 'helper.json',
      jsonText: JSON.stringify([{ id: 'helper-demo', type: 'script', name: 'Helper', enabled: true, content: 'void 0;' }]),
    });
    const { revision } = await call(action);
    await call(action, { revision, change: create });
    const boot = await call('story_app_bootstrap');
    expect(boot.config).toMatchObject({ userName: '林溪', userPersona: create.description });
    expect(boot.config).not.toHaveProperty('userPersonas');
    expect(boot.globalHelperScripts).toEqual(imported.globalHelperScripts);
    expect(boot.globalHelperScripts[0]).toMatchObject({ id: 'helper-demo', enabled: true });
    expect((await call('story_app_get_card_frontend', { cardId: 'hero' })).helperScripts[0])
      .toMatchObject({ id: 'helper-demo', source: 'global' });
    const disabled = await call('story_app_toggle_global_helper', { id: 'helper-demo', enabled: false });
    expect(disabled.config.userName).toBe('林溪');
    expect((await call(action)).profiles).toHaveLength(2);
  });

  it('rejects stale tabs, blank names and attempts to delete the current player without clobbering newer data', async () => {
    const original = await call(action);
    const added = await call(action, { revision: original.revision, change: create });
    for (const args of [
      { revision: original.revision, change: create },
      { revision: added.revision, change: { ...create, name: '  ' } },
      { revision: added.revision, change: { type: 'delete', id: added.activeId } },
      { revision: added.revision, change: { type: 'activate', id: 'missing' } },
    ]) {
      const result = await client.callTool({ name: action, arguments: args });
      expect(result.isError).toBe(true);
    }
    expect(await call(action)).toEqual(added);
  });

  it('refreshes the active persona for an existing RP conversation and a fresh director writer', async () => {
    const conversationId = 'role';
    handlePreInvocation({ conversationId, lastUserInput: '/rp', invocationNum: 1 }, storage);
    const start = handleSessionStart({ conversationId }, storage);
    expect(JSON.stringify(start)).toContain('人设甲');
    const original = await call(action);
    await call(action, { revision: original.revision, change: create });
    const next = handlePreInvocation({ conversationId, lastUserInput: '推门进来', invocationNum: 1 }, storage);
    expect(JSON.stringify(next)).toContain('林溪：人设乙');
    expect(JSON.stringify(next)).not.toContain('人设甲');
    storage.saveConfig({ directorMode: true });
    const shared = storage.getSession('default');
    shared.pendingDirectorInput = '推开窗';
    shared.pendingDirectorInputAt = Date.now();
    storage.saveSession(shared);
    const writer = handleSessionStart({ conversationId: 'writer' }, storage);
    expect(JSON.stringify(writer)).toContain('林溪：人设乙');
    expect(JSON.stringify(writer)).not.toContain('人设甲');
  });

  it('preserves speaker names in legacy, script and model turns, even after switching back and deleting a profile', async () => {
    const log = new StoryLogStore(dataDir);
    log.appendTurn('hero', { narrative: '旧文', userMessage: '旧楼' });
    const original = await call(action);
    const added = await call(action, { revision: original.revision, change: create });
    await call('story_app_append_turn', { narrative: '脚本', userMessage: '玩家输入' });
    await call('story_commit_turn', { narrative: '正文', userMessage: '下一句' });
    const back = await call(action, { revision: added.revision, change: { type: 'activate', id: original.activeId } });
    await call(action, { revision: back.revision, change: { type: 'delete', id: added.activeId } });
    const turns = log.readTurns('hero');
    const fallback = storage.getConfig().legacyUserName!;
    expect(turns.map(turn => turn.userName)).toEqual([undefined, '林溪', '林溪']);
    for (const enabled of [false, true]) {
      const context = log.formatForForkResume(turns, '书店', fallback, { memoryPlugin: { enabled, recentFullFloors: 10 } });
      expect(context).toContain('(沈砚)');
      expect(context.match(/\(林溪\)/g)).toHaveLength(2);
    }
    const { rows } = buildChatRows({
      characterName: '书店', userName: fallback, activeGreetingIndex: 0, greetings: [], turns,
      savedSnapshots: new Map(), recentSnapshots: new Map(),
    });
    expect(rows.filter(row => row.is_user).map(row => row.name)).toEqual(['沈砚', '林溪', '林溪']);
  });

  it('keeps the author for a host message already started before a persona switch', async () => {
    const conversationId = 'role';
    handlePreInvocation({ conversationId, lastUserInput: '/rp', invocationNum: 1 }, storage);
    handleSessionStart({ conversationId }, storage);
    handlePreInvocation({ conversationId, lastUserInput: '推门进来', invocationNum: 1 }, storage);
    expect(storage.getSession('default').lastUserInputForCommit).toBe('推门进来');
    const original = await call(action);
    await call(action, { revision: original.revision, change: create });
    await call('story_commit_turn', { turnId: storage.getSession('default').lastIssuedCommitId, narrative: '店主回头' });
    const turn = new StoryLogStore(dataDir).readTurns('hero').at(-1);
    expect(turn?.userMessage).toBe('推门进来');
    expect(turn?.userName).toBe('沈砚');
    handlePreInvocation({ conversationId, lastUserInput: '推门进来', invocationNum: 1 }, storage);
    await call('story_commit_turn', { turnId: storage.getSession('default').lastIssuedCommitId, narrative: '店主再次回头', userMessage: '推门进来' });
    expect(new StoryLogStore(dataDir).readTurns('hero').map(t => t.userName)).toEqual(['沈砚', '林溪']);
  });

  it.each(['host', 'im'])('hands the frozen persona to a director writer from %s and commits it exactly once', async source => {
    const conversationId = 'director';
    storage.saveConfig({ directorMode: true, writerCommitMode: 'mcp_tool' });
    handlePreInvocation({ conversationId, lastUserInput: '/rp', invocationNum: 1 }, storage);
    const lastUserInput = source === 'host' ? '走近柜台' : stageImInboundTurn(storage, {
      id: 'local-fixture', provider: 'telegram', chatId: 'fixture-chat', messageId: '1',
      text: '走近柜台', receivedAt: Date.now(),
    }, 1);
    handlePreInvocation({ conversationId, lastUserInput, invocationNum: 1 }, storage);
    const original = await call(action);
    const added = await call(action, { revision: original.revision, change: create });
    const writer = handleSessionStart({ conversationId: 'writer' }, storage);
    const context = JSON.stringify(writer);
    expect(context).toContain('沈砚：人设甲');
    expect(context).not.toContain('人设乙');
    expect(context).toContain('走近柜台');
    const turnId = storage.getSession('default').lastIssuedCommitId;
    expect(turnId).toBeDefined();
    expect(context).toContain(turnId);
    await call('story_commit_turn', { turnId, narrative: '顺手把柜台擦干净' });
    const log = new StoryLogStore(dataDir);
    expect(log.readTurns('hero')[0]).toMatchObject({ userName: '沈砚', userMessage: '走近柜台' });
    expect(storage.getSession('default').lastTurnPersona).toBeUndefined();
    expect((await call(action)).activeId).toBe(added.activeId);
    const repeat = await client.callTool({ name: 'story_commit_turn', arguments: { turnId, narrative: '重复回复' } });
    expect(repeat.isError).toBe(true);
    const nextInput = source === 'host' ? '收桌布' : stageImInboundTurn(storage, {
      id: 'local-fixture-2', provider: 'telegram', chatId: 'fixture-chat', messageId: '2',
      text: '收桌布', receivedAt: Date.now(),
    }, 2);
    handlePreInvocation({ conversationId, lastUserInput: nextInput, invocationNum: 1 }, storage);
    handleSessionStart({ conversationId: 'next-writer' }, storage);
    await call('story_commit_turn', { turnId: storage.getSession('default').lastIssuedCommitId, narrative: '收好桌布' });
    expect(log.readTurns('hero')[1]).toMatchObject({ userName: '林溪' });
    expect(log.readTurns('hero')[1].userMessage).toBe('收桌布');
  });

  it('keeps a pending author on write failure, but will not reuse an expired or cross-slot snapshot', async () => {
    const conversationId = 'role';
    handlePreInvocation({ conversationId, lastUserInput: '/rp', invocationNum: 1 }, storage);
    handlePreInvocation({ conversationId, lastUserInput: '推门进来', invocationNum: 1 }, storage);
    const original = await call(action);
    await call(action, { revision: original.revision, change: create });
    const turnId = storage.getSession('default').lastIssuedCommitId;
    const mock = vi.spyOn(fs, 'appendFileSync').mockImplementationOnce(() => { throw new Error('fixture write failure'); });
    try {
      const failure = await client.callTool({ name: 'story_commit_turn', arguments: { turnId, narrative: '重试之前' } });
      expect(failure.isError).toBe(true);
    } finally { mock.mockRestore(); }
    const log = new StoryLogStore(dataDir);
    expect(log.readTurns('hero')).toHaveLength(0);
    expect(storage.getSession('default').lastTurnPersona?.userName).toBe('沈砚');
    await call('story_commit_turn', { turnId, narrative: '重试成功' });
    expect(log.readTurns('hero')[0]).toMatchObject({ userName: '沈砚', userMessage: '推门进来' });
    for (const stale of ['ttl', 'other-slot']) {
      handlePreInvocation({ conversationId, lastUserInput: '不该被继承', invocationNum: 1 }, storage);
      const session = storage.getSession('default');
      session.lastTurnPersona!.userName = '旧的';
      if (stale === 'ttl') session.lastTurnPersona!.startedAt -= 31 * 60_000;
      else session.lastTurnPersona!.storyKey = 'hero__slot_other';
      storage.saveSession(session);
      const result = await client.callTool({ name: 'story_commit_turn', arguments: {
        turnId: session.lastIssuedCommitId, narrative: '来自失效的旧轮',
      } });
      expect(result.isError).toBe(true);
      expect(log.readTurns('hero')).toHaveLength(1);
    }
  });

  it('preserves per-message names when importing a chat with different player personas', async () => {
    const jsonText = [
      { user_name: '旧署名', character_name: '书店', chat_metadata: {} },
      { name: '沈砚', is_user: true, mes: '先问好' },
      { name: ' 沈砚 ', is_user: true, mes: '再点头' },
      { name: '林溪', is_user: true, mes: '打开窗子' },
      { name: '书店', is_user: false, mes: '窗开了' },
      { is_user: true, mes: '没签名' },
      { name: '   ', is_user: true, mes: '空白署名' },
    ].map(row => JSON.stringify(row)).join('\n');
    const result = await call('story_app_import_chat_history', { filename: 'story.jsonl', cardId: 'hero', jsonText });
    const turns = result.storyTurns;
    expect(turns).toMatchObject([
      { userName: '沈砚', userMessage: '先问好\n\n再点头', narrative: '', userOnly: true },
      { userName: '林溪', userMessage: '打开窗子', narrative: '窗开了' },
      { userName: '旧署名', userMessage: '没签名\n\n空白署名', narrative: '', userOnly: true },
    ]);
    const log = new StoryLogStore(dataDir);
    expect(countStoryFloors(turns)).toBe(4);
    for (const enabled of [false, true]) {
      const history = log.formatForForkResume(turns, '书店', '未署名', { memoryPlugin: { enabled, recentFullFloors: 4 } });
      expect(history.match(/\(书店\)/g)).toHaveLength(1);
      expect(history).toContain('(沈砚)');
      expect(history).toContain('(旧署名)');
    }
    const { rows } = buildChatRows({
      characterName: '书店', userName: '未署名', activeGreetingIndex: 0, greetings: [], turns,
      savedSnapshots: new Map(), recentSnapshots: new Map(),
    });
    expect(rows.map(row => row.name)).toEqual(['沈砚', '林溪', '书店', '旧署名']);
  });

  it('falls back to the active persona when an imported message and its header have no usable name', async () => {
    const jsonText = [
      { user_name: 'unused', character_name: '书店', chat_metadata: {} },
      { is_user: true, mes: '开门了' },
      { name: '沈砚', is_user: true, mes: '我进来' },
      { name: '书店', is_user: false, mes: '你好' },
    ].map(row => JSON.stringify(row)).join('\n');
    const result = await call('story_app_import_chat_history', { filename: 'story.jsonl', cardId: 'hero', jsonText });
    expect(result.storyTurns).toMatchObject([{ userName: '沈砚', userMessage: '开门了\n\n我进来', narrative: '你好' }]);
  });

});
