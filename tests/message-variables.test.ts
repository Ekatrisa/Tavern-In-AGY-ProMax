import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { describe, expect, it, vi } from 'vitest';
import { StoryLogStore } from '../src/core/story-log.js';
import { TavernStorage } from '../src/core/storage.js';
import { createChatVariables } from '../src/ui/chat-variables.js';
import { buildSandboxedSrcDoc, type SandboxShimOptions } from '../src/ui/sandbox-shim.js';

function runFrame(options: Partial<SandboxShimOptions>, chat?: object[]) {
  const events = new EventTarget();
  const posted: Array<{ type: string; statData?: object; scope?: object }> = [];
  const parent = { postMessage(msg: typeof posted[number]) { posted.push(msg); }, SillyTavern: { getContext: () => ({ chat }) } };
  const frame = vm.createContext({
    parent, document: new EventTarget(), addEventListener: events.addEventListener.bind(events),
    console, setTimeout, clearTimeout, URL, Headers, Request, Response,
  });
  frame.window = frame;
  const doc = buildSandboxedSrcDoc('', { widgetId: 'vars', charName: 'A', userName: 'U', statData: { hp: 20 }, ...options });
  vm.runInContext(doc.slice(doc.indexOf('<script>') + 8, doc.indexOf('</script>')), frame);
  const message = (message_id: number | 'latest') => frame.getVariables({ type: 'message', message_id });
  const dispatch = (data: object) => events.dispatchEvent(Object.assign(new Event('message'), {
    source: parent, data,
  }));
  const sync = (data: object) => dispatch({ type: 'tavern:statSync', ...data });
  return { frame, message, sync, dispatch, writes: () => posted.filter(m => m.type === 'tavern:updateStat'), posted };
}

