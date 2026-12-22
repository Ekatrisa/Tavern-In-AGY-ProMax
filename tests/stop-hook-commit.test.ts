import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { handlePreInvocation } from '../src/agy/hook-pre-invocation.js';
import { handleSessionStart } from '../src/agy/hook-session-start.js';
import { handlePreToolUse } from '../src/agy/hook-pre-tool-use.js';
import { handlePostToolUse } from '../src/agy/hook-post-tool-use.js';
import { handleStopHook } from '../src/agy/hook-stop.js';
import { isDirectorBusy } from '../src/agy/im-dispatcher.js';
import { TavernStorage } from '../src/core/storage.js';
import { StoryLogStore, resolveStoryKey } from '../src/core/story-log.js';
import { STATIC_WRITER_DISPATCH_STOP_HOOK } from '../src/core/story-turn-handoff.js';

const tempDirs: string[] = [];

function createTempStorage(): { dir: string; storage: TavernStorage } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-stop-hook-'));
  tempDirs.push(dir);
  const storage = new TavernStorage(dir);
  storage.saveCard({
    id: 'card-stop-test',
    name: '诗子',
    description: '测试角色',
    personality: '温柔',
    scenario: '书房',
    firstMessage: '主人，欢迎回来。',
    messageExample: '',
    systemPrompt: '',
    postHistoryInstructions: '',
    creatorNotes: '',
    tags: [],
    importedAt: new Date().toISOString(),
  });
  storage.saveConfig({
    enabled: true,
    directorMode: true,
    activeCardId: 'card-stop-test',
  });
  return { dir, storage };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('plain-text Stop hook auto-commit', () => {
  it('stays completely inactive under default mcp_tool mode and for non-writer sessions', async () => {
    const { dir, storage } = createTempStorage();
    storage.saveConfig({ writerCommitMode: 'mcp_tool' });
    const transcriptPath = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', content: '测试正文' }) + '\n',
      'utf8',
    );
    const writerSession = storage.getSession('child-1');
    writerSession.isWriterSubagent = true;
    storage.saveSession(writerSession);

    expect(
      await handleStopHook(
        { conversationId: 'child-1', transcriptPath, terminationReason: 'NO_TOOL_CALL' },
        storage,
      ),
    ).toEqual({});

    storage.saveConfig({ writerCommitMode: 'plain_text_stop_hook' });
    expect(
      await handleStopHook(
        { conversationId: 'normal-coding-chat', transcriptPath, terminationReason: 'NO_TOOL_CALL' },
        storage,
      ),
    ).toEqual({});
  });

  it('commits full plain-text reply from transcript_full.jsonl on first Stop, terminates immediately with zero 2nd LLM turn, and keeps KV prefix static', async () => {
    const { dir, storage } = createTempStorage();
    const rootConvId = 'director-main-conv';
    const childConvId = 'writer-child-conv';

    // Bind main window to RP mode and trigger a user turn
    const rootSession = storage.getSession(rootConvId);
    rootSession.rpModeActive = true;
    storage.saveSession(rootSession);

    const preRes = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: '我推开书房的门。' },
      storage,
    );
    const routerMsg = preRes.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    expect(routerMsg).toContain('TypeName="story-writer"');
    expect(routerMsg).toContain('Role="Narrator"');
    const dispatchMatch = routerMsg.match(/Prompt=("[^"]+")/);
    expect(dispatchMatch).toBeTruthy();
    const dispatchPrompt = JSON.parse(dispatchMatch![1]) as string;
    expect(dispatchPrompt).toBe(STATIC_WRITER_DISPATCH_STOP_HOOK);
    // KV Prefix Cache & pure-RP invariant: writer Prompt at Token #0 MUST NOT contain per-turn UUID or tool/hook jargon!
    expect(dispatchPrompt).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(dispatchPrompt).not.toContain('story_commit_turn');
    expect(dispatchPrompt).not.toContain('Stop hook');

    // Boot writer subagent via SessionStart
    const startRes = handleSessionStart(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        lastUserInput: dispatchPrompt,
      },
      storage,
    );
    const injectedAll = (startRes.injectSteps ?? []).map((s) => s.systemMessage.systemMessage).join('\n');
    // Zero meta-engineering / tool-avoidance / delivery boilerplate in default plain-text mode
    expect(injectedAll).not.toContain('[Story Panel Delivery]');
    expect(injectedAll).not.toContain('Plain-Text Stop-Hook Delivery');
    expect(injectedAll).not.toContain('[Response Length Limit]');
    expect(injectedAll).not.toContain('Wrap your brief internal');
    expect(injectedAll).not.toContain('story_commit_turn');
    expect(injectedAll).not.toContain('[Tavern RP dispatch:');
    expect(injectedAll).toContain('我推开书房的门。');

    // Simulate compact transcript.jsonl (truncated) alongside full transcript_full.jsonl
    const logDir = path.join(dir, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const compactPath = path.join(logDir, 'transcript.jsonl');
    const fullPath = path.join(logDir, 'transcript_full.jsonl');
    fs.writeFileSync(
      compactPath,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        content: 'TRUNCATED_PREVIEW...',
      }) + '\n',
      'utf8',
    );
    const fullProse =
      '灯火柔和地落在案几上，诗子闻声抬眸，轻声唤道：「主人回来啦。」\n' +
      '<update>_.set("mood", "欣喜")</update>\n' +
      '<wave_options>\n1. **温柔回应**：走过去握住她的手\n2. **询问近况**：问她今天书房有什么动静\n</wave_options>';
    fs.writeFileSync(
      fullPath,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        content: fullProse,
        thinking: '简短构思：书房迎候。',
      }) + '\n',
      'utf8',
    );

    // 1st Stop: auto-commits full prose from transcript_full.jsonl and terminates immediately (no wasted 2nd LLM turn)
    const stop1 = await handleStopHook(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: compactPath,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: false,
      },
      storage,
    );
    expect(stop1).toEqual({});

    const storyLog = new StoryLogStore(storage.rootDir);
    const storyKey = resolveStoryKey('card-stop-test', 'default');
    const turnsAfter1 = storyLog.readTurns(storyKey);
    expect(turnsAfter1).toHaveLength(1);
    expect(turnsAfter1[0].userMessage).toBe('我推开书房的门。');
    expect(turnsAfter1[0].narrative).toContain('灯火柔和地落在案几上');
    expect(turnsAfter1[0].narrative).not.toContain('TRUNCATED_PREVIEW');
    expect(turnsAfter1[0].options?.map((o) => o.text)).toEqual([
      '走过去握住她的手',
      '问她今天书房有什么动静',
    ]);
    expect(storage.getSession('default').statData?.mood).toBe('欣喜');

    // Append 2nd-round 1-line receipt and trigger 2nd Stop with continuationActive: true
    fs.appendFileSync(
      fullPath,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        content: '✦ Message #1 • Committed to Tavern',
      }) + '\n',
      'utf8',
    );
    const stop2 = await handleStopHook(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: compactPath,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: true,
      },
      storage,
    );
    expect(stop2).toEqual({});
    // Ensure no duplicate floor was written
    expect(storyLog.readTurns(storyKey)).toHaveLength(1);
  });

  it('allows stop without committing on USER_CANCELED or ERROR', async () => {
    const { dir, storage } = createTempStorage();
    const transcriptPath = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', content: '半截正文' }) + '\n',
      'utf8',
    );
    const childSession = storage.getSession('child-err');
    childSession.isWriterSubagent = true;
    storage.saveSession(childSession);

    expect(
      await handleStopHook(
        { conversationId: 'child-err', transcriptPath, terminationReason: 'USER_CANCELED' },
        storage,
      ),
    ).toEqual({});
    expect(
      await handleStopHook(
        { conversationId: 'child-err', transcriptPath, terminationReason: 'ERROR' },
        storage,
      ),
    ).toEqual({});
    const storyLog = new StoryLogStore(storage.rootDir);
    expect(storyLog.readTurns(resolveStoryKey('card-stop-test', 'default'))).toHaveLength(0);
  });

  it('extracts native thought summaries from snake_case transcript_path without prompting <think>, and commits cleanly when absent', async () => {
    const { dir, storage } = createTempStorage();
    const rootConvId = 'director-en-conv';
    const rootSession = storage.getSession(rootConvId);
    rootSession.rpModeActive = true;
    storage.saveSession(rootSession);

    // Stage side-pane input and trigger via new English placeholder format
    const submissionId = '11111111-2222-3333-4444-555555555555';
    const shared = storage.getSession('default');
    shared.stagedSidePaneInput = 'I check the lantern.';
    shared.stagedSidePaneInputAt = Date.now();
    shared.stagedSubmissionId = submissionId;
    storage.saveSession(shared);

    const preRes = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: `Message #79 • Generating... [${submissionId}]` },
      storage,
    );
    const routerMsg = preRes.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    expect(routerMsg).toContain('[Story Director · Turn Router]');
    const dispatchMatch = routerMsg.match(/Prompt=("[^"]+")/);
    expect(dispatchMatch).toBeTruthy();
    const dispatchPrompt = JSON.parse(dispatchMatch![1]) as string;

    // Boot writer subagent properly via SessionStart to bind turnId
    handleSessionStart(
      {
        conversationId: 'writer-native-thought',
        rootConversationId: rootConvId,
        lastUserInput: dispatchPrompt,
      },
      storage,
    );
    const transcript1 = path.join(dir, 'transcript-parts.jsonl');
    fs.writeFileSync(
      transcript1,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        parts: [
          { thought: true, text: 'Native host summary.' },
          { text: 'The lantern flickers softly.' },
        ],
      }) + '\n',
      'utf8',
    );

    const stopRes = await handleStopHook(
      {
        conversationId: 'writer-native-thought',
        transcript_path: transcript1,
        terminationReason: 'NO_TOOL_CALL',
      },
      storage,
    );
    expect(stopRes).toEqual({});

    const storyLog = new StoryLogStore(storage.rootDir);
    const turns = storyLog.readTurns(resolveStoryKey('card-stop-test', 'default'));
    expect(turns).toHaveLength(1);
    expect(turns[0].narrative).toBe('The lantern flickers softly.');
    expect(turns[0].thought).toBe('Native host summary.');

    // When no native thought is present in transcript, commit cleanly with thought: undefined
    const preRes2 = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: 'I look out the window.' },
      storage,
    );
    const routerMsg2 = preRes2.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    const dispatchMatch2 = routerMsg2.match(/Prompt=("[^"]+")/);
    expect(dispatchMatch2).toBeTruthy();
    handleSessionStart(
      {
        conversationId: 'writer-no-thought',
        rootConversationId: rootConvId,
        lastUserInput: JSON.parse(dispatchMatch2![1]) as string,
      },
      storage,
    );
    const transcript2 = path.join(dir, 'transcript-plain.jsonl');
    fs.writeFileSync(
      transcript2,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        content: 'Quiet moonlight fills the study.',
      }) + '\n',
      'utf8',
    );
    const stopRes2 = await handleStopHook(
      {
        conversationId: 'writer-no-thought',
        transcript_path: transcript2,
        terminationReason: 'NO_TOOL_CALL',
      },
      storage,
    );
    expect(stopRes2).toEqual({});
    const turnsAfter2 = storyLog.readTurns(resolveStoryKey('card-stop-test', 'default'));
    expect(turnsAfter2).toHaveLength(2);
    expect(turnsAfter2[1].narrative).toBe('Quiet moonlight fills the study.');
    expect(turnsAfter2[1].thought).toBeUndefined();
  });

  it('extracts full story prose from parent-messaging tool calls and ignores short delivery receipts like "Turn 81 delivered to parent."', async () => {
    const { dir, storage } = createTempStorage();
    const rootConvId = 'director-parent-msg-conv';
    const rootSession = storage.getSession(rootConvId);
    rootSession.rpModeActive = true;
    storage.saveSession(rootSession);

    // Turn 1: writer sends full story via send_message tool call, then outputs short receipt in plain text
    const pre1 = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: 'I open the heavy oak door.' },
      storage,
    );
    const dispatch1 = JSON.parse(
      (pre1.injectSteps?.[0]?.systemMessage?.systemMessage ?? '').match(/Prompt=("[^"]+")/)![1],
    ) as string;
    handleSessionStart(
      { conversationId: 'writer-parent-msg-1', rootConversationId: rootConvId, lastUserInput: dispatch1 },
      storage,
    );

    const fullProse =
      'Rain hammered against the arched stained-glass windows as the oak door groaned inward, revealing shelves stacked to the rafters with leather-bound grimoires and a single brass lamp burning low beside Shizi.';
    const transcript1 = path.join(dir, 'transcript-parent-msg.jsonl');
    fs.writeFileSync(
      transcript1,
      [
        JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Continue the story.' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          thinking: 'Set atmospheric lighting and reveal Shizi by the brass lamp.',
          tool_calls: [
            {
              name: 'send_message',
              args: { Recipient: rootConvId, Message: fullProse },
            },
          ],
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          content: 'Turn 81 delivered to parent.',
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const stop1 = await handleStopHook(
      {
        conversationId: 'writer-parent-msg-1',
        rootConversationId: rootConvId,
        transcript_path: transcript1,
        terminationReason: 'NO_TOOL_CALL',
      },
      storage,
    );
    expect(stop1).toEqual({});

    const storyLog = new StoryLogStore(storage.rootDir);
    const turns1 = storyLog.readTurns(resolveStoryKey('card-stop-test', 'default'));
    expect(turns1).toHaveLength(1);
    expect(turns1[0].narrative).toBe(fullProse);
    expect(turns1[0].narrative).not.toContain('Turn 81 delivered to parent');
    expect(turns1[0].thought).toBe('Set atmospheric lighting and reveal Shizi by the brass lamp.');

    // Turn 2: if transcript ONLY contains a short delivery receipt with no prose anywhere, do NOT commit the receipt
    const pre2 = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: 'I step inside.' },
      storage,
    );
    const dispatch2 = JSON.parse(
      (pre2.injectSteps?.[0]?.systemMessage?.systemMessage ?? '').match(/Prompt=("[^"]+")/)![1],
    ) as string;
    handleSessionStart(
      { conversationId: 'writer-receipt-only', rootConversationId: rootConvId, lastUserInput: dispatch2 },
      storage,
    );
    const transcript2 = path.join(dir, 'transcript-receipt-only.jsonl');
    fs.writeFileSync(
      transcript2,
      [
        JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Continue the story.' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          source: 'MODEL',
          content: 'Turn 82 delivered to parent.',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    const stop2 = await handleStopHook(
      {
        conversationId: 'writer-receipt-only',
        rootConversationId: rootConvId,
        transcript_path: transcript2,
        terminationReason: 'NO_TOOL_CALL',
      },
      storage,
    );
    expect(stop2).toEqual({});
    expect(storyLog.readTurns(resolveStoryKey('card-stop-test', 'default'))).toHaveLength(1);
  });

  it('commits immediately on PreToolUse(send_message), clears directorTurnBusy, and prevents duplicate commit on PostToolUse / kill_subagent / Stop(USER_CANCELED)', async () => {
    const { dir, storage } = createTempStorage();
    const rootConvId = 'director-sendmsg-conv';
    const childConvId = 'writer-sendmsg-child';
    const rootSession = storage.getSession(rootConvId);
    rootSession.rpModeActive = true;
    storage.saveSession(rootSession);

    const pre = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: 'I light the brass candle.' },
      storage,
    );
    const dispatch = JSON.parse(
      (pre.injectSteps?.[0]?.systemMessage?.systemMessage ?? '').match(/Prompt=("[^"]+")/)![1],
    ) as string;
    expect(isDirectorBusy(storage)).toBe(true);

    const writerTranscript = path.join(dir, 'writer-sendmsg-transcript.jsonl');
    fs.writeFileSync(
      writerTranscript,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        thinking: 'Warm candlelight reveals the parchment scroll.',
      }) + '\n',
      'utf8',
    );
    handleSessionStart(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        lastUserInput: dispatch,
        transcriptPath: writerTranscript,
      },
      storage,
    );

    const fullStory =
      'A warm amber glow blossomed across the mahogany desk as the wick caught, illuminating the wax-sealed parchment Shizi had left beside the inkwell.';

    // 1) PreToolUse on `send_message` commits IMMEDIATELY and transitions busy -> Ready
    const preTool = handlePreToolUse(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: writerTranscript,
        toolCall: { name: 'send_message', args: { Recipient: rootConvId, Message: fullStory } },
      },
      storage,
    );
    expect(preTool).toEqual({ decision: 'allow' });
    expect(isDirectorBusy(storage)).toBe(false);

    const storyLog = new StoryLogStore(storage.rootDir);
    const storyKey = resolveStoryKey('card-stop-test', 'default');
    const turns = storyLog.readTurns(storyKey);
    expect(turns).toHaveLength(1);
    expect(turns[0].userMessage).toBe('I light the brass candle.');
    expect(turns[0].narrative).toBe(fullStory);
    expect(turns[0].thought).toBe('Warm candlelight reveals the parchment scroll.');

    // 2) Subsequent PostToolUse(send_message), PreToolUse(manage_subagents kill), and Stop(USER_CANCELED) MUST NOT double-commit
    handlePostToolUse(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: writerTranscript,
        toolCall: { name: 'send_message', args: { Recipient: rootConvId, Message: fullStory } },
      },
      storage,
    );
    handlePreToolUse(
      {
        conversationId: rootConvId,
        rootConversationId: rootConvId,
        toolCall: { name: 'manage_subagents', args: { Action: 'kill', ConversationIds: [childConvId] } },
      },
      storage,
    );
    await handleStopHook(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: writerTranscript,
        terminationReason: 'USER_CANCELED',
      },
      storage,
    );
    expect(storyLog.readTurns(storyKey)).toHaveLength(1);
  });

  it('commits unsaved writer story + native thoughts on parent PreToolUse(kill_subagent / manage_subagents kill) BEFORE termination', async () => {
    const { dir, storage } = createTempStorage();
    const rootConvId = 'director-prekill-conv';
    const childConvId = 'writer-prekill-child';
    const rootSession = storage.getSession(rootConvId);
    rootSession.rpModeActive = true;
    storage.saveSession(rootSession);

    const pre = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: 'I unseal the envelope.' },
      storage,
    );
    const dispatch = JSON.parse(
      (pre.injectSteps?.[0]?.systemMessage?.systemMessage ?? '').match(/Prompt=("[^"]+")/)![1],
    ) as string;

    // Simulate Antigravity brain sibling transcript layout: .../brain/<convId>/.system_generated/logs/transcript_full.jsonl
    const brainRoot = path.join(dir, 'brain');
    const parentLogsDir = path.join(brainRoot, rootConvId, '.system_generated', 'logs');
    const childLogsDir = path.join(brainRoot, childConvId, '.system_generated', 'logs');
    fs.mkdirSync(parentLogsDir, { recursive: true });
    fs.mkdirSync(childLogsDir, { recursive: true });
    const parentTranscript = path.join(parentLogsDir, 'transcript.jsonl');
    const childTranscriptFull = path.join(childLogsDir, 'transcript_full.jsonl');
    fs.writeFileSync(parentTranscript, '', 'utf8');

    // Note: SessionStart did NOT receive child's transcriptPath; parent PreToolUse resolves it via sibling brain dir!
    handleSessionStart(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        lastUserInput: dispatch,
      },
      storage,
    );

    const storyProse =
      'The crimson wax cracked cleanly under your thumb. Inside lay a single sheet of heavy cotton paper covered in Shizi’s slanted cursive ink.';
    fs.writeFileSync(
      childTranscriptFull,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        thinking: 'Build suspense around the handwritten letter.',
        content: storyProse,
      }) + '\n',
      'utf8',
    );
    expect(isDirectorBusy(storage)).toBe(true);

    // Parent invokes `kill_subagent` (or `manage_subagents` with Action='kill') BEFORE Stop fires
    const preKill = handlePreToolUse(
      {
        conversationId: rootConvId,
        rootConversationId: rootConvId,
        transcriptPath: parentTranscript,
        toolCall: { name: 'kill_subagent', args: { conversationId: childConvId } },
      },
      storage,
    );
    expect(preKill).toEqual({ decision: 'allow' });
    expect(isDirectorBusy(storage)).toBe(false);

    const storyLog = new StoryLogStore(storage.rootDir);
    const storyKey = resolveStoryKey('card-stop-test', 'default');
    const turns = storyLog.readTurns(storyKey);
    expect(turns).toHaveLength(1);
    expect(turns[0].userMessage).toBe('I unseal the envelope.');
    expect(turns[0].narrative).toBe(storyProse);
    expect(turns[0].thought).toBe('Build suspense around the handwritten letter.');

    // Late Stop(USER_CANCELED) after kill_subagent must not duplicate or wipe the committed turn
    await handleStopHook(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: childTranscriptFull,
        terminationReason: 'USER_CANCELED',
      },
      storage,
    );
    expect(storyLog.readTurns(storyKey)).toHaveLength(1);
  });

  it('recovers completed send_message story on Stop(USER_CANCELED) if kill_subagent raced ahead without PreToolUse', async () => {
    const { dir, storage } = createTempStorage();
    const rootConvId = 'director-race-conv';
    const childConvId = 'writer-race-child';
    const rootSession = storage.getSession(rootConvId);
    rootSession.rpModeActive = true;
    storage.saveSession(rootSession);

    const pre = handlePreInvocation(
      { conversationId: rootConvId, lastUserInput: 'I knock twice on the study door.' },
      storage,
    );
    const dispatch = JSON.parse(
      (pre.injectSteps?.[0]?.systemMessage?.systemMessage ?? '').match(/Prompt=("[^"]+")/)![1],
    ) as string;
    handleSessionStart(
      { conversationId: childConvId, rootConversationId: rootConvId, lastUserInput: dispatch },
      storage,
    );

    const raceProse =
      'Soft footsteps hurried across the floorboards and the brass latch clicked open a heartbeat later, admitting the scent of roasted tea.';
    const raceTranscript = path.join(dir, 'race-transcript.jsonl');
    fs.writeFileSync(
      raceTranscript,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        thinking: 'Open the door promptly.',
        tool_calls: [{ name: 'send_message', args: { Recipient: rootConvId, Message: raceProse } }],
      }) + '\n',
      'utf8',
    );

    await handleStopHook(
      {
        conversationId: childConvId,
        rootConversationId: rootConvId,
        transcriptPath: raceTranscript,
        terminationReason: 'USER_CANCELED',
      },
      storage,
    );

    const storyLog = new StoryLogStore(storage.rootDir);
    const turns = storyLog.readTurns(resolveStoryKey('card-stop-test', 'default'));
    expect(turns).toHaveLength(1);
    expect(turns[0].userMessage).toBe('I knock twice on the study door.');
    expect(turns[0].narrative).toBe(raceProse);
    expect(turns[0].thought).toBe('Open the door promptly.');
  });

  it('sanitizes invoke_subagent Role & Prompt via PreToolUse overwrite for story-writer and story-writer-web', () => {
    const { storage } = createTempStorage();
    const rootConvId = 'director-sanitize-conv';

    // 1) Ad-libbed turn numbers & state-sync jargon on story-writer -> strictly overwritten
    const res1 = handlePreToolUse(
      {
        conversationId: rootConvId,
        rootConversationId: rootConvId,
        toolCall: {
          name: 'invoke_subagent',
          args: {
            TypeName: 'story-writer',
            Role: 'Turn 85 State Synchronization Writer',
            Prompt: 'Message #85 • Continue turn 85 with state sync [abc-123]',
            Model: 'inherit',
          },
        },
      },
      storage,
    );
    expect(res1).toEqual({
      decision: 'allow',
      overwrite: { Role: 'Narrator', Prompt: STATIC_WRITER_DISPATCH_STOP_HOOK },
    });

    // 2) Same sanitization on story-writer-web
    const res2 = handlePreToolUse(
      {
        conversationId: rootConvId,
        rootConversationId: rootConvId,
        toolCall: {
          name: 'invoke_subagent',
          args: {
            TypeName: 'story-writer-web',
            Role: 'Web Story Writer #86',
            Prompt: 'Continue the story for floor 86.',
          },
        },
      },
      storage,
    );
    expect(res2).toEqual({
      decision: 'allow',
      overwrite: { Role: 'Narrator', Prompt: STATIC_WRITER_DISPATCH_STOP_HOOK },
    });

    // 3) Already exact canonical Role="Narrator" & Prompt=STATIC_WRITER_DISPATCH_STOP_HOOK -> allow with no redundant overwrite
    const res3 = handlePreToolUse(
      {
        conversationId: rootConvId,
        rootConversationId: rootConvId,
        toolCall: {
          name: 'invoke_subagent',
          args: {
            TypeName: 'story-writer',
            Role: 'Narrator',
            Prompt: STATIC_WRITER_DISPATCH_STOP_HOOK,
          },
        },
      },
      storage,
    );
    expect(res3).toEqual({ decision: 'allow' });

    // 4) Non-writer subagents (e.g. story-analyzer, research) are NEVER touched
    const res4 = handlePreToolUse(
      {
        conversationId: rootConvId,
        rootConversationId: rootConvId,
        toolCall: {
          name: 'invoke_subagent',
          args: {
            TypeName: 'story-analyzer',
            Role: 'Story Background Analyzer',
            Prompt: '[STORY_BG_JOB] Run archive update.',
          },
        },
      },
      storage,
    );
    expect(res4).toEqual({ decision: 'allow' });
  });
});
