import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { batchCardAvatars, getCardLibraryPage, indexCardLibrary, parseCardLibraryPageInput, CardAvatarCache, type CardLibraryEntry } from '../core/card-library';
import { ActionPopover } from './ActionPopover';

interface LibraryCard extends CardLibraryEntry {
  avatarDataUrl?: string;
  avatarSize?: number;
  scenario: string;
  hasEmbeddedLorebook: boolean;
  embeddedLorebookCount: number;
  primaryLorebookId?: string;
  additionalLorebookIds?: string[];
}

interface Props {
  cards: readonly LibraryCard[];
  activeId?: string | null;
  avatarRefresh: number;
  activateDisabled: boolean;
  deleteDisabled: boolean;
  onSelect: (id: string | null) => void;
  onEdit?: (id: string) => void;
  onDelete: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onExportCard?: (id: string, format: 'json' | 'png') => void;
  onChangeAvatar?: (id: string, file: File) => void;
  onLinkLorebooks?: (id: string) => void;
  onExtractCardLore?: (id: string) => void;
  requestFavorites: (change?: { id: string; favorite: boolean }, signal?: AbortSignal) => Promise<string[]>;
  loadAvatars: (ids: string[], signal: AbortSignal) => Promise<Array<{ id: string; dataUrl: string }>>;
}