describe('floor and swipe variables', () => {
  it('does not re-enter settlement when its listener records a chat-scoped value', () => {
    const { frame, sync, writes } = runFrame({});
    const chat = { type: 'chat' };
    let calls = 0;
    frame.eventOn(frame.Mvu.events.VARIABLE_UPDATE_ENDED, () => {
      if (++calls < 3) frame.replaceVariables({ lastSettled: 1 }, chat);
    });
    sync({ statData: { hp: 21 }, latestTurn: { index: 1, narrative: 'Reply' }, lastMessageId: 1, turnCountChanged: true });
    expect(calls).toBe(1);
    expect(frame.getVariables(chat)).toEqual({ lastSettled: 1 });
    expect(frame.getVariables({ type: 'message', message_id: 1 }).stat_data).toEqual({ hp: 21 });
    expect(writes()).toHaveLength(0);
  });

  it('does not re-enter VARIABLE_UPDATE_ENDED when a listener saves message variables via Mvu.replaceMvuData', async () => {
    const { frame, sync, writes } = runFrame({ statData: { chapter: 1 } });
    let lastChapter = 1;
    let calls = 0;
    frame.eventOn(frame.Mvu.events.VARIABLE_UPDATE_ENDED, async (next: any) => {
      calls += 1;
      const chapter = next?.stat_data?.chapter;
      if (chapter !== lastChapter) {
        next.stat_data.scene = `ch-${chapter}`;
        await frame.Mvu.replaceMvuData(next, { type: 'message', message_id: 'latest' });
      }
      lastChapter = chapter;
    });
    sync({ statData: { chapter: 2 }, latestTurn: { index: 1, narrative: 'Reply' }, lastMessageId: 1, turnCountChanged: true });
    await vi.waitFor(() => expect(lastChapter).toBe(2));
    expect(calls).toBe(1);
    expect(writes()).toMatchObject([{ statData: { chapter: 2, scene: 'ch-2' }, scope: { messageVariables: true } }]);

    await new Promise(resolve => setTimeout(resolve, 0));
    frame.Mvu.replaceMvuData({ stat_data: { chapter: 3 } }, { type: 'message', message_id: 'latest' });
    await vi.waitFor(() => expect(lastChapter).toBe(3));
    expect(calls).toBe(2);
    expect(writes()).toHaveLength(3);
  });

  it('does not re-enter VARIABLE_UPDATE_ENDED when an async listener writes message variables after await or via replaceVariables', async () => {
    const { frame, sync } = runFrame({ statData: { hp: 20 } });
    let calls = 0;
    let done = false;
    frame.eventOn(frame.Mvu.events.VARIABLE_UPDATE_ENDED, async () => {
      calls += 1;
      await Promise.resolve();
      frame.replaceVariables({ hp: 25 }, { type: 'message', message_id: 'latest' });
      frame.Mvu.replaceMvuData({ stat_data: { hp: 26 } }, { type: 'message', message_id: 'latest' });
      done = true;
    });
    sync({ statData: { hp: 21 }, latestTurn: { index: 1, narrative: 'Reply' }, lastMessageId: 1, turnCountChanged: true });
    await vi.waitFor(() => expect(done).toBe(true));
    expect(calls).toBe(1);
    expect(frame.getVariables({ type: 'message', message_id: 1 }).stat_data).toEqual({ hp: 26 });

    await new Promise(resolve => setTimeout(resolve, 0));
    done = false;
    frame.Mvu.replaceMvuData({ stat_data: { hp: 30 } }, { type: 'message', message_id: 'latest' });
    await vi.waitFor(() => expect(done).toBe(true));
    expect(calls).toBe(2);
  });

  it('saves the state settled by listeners once, even on a new turn without variable commands', () => {
    const { frame, sync, writes } = runFrame({ helperRuntime: true });
    const ended = vi.fn(next => { next.stat_data.elapsed = 1; });
    frame.eventOn(frame.Mvu.events.VARIABLE_UPDATE_ENDED, ended);
    const latestTurn = { index: 1, turnId: 'next', narrative: 'Reply' };
    sync({ latestTurn, statData: { hp: 20 }, lastMessageId: 1, turnCountChanged: true });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(writes()).toMatchObject([{ statData: { hp: 20, elapsed: 1 }, scope: { turnId: 'next', messageVariables: true } }]);
    sync({ latestTurn, statData: { hp: 20, elapsed: 1 }, lastMessageId: 1, turnCountChanged: false });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(writes()).toHaveLength(1);
  });

  it('keeps chat reads synchronous while a save is in flight and coalesces later updates', async () => {
    let release!: () => void;
    const firstSave = new Promise<void>(resolve => { release = resolve; });
    const persist = vi.fn().mockImplementationOnce(() => firstSave).mockResolvedValue(undefined);
    const chat = createChatVariables({}, persist);
    chat.replace({ turn: 1 });
    chat.replace({ turn: 2 });
    chat.replace({ turn: 3 });
    chat.sync({});
    expect(chat.read()).toEqual({ turn: 3 });
    expect(persist.mock.calls).toEqual([[{}, { turn: 1 }]]);
    release();
    await firstSave;
    expect(persist.mock.calls).toEqual([[{}, { turn: 1 }], [{ turn: 1 }, { turn: 3 }]]);
  });

  it('previews an old turn with its previous snapshot without writing its settlement to storage', async () => {
    const { frame, dispatch, posted, writes } = runFrame({
      helperRuntime: true, previewSettlement: true, chatSlot: 'default', cardId: 'fixture',
      storyTurns: [{ index: 2, turnId: 'current', narrative: 'Second' }],
    }, [
      { is_user: false, variables: { 0: { stat_data: { hp: 13 } } } },
      { is_user: true }, { is_user: false, variables: { 0: { stat_data: { hp: 20 } } } },
    ]);
    frame.eventOn(frame.Mvu.events.VARIABLE_UPDATE_ENDED, async (next: any, previous: any) => {
      await Promise.resolve();
      next.stat_data.hp = previous.stat_data.hp + 1;
    });
    dispatch({ type: 'tavern:previewSettlement', turnId: 'different' });
    dispatch({ type: 'tavern:previewSettlement', turnId: 'current' });
    await vi.waitFor(() => expect(posted.filter(msg => msg.type === 'tavern:settlementPreview')).toMatchObject([
      { statData: { hp: 14 }, scope: { turnId: 'current', chatSlot: 'default' } },
    ]));
    expect(writes()).toHaveLength(0);
    const preview = createChatVariables({ log: 0 });
    preview.replace({ log: 1 });
    preview.sync({ log: 0 });
    expect(preview.read()).toEqual({ log: 0 });
  });

  it('preloads saved values in bounded batches for the active slot and keeps missing values empty', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-message-vars-'));
    const client = new Client({ name: 'snapshot-reader', version: '1' });
    vi.stubEnv('TAVERN_DATA_DIR', dir);
    try {
      new TavernStorage(dir).saveConfig({ activeCardId: 'fixture' });
      const log = new StoryLogStore(dir);
      const first = log.appendTurn('fixture', { narrative: 'First', statData: { text: 'x'.repeat(260 * 1024) } });
      const second = log.appendTurn('fixture', { narrative: 'Second', statData: { hp: 2, $meta: { extensible: true } } });
      const legacy = log.appendTurn('fixture', { narrative: 'Legacy' });
      const { server } = await import('../src/agy/mcp-server.js');
      const [host, app] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(host), client.connect(app)]);
      routeAppToolCalls(client);
      const read = async (turnIds: string[], chatSlot = 'default') => {
        const result = await client.callTool({
          name: 'story_app_get_turn_stat_data', arguments: { cardId: 'fixture', chatSlot, turnIds },
        });
        expect(result.isError).not.toBe(true);
        return result.structuredContent?.snapshots;
      };
      expect(await read([first.turnId, second.turnId])).toEqual({ [first.turnId]: first.statData });
      expect(await read([second.turnId, legacy.turnId])).toEqual({ [second.turnId]: { hp: 2 }, [legacy.turnId]: null });
      const single = await client.callTool({ name: 'story_app_get_turn_stat_data', arguments: {
        cardId: 'fixture', chatSlot: 'default', turnId: second.turnId,
      } });
      expect(single.structuredContent).toEqual({ found: true, statData: { hp: 2 } });
      expect(log.readTurns('fixture')[1].statData).toEqual(second.statData);
      expect(await read([second.turnId], 'other')).toEqual({ [second.turnId]: null });

      const expected = { cardId: 'fixture', chatSlot: 'default', turnId: legacy.turnId, greetingIndex: 0 };
      const write = (hp: number, scope = expected, messageVariables = true) => client.callTool({
        name: 'story_app_set_stat_data', arguments: { statData: { hp }, expected: scope, messageVariables },
      });
      expect((await write(30)).isError).not.toBe(true);
      expect(await read([legacy.turnId, second.turnId])).toEqual({ [legacy.turnId]: { hp: 30 }, [second.turnId]: { hp: 2 } });
      for (const mismatch of [{ chatSlot: 'other' }, { cardId: 'other' }, { turnId: second.turnId }, { greetingIndex: 1 }]) {
        expect((await write(-1, { ...expected, ...mismatch })).isError).toBe(true);
      }
      const store = new TavernStorage(dir);
      expect(store.getSession('default').statData).toEqual({ hp: 30 });
      expect((await write(31, expected, false)).isError).not.toBe(true);
      expect(await read([legacy.turnId])).toEqual({ [legacy.turnId]: { hp: 30 } });
      const cleared = await client.callTool({ name: 'story_app_set_stat_data', arguments: {
        statData: {}, expected, messageVariables: true,
      } });
      expect(cleared.isError).not.toBe(true);
      const other = log.createSlot('fixture');
      for (const slotId of [other.slotId, 'default']) {
        await client.callTool({ name: 'story_app_switch_chat_slot', arguments: { slotId } });
      }
      expect(store.getSession('default').statData).toEqual({});
      expect((await write(31, expected, false)).isError).not.toBe(true);
      log.appendTurn('fixture', { narrative: 'Next', statData: { hp: 50 } });
      expect((await write(-2)).isError).toBe(true);
      expect(store.getSession('default').statData).toEqual({ hp: 31 });
      expect(log.readTurns('fixture').at(-1)?.statData).toEqual({ hp: 50 });
    } finally {
      await client.close();
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves historical JSONL bytes and refuses an unreadable final record', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-latest-snapshot-'));
    try {
      const log = new StoryLogStore(dir);
      const file = path.join(dir, 'stories', 'sample.jsonl');
      const prefix = Buffer.concat([Buffer.from([0xff, 0xe0]), Buffer.from('\n{ broken line }\r\n  {"keep": true}\r\n')]);
      const suffix = '\r\n\r\n\t ';
      fs.writeFileSync(file, Buffer.concat([prefix, Buffer.from('{"turnId":"active","narrative":"original"}' + suffix)]));
      expect(log.checkLatestSnapshot('sample', 'active', { hp: 14 })).toBe(true);
      const output = fs.readFileSync(file);
      expect(output.subarray(0, prefix.length)).toEqual(prefix);
      expect(output.toString('utf8', prefix.length)).toBe('{"turnId":"active","narrative":"original","statData":{"hp":14},"statDataReplaced":true}' + suffix);
      fs.appendFileSync(file, 'unreadable');
      const damaged = fs.readFileSync(file);
      expect(log.checkLatestSnapshot('sample', 'active')).toBe(false);
      expect(log.checkLatestSnapshot('sample', 'active', {})).toBe(false);
      expect(fs.readFileSync(file)).toEqual(damaged);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses historical writes across all MVU variable APIs and preflights mixed batches', () => {
    const { frame, message, writes } = runFrame({ storyTurns: [
      { index: 1, turnId: 'old', narrative: 'One', statData: { hp: 10 } },
      { index: 2, turnId: 'active', narrative: 'Two' },
    ] });
    const old = { type: 'message', message_id: 1 };
    const callback = vi.fn();
    for (const attempt of [
      () => frame.replaceVariables(message(1), old), () => frame.insertVariables({ item: 1 }, old),
      () => frame.insertOrAssignVariables({ hp: 0 }, old), () => frame.insertOrAssignVariables('hp', 0, old),
      () => frame.deleteVariable('hp', old), () => frame.updateVariablesWith(callback, old),
      () => frame.Mvu.replaceMvuData(frame.Mvu.getMvuData(old), old),
      () => frame.setChatMessages(frame.getChatMessages(1)),
      () => frame.setChatMessages([{ message_id: 2, data: { stat_data: { hp: -1 } } }, ...frame.getChatMessages(1)]),
    ]) expect(attempt).toThrow(/active assistant/);
    expect(callback).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
    expect(message(1).stat_data.hp).toBe(10);
    expect(frame.getVariables().stat_data.hp).toBe(20);
    const oldFrame = runFrame({ currentMessageId: 1, statData: { hp: 10 }, storyTurns: [
      { index: 1, turnId: 'old', narrative: 'One' }, { index: 2, turnId: 'active', narrative: 'Two' },
    ] });
    expect(() => oldFrame.frame.replaceVariables({ hp: -1 }, old)).toThrow(/active assistant/);
    expect(oldFrame.writes()).toEqual([]);
  });

  it('writes only the selected greeting swipe and keeps the original selection command', async () => {
    const { frame, message, writes, posted } = runFrame({
      cardId: 'sample', chatSlot: 'slot-1', greetings: ['First', 'Second'], activeGreetingIndex: 1, currentMessageId: 0,
    });
    const get = () => frame.getChatMessages(0, { include_swipes: true });
    const changed = get();
    changed[0].swipes_data[0] = { stat_data: { hp: 0 } };
    expect(() => frame.setChatMessages(changed)).toThrow(/current swipe/);
    expect(() => frame.replaceVariables({ hp: -1 }, { type: 'message', message_id: 0, swipe_id: 0 })).toThrow(/current swipe/);
    expect(writes()).toEqual([]);
    expect(message(0).stat_data.hp).toBe(20);
    const selected = get();
    selected[0].swipes_data[1] = { stat_data: { hp: 21 } };
    await frame.setChatMessages(selected);
    const row = get();
    row[0].data = { stat_data: { hp: 22 } };
    await frame.setChatMessages(row);
    expect(writes().map(m => m.statData)).toEqual([{ hp: 21 }, { hp: 22 }]);
    expect(message(0).stat_data.hp).toBe(22);
    expect(writes()[1].scope).toEqual({ cardId: 'sample', chatSlot: 'slot-1', turnId: null, greetingIndex: 1, messageVariables: true });
    expect(posted.filter(m => m.type === 'tavern:selectGreeting')).toEqual([]);
    await frame.setChatMessages([{ message_id: 0, swipe_id: 0 }]);
    expect(posted.filter(m => m.type === 'tavern:selectGreeting')).toHaveLength(1);
  });

  it('applies stable async updates and rejects a superseded same-index turn before posting', async () => {
    const { frame, sync, writes } = runFrame({ storyTurns: [{ index: 1, turnId: 'first', narrative: 'One' }] });
    const active = { type: 'message', message_id: 1 };
    await frame.updateVariablesWith(async (draft: { stat_data: { hp: number } }) => {
      draft.stat_data.hp++;
      return draft;
    }, active);
    expect(writes()[0].statData).toEqual({ hp: 21 });
    frame.updateVariablesWith((draft: { stat_data: { hp: number } }) => ({ stat_data: draft.stat_data }), active);
    expect(writes()[1].statData).toEqual({ hp: 21 });
    const result = frame.updateVariablesWith(async () => ({ hp: 99 }), active);
    sync({ latestTurn: { index: 1, turnId: 'replacement', narrative: 'Replacement' }, lastMessageId: 1, statData: { hp: 21 } });
    await expect(result).rejects.toThrow(/changed/);
    expect(writes()).toHaveLength(2);
    expect(frame.getVariables().stat_data.hp).toBe(21);
  });

  it('keeps helper fields outside stat_data, including pending user fields and a replaced turn', () => {
    const active = { type: 'message', message_id: 1 };
    const { frame, message, writes, sync } = runFrame({
      storyTurns: [{ index: 1, turnId: 'original', narrative: 'First' }],
    });
    frame.Mvu.replaceMvuData({ stat_data: { hp: 23 }, event: { done: true }, schema: {} }, active);
    expect(message(1)).toEqual({ stat_data: { hp: 23 }, event: { done: true } });
    expect(frame.getChatMessages(1)[0].data.event.done).toBe(true);
    expect(writes()[0].statData).toEqual({ hp: 23 });
    sync({ latestTurn: { index: 1, turnId: 'replacement', narrative: 'New' }, lastMessageId: 1, statData: { hp: 23 } });
    expect(message(1)).not.toHaveProperty('event');

    const user = runFrame({}, [{ mes: 'Reply' }, { mes: 'Action', is_user: true }]);
    user.frame.replaceVariables({ pending: true }, active);
    expect(user.message(1)).toEqual({ pending: true });
    expect(user.writes()).toEqual([]);
    expect(() => user.frame.Mvu.replaceMvuData({ stat_data: {} }, active)).toThrow(/active assistant/);
  });

  it('resolves helper writes using host message IDs and reads the pending current write', () => {
    const chat = [
      { mes: 'Greeting', variables: [{ stat_data: { hp: 2 } }] }, { mes: 'Action', is_user: true },
      { mes: 'Reply', variables: [{ stat_data: { hp: 20 } }] },
    ];
    const { frame, message, writes } = runFrame({ helperRuntime: true, storyTurns: [{ index: 1, turnId: 'one', narrative: 'Reply' }] }, chat);
    expect(() => frame.replaceVariables({ hp: -1 }, { type: 'message', message_id: 1 })).toThrow(/active assistant/);
    frame.replaceVariables({ hp: 22 }, { type: 'message', message_id: 2 });
    expect(message('latest').stat_data.hp).toBe(22);
    expect(frame.getChatMessages(2)[0].data.stat_data.hp).toBe(22);
    expect(writes()[0].scope).toMatchObject({ chatSlot: 'default', turnId: 'one', messageVariables: true });
  });

  it('keeps multiple floor snapshots independent, including after a new turn', () => {
    const { frame, message, sync } = runFrame({
      storyTurns: [
        { index: 1, narrative: 'One', statData: { hp: 10 } },
        { index: 2, narrative: 'Two' },
      ],
    });
    expect(message(1)).toEqual({ stat_data: { hp: 10 } });
    expect(message('latest')).toEqual({ stat_data: { hp: 20 } });
    message(1).stat_data.hp = 99;
    expect(frame.Mvu.getMvuData({ type: 'message', message_id: 1 }).stat_data).toEqual({ hp: 10 });
    sync({ statData: { hp: 30 }, latestTurn: { index: 3, narrative: 'Three' }, turnCountChanged: true, lastMessageId: 3 });
    expect(message(-2)).toEqual({ stat_data: { hp: 20 } });
    expect(frame.getChatMessages('-2--1').map((row: { data: { stat_data: { hp: number } } }) => row.data.stat_data.hp)).toEqual([20, 30]);
    expect(frame.getChatMessages(3)[0].data.stat_data.hp).toBe(30);
    expect(frame.SillyTavern.getContext().chat[0].variables[0].stat_data.hp).toBe(10);
    expect(frame.getVariables().stat_data.hp).toBe(30);
  });

  it('uses native host message IDs for helper scripts and the selected swipe of each row', () => {
    const chat = [
      { mes: 'Second greeting', swipe_id: 1, swipes: ['First', 'Second greeting'], variables: [{}, { stat_data: { hp: 2 } }] },
      { mes: 'An action', is_user: true },
      { mes: 'Reply', variables: [{ stat_data: { hp: 12 } }] },
      { mes: 'System note', is_system: true },
    ];
    const { frame, message } = runFrame({ helperRuntime: true }, chat);
    expect(frame.SillyTavern.getContext().chat).toBe(chat);
    expect(message(0)).toEqual(chat[0].variables?.[1]);
    expect(frame.getChatMessages(0, { include_swipes: true })[0].swipes_data).toEqual(chat[0].variables);
    expect(message(1)).toEqual({});
    expect(message(-1)).toEqual({});
    expect(message('latest')).toEqual({ stat_data: { hp: 12 } });
    expect(() => message(45)).toThrow();
  });

  it('exposes only the selected opening snapshot and leaves unknown history empty', () => {
    const greetings = ['First', 'Second'];
    const opening = runFrame({ greetings, currentMessageId: 0, activeGreetingIndex: 1 });
    expect(opening.frame.getChatMessages(0)[0].swipes_data).toEqual([{}, { stat_data: { hp: 20 } }]);
    const { frame, message } = runFrame({ greetings, activeGreetingIndex: 1, storyTurns: [
      { index: 1, narrative: 'Legacy' }, { index: 2, narrative: 'Latest' },
    ] });
    expect(message(0)).toEqual({});
    expect(message(1)).toEqual({});
    expect(frame.getChatMessages(0)[0].swipes_data).toEqual([{}, {}]);
    expect(message(2).stat_data.hp).toBe(20);
  });
});
