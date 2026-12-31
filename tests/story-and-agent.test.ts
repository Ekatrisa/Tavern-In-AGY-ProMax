import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { StoryLogStore } from '../src/core/story-log.js';
import { splitIntoInjectChunks } from '../src/core/prompt-assembler.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-v04-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('StoryLogStore (JSONL story log & rollback)', () => {
  it('appends, edits, rolls back turns, and formats fork resume block', () => {
    const dir = makeTmpDir();
    const store = new StoryLogStore(dir);

    const t1 = store.appendTurn('card-1', {
      userMessage: 'Knock on the study door.',
      narrative: 'Shizi opens the door with a warm smile.',
      statsSnapshot: { location: 'Study', mood: 'Warm', affection: 10 },
    });
    const t2 = store.appendTurn('card-1', {
      userMessage: 'Ask for tea.',
      narrative: 'She pours black tea.',
    });
    store.appendTurn('card-1', {
      userMessage: 'Spill the cup.',
      narrative: 'Tea splashes everywhere.',
    });

    expect(store.readTurns('card-1')).toHaveLength(3);

    // Edit turn 2
    store.editTurn('card-1', t2.turnId, 'She pours fragrant Darjeeling tea.');
    expect(store.readTurns('card-1')[1].narrative).toBe('She pours fragrant Darjeeling tea.');

    // Roll back inclusively to turn 2 (drop turn 3)
    const afterRollback = store.rollbackToTurn('card-1', t2.turnId, true);
    expect(afterRollback).toHaveLength(2);

    const resume = store.formatForForkResume(afterRollback, 'Shizi', 'Master');
    expect(resume).toContain('Turn 1');
    expect(resume).toContain('Darjeeling tea');
    expect(resume).not.toContain('splashes');

    // Roll back exclusively on turn 1 (delete everything from turn 1 onward)
    expect(store.rollbackToTurn('card-1', t1.turnId, false)).toHaveLength(0);
  });

  it('edits and clears a turn user message without touching the narrative', () => {
    const dir = makeTmpDir();
    const store = new StoryLogStore(dir);
    const turn = store.appendTurn('card-user-message', {
      userMessage: 'Original ask.',
      narrative: 'Original reply.',
    });

    store.editTurnUserMessage('card-user-message', turn.turnId, 'Rewritten ask.');
    const edited = store.readTurns('card-user-message')[0];
    expect(edited.userMessage).toBe('Rewritten ask.');
    expect(edited.narrative).toBe('Original reply.');

    store.editTurnUserMessage('card-user-message', turn.turnId, '   ');
    const cleared = store.readTurns('card-user-message')[0];
    expect(cleared.userMessage).toBeUndefined();
    expect(cleared.narrative).toBe('Original reply.');

    // Unknown turn ids are a no-op rather than an exception.
    expect(store.editTurnUserMessage('card-user-message', 'missing', 'x')).toHaveLength(1);
  });

  it('keeps script-appended floors indexed and stat-snapshot aware', () => {
    const dir = makeTmpDir();
    const store = new StoryLogStore(dir);
    const first = store.appendTurn('card-append', { narrative: 'First.' });
    const second = store.appendTurn('card-append', { narrative: 'Second.', statData: { hp: 5 } });
    const turns = store.readTurns('card-append');
    expect(turns.map((t) => t.index)).toEqual([1, 2]);
    expect(turns.map((t) => t.turnId)).toEqual([first.turnId, second.turnId]);
    expect(turns[1].statData).toEqual({ hp: 5 });
  });

  it('supports non-destructive multi-playthrough chat slots per card', () => {
    const dir = makeTmpDir();
    const store = new StoryLogStore(dir);

    store.appendTurn('card-x', { narrative: '第一周目第一楼' });
    const slot2 = store.createSlot('card-x');
    store.appendTurn(slot2.storyKey, { narrative: '第二周目全新开局' });

    const slots = store.listSlots('card-x', slot2.slotId);
    expect(slots).toHaveLength(2);
    expect(slots[0].slotId).toBe('default');
    expect(slots[0].turnCount).toBe(1);
    expect(slots[1].slotId).toBe(slot2.slotId);
    expect(slots[1].turnCount).toBe(1);

    // Original playthrough remains completely intact
    expect(store.readTurns('card-x')[0].narrative).toBe('第一周目第一楼');
    expect(store.readTurns(slot2.storyKey)[0].narrative).toBe('第二周目全新开局');

    store.deleteSlot(slot2.storyKey);
    expect(store.listSlots('card-x', 'default')).toHaveLength(1);
  });

  it('retains more than 30 turns when within 150k context budget and trims oldest turns when budget is exceeded', () => {
    const dir = makeTmpDir();
    const store = new StoryLogStore(dir);
    for (let i = 1; i <= 45; i++) {
      store.appendTurn('card-long', {
        userMessage: `第${i}轮用户输入`,
        narrative: `第${i}轮剧情正文内容。`.repeat(10),
      });
    }
    const allTurns = store.readTurns('card-long');
    const fullResume = store.formatForForkResume(allTurns, 'Char', 'User', {
      maxContextTokens: 150_000,
    });
    expect(fullResume).toContain('[Resumed Story Branch]');
    expect(fullResume).not.toContain('Last 45 Turns');
    expect(fullResume).toContain('Turn 1 (Char)');
    expect(fullResume).toContain('Turn 45 (Char)');

    // Tight budget keeps only the newest turns
    const tightResume = store.formatForForkResume(allTurns, 'Char', 'User', {
      maxContextTokens: 600,
    });
    expect(tightResume).toContain('Turn 45 (Char)');
    expect(tightResume).not.toContain('Turn 1 (Char)');
  });
});

