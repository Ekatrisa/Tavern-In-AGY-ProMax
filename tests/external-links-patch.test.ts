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
    // Dynamic card origins must stay out of connectDomains (fetch/XHR/WS) to prevent exfiltration.
    expect(meta._meta.ui.csp.connectDomains).not.toContain('https://lore-cdn.example');
    expect(meta._meta.ui.csp.connectDomains).toContain('https://testingcf.jsdelivr.net');
  });
});
