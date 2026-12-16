import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUNTIME_VERSION, readInstalledVersionInfo } from '../src/agy/mcp-server.js';

describe('installed plugin version alignment', () => {
  it('reads matching and mismatched plugin.json versions safely', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-ver-'));
    try {
      const missingPath = path.join(tmpDir, 'missing-plugin.json');
      expect(readInstalledVersionInfo(missingPath)).toEqual({
        runtimeVersion: RUNTIME_VERSION,
      });

      const matchPath = path.join(tmpDir, 'match.json');
      fs.writeFileSync(matchPath, JSON.stringify({ version: RUNTIME_VERSION }), 'utf8');
      expect(readInstalledVersionInfo(matchPath)).toEqual({
        runtimeVersion: RUNTIME_VERSION,
        manifestVersion: RUNTIME_VERSION,
      });

      const stalePath = path.join(tmpDir, 'stale.json');
      fs.writeFileSync(stalePath, JSON.stringify({ version: '9.9.9' }), 'utf8');
      expect(readInstalledVersionInfo(stalePath)).toEqual({
        runtimeVersion: RUNTIME_VERSION,
        manifestVersion: '9.9.9',
      });

      const brokenPath = path.join(tmpDir, 'broken.json');
      fs.writeFileSync(brokenPath, '{not valid json', 'utf8');
      expect(readInstalledVersionInfo(brokenPath)).toEqual({
        runtimeVersion: RUNTIME_VERSION,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps package.json, plugin.json, backend RUNTIME_VERSION, and UI_VERSION in sync', () => {
    const root = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
    const pluginManifest = JSON.parse(
      fs.readFileSync(path.join(root, 'plugin', 'plugin.json'), 'utf8'),
    ) as { version: string };
    const appSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'App.tsx'), 'utf8');
    const uiMatch = /const UI_VERSION = '([^']+)'/.exec(appSrc);

    expect(pluginManifest.version).toBe(pkg.version);
    expect(RUNTIME_VERSION).toBe(pkg.version);
    expect(uiMatch?.[1]).toBe(pkg.version);
  });
});
