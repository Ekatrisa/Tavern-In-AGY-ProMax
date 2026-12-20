import type { App } from '@modelcontextprotocol/ext-apps';
import type { SandboxWorldbookEntry } from './sandbox-shim';
import { callAppTool } from './app-rpc';

export interface NativeWorldInfo {
  entries: Record<string, Record<string, unknown>>;
  [field: string]: unknown;
}

export type WorldbookTarget = { bookName: string; cardId: string } | { bookId: string } | { embeddedCardId: string; entryKey: string };

export async function readWorldbook(app: App, target: WorldbookTarget, format: 'helper' | 'native') {
  let offset = 0;
  let revision: string | undefined;
  const parts: string[] = [];
  for (;;) {
    const result = await callAppTool(app, 'story_app_get_worldbook', { ...target, format, offset, revision });
    if (result.isError) throw new Error(result.content?.flatMap(x => x.type === 'text' ? [x.text] : []).join(' '));
    const page = result.structuredContent as { found?: boolean; entries?: SandboxWorldbookEntry[]; chunk?: string; next?: number | null; revision?: string } | undefined;
    if (!page?.found) return null;
    if (format === 'helper' && offset === 0 && Array.isArray(page.entries)) return { value: page.entries, revision: '' };
    if (typeof page.chunk !== 'string' || !page.revision || (revision && revision !== page.revision)) throw new Error('World Info pagination incomplete or modified');
    revision = page.revision;
    parts.push(page.chunk);
    if (page.next === null) break;
    if (!page.chunk.length || page.next !== offset + page.chunk.length) throw new Error('Invalid World Info pagination offset');
    offset = page.next;
  }
  return { value: JSON.parse(parts.join('')) as NativeWorldInfo | SandboxWorldbookEntry[], revision };
}

export function createWorldInfoFetch(original: typeof fetch, read: (name: string) => Promise<NativeWorldInfo | null>, baseUrl: string): typeof fetch {
  return async (input, init) => {
    const request = typeof input === 'object' && 'url' in input ? input : undefined;
    const raw = request?.url ?? String(input);
    let isWorldInfo = false;
    try {
      const base = new URL(baseUrl);
      const target = new URL(raw, base);
      isWorldInfo = target.origin === base.origin && target.pathname === '/api/worldinfo/get';
    } catch {
      isWorldInfo = raw.split(/[?#]/, 1)[0] === '/api/worldinfo/get';
    }
    if (!isWorldInfo || (init?.method ?? request?.method ?? 'GET').toUpperCase() !== 'POST') return original(input, init);
    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();
    const body = init?.body != null ? await new Response(init.body).json() : await request?.clone().json();
    if (!body || typeof body.name !== 'string') return Response.json({ error: 'Missing World Info name' }, { status: 400 });
    const value = await read(body.name);
    signal?.throwIfAborted();
    return value ? Response.json(value) : Response.json({ error: 'World Info not found' }, { status: 404 });
  };
}
