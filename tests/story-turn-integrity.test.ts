import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore } from '../src/core/story-log.js';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { enqueueInboundImMessage, isDirectorBusy, popNextReadyInboundMessage } from '../src/agy/im-dispatcher.js';

describe('turn and save integrity across the host hooks', () => {
  let dataDir: string;
  let storage: TavernStorage;
  let log: StoryLogStore;
  let client: Client;
  let server: (typeof import('../src/agy/mcp-server.js'))['server'];
  const conversationId = 'role';
  const pre = (lastUserInput: string, transcriptPath?: string) =>
    handlePreInvocation({ conversationId, lastUserInput, invocationNum: 1, transcriptPath }, storage);
  const hookTurnId = (prompt: { injectSteps?: Array<{systemMessage: {systemMessage: string}}> }) => {
    return JSON.stringify(prompt).match(/turnId: ([0-9a-f-]{36})/)?.[1];
  };
  const tool = (name: string, args: Record<string, unknown> = {}) => client.callTool(name.startsWith('story_app_')
    ? {name: 'story_app_call', arguments:{action: name, params: args}} : {name, arguments: args});
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await tool(name, args);
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent as Record<string, any>;
  };

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-integrity-'));
    vi.resetModules();
    vi.stubEnv('TAVERN_DATA_DIR', dataDir);
    vi.stubEnv('TAVERN_APP_HTML', path.resolve('src/ui/index.html'));
    storage = new TavernStorage(dataDir);
    log = new StoryLogStore(dataDir);
    storage.saveCard({
      id: 'hero', name: '图书馆', description: '描述', personality: '', scenario: '',
      firstMessage: '欢迎来到图书馆', messageExample: '', systemPrompt: '', postHistoryInstructions: '',
      creatorNotes: '', tags: [], importedAt: new Date().toISOString(),
    });
    storage.saveConfig({userName:'小品', activeCardId:'hero', enabled:true, directorMode:false});
    ({server} = await import('../src/agy/mcp-server.js'));
    client = new Client({name:'turn-integrity-test', version:'1'});
    const [host, app] = InMemoryTransport.createLinkedPair();
    await server.connect(host);
    await client.connect(app);
    pre('/rp');
    handleSessionStart({conversationId}, storage);
  });

  afterEach(async () => {
    await client?.close();
    await server?.close();
    vi.unstubAllEnvs();
    fs.rmSync(dataDir, {recursive: true, force: true});
  });

  it('rejects stale, duplicate and untagged replies without disturbing a newer turn', async () => {
    const stale = hookTurnId(pre('请求A'));
    expect(stale).toBeDefined();
    const newSlot = await call('story_app_new_chat_slot');
    const pending = hookTurnId(pre('请求B'));
    expect(pending).toBeDefined();
    expect(pending).not.toBe(stale);
    for (const turnId of [stale, undefined]) {
      expect((await tool('story_commit_turn', {turnId, narrative:'串档内容', affectionDelta:9})).isError).toBe(true);
    }
    await call('story_commit_turn', {turnId:pending, narrative:'正确回复B'});
    expect((await tool('story_commit_turn', {turnId:pending, narrative:'重复写入'})).isError).toBe(true);
    const current = await call('story_app_bootstrap');
    expect(current.activeChatSlot).toBe(newSlot.activeChatSlot);
    expect(current.storyTurns).toHaveLength(1);
    expect(current.storyTurns[0]).toMatchObject({userMessage:'请求B', narrative:'正确回复B', statsSnapshot:{affection:0}});
    expect(log.readTurns('hero')).toEqual([]);
    await call('story_app_switch_chat_slot', {slotId:'default'});
    expect((await tool('story_commit_turn', {turnId:stale, narrative:'切回后仍不能入档'})).isError).toBe(true);
  });

  it('restores all persisted RP state on switching back and on rolling back', async () => {
    const original = {location:'藏书室',inventory:['钥匙'],activeGoals:['找书'],customFields:{天气:'晴'},summary:'抵达图书馆'};
    const first = await call('story_commit_turn',{narrative:'第一轮',...original});
    await call('story_commit_turn',{narrative:'第二轮',inventory:['借书证'],activeGoals:[],summary:''});
    await call('story_app_rollback_turn',{turnId:first.committedTurn.turnId,inclusive:true});
    expect((await call('story_get_state')).state).toMatchObject(original);
    await call('story_app_new_chat_slot');
    await call('story_app_switch_chat_slot',{slotId:'default'});
    expect((await call('story_get_state')).state).toMatchObject(original);
  });

  it('reloads the correct same-card playthrough and does not run the old transcript MVU tail', async () => {
    await call('story_commit_turn',{narrative:'仅A存档记得薰衣草'});
    await call('story_app_new_chat_slot');
    const transcriptPath = path.join(dataDir,'transcript.jsonl');
    fs.writeFileSync(transcriptPath,JSON.stringify({type:'MODEL_OUTPUT',step_index:1,text:'<update>_.set("oldScope", 99);</update>'})+'\n');
    const newTurn = pre('开场B',transcriptPath);
    expect(JSON.stringify(newTurn)).not.toContain('仅A存档记得薰衣草');
    const turnId = hookTurnId(newTurn);
    expect(turnId).toBeDefined();
    expect(storage.getSession(conversationId).statData).not.toHaveProperty('oldScope');
    await call('story_commit_turn',{turnId,narrative:'仅B存档记得玫瑰'});
    await call('story_app_switch_chat_slot',{slotId:'default'});
    const back = JSON.stringify(pre('返回A',transcriptPath));
    expect(back).toContain('仅A存档记得薰衣草');
    expect(back).not.toContain('仅B存档记得玫瑰');
    expect(storage.getSession(conversationId).statData).not.toHaveProperty('oldScope');
  });

  it('leaves the second IM message queued while the director writer owns its first turn', async () => {
    storage.saveConfig({directorMode:true, imBridge:{
      enabled:true, inboundEnabled:true, inboundMode:'relay', outboundEnabled:false,
    }});
    pre('导演中的一轮');
    const writer = handleSessionStart({conversationId:'writer'}, storage);
    expect(JSON.stringify(writer)).toContain('导演中的一轮');
    enqueueInboundImMessage(storage,{id:'fixture',provider:'telegram',chatId:'demo', messageId:'1',text:'第二句话',receivedAt:Date.now()});
    expect(isDirectorBusy(storage)).toBe(true);
    expect(popNextReadyInboundMessage(storage)).toBeNull();
    expect((await call('story_app_im_poll_inbox',{takeMessage:true})).message).toBeNull();
    await call('story_commit_turn',{turnId:hookTurnId(writer),narrative:'已完成第一轮'});
    expect((await call('story_app_im_poll_inbox',{takeMessage:false})).message).toBeNull();
    expect(storage.getImRuntime().pendingQueue).toHaveLength(1);
    expect((await call('story_app_im_poll_inbox',{takeMessage:true})).message?.text).toBe('第二句话');
    expect(popNextReadyInboundMessage(storage)).toBeNull();
  });
});
