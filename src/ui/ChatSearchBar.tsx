import React, { useEffect, useState } from 'react';
import { formatTokenCount } from '../core/tokenizer';

export interface ChatSearchResultItem {
  messageId: number;
  key: string;
  turnId?: string;
  kind: 'greeting' | 'user' | 'assistant';
  speaker: string;
  snippet: string;
  bookmarked: boolean;
  hidden: boolean;
  tokens: number;
}

interface Props {
  open: boolean;
  bookmarkCount: number;
  onClose: () => void;
  onSearch: (query: string, bookmarksOnly: boolean) => Promise<{
    results: ChatSearchResultItem[];
    totalMessages: number;
    totalBookmarks: number;
  }>;
  onJumpToMessage: (item: ChatSearchResultItem) => void;
}

export function ChatSearchBar({
  open,
  bookmarkCount,
  onClose,
  onSearch,
  onJumpToMessage,
}: Props) {
  const [query, setQuery] = useState('');
  const [bookmarksOnly, setBookmarksOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<ChatSearchResultItem[]>([]);
  const [totalMessages, setTotalMessages] = useState<number>(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!query.trim() && !bookmarksOnly) {
        setResults([]);
        return;
      }
      setLoading(true);
      void onSearch(query.trim(), bookmarksOnly)
        .then((res) => {
          if (cancelled) return;
          setResults(res.results);
          setTotalMessages(res.totalMessages);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, bookmarksOnly, onSearch]);

  if (!open) return null;

  return (
    <div className="chat-search-bar">
      <div className="chat-search-row">
        <input
          className="input chat-search-input"
          autoFocus
          placeholder="Search all messages or jump to #ID (e.g. #152)…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              onClose();
            } else if (e.key === 'Enter' && results.length > 0) {
              e.preventDefault();
              onJumpToMessage(results[0]);
            }
          }}
        />
        <button
          type="button"
          className={`btn btn-xs${bookmarksOnly ? ' btn-primary' : ''}`}
          title="Filter to bookmarked messages only"
          onClick={() => setBookmarksOnly((v) => !v)}
        >
          ⭐ {bookmarkCount}
        </button>
        <button
          type="button"
          className="btn btn-xs"
          title="Close search"
          onClick={onClose}
        >
          ✕
        </button>
      </div>

      {(query.trim() || bookmarksOnly) && (
        <div className="chat-search-results">
          {loading ? (
            <div className="muted" style={{ fontSize: 11.5, padding: '4px 6px' }}>
              Searching branch history…
            </div>
          ) : results.length === 0 ? (
            <div className="muted" style={{ fontSize: 11.5, padding: '4px 6px' }}>
              {bookmarksOnly && !query.trim()
                ? 'No bookmarked messages yet — use ⋯ → Bookmark on any message.'
                : `No matching messages${totalMessages ? ` across ${totalMessages} total` : ''}.`}
            </div>
          ) : (
            results.map((item) => (
              <button
                key={`${item.key}-${item.messageId}`}
                type="button"
                className="chat-search-hit"
                onClick={() => onJumpToMessage(item)}
              >
                <div className="chat-search-hit-meta">
                  <strong>#{item.messageId}</strong>
                  <span>{item.speaker}</span>
                  <span className="muted">• {formatTokenCount(item.tokens)}</span>
                  {item.bookmarked && <span title="Bookmarked">⭐</span>}
                  {item.hidden && <span className="muted">(Hidden)</span>}
                </div>
                <div className="chat-search-hit-snippet">{item.snippet}</div>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
