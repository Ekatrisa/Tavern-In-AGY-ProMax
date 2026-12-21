/**
 * SillyTavern Message ID mapping for the turn-based JSONL story log.
 *
 * `#0` is the opening greeting (when present); every user message and every assistant message
 * then takes the next sequential ID, exactly like SillyTavern's `chat` array. Hidden messages keep
 * their IDs (they are only excluded from AI context), matching `/hide` semantics.
 * Dependency-free so the UI can import it.
 */

export interface MessageIdTurn {
  turnId: string;
  index: number;
  userMessage?: string;
  userOnly?: true;
  hidden?: boolean;
  userHidden?: boolean;
}

export interface MessageIdEntry {
  id: number;
  kind: 'greeting' | 'user' | 'assistant';
  turnId?: string;
  hidden: boolean;
}

export function buildMessageIdMap(
  turns: ReadonlyArray<MessageIdTurn>,
  opts: { hasOpening: boolean; greetingHidden?: boolean; startId?: number },
): MessageIdEntry[] {
  const out: MessageIdEntry[] = [];
  let id = opts.startId ?? 0;
  if (opts.hasOpening && (opts.startId === undefined || opts.startId === 0)) {
    out.push({ id: id++, kind: 'greeting', hidden: Boolean(opts.greetingHidden) });
  }
  for (const t of turns) {
    if (t.userMessage) out.push({ id: id++, kind: 'user', turnId: t.turnId, hidden: Boolean(t.userHidden) });
    if (!t.userOnly) out.push({ id: id++, kind: 'assistant', turnId: t.turnId, hidden: Boolean(t.hidden) });
  }
  return out;
}

export interface HideCommand {
  action: 'hide' | 'unhide';
  /** Inclusive [start, end]; undefined = all messages (only for `/unhide` with no argument) */
  range?: [number, number];
}

/**
 * Parses `/hide X`, `/hide X-Y`, `/unhide X`, `/unhide X-Y`, and bare `/unhide` (= unhide all).
 * Returns null when the text is not a hide/unhide command; throws on malformed ranges.
 */
export function parseHideCommand(text: string): HideCommand | null {
  const m = text.trim().match(/^\/(hide|unhide)(?:\s+(.*))?$/i);
  if (!m) return null;
  const action = m[1].toLowerCase() as 'hide' | 'unhide';
  const arg = (m[2] ?? '').trim();
  if (!arg) {
    if (action === 'unhide') return { action };
    throw new Error('Usage: /hide X or /hide X-Y (message IDs)');
  }
  const r = arg.match(/^#?(\d+)\s*(?:-\s*#?(\d+))?$/);
  if (!r) throw new Error(`Invalid message range "${arg}". Use /${action} X or /${action} X-Y`);
  const a = Number(r[1]);
  const b = r[2] !== undefined ? Number(r[2]) : a;
  return { action, range: [Math.min(a, b), Math.max(a, b)] };
}

export interface DeleteCommand {
  /** Number of latest messages to delete (>= 1; default 1 for bare `/del`) */
  count: number;
}

/**
 * Parses `/del` (= delete last 1 message) or `/del N` (= delete last N messages).
 * Returns null when the text is not a `/del` command; throws on malformed arguments.
 */
export function parseDeleteCommand(text: string): DeleteCommand | null {
  const m = text.trim().match(/^\/del(?:\s+(.*))?$/i);
  if (!m) return null;
  const arg = (m[1] ?? '').trim();
  if (!arg) return { count: 1 };
  if (!/^\d+$/.test(arg)) {
    throw new Error(`Invalid /del count "${arg}". Usage: /del or /del N (positive integer)`);
  }
  const count = Number.parseInt(arg, 10);
  if (!Number.isFinite(count) || count < 1) {
    throw new Error('Usage: /del or /del N (N must be at least 1)');
  }
  return { count };
}

export interface AddMessageCommand {
  role: 'assistant' | 'user';
  text: string;
}

/**
 * Parses `/addas <text>` (append manual Assistant message) or `/adduser <text>` (append manual User message).
 * Returns null when the input is not an add-message command; throws when text is missing.
 */
export function parseAddMessageCommand(input: string): AddMessageCommand | null {
  const m = input.trim().match(/^\/(addas|adduser)(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  const cmd = m[1].toLowerCase();
  const text = (m[2] ?? '').trim();
  if (!text) {
    throw new Error(`Usage: /${cmd} <message text>`);
  }
  return {
    role: cmd === 'addas' ? 'assistant' : 'user',
    text,
  };
}
