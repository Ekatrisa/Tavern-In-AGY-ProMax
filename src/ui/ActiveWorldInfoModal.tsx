import React, { useState } from 'react';
import type { ActiveWorldInfoItem } from '../core/types';
import { formatTokenCount } from '../core/tokenizer';
import { formatPositionBadge } from './WorldbookEntryEditor';

interface Props {
  items: ActiveWorldInfoItem[];
  totalTokens: number;
  loading?: boolean;
  onRefresh: () => void;
  onToggleEntry: (entry: ActiveWorldInfoItem, enabled: boolean) => Promise<void>;
  onJumpToEdit: (entry: ActiveWorldInfoItem) => void;
  onClose: () => void;
}

export function ActiveWorldInfoModal({
  items,
  totalTokens,
  loading,
  onRefresh,
  onToggleEntry,
  onJumpToEdit,
  onClose,
}: Props) {
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'constant' | 'keyword'>('all');

  const constantCount = items.filter((i) => i.strategy === 'constant').length;
  const keywordCount = items.filter((i) => i.strategy === 'keyword').length;
  const visible =
    filter === 'all' ? items : items.filter((i) => i.strategy === filter);

  return (
    <div className="st-modal-backdrop" onClick={onClose}>
      <div className="st-modal-card st-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="st-modal-header">
          <div className="st-modal-title-wrap">
            <strong>📚 Active World Info in Context</strong>
            <span className="muted st-modal-subtitle">
              {items.length} active {items.length === 1 ? 'entry' : 'entries'} · {formatTokenCount(totalTokens)} total
              {' '}({constantCount} Constant · {keywordCount} Keyword)
            </span>
          </div>
          <div className="st-modal-header-actions">
            <button
              type="button"
              className="btn btn-xs"
              disabled={loading}
              title="Re-scan active World Info entries"
              onClick={onRefresh}
            >
              {loading ? '…' : '↻ Refresh'}
            </button>
            <button type="button" className="btn btn-xs" title="Close" onClick={onClose}>
              ✕
            </button>
          </div>
        </div>

        <div className="st-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                className={`btn btn-xs${filter === 'all' ? ' btn-primary' : ''}`}
                onClick={() => setFilter('all')}
              >
                All ({items.length})
              </button>
              <button
                type="button"
                className={`btn btn-xs${filter === 'constant' ? ' btn-primary' : ''}`}
                onClick={() => setFilter('constant')}
              >
                🔵 Constant ({constantCount})
              </button>
              <button
                type="button"
                className={`btn btn-xs${filter === 'keyword' ? ' btn-primary' : ''}`}
                onClick={() => setFilter('keyword')}
              >
                🟢 Keyword ({keywordCount})
              </button>
            </div>
            <span className="muted" style={{ fontSize: 11, marginLeft: 'auto' }}>
              Sorted by Insertion Order
            </span>
          </div>

          {visible.length === 0 ? (
            <div className="muted" style={{ padding: '14px 4px', textAlign: 'center' }}>
              {items.length === 0
                ? 'No World Info entries are currently active in the assembled context window.'
                : 'No active entries match this filter.'}
            </div>
          ) : (
            <div className="wi-active-list">
              {visible.map((entry) => {
                const rowId = `${entry.bookId}:${entry.entryKey}`;
                const busy = togglingKey === rowId;
                const posBadge = formatPositionBadge(entry.position, entry.depth, entry.outletName);
                const isVirtualTableDb = entry.bookId.startsWith('table-db-');
                return (
                  <div key={rowId} className="wi-active-row">
                    <div className="wi-active-main">
                      <div className="wi-active-title-row">
                        <span
                          className={`wi-dot ${entry.strategy === 'constant' ? 'blue' : 'green'}`}
                          title={entry.strategy === 'constant' ? 'Constant (always active)' : 'Keyword triggered'}
                        />
                        <strong className="wi-active-title" title={entry.comment}>
                          {entry.comment}
                        </strong>
                        <span className="badge wi-active-book" title={entry.bookName}>
                          {entry.isEmbeddedCard ? 'Card WI' : entry.bookName}
                        </span>
                      </div>
                      <div className="wi-active-meta">
                        <span className={`badge wi-strategy-pill ${entry.strategy}`}>
                          {entry.strategy === 'constant' ? '🔵 Constant' : '🟢 Keyword'}
                        </span>
                        {entry.strategy === 'keyword' && entry.matchedKeyword && (
                          <span
                            className="badge wi-trigger-chip"
                            title={`Triggered by keyword: ${entry.matchedKeyword}`}
                          >
                            matched: <code>{entry.matchedKeyword}</code>
                          </span>
                        )}
                        <span className="badge st-depth-badge">{posBadge}</span>
                        <span className="badge">Order {entry.order}</span>
                        <span className="badge">{formatTokenCount(entry.tokens)}</span>
                      </div>
                    </div>

                    <div className="wi-active-controls">
                      {!isVirtualTableDb && (
                        <>
                          <button
                            type="button"
                            className="btn btn-xs"
                            title="Jump to edit this World Info entry"
                            onClick={() => onJumpToEdit(entry)}
                          >
                            Edit
                          </button>
                          <label className="st-switch" title="Toggle this World Info entry on/off">
                            <input
                              type="checkbox"
                              checked={entry.enabled}
                              disabled={busy}
                              onChange={async (e) => {
                                setTogglingKey(rowId);
                                try {
                                  await onToggleEntry(entry, e.target.checked);
                                } finally {
                                  setTogglingKey(null);
                                }
                              }}
                            />
                            <span className="st-slider" />
                          </label>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