export function CharacterCardLibrary({
  cards,
  activeId,
  avatarRefresh,
  activateDisabled,
  deleteDisabled,
  onSelect,
  onEdit,
  onDelete,
  onDuplicate,
  onExportCard,
  onChangeAvatar,
  onLinkLorebooks,
  onExtractCardLore,
  loadAvatars,
  requestFavorites,
}: Props) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const pendingAvatarCardId = useRef<string | null>(null);
  const [favoriteIds, setFavoriteIds] = useState<ReadonlySet<string> | null>(null);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [favoriteError, setFavoriteError] = useState<'read' | 'write' | null>(null);
  const [favoriteRetry, setFavoriteRetry] = useState(0);
  const favoriteWriting = useRef(false);
  const favoriteSequence = useRef(0);
  const previousActive = useRef(activeId);
  const [requestedPage, setRequestedPage] = useState(0);
  const [pageInput, setPageInput] = useState('1');
  const [avatars, setAvatars] = useState<ReadonlyMap<string, string>>(() => new Map());
  const avatarCache = useRef(new CardAvatarCache());
  const refreshedAt = useRef(avatarRefresh);
  const previousQuery = useRef(query);
  const isComposing = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLElement>(null);
  const searchId = useId();
  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of cards) {
      for (const raw of c.tags ?? []) {
        const tag = raw.trim();
        if (!tag) continue;
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [cards]);
  const tagFilteredCards = useMemo(() => {
    if (!selectedTag) return cards;
    const needle = selectedTag.toLowerCase();
    return cards.filter((c) => (c.tags ?? []).some((t) => t.trim().toLowerCase() === needle));
  }, [cards, selectedTag]);
  const index = useMemo(() => indexCardLibrary(tagFilteredCards, activeId), [tagFilteredCards, activeId]);
  const favoriteCount = useMemo(
    () => tagFilteredCards.reduce((count, card) => count + (favoriteIds?.has(card.id) ? 1 : 0), 0),
    [tagFilteredCards, favoriteIds],
  );
  const { cards: visibleCards, count, page, pageCount, firstId } = useMemo(
    () => getCardLibraryPage(index, query, requestedPage, onlyFavorites ? favoriteIds ?? undefined : undefined),
    [index, query, requestedPage, onlyFavorites, favoriteIds],
  );
  const hasCards = cards.length > 0;

  useEffect(() => {
    if (!hasCards || favoriteWriting.current) return;
    const controller = new AbortController();
    let settled = false;
    const seq = ++favoriteSequence.current;
    void requestFavorites(undefined, controller.signal).then((ids) => {
      if (!controller.signal.aborted && seq === favoriteSequence.current) {
        setFavoriteIds(new Set(ids));
        setFavoriteError(null);
      }
    }).catch(() => {
      if (!controller.signal.aborted && seq === favoriteSequence.current) setFavoriteError('read');
    }).finally(() => {
      settled = true;
    });
    return () => { if (!settled) controller.abort(); };
  }, [hasCards, avatarRefresh, favoriteRetry, requestFavorites]);

  // Activating on a later page moves the card to page one. Keep the current
  // page if a change from elsewhere is not in the current search/filter.
  useEffect(() => {
    const changed = previousActive.current !== activeId;
    previousActive.current = activeId;
    if (changed && activeId && activeId === firstId) setRequestedPage(0);
  }, [activeId, firstId]);

  // Survives unrelated app refreshes; only reruns when the visible subset changes.
  const avatarKey = JSON.stringify(visibleCards
    .filter((card) => !card.avatarDataUrl && Boolean(card.avatarSize))
    .map((card) => ({ id: card.id, size: card.avatarSize! })));

  // Removing the last row on a page must not strand the user on an empty page.
  useEffect(() => {
    if (page !== requestedPage) setRequestedPage(page);
  }, [page, requestedPage]);

  useEffect(() => {
    setPageInput(String(page + 1));
  }, [page]);

  useEffect(() => {
    avatarCache.current.retain(new Set(cards.map(({ id }) => id)));
  }, [cards]);

  useEffect(() => {
    const cache = avatarCache.current;
    if (refreshedAt.current !== avatarRefresh) {
      refreshedAt.current = avatarRefresh;
      cache.clear();
    }

    const entries = JSON.parse(avatarKey) as Array<{ id: string; size: number }>;
    const ready = new Map<string, string>();
    const missing = entries.filter(({ id, size }) => {
      const dataUrl = cache.get(id, size);
      if (dataUrl) ready.set(id, dataUrl);
      return !dataUrl;
    });
    setAvatars(ready);
    const batches = batchCardAvatars(missing);
    const debounceMs = previousQuery.current === query ? 0 : 120;
    previousQuery.current = query;
    if (!batches.length) return;

    let disposed = false;
    let inFlight: AbortController | undefined;
    const timer = window.setTimeout(async () => {
      for (const batch of batches) {
        if (disposed) return;
        const controller = new AbortController();
        inFlight = controller;
        try {
          const result = await loadAvatars(batch, controller.signal);
          if (disposed) return;
          const wanted = new Set(batch);
          const received = result.filter(({ id }) => wanted.has(id));
          for (const { id, dataUrl } of received) cache.set(id, dataUrl);
          if (received.length) {
            setAvatars((prev) => {
              const next = new Map(prev);
              for (const { id, dataUrl } of received) next.set(id, dataUrl);
              return next;
            });
          }
        } catch {
          // Cards remain usable; revisiting the page or refreshing can retry covers.
        } finally {
          inFlight = undefined;
        }
      }
    }, debounceMs);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      inFlight?.abort();
    };
  }, [avatarKey, avatarRefresh, loadAvatars, query]);

  function applySearch(value: string) {
    setQuery(value);
    setRequestedPage(0);
  }

  function setFavoriteFilter(next: boolean) {
    setOnlyFavorites(next);
    setRequestedPage(0);
  }

  function goToPage(nextPage: number, fromBottom: boolean) {
    setRequestedPage(nextPage);
    setPageInput(String(nextPage + 1));
    if (fromBottom) libraryRef.current?.scrollIntoView({ block: 'nearest' });
  }

  function commitPageJump(fromBottom: boolean) {
    const parsed = parseCardLibraryPageInput(pageInput, pageCount);
    if (parsed === null) {
      setPageInput(String(page + 1));
      return;
    }
    goToPage(parsed, fromBottom);
  }

  function renderPagination(position: 'top' | 'bottom') {
    const fromBottom = position === 'bottom';
    return (
      <nav aria-label={fromBottom ? 'Character cards bottom pagination' : 'Character cards pagination'}>
        <button type="button" className="btn" disabled={page === 0} onClick={() => goToPage(page - 1, fromBottom)}>Prev</button>
        <form
          className="character-library-jump"
          onSubmit={(e) => {
            e.preventDefault();
            commitPageJump(fromBottom);
          }}
        >
          <span className="muted">Page</span>
          <input
            type="text"
            inputMode="numeric"
            className="input character-library-page-input"
            value={pageInput}
            aria-label={fromBottom ? 'Bottom jump to page' : 'Jump to page'}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setPageInput(e.currentTarget.value)}
          />
          <span className="muted" aria-live="polite">/ {pageCount}</span>
          <button type="submit" className="btn">Go</button>
        </form>
        <button type="button" className="btn" disabled={page + 1 === pageCount} onClick={() => goToPage(page + 1, fromBottom)}>Next</button>
      </nav>
    );
  }

  async function toggleFavorite(id: string) {
    if (favoriteWriting.current || !favoriteIds) return;
    favoriteWriting.current = true;
    favoriteSequence.current++;
    setFavoriteBusy(true);
    setFavoriteError(null);
    try {
      setFavoriteIds(new Set(await requestFavorites({ id, favorite: !favoriteIds.has(id) })));
    } catch {
      setFavoriteError('write');
    } finally {
      favoriteWriting.current = false;
      setFavoriteBusy(false);
    }
  }

  if (!cards.length) return <div className="muted">No character cards imported yet. Click "+ Import" above to load a standard PNG/JSON character card.</div>;

  return (
    <section ref={libraryRef} className="character-library" aria-label="Character Cards">
      <div className="character-library-search" role="search">
        <label htmlFor={searchId}>Search Character Cards</label>
        <div className="character-library-input">
          <input id={searchId} ref={search} type="search" className="input" value={input}
            placeholder="Search by name or tag" autoComplete="off"
            onCompositionStart={() => { isComposing.current = true; }}
            onCompositionEnd={(e) => {
              isComposing.current = false;
              setInput(e.currentTarget.value);
              applySearch(e.currentTarget.value);
            }}
            onChange={(e) => {
              const value = e.currentTarget.value;
              setInput(value);
              if (!isComposing.current) applySearch(value);
            }}
          />
          {input && (
            <button type="button" className="btn" onClick={() => {
              isComposing.current = false;
              setInput('');
              applySearch('');
              search.current?.focus();
            }}>Clear</button>
          )}
        </div>
      </div>

      <div className="character-library-tabs" role="group" aria-label="Filter Favorite Character Cards">
        <button type="button" className="btn" aria-pressed={!onlyFavorites} onClick={() => setFavoriteFilter(false)}>All</button>
        <button type="button" className="btn" disabled={favoriteIds === null} aria-pressed={onlyFavorites}
          onClick={() => setFavoriteFilter(true)}>Favorites{favoriteIds && ` · ${favoriteCount}`}</button>
      </div>
      {allTags.length > 0 && (
        <div className="card-tag-bar" role="group" aria-label="Filter by Tag">
          <button
            type="button"
            className={`card-tag-chip${selectedTag === null ? ' active' : ''}`}
            onClick={() => {
              setSelectedTag(null);
              setRequestedPage(0);
            }}
          >
            All Tags
          </button>
          {allTags.slice(0, 24).map(([tag, tagCount]) => (
            <button
              key={tag}
              type="button"
              className={`card-tag-chip${selectedTag === tag ? ' active' : ''}`}
              onClick={() => {
                setSelectedTag((prev) => (prev === tag ? null : tag));
                setRequestedPage(0);
              }}
            >
              #{tag} <span className="muted">{tagCount}</span>
            </button>
          ))}
        </div>
      )}
      <input
        ref={avatarInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          const targetId = pendingAvatarCardId.current;
          e.target.value = '';
          pendingAvatarCardId.current = null;
          if (file && targetId && onChangeAvatar) {
            onChangeAvatar(targetId, file);
          }
        }}
      />
      {favoriteError && (
        <div className="character-library-favorite-error" role="status">
          <span className="muted">{favoriteError === 'read' ? 'Failed to load favorites.' : 'Could not save favorite. Click the star to retry.'}</span>
          {favoriteError === 'read' && <button type="button" className="btn" onClick={() => setFavoriteRetry((n) => n + 1)}>Retry</button>}
        </div>
      )}

      <div className="character-library-nav">
        <span className="muted" role="status">
          {query.trim() ? `Found ${count} / ${onlyFavorites ? favoriteCount : cards.length}`
            : onlyFavorites ? `${favoriteCount} favorited` : `${cards.length} total`}
        </span>
        {pageCount > 1 && renderPagination('top')}
      </div>

      {count ? (
        <>
          <ul className="character-library-list">
            {visibleCards.map((card) => {
              const isActive = activeId === card.id;
              const isFavorite = favoriteIds?.has(card.id) ?? false;
              const avatar = card.avatarDataUrl ?? avatars.get(card.id);
              return (
                <li key={card.id} className="character-library-card" aria-current={isActive || undefined}>
                  <div className="character-library-cover" aria-hidden="true">
                    <span>{Array.from(card.name.trim())[0] || '·'}</span>
                    {avatar && <img className="avatar" src={avatar} alt="" decoding="async" />}
                  </div>
                  <div className="character-library-info">
                    <strong title={card.name}>{card.name}</strong>
                    {card.scenario && <div className="muted character-library-scenario" title={card.scenario}>Scenario: {card.scenario}</div>}
                    <div className="muted">
                      {card.hasEmbeddedLorebook ? `Embedded WI (${card.embeddedLorebookCount})` : 'No embedded WI'}
                      {(card.primaryLorebookId || (card.additionalLorebookIds?.length ?? 0) > 0) &&
                        ` · ${(card.primaryLorebookId ? 1 : 0) + (card.additionalLorebookIds?.length ?? 0)} linked`}
                    </div>
                  </div>
                  <div className="character-library-actions">
                    <button type="button" className="btn character-library-star"
                      disabled={favoriteBusy || favoriteIds === null} aria-pressed={isFavorite}
                      aria-label={`${isFavorite ? 'Remove favorite' : 'Favorite'} ${card.name}`}
                      title={isFavorite ? 'Remove from favorites' : 'Add to favorites'} onClick={() => void toggleFavorite(card.id)}>
                      {isFavorite ? '★' : '☆'}
                    </button>
                    <button type="button" className={`btn ${isActive ? 'btn-primary' : ''}`}
                      disabled={activateDisabled} aria-pressed={isActive} onClick={() => onSelect(isActive ? null : card.id)}>
                      {isActive ? 'Active' : 'Select'}
                    </button>
                    {onEdit && (
                      <button type="button" className="btn"
                        aria-label={`Edit ${card.name}`} title="View / Edit character card"
                        onClick={() => onEdit(card.id)}>
                        Edit
                      </button>
                    )}
                    {confirmDeleteId === card.id ? (
                      <span className="st-del-confirm">
                        <button
                          type="button"
                          className="btn btn-xs btn-danger"
                          disabled={deleteDisabled || favoriteBusy}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            onDelete(card.id);
                          }}
                        >
                          Del?
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          No
                        </button>
                      </span>
                    ) : (
                      <ActionPopover
                        triggerTitle={`Manage ${card.name}`}
                        triggerClassName="btn st-more-btn"
                        items={[
                          ...(onLinkLorebooks
                            ? [
                                {
                                  id: 'link-wi',
                                  icon: '🔗',
                                  label: 'Link to World Info',
                                  onClick: () => onLinkLorebooks(card.id),
                                },
                              ]
                            : []),
                          ...(onExtractCardLore && card.hasEmbeddedLorebook
                            ? [
                                {
                                  id: 'extract-wi',
                                  icon: '📥',
                                  label: 'Import Card Lore',
                                  onClick: () => onExtractCardLore(card.id),
                                },
                              ]
                            : []),
                          ...(onChangeAvatar
                            ? [
                                {
                                  id: 'avatar',
                                  icon: '🖼️',
                                  label: 'Upload / Replace Avatar',
                                  onClick: () => {
                                    pendingAvatarCardId.current = card.id;
                                    avatarInputRef.current?.click();
                                  },
                                },
                              ]
                            : []),
                          ...(onDuplicate
                            ? [
                                {
                                  id: 'duplicate',
                                  icon: '📄',
                                  label: 'Duplicate Card',
                                  onClick: () => onDuplicate(card.id),
                                },
                              ]
                            : []),
                          ...(onExportCard
                            ? [
                                {
                                  id: 'export-json',
                                  icon: '💾',
                                  label: 'Export Card (.json)',
                                  dividerBefore: true,
                                  onClick: () => onExportCard(card.id, 'json'),
                                },
                                {
                                  id: 'export-png',
                                  icon: '🖼️',
                                  label: 'Export Card (V2 .png)',
                                  onClick: () => onExportCard(card.id, 'png'),
                                },
                              ]
                            : []),
                          {
                            id: 'delete',
                            icon: '🗑️',
                            label: 'Delete Card',
                            danger: true,
                            dividerBefore: true,
                            disabled: deleteDisabled || favoriteBusy,
                            onClick: () => setConfirmDeleteId(card.id),
                          },
                        ]}
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {pageCount > 1 && (
            <div className="character-library-nav character-library-nav-bottom">
              {renderPagination('bottom')}
            </div>
          )}
        </>
      ) : (
        <div className="muted character-library-empty">
          {onlyFavorites && !query.trim() ? 'No favorite character cards yet. Switch to "All" and click ☆ to favorite one.' : 'No matching character cards. Try another name or tag.'}
        </div>
      )}
    </section>
  );
}
