import type { StoryTurn } from './types.js';
import { normalizedSwipes } from './story-log.js';

export interface ExportChatOptions {
  cardName: string;
  userName: string;
  openingText?: string;
  greetingHidden?: boolean;
  allGreetings?: string[];
  activeGreetingIndex?: number;
  turns: ReadonlyArray<StoryTurn>;
  branchLabel?: string;
}

/**
 * Exports a chat branch as a SillyTavern-compatible `.jsonl` file preserving:
 * - Header metadata line (`user_name`, `character_name`, `create_date`, `chat_metadata`)
 * - Opening greeting (`#0`) with alternate greeting swipes & `is_system` hidden flag
 * - Every user and assistant message in sequential order with `swipes`, `swipe_id`,
 *   `is_system` hidden state, `extra.reasoning` (model thinking), and MVU `variables`
 */
export function exportChatAsSillyTavernJsonl(opts: ExportChatOptions): string {
  const nowIso = new Date().toISOString();
  const lines: string[] = [];

  lines.push(
    JSON.stringify({
      user_name: opts.userName || 'User',
      character_name: opts.cardName || 'Character',
      create_date: nowIso,
      chat_metadata: {
        exported_by: 'TavernInAGY',
        branch: opts.branchLabel || 'default',
      },
    }),
  );

  if (opts.openingText !== undefined && opts.openingText !== '') {
    const greetings =
      opts.allGreetings && opts.allGreetings.length > 0 ? opts.allGreetings : [opts.openingText];
    const gIdx = Math.max(0, Math.min(greetings.length - 1, opts.activeGreetingIndex ?? 0));
    lines.push(
      JSON.stringify({
        name: opts.cardName || 'Character',
        is_user: false,
        is_system: Boolean(opts.greetingHidden),
        send_date: opts.turns[0]?.createdAt || nowIso,
        mes: opts.openingText,
        swipe_id: gIdx,
        swipes: greetings,
      }),
    );
  }

  for (const turn of opts.turns) {
    const sendDate = turn.createdAt || nowIso;
    if (turn.userMessage) {
      lines.push(
        JSON.stringify({
          name: turn.userName || opts.userName || 'User',
          is_user: true,
          is_system: Boolean(turn.userHidden),
          send_date: sendDate,
          mes: turn.userMessage,
        }),
      );
    }
    if (!turn.userOnly) {
      const swipes = normalizedSwipes(turn);
      const swipeId = Math.max(0, Math.min(swipes.length - 1, turn.swipeId ?? swipes.length - 1));
      const row: Record<string, unknown> = {
        name: opts.cardName || 'Character',
        is_user: false,
        is_system: Boolean(turn.hidden),
        send_date: sendDate,
        mes: turn.narrative,
        swipe_id: swipeId,
        swipes: swipes.map((s) => s.narrative),
        swipe_info: swipes.map((s) => ({
          send_date: s.createdAt || sendDate,
          ...(s.thought ? { extra: { reasoning: s.thought } } : {}),
        })),
      };
      if (turn.thought) {
        row.extra = { reasoning: turn.thought };
      }
      if (turn.statData && Object.keys(turn.statData).length > 0) {
        row.variables = swipes.map((s) => (s.statData ? { stat_data: s.statData } : {}));
      }
      lines.push(JSON.stringify(row));
    }
  }

  return lines.join('\n') + '\n';
}

/**
 * Exports a chat branch as a clean, readable Markdown transcript (`.md`).
 */
export function exportChatAsMarkdown(opts: ExportChatOptions): string {
  const parts: string[] = [];
  const title = opts.cardName || 'Character';
  parts.push(`# ${title} — Chat Transcript`);
  parts.push(
    `> Exported by TavernInAGY · User: **${opts.userName || 'User'}**${opts.branchLabel ? ` · Branch: **${opts.branchLabel}**` : ''} · ${new Date().toISOString()}`,
  );

  let msgId = 0;
  if (opts.openingText !== undefined && opts.openingText !== '') {
    const hiddenTag = opts.greetingHidden ? ' *(Hidden)*' : '';
    parts.push(`## #${msgId++} · ${title} (Greeting)${hiddenTag}\n\n${opts.openingText.trim()}`);
  }

  for (const turn of opts.turns) {
    if (turn.userMessage) {
      const hiddenTag = turn.userHidden ? ' *(Hidden)*' : '';
      const speaker = turn.userName || opts.userName || 'User';
      parts.push(`## #${msgId++} · ${speaker}${hiddenTag}\n\n${turn.userMessage.trim()}`);
    }
    if (!turn.userOnly) {
      const hiddenTag = turn.hidden ? ' *(Hidden)*' : '';
      const swipes = normalizedSwipes(turn);
      const swipeTag =
        swipes.length > 1 ? ` *(Swipe ${(turn.swipeId ?? swipes.length - 1) + 1}/${swipes.length})*` : '';
      const bodyParts: string[] = [];
      if (turn.thought?.trim()) {
        bodyParts.push(`<details>\n<summary>Thought Process</summary>\n\n${turn.thought.trim()}\n\n</details>`);
      }
      bodyParts.push(turn.narrative.trim());
      parts.push(`## #${msgId++} · ${title}${swipeTag}${hiddenTag}\n\n${bodyParts.join('\n\n')}`);
    }
  }

  return parts.join('\n\n---\n\n') + '\n';
}
