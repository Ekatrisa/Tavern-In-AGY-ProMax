import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore } from '../src/core/story-log.js';
import type { StoryTurn } from '../src/core/types.js';
import type { CardFrontendPayload } from '../src/ui/TavernFrontendHost.js';
import { loadFrontendWithScriptCache } from '../src/ui/helper-script-cache.js';

describe('read-only sidebar optimization actions', () => {
  let dir: string;
  let storage: TavernStorage;
  let storyLog: StoryLogStore;
  let client: Client;
  let server: typeof import('../src/agy/mcp-server.js')['server'];

  beforeEach(async () => {
    vi.resetModules();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-read-paths-'));
    vi.stubEnv('TAVERN_DATA_DIR', dir);
    storage = new TavernStorage(dir);
    storyLog = new StoryLogStore(dir);
    storage.saveConfig({ activeCardId: 'card' });
    ({ server } = await import('../src/agy/mcp-server.js'));
    client = new Client({ name: 'sidebar-read-regression', version: '1' });
    const [host, app] = InMemoryTransport.createLinkedPair();
    await server.connect(host);
    await client.connect(app);
    routeAppToolCalls(client);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await client?.close();
    await server?.close();
    vi.unstubAllEnvs();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    return result.structuredContent as {
      storyTurns?: StoryTurn[];
      storyRevision?: string;
      [key: string]: unknown;
    };
  }

  function append(storyKey: string, value: number) {
    return storyLog.appendTurn(storyKey, { narrative: '示例故事', statData: { value } });
  }

  it('returns a tiny unchanged receipt with no archive reads, then picks up an append', async () => {
    const first = append('card', 1);
    append('card__slot_other', 4);
    const boot = await call('story_app_bootstrap');
    const spy = vi.spyOn(fs, 'readFileSync');
    const logReads = () => spy.mock.calls.filter(([p]) => typeof p === 'string' && p.endsWith('.jsonl')).length;
    expect(boot.storyRevision).toEqual(expect.any(String));
    expect(boot.storyTurns?.at(-1)?.turnId).toBe(first.turnId);
    storage.saveConfig({ visibleFloorLimit: 25 });
    expect(await call('story_app_bootstrap', { knownStoryRevision: boot.storyRevision })).toEqual({ storyUnchanged: true });
    expect(logReads()).toBe(0);

    const next = append('card', 2);
    const response = await call('story_app_bootstrap', { knownStoryRevision: boot.storyRevision });
    expect(response.storyTurns?.at(-1)?.turnId).toBe(next.turnId);
    expect(response.storyRevision).not.toBe(boot.storyRevision);
    expect(await call('story_app_bootstrap', { knownStoryRevision: response.storyRevision })).toEqual({ storyUnchanged: true });

    const manual = await call('story_app_bootstrap');
    expect(manual.storyTurns?.at(-1)?.turnId).toBe(next.turnId);
  });

  it('detects a first turn, playthrough switches, and a removed-slot fallback', async () => {
    const empty = await call('story_app_bootstrap');
    expect(empty.storyTurns).toEqual([]);
    expect(await call('story_app_bootstrap', { knownStoryRevision: empty.storyRevision })).toEqual({ storyUnchanged: true });
    const first = append('card', 1);
    const started = await call('story_app_bootstrap', { knownStoryRevision: empty.storyRevision });
    expect(started.storyTurns?.[0].turnId).toBe(first.turnId);

    const alternate = append('card__slot_other', 2);
    storage.saveConfig({ activeChatSlots: { card: 'other' } });
    const switched = await call('story_app_bootstrap', { knownStoryRevision: started.storyRevision });
    expect(switched.activeChatSlot).toBe('other');
    expect(switched.storyTurns?.[0].turnId).toBe(alternate.turnId);
    storyLog.deleteSlot('card__slot_other');
    const fallback = await call('story_app_bootstrap', { knownStoryRevision: switched.storyRevision });
    expect(fallback.activeChatSlot).toBe('default');
    expect(fallback.storyTurns?.[0].turnId).toBe(first.turnId);

    append('different', 8);
    storage.saveConfig({ activeCardId: 'different' });
    const changedCard = await call('story_app_bootstrap', { knownStoryRevision: fallback.storyRevision });
    expect(changedCard.storyTurns?.[0].statData).toBeUndefined(); // snapshots remain out of bootstrap
    expect(changedCard.storyRevision).not.toBe(fallback.storyRevision);
  });

  it('detects an external same-size replacement with the same turn ID', async () => {
    const turn = append('card', 1);
    const boot = await call('story_app_bootstrap');
    const originalFile = path.join(dir, 'stories', 'card.jsonl');
    const replacementFile = originalFile + '.replace';
    const original = fs.readFileSync(originalFile, 'utf8');
    const next = original.replace('"value":1', '"value":2');
    expect(next).not.toBe(original);
    expect(Buffer.byteLength(next)).toBe(Buffer.byteLength(original));
    fs.writeFileSync(replacementFile, next);
    const { atime, mtime } = fs.statSync(originalFile);
    fs.utimesSync(replacementFile, atime, mtime);
    const read = () => call('story_app_get_turn_stat_data', {
      cardId: 'card', chatSlot: 'default', turnId: turn.turnId,
    });
    expect((await read()).statData).toEqual({ value: 1 });
    fs.renameSync(replacementFile, originalFile);
    expect((await read()).statData).toEqual({ value: 2 });
    expect((await call('story_app_bootstrap', { knownStoryRevision: boot.storyRevision })).storyRevision).not.toBe(boot.storyRevision);
  });

  it('reads one archive across batches then invalidates after rollback and a switch', async () => {
    const first = append('card', 1);
    const second = append('card', 2);
    const other = append('card__slot_other', 3);
    const spy = vi.spyOn(fs, 'readFileSync');
    const logReads = () => spy.mock.calls.filter(([p]) => typeof p === 'string' && p.endsWith('.jsonl')).length;
    const batch = (slot: string, turnIds: string[]) =>
      call('story_app_get_turn_stat_data', { cardId: 'card', chatSlot: slot, turnIds });
    expect((await batch('default', [first.turnId])).snapshots).toEqual({ [first.turnId]: { value: 1 } });
    expect((await batch('default', [second.turnId])).snapshots).toEqual({ [second.turnId]: { value: 2 } });
    expect(logReads()).toBe(1);

    storyLog.rollbackToTurn('card', first.turnId, true);
    spy.mockClear();
    expect((await batch('default', [first.turnId, second.turnId])).snapshots)
      .toEqual({ [first.turnId]: { value: 1 }, [second.turnId]: null });
    expect(logReads()).toBe(1);
    expect(await call('story_app_get_turn_stat_data', { cardId: 'card', chatSlot: 'default', turnId: second.turnId }))
      .toEqual({ found: false });
    expect(logReads()).toBe(1);

    storage.saveConfig({ activeChatSlots: { card: 'other' } });
    expect((await batch('other', [other.turnId])).snapshots).toEqual({ [other.turnId]: { value: 3 } });
    expect((await batch('default', [first.turnId])).snapshots).toEqual({ [first.turnId]: null });
    expect(logReads()).toBe(2);
  });

  it('reuses text across card changes, but not an edited script with the same ID', async () => {
    storage.saveGlobalHelperScripts([{ id: 'g', name: 'global', enabled: true, content: 'alpha' }]);
    storage.saveConfig({ activeCardId: undefined });
    const fetch = (cardId?: string) => async (skipScriptHashes?: Record<string, string>) =>
      await call('story_app_get_card_frontend', {
        ...(cardId ? { cardId } : {}), ...(skipScriptHashes ? { skipScriptHashes } : {}),
      }) as unknown as CardFrontendPayload;

    const first = await loadFrontendWithScriptCache(fetch(), new Map());
    expect(first.payload.cardId).toBe('');
    expect(first.payload.helperScripts[0].content).toBe('alpha');

    storage.saveCard({
      id: 'other', name: 'other', description: '', personality: '', scenario: '', firstMessage: '',
      messageExample: '', systemPrompt: '', postHistoryInstructions: '', tags: [], creatorNotes: '',
      importedAt: '2026-12-14T00:00:00.000Z',
    });
    const read = vi.fn(fetch('other'));
    const second = await loadFrontendWithScriptCache(read, first.cache);
    expect(read).toHaveBeenCalledTimes(1);
    expect((await read.mock.results[0].value).helperScripts[0]).toMatchObject({ omittedContent: true, content: '' });
    expect(second.payload).toMatchObject({ cardId: 'other', helperScripts: [{ id: 'g', content: 'alpha' }] });

    storage.saveGlobalHelperScripts([{ id: 'g', name: 'global', enabled: true, content: 'bravo' }]);
    const edited = await loadFrontendWithScriptCache(fetch('other'), second.cache);
    expect(edited.payload.helperScripts[0].content).toBe('bravo');
    storage.saveGlobalHelperScripts([{ id: 'g', name: 'global', enabled: false, content: 'bravo' }]);
    const off = await loadFrontendWithScriptCache(fetch('other'), edited.cache);
    expect(off.payload.helperScripts).toEqual([]);
    expect(off.cache.size).toBe(0);
  });

  it('retries without hashes when an omission cannot be hydrated', async () => {
    const base: CardFrontendPayload = { cardId: 'card', cardName: 'Card', htmlTemplates: [], customExtensions: {}, helperScripts: [] };
    const script = { id: 'g', name: 'global', enabled: true, contentHash: 'new' };
    const read = vi.fn().mockResolvedValueOnce({
      ...base, helperScripts: [{ ...script, omittedContent: true, content: '' }],
    }).mockResolvedValueOnce({
      ...base, helperScripts: [{ ...script, content: 'latest script' }],
    });
    const r = await loadFrontendWithScriptCache(read, new Map([['g', { hash: 'old', text: 'old script' }]]));
    expect(read.mock.calls).toEqual([[{ g: 'old' }], []]);
    expect(r.payload.helperScripts[0].content).toBe('latest script');
  });
});
