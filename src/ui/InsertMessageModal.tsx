import React, { useEffect, useState } from 'react';
import { estimateTokens, formatTokenCount } from '../core/tokenizer';

export interface InsertMessageModalTarget {
  mode: 'add_assistant' | 'add_user' | 'paste_swipe';
  /** Optional turnId to insert below (for add_assistant/add_user) or attach swipe to (for paste_swipe) */
  turnId?: string;
  part?: 'user' | 'assistant';
  messageId?: number;
}

interface Props {
  target: InsertMessageModalTarget | null;
  charName: string;
  userName: string;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (target: InsertMessageModalTarget, text: string) => Promise<void>;
}

export function InsertMessageModal({
  target,
  charName,
  userName,
  busy,
  onClose,
  onSubmit,
}: Props) {
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (target) {
      setText('');
      setSubmitting(false);
    }
  }, [target]);

  if (!target) return null;

  const tokens = estimateTokens(text);
  const title =
    target.mode === 'paste_swipe'
      ? `➕ Paste as New Swipe (Message #${target.messageId ?? '?'})`
      : target.mode === 'add_assistant'
        ? target.turnId
          ? `➕ Insert ${charName} Message Below #${target.messageId ?? '?'}`
          : `➕ Add ${charName} (Assistant) Message`
        : target.turnId
          ? `➕ Insert ${userName} Message Below #${target.messageId ?? '?'}`
          : `➕ Add ${userName} (User) Message`;

  const hint =
    target.mode === 'paste_swipe'
      ? 'Pastes directly as a new < i/N > swipe alternative (zero AI call). Supports <internal_states> and <think> blocks.'
      : target.mode === 'add_assistant'
        ? 'Appends/inserts directly as an Assistant message (zero AI call). Automatically computes tokens and renders <internal_states> & thoughts.'
        : 'Appends/inserts directly as a User message (zero AI call) without triggering AI generation.';

  async function handleConfirm() {
    if (!target || !text.trim() || submitting || busy) return;
    setSubmitting(true);
    try {
      await onSubmit(target, text);
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="st-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="st-modal-card" style={{ maxWidth: 640 }}>
        <div className="row" style={{ marginBottom: 4 }}>
          <strong style={{ fontSize: 13.5 }}>{title}</strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="badge">{formatTokenCount(tokens)}</span>
            <button
              type="button"
              className="btn btn-xs"
              disabled={submitting}
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>
        <div className="muted" style={{ fontSize: 11.5, marginBottom: 8 }}>
          {hint}
        </div>
        <textarea
          className="textarea"
          autoFocus
          style={{ minHeight: 200, fontFamily: 'var(--font-prose)', fontSize: 13 }}
          placeholder={
            target.mode === 'add_user'
              ? `Paste or type ${userName}'s message...`
              : `Paste or type ${charName}'s prose (supports HTML, <internal_states>, and <think>...)`
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end', gap: 6 }}>
          <button
            type="button"
            className="btn btn-xs"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-xs btn-primary"
            disabled={!text.trim() || submitting || busy}
            onClick={() => void handleConfirm()}
          >
            {submitting
              ? 'Saving…'
              : target.mode === 'paste_swipe'
                ? 'Add Swipe'
                : target.turnId
                  ? 'Insert Message'
                  : 'Add Message'}
          </button>
        </div>
      </div>
    </div>
  );
}
