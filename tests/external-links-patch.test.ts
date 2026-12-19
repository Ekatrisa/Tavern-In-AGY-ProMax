import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { z as zod4 } from 'zod4';
import { extractOriginsFromText } from '../src/core/card-parser.js';
import {
  buildAppResourceMetadata,
  collectDynamicResourceDomains,
  TRUSTED_CONNECT_DOMAINS,
} from '../src/agy/mcp-server.js';
import {
  buildHelperScriptsStageHtml,
  buildSandboxedSrcDoc,
  rewriteHttpStaticImportStatement,
  sanitizeHelperScriptForInlineStage,
} from '../src/ui/sandbox-shim.js';

describe('external links & helper runtime compatibility patch', () => {
  it('rewrites all HTTP(S) static ESM import forms into async runtime module loads when runtimeImport is enabled', () => {
    const safeLoad = (url: string) => `window.__tavernImportModule(${JSON.stringify(url)}).catch((function(){ return {}; }))`;
    expect(rewriteHttpStaticImportStatement("import 'https://phone-ctn.pages.dev/index.js';")).toBe(
      `${safeLoad('https://phone-ctn.pages.dev/index.js')};`,
    );
    expect(
      rewriteHttpStaticImportStatement(
        "import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';",
      ),
    ).toBe(
      `const { registerMvuSchema } = await ${safeLoad('https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js')};`,
    );
    expect(
      rewriteHttpStaticImportStatement('import * as THREE from "https://esm.sh/three@0.170.0";'),
    ).toBe(`const THREE = await ${safeLoad('https://esm.sh/three@0.170.0')};`);
    expect(
      rewriteHttpStaticImportStatement(
        "import fallback, { alpha, beta as renamed } from 'https://esm.run/pkg';",
      ),
    ).toBe(
      `const { default: fallback, alpha, beta: renamed } = await ${safeLoad('https://esm.run/pkg')};`,
    );

    const code = sanitizeHelperScriptForInlineStage(
      [
        "import 'https://phone-ctn.pages.dev/index.js';",
        "import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';",
        'registerMvuSchema(Schema);',
      ].join('\n'),
      { runtimeImport: true },
    );
    expect(code).toContain(`${safeLoad('https://phone-ctn.pages.dev/index.js')};`);
    expect(code).toContain('const { registerMvuSchema } = await window.__tavernImportModule(');
  });

  it('publishes Mvu, z (with ZodObject), TavernHelper, and shared SillyTavern.extensionSettings to window.parent and supports Mvu.reloadInitVar + classic <script> fallback', async () => {
    const stageHtml = buildHelperScriptsStageHtml([
      {
        id: 'spreset-id',
        name: 'SPreset',
        content: "SillyTavern.extensionSettings.regexBinding_scriptId = getScriptId();",
      },
      {
        id: 'phone-id',
        name: 'ExternalPhone',
        content: "import 'https://phone-ctn.pages.dev/index.js';",
      },
    ]);

    const doc = buildSandboxedSrcDoc(stageHtml, {
      helperRuntime: true,
      widgetId: 'mvuzod-test',
      cardId: 'card-1',
      charName: '白百合',
      userName: '安德',
      statData: {},
      worldbookNames: ['女友世界书'],
      worldbooks: [
        {
          id: 'wb-1',
          name: '女友世界书',
          entries: [
            {
              uid: 1,
              comment: '[InitVar]默认关系状态',
              enabled: false,
              content: '{"亲密关系":{"level":1,"heroine":"{{char}}","player":"{{user}}"}}',
              order: 1,
            },
          ],
        },
      ],
    });

    const appendedScripts: Array<{ src: string }> = [];
    const parentWin: Record<string, any> = {
      __TAVERN_ZOD4__: zod4,
      document: { nodeType: 9 },
      postMessage: () => {},
      SillyTavern: {
        getContext: () => ({
          extensionSettings: parentWin.__TAVERN_EXTENSION_SETTINGS__,
        }),
      },
    };

    const childDoc = {
      nodeType: 9,
      readyState: 'complete',
      body: { children: [], querySelector: () => null, offsetHeight: 0 },
      head: {
        appendChild: (el: any) => {
          if (el && el.src) {
            appendedScripts.push({ src: el.src });
            if (typeof el.onload === 'function') el.onload();
          }
          return el;
        },
      },
      createElement: (tag: string) => ({ tagName: tag.toUpperCase(), style: {} }),
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      querySelectorAll: () => [],
    };

    const childWin: Record<string, any> = {
      parent: parentWin,
      document: childDoc,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      getComputedStyle: () => ({}),
      location: { href: 'about:srcdoc' },
      setTimeout,
      clearTimeout,
    };

    const scriptMatches = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    Object.assign(childWin, {
      window: childWin,
      self: childWin,
      globalThis: childWin,
      document: childDoc,
      console,
      URL,
      Map,
      Set,
      WeakMap,
      Promise,
      Proxy,
      Reflect,
      Object,
      Array,
      String,
      Number,
      Boolean,
      RegExp,
      JSON,
      Math,
      Date,
      Error,
      TypeError,
      RangeError,
      Symbol,
      setTimeout,
      clearTimeout,
    });
    const ctx = vm.createContext(childWin);

    for (const m of scriptMatches) {
      new vm.Script(m[1]).runInContext(ctx);
    }

    // Let async helper IIFEs & classic <script> fallback settle
    await new Promise((r) => setTimeout(r, 30));

    // 1. window.z.z.ZodObject AND window.parent.z.z.ZodObject are available
    //    (exact StageDog mvu_zod.js check: `const r = z; t instanceof r.z.ZodObject ? r.z.looseObject(t.shape) : t`)
    expect(typeof childWin.z?.z?.ZodObject).toBe('function');
    expect(typeof childWin.z?.z?.looseObject).toBe('function');
    expect(typeof childWin.z?.z?.prettifyError).toBe('function');
    expect(typeof parentWin.z?.z?.ZodObject).toBe('function');
    const cardSchema = childWin.z.object({ 亲密关系: childWin.z.object({ level: childWin.z.number() }) }).passthrough();
    expect(cardSchema instanceof childWin.z.z.ZodObject).toBe(true);
    const loose = childWin.z.z.looseObject(cardSchema.shape);
    childWin.registerVariableSchema(childWin.z.z.object({ stat_data: loose }), { type: 'message' });

    // 2. window.parent.Mvu is published and identical to child window.Mvu
    expect(parentWin.Mvu).toBe(childWin.Mvu);
    expect(await childWin.waitGlobalInitialized('Mvu')).toBe(childWin.Mvu);

    // 3. Mvu.reloadInitVar loads disabled [InitVar] entries from active worldbooks
    const draft: Record<string, any> = { stat_data: {}, initialized_lorebooks: {} };
    await parentWin.Mvu.reloadInitVar(draft);
    expect(draft.stat_data).toEqual({
      亲密关系: { level: 1, heroine: '白百合', player: '安德' },
    });
    expect(draft.initialized_lorebooks).toHaveProperty('女友世界书');

    // 4. SPreset shared extensionSettings across child & parent
    expect(childWin.SillyTavern.extensionSettings.regexBinding_scriptId).toBe('spreset-id');
    expect(parentWin.__TAVERN_EXTENSION_SETTINGS__.regexBinding_scriptId).toBe('spreset-id');

    // 5. Top-level `import 'https://phone-ctn.pages.dev/index.js'` executed and fell back to <script src> in VM
    expect(appendedScripts).toContainEqual({ src: 'https://phone-ctn.pages.dev/index.js' });
  });

  it('extracts protocol-relative HTML/CSS origins without false-matching JS comments and expands CDN CSP lists', () => {
    const origins = new Set<string>();
    extractOriginsFromText(
      `
      // state.init() in a JS comment must not be mistaken for a host
      //state.boot()
      <link rel="stylesheet" href="//at.alicdn.com/t/c/font_123.css">
      @import url('//fontsapi.zeoseven.com/292/main/result.css');
      `,
      origins,
    );
    expect(Array.from(origins)).toEqual(['https://at.alicdn.com', 'https://fontsapi.zeoseven.com']);

    const domains = collectDynamicResourceDomains({
      listCards: () => [],
      listPresets: () => [],
      listLorebooks: () => [
        {
          id: 'lb-1',
          name: 'ExternalLore',
          entries: [
            {
              uid: 1,
              keys: ['k'],
              secondaryKeys: [],
              comment: 'img',
              content: 'https://lore-cdn.example/banner.webp',
              constant: true,
              selective: false,
              enabled: true,
              insertionOrder: 0,
            },
          ],
          createdAt: 0,
        },
      ],
    });
    expect(domains).toContain('https://lore-cdn.example');
    expect(TRUSTED_CONNECT_DOMAINS).toContain('https://*.pages.dev');
    expect(TRUSTED_CONNECT_DOMAINS).toContain('https://fontsapi.zeoseven.com');
    const meta = buildAppResourceMetadata(domains);
    expect(meta._meta.ui.csp.resourceDomains).toContain('https://lore-cdn.example');
    // Dynamic card origins must stay out of connectDomains (fetch/XHR/WS) to prevent exfiltration.
    expect(meta._meta.ui.csp.connectDomains).not.toContain('https://lore-cdn.example');
    expect(meta._meta.ui.csp.connectDomains).toContain('https://testingcf.jsdelivr.net');
  });
});