describe('Built-in story-writer & story-director Custom Agent manifests', () => {
  it('configures blank-slate isolation frontmatter on story-writer (tools: []) and story-writer-web (search_web only)', () => {
    const agentPath = path.resolve(process.cwd(), 'plugin', 'agents', 'story-writer.md');
    expect(fs.existsSync(agentPath)).toBe(true);
    const md = fs.readFileSync(agentPath, 'utf8');
    const body = md.split('---').slice(2).join('---');
    expect(md).toContain('name: story-writer');
    expect(md).toContain('mainAgent: false');
    expect(md).toContain('subagent: true');
    expect(md).toContain('excludeDefaultComponents: true');
    expect(md).not.toContain('inheritCustomizations: false');
    expect(md).toContain('inheritMcp: false');
    expect(md).toContain('tools: []');
    expect(md).toContain('agents: []');
    expect(md).toContain('rules: []');
    expect(md).toContain('skills: []');
    expect(body).toContain('plain assistant text');
    expect(body).toContain('"Done."');
    expect(body).not.toMatch(/parent-messaging|story_commit_turn|Stop hook|MCP|side-pane|subagent/i);

    const webAgentPath = path.resolve(process.cwd(), 'plugin', 'agents', 'story-writer-web.md');
    expect(fs.existsSync(webAgentPath)).toBe(true);
    const webMd = fs.readFileSync(webAgentPath, 'utf8');
    expect(webMd).toContain('name: story-writer-web');
    expect(webMd).toContain('excludeDefaultComponents: true');
    expect(webMd).not.toContain('inheritCustomizations: false');
    expect(webMd).toContain('inheritMcp: false');
    expect(webMd).toContain('- search_web');
    expect(webMd).toContain('agents: []');
    expect(webMd).toContain('rules: []');
    expect(webMd).toContain('skills: []');
    expect(webMd).not.toContain('story_commit_turn');

    const directorPath = path.resolve(process.cwd(), 'plugin', 'agents', 'story-director.md');
    expect(fs.existsSync(directorPath)).toBe(true);
    const directorMd = fs.readFileSync(directorPath, 'utf8');
    expect(directorMd).toContain('name: story-director');
    expect(directorMd).toContain('invoke_subagent');
    expect(directorMd).toContain('manage_subagents');
  });

  it('splits oversized system messages into UTF-8 byte-bounded injectSteps chunks without data loss', () => {
    const sectionA = '这是一段中文测试设定。\n'.repeat(400); // ~13.2 KB
    const sectionB = '这是第二段开场白与历史正文。\n'.repeat(400); // ~16.8 KB
    const sectionC = '[TavernInAGY Delivery] End marker preserved.';
    const combined = `${sectionA}\n\n---\n\n${sectionB}\n\n---\n\n${sectionC}`;

    const chunks = splitIntoInjectChunks(combined, 12000);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(12000);
    }
    expect(chunks[chunks.length - 1]).toContain('[TavernInAGY Delivery] End marker preserved.');
  });
});
