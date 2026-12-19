import vm from 'node:vm';
import { buildSandboxedSrcDoc, sanitizeHelperScriptForInlineStage } from '../src/ui/sandbox-shim.js';
import { describe, expect, it } from 'vitest';
import { parseLorebookJson } from '../src/core/lorebook-engine.js';
import { extractOriginsFromText } from '../src/core/card-parser.js';
import {
  buildAppResourceMetadata,
  collectDynamicResourceDomains,
  TRUSTED_CONNECT_DOMAINS,
} from '../src/agy/mcp-server.js';

describe('Third-party card resources', () => {
  it('extracts protocol-relative HTML/CSS origins while ignoring JS comments and keeping the existing connectDomains', () => {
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
      listLorebooks: () => [parseLorebookJson({ entries: [{ content: 'https://lore-cdn.example/banner.webp' }] })],
    });
    expect(domains).toContain('https://lore-cdn.example');
    expect(TRUSTED_CONNECT_DOMAINS.some(domain => domain.includes('*'))).toBe(false);
    const meta = buildAppResourceMetadata(domains);
    expect(meta._meta.ui.csp.resourceDomains).toContain('https://lore-cdn.example');
    expect(meta._meta.ui.csp.resourceDomains).toContain('blob:');
    expect(meta._meta.ui.csp.connectDomains).toContain('https://lore-cdn.example');
    expect(meta._meta.ui.csp.connectDomains).toContain('https://testingcf.jsdelivr.net');
  });
});

describe('helper modules and Vue runtime (zero-config default)', () => {
  it('binds default, named, namespace and side-effect HTTPS imports by default and leaves examples unchanged', async () => {
    const code = [
      "import 'https://phone-ctn.pages.dev/index.js';",
      "import fallback, { alpha, beta as renamed } from 'https://esm.run/pkg';",
      "import * as THREE from 'https://esm.sh/three@0.170.0';",
      "const text = `import 'https://skip.example/x';`;",
      'return [fallback, alpha, renamed, THREE.name, text];',
    ].join('\n');
    const seen: string[] = [];
    const window = { __tavernImportModule: async (url: string) => {
      seen.push(url);
      return { default: 1, alpha: 2, beta: 3, name: 'three' };
    } };
    const output = sanitizeHelperScriptForInlineStage(code, '__resolver');
    expect(await vm.runInNewContext('(async()=>{' + output + '})()', { window })).toEqual([1, 2, 3, 'three', "import 'https://skip.example/x';"]);
    expect(seen.map(url => new URL(url).origin)).toEqual(['https://phone-ctn.pages.dev', 'https://esm.run', 'https://esm.sh']);
  });

  it('enables Vue on demand by default for inline widgets and disables it in liteProseMode', () => {
    const opts = { widgetId: 'w', charName: 'Card', userName: 'Player', statData: {} };
    const widget = '<script>Vue.createApp({}); import(URL.createObjectURL(blob))</script>';
    const enabled = buildSandboxedSrcDoc(widget, opts);
    expect(enabled).toContain('vue.global.prod.js');
    expect(enabled).toContain(widget);
    expect(buildSandboxedSrcDoc(widget, { ...opts, liteProseMode: true })).not.toContain('vue.global.prod.js');
  });
});
