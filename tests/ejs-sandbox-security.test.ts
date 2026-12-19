import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderEjsTemplate, hasEjsInAssets } from '../src/core/ejs-engine.js';
import { buildAppResourceMetadata, TRUSTED_CONNECT_DOMAINS } from '../src/agy/mcp-server.js';
import { readLastUserInputStamp, readRecentTranscriptTexts } from '../src/agy/transcript-reader.js';

describe('EJS QuickJS WASM sandbox security & compatibility', () => {
  it('blocks access to Node host globals (process, require, Function escape)', () => {
    const rce1 = renderEjsTemplate('<%- typeof process %>', { statData: {}, vars: {} });
    expect(rce1).toBe('undefined');

    const rce2 = renderEjsTemplate(
      '<%- typeof globalThis.process %>|<%- typeof require %>',
      { statData: {}, vars: {} },
    );
    expect(rce2).toBe('undefined|undefined');

    const rce3 = renderEjsTemplate(
      '<%- (function(){ return this.constructor.constructor("return typeof process")(); })() %>',
      { statData: {}, vars: {} },
    );
    expect(rce3).toBe('undefined');
  });

  it('interrupts infinite loops within deadline and recovers cleanly for subsequent renders', () => {
    const start = Date.now();
    const tpl = '<% while (true) {} %>never';
    const out = renderEjsTemplate(tpl, { statData: {}, vars: {} });
    const elapsed = Date.now() - start;

    expect(out).toBe(tpl);
    expect(elapsed).toBeLessThan(2000);

    // Sandbox VM must recover cleanly for the next template
    const next = renderEjsTemplate('HP=<%= stat_data.hp %>', {
      statData: { hp: 88 },
      vars: {},
    });
    expect(next).toBe('HP=88');
  });

  it('aborts unbounded recursion safely without crashing the host process', () => {
    const tpl = '<% function f() { return f(); } f(); %>';
    const out = renderEjsTemplate(tpl, { statData: {}, vars: {} });
    expect(out).toBe(tpl);

    const next = renderEjsTemplate('<%- _.camelCase("hello world") %>', {
      statData: {},
      vars: {},
    });
    expect(next).toBe('helloWorld');
  });

  it('prevents prototype pollution from leaking into host objects', () => {
    const statData: Record<string, unknown> = { hp: 10 };
    const vars: Record<string, string> = {};
    renderEjsTemplate(
      '<% setvar("__proto__.polluted", "yes"); setvar("stat_data.__proto__.polluted", "yes"); stat_data["__proto__"] = { polluted: "yes" }; %>ok',
      { statData, vars },
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
  });

  it('supports full lodash utilities, HTML escaping (<%=), and in-place statData/vars write-back', () => {
    const statData: Record<string, unknown> = { hp: 50, tags: ['a', 'b', 'c', 'd'] };
    const vars: Record<string, string> = { mood: 'calm' };
    const out = renderEjsTemplate(
      '<% setvar("stat_data.hp", 75); setvar("mood", "happy"); %><%= "<b>" %>|<%- _.chunk(stat_data.tags, 2).length %>|<%- _.camelCase("silver_maid") %>',
      { statData, vars },
    );
    expect(out).toBe('&lt;b&gt;|2|silverMaid');
    expect(statData.hp).toBe(75);
    expect(vars.mood).toBe('happy');
  });

  it('detects EJS presence lazily across card, preset, and lorebooks', () => {
    expect(hasEjsInAssets(null, null, [])).toBe(false);
    expect(
      hasEjsInAssets(
        {
          id: 'c1',
          name: 'Plain',
          description: 'No template here',
          personality: '',
          scenario: '',
          firstMessage: 'Hello',
          systemPrompt: '',
          postHistoryInstructions: '',
          alternateGreetings: [],
          tags: [],
          createdAt: 0,
        },
        null,
        [],
      ),
    ).toBe(false);
    expect(
      hasEjsInAssets(
        null,
        null,
        [
          {
            id: 'lb1',
            name: 'Book',
            entries: [
              {
                uid: 1,
                keys: ['k'],
                secondaryKeys: [],
                comment: 'entry',
                content: '<% if (true) { %>hi<% } %>',
                constant: true,
                selective: false,
                enabled: true,
                insertionOrder: 1,
              },
            ],
            createdAt: 0,
          },
        ],
      ),
    ).toBe(true);
  });

  it('includes HTTPS card origins and blob: in CSP while keeping non-HTTPS origins out of connectDomains', () => {
    const dynamicResourceDomains = [
      ...TRUSTED_CONNECT_DOMAINS,
      'https://card-widget.pages.dev',
      'https://files.catbox.moe',
      'http://insecure.example',
    ];
    const meta = buildAppResourceMetadata(dynamicResourceDomains);
    expect(meta._meta.ui.csp.resourceDomains).toContain('https://card-widget.pages.dev');
    expect(meta._meta.ui.csp.resourceDomains).toContain('blob:');
    expect(meta._meta.ui.csp.connectDomains).toContain('https://card-widget.pages.dev');
    expect(meta._meta.ui.csp.connectDomains).toContain('https://files.catbox.moe');
    expect(meta._meta.ui.csp.connectDomains).not.toContain('http://insecure.example');
    expect(meta._meta.ui.csp.connectDomains).toContain('https://cdn.jsdelivr.net');
    expect(meta._meta.ui.csp.connectDomains).toContain('https://esm.sh');
  });

  it('skips serializing huge lorebooks when template does not call getwi()', () => {
    // 2 MB lorebook payload would blow up QuickJS memory/perf if serialized unconditionally
    const hugeChunk = 'x'.repeat(200_000);
    const hugeBook = {
      id: 'huge-lb',
      name: 'HugeBook',
      entries: Array.from({ length: 10 }, (_, idx) => ({
        uid: idx + 1,
        keys: [`k${idx}`],
        secondaryKeys: [],
        comment: `entry_${idx}`,
        content: hugeChunk,
        constant: true,
        selective: false,
        enabled: true,
        insertionOrder: idx,
      })),
      createdAt: 0,
    };
    const out = renderEjsTemplate('HP=<%= stat_data.hp %>', {
      statData: { hp: 99 },
      vars: {},
      lorebooks: [hugeBook],
    });
    expect(out).toBe('HP=99');
  });

  it('reads recent texts and USER_INPUT stamp from the tail of multi-MB transcript.jsonl files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-tail-'));
    const filePath = path.join(tmpDir, 'transcript.jsonl');
    try {
      const padding = JSON.stringify({ type: 'ASSISTANT', text: 'A'.repeat(4096) }) + '\n';
      // > 1.5 MiB prefix
      const lines = [padding.repeat(400)];
      lines.push(JSON.stringify({ type: 'USER_INPUT', step_index: 42, created_at: '2026-12-02T12:00:00Z', text: '推开大门' }) + '\n');
      lines.push(JSON.stringify({ type: 'ASSISTANT', text: '门后传来微光。' }) + '\n');
      fs.writeFileSync(filePath, lines.join(''), 'utf8');

      expect(readLastUserInputStamp(filePath)).toBe('42|2026-12-02T12:00:00Z');
      const recent = readRecentTranscriptTexts(filePath, 2);
      expect(recent).toEqual(['推开大门', '门后传来微光。']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
