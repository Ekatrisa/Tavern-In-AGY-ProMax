import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TavernStorage } from '../src/core/storage.js';
import { routeAppToolCalls } from './helpers/mcp-client.js';

it('bootstraps 100 cards without bulk thumbnails and loads the requested page through App RPC', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-card-library-'));
  const client = new Client({ name: 'card-library-test', version: '1' });
  const [host, transport] = InMemoryTransport.createLinkedPair();
  let server: (typeof import('../src/agy/mcp-server.js'))['server'] | undefined;
  try {
    vi.resetModules();
    vi.stubEnv('TAVERN_DATA_DIR', dir);
    const storage = new TavernStorage(dir);
    const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVdUAAAAASUVORK5CYII=';
    const ids = Array.from({ length: 100 }, (_, i) => `card-${i}`);
    ids.forEach((id, i) => storage.saveCard({
      id,
      name: i % 2 ? `云岚 ${i}` : `Evelyn ${i}`,
      description: '', personality: '', scenario: 'test', firstMessage: 'Hi', messageExample: '',
      systemPrompt: '', postHistoryInstructions: '', creatorNotes: '',
      tags: ['test'],
      avatarDataUrl: dataUrl,
      importedAt: new Date(i * 1000).toISOString(),
    }));
    storage.saveConfig({ activeCardId: ids[0] });
    ({ server } = await import('../src/agy/mcp-server.js'));
    await server.connect(host);
    await client.connect(transport);
    routeAppToolCalls(client);

    const result = await client.callTool({ name: 'story_app_bootstrap', arguments: {} });
    const summaries = result.structuredContent?.cards as Array<{ id: string; avatarDataUrl?: string; avatarSize: number }>;
    expect(summaries).toHaveLength(100);
    expect(summaries.filter((card) => card.avatarDataUrl).map((card) => card.id)).toEqual([ids[0]]);
    expect(summaries.every((card) => card.avatarSize === dataUrl.length)).toBe(true);

    const page = ids.slice(88);
    const thumbnails = await client.callTool({ name: 'story_app_card_avatars', arguments: { ids: page } });
    expect(thumbnails.structuredContent?.avatars).toEqual(page.map((id) => ({ id, dataUrl })));
    const missing = await client.callTool({ name: 'story_app_card_avatars', arguments: { ids: ['missing', ids[99], ids[99]] } });
    expect(missing.structuredContent?.avatars).toEqual([{ id: ids[99], dataUrl }]);
    expect((await client.callTool({ name: 'story_app_card_avatars', arguments: { ids: ids.slice(0, 13) } })).isError).toBe(true);


    const favoritesCall = (change?: { id: string; favorite: boolean }) => client.callTool({
      name: 'story_app_card_favorites', arguments: change ? { change } : {},
    });
    const configFile = path.join(dir, 'config.json');
    const configBefore = fs.readFileSync(configFile, 'utf8');
    expect((await favoritesCall()).structuredContent?.favoriteIds).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'card-favorites.json'))).toBe(false);
    expect((await favoritesCall({ id: ids[94], favorite: true })).structuredContent?.favoriteIds).toEqual([ids[94]]);
    expect((await favoritesCall({ id: ids[94], favorite: true })).structuredContent?.favoriteIds).toEqual([ids[94]]);
    expect((await favoritesCall({ id: 'missing', favorite: true })).isError).toBe(true);
    await Promise.all([favoritesCall({ id: ids[99], favorite: true }), favoritesCall({ id: ids[95], favorite: true })]);
    expect(new Set(new TavernStorage(dir).listCardFavoriteIds())).toEqual(new Set([ids[94], ids[95], ids[99]]));
    expect(fs.readFileSync(configFile, 'utf8')).toBe(configBefore);
    await favoritesCall({ id: ids[95], favorite: false });

    const removed = await client.callTool({ name: 'story_app_delete_asset', arguments: { kind: 'card', id: ids[99] } });
    expect(removed.structuredContent?.cards).toHaveLength(99);
    expect((await favoritesCall()).structuredContent?.favoriteIds).toEqual([ids[94]]);
    expect(new TavernStorage(dir).listCardFavoriteIds()).toEqual([ids[94]]);
    const deletedAvatar = await client.callTool({ name: 'story_app_card_avatars', arguments: { ids: [ids[99]] } });
    expect(deletedAvatar.structuredContent?.avatars).toEqual([]);
  } finally {
    await client.close();
    await server?.close();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
