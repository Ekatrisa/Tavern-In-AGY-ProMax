import React, { useCallback, useEffect, useId, useState } from 'react';
import { estimateTokens, formatTokenCount } from '../core/tokenizer';
import type { NativeWorldInfo } from './world-info';
import {
  EmbeddedWorldbookEntryEditor,
  formatPositionBadge,
  type WorldbookSnapshot,
} from './WorldbookEntryEditor';

export interface CardDetailsPayload {
  id: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMessage: string;
  alternateGreetings: string[];
  messageExample: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  creatorNotes: string;
  tags: string[];
  embeddedLorebookName?: string;
  embeddedLorebookEntries: Array<{
    uid: string;
    entryKey: string;
    comment: string;
    keys: string[];
    secondaryKeys: string[];
    constant: boolean;
    enabled: boolean;
    order: number;
    position: string;
    outletName?: string;
    depth?: number;
    tokens: number;
  }>;
}

interface Props {
  cardId: string;
  outletNames: string[];
  onClose: () => void;
  onLoadDetails: (cardId: string) => Promise<CardDetailsPayload | null>;
  onSaveFields: (payload: {
    cardId: string;
    name?: string;
    description?: string;
    personality?: string;
    scenario?: string;
    firstMessage?: string;
    alternateGreetings?: string[];
    messageExample?: string;
    systemPrompt?: string;
    postHistoryInstructions?: string;
    addLoreEntry?: { comment?: string; keys?: string[]; content?: string };
    deleteLoreEntryUid?: string;
  }) => Promise<CardDetailsPayload | null>;
  onToggleLoreEntry: (cardId: string, uid: string, entryKey: string, enabled: boolean) => Promise<void>;
  onReorderLoreEntries?: (cardId: string, orderedKeys: string[], movedKey?: string) => Promise<void>;
  onLoadEmbeddedEntry: (cardId: string, entryKey: string) => Promise<WorldbookSnapshot>;
  onSaveEmbeddedEntry: (
    cardId: string,
    cardName: string,
    entryKey: string,
    document: NativeWorldInfo,
    revision: string,
  ) => Promise<string>;
  onLinkLorebooks?: (cardId: string) => void;
}

type DrawerSection = 'profile' | 'greetings' | 'worldinfo';

export function CharacterCardEditor({
  cardId,
  outletNames,
  onClose,
  onLoadDetails,
  onSaveFields,
  onToggleLoreEntry,
  onReorderLoreEntries,
  onLoadEmbeddedEntry,
  onSaveEmbeddedEntry,
  onLinkLorebooks,
}: Props) {
  const embeddedEditorId = useId();
  const [section, setSection] = useState<DrawerSection>('profile');
  const [card, setCard] = useState<CardDetailsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');

  // Editable draft fields
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [personality, setPersonality] = useState('');
  const [scenario, setScenario] = useState('');
  const [firstMessage, setFirstMessage] = useState('');
  const [alternateGreetings, setAlternateGreetings] = useState<string[]>([]);
  const [messageExample, setMessageExample] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [postHistoryInstructions, setPostHistoryInstructions] = useState('');

  // Embedded World Info entry expansion
  const [editingEntryKey, setEditingEntryKey] = useState<string | null>(null);
  const [entryLocked, setEntryLocked] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);

  const hydrate = useCallback((next: CardDetailsPayload) => {
    setCard(next);
    setName(next.name);
    setDescription(next.description);
    setPersonality(next.personality);
    setScenario(next.scenario);
    setFirstMessage(next.firstMessage);
    setAlternateGreetings(next.alternateGreetings ?? []);
    setMessageExample(next.messageExample ?? '');
    setSystemPrompt(next.systemPrompt ?? '');
    setPostHistoryInstructions(next.postHistoryInstructions ?? '');
  }, []);

  const refreshDetails = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const loaded = await onLoadDetails(cardId);
      if (!loaded) throw new Error('Character card not found');
      hydrate(loaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cardId, onLoadDetails, hydrate]);

  useEffect(() => {
    void refreshDetails();
  }, [refreshDetails]);

  async function saveCard() {
    if (!card || saving) return;
    setSaving(true);
    setError('');
    setSavedMsg('');
    try {
      const updated = await onSaveFields({
        cardId: card.id,
        name,
        description,
        personality,
        scenario,
        firstMessage,
        alternateGreetings,
        messageExample,
        systemPrompt,
        postHistoryInstructions,
      });
      if (updated) {
        hydrate(updated);
        setSavedMsg('Saved character card changes.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleAddLoreEntry() {
    if (!card || saving) return;
    setSaving(true);
    setError('');
    try {
      const updated = await onSaveFields({
        cardId: card.id,
        addLoreEntry: { comment: 'New Entry', keys: [], content: '' },
      });
      if (updated) {
        hydrate(updated);
        const added = updated.embeddedLorebookEntries.at(-1);
        if (added) setEditingEntryKey(added.entryKey);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteLoreEntry(uid: string, entryKey: string) {
    if (!card || saving) return;
    setSaving(true);
    setError('');
    try {
      const updated = await onSaveFields({ cardId: card.id, deleteLoreEntryUid: uid });
      if (updated) {
        if (editingEntryKey === entryKey) setEditingEntryKey(null);
        hydrate(updated);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  const dirty = Boolean(
    card &&
      (name !== card.name ||
        description !== card.description ||
        personality !== card.personality ||
        scenario !== card.scenario ||
        firstMessage !== card.firstMessage ||
        messageExample !== (card.messageExample ?? '') ||
        systemPrompt !== (card.systemPrompt ?? '') ||
        postHistoryInstructions !== (card.postHistoryInstructions ?? '') ||
        JSON.stringify(alternateGreetings) !== JSON.stringify(card.alternateGreetings ?? [])),
  );

  return (
    <div className="st-drawer-backdrop" role="dialog" aria-modal="true" aria-label="Edit Character Card">
      <div className="st-drawer">
        <div className="st-drawer-header">
          <div style={{ minWidth: 0 }}>
            <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Edit Character: {card?.name ?? 'Loading…'}
            </strong>
            {card && (
              <span className="muted" style={{ fontSize: 11 }}>
                Def: {formatTokenCount(estimateTokens(description) + estimateTokens(personality) + estimateTokens(scenario))} · {1 + alternateGreetings.length} greeting(s) · {card.embeddedLorebookEntries.length} World Info
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
            {onLinkLorebooks && card && (
              <button
                type="button"
                className="btn btn-xs"
                title="Link Primary & Additional World Info lorebooks to this character"
                onClick={() => onLinkLorebooks(card.id)}
              >
                🔗 Link WI
              </button>
            )}
            {section !== 'worldinfo' && (
              <button
                type="button"
                className="btn btn-xs btn-primary"
                disabled={!dirty || saving || loading}
                onClick={() => void saveCard()}
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
            )}
            <button type="button" className="btn btn-xs" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div className="st-drawer-tabs">
          <button
            type="button"
            className={`btn btn-xs ${section === 'profile' ? 'btn-primary' : ''}`}
            onClick={() => setSection('profile')}
          >
            Character Defs
          </button>
          <button
            type="button"
            className={`btn btn-xs ${section === 'greetings' ? 'btn-primary' : ''}`}
            onClick={() => setSection('greetings')}
          >
            Greetings ({1 + alternateGreetings.length})
          </button>
          <button
            type="button"
            className={`btn btn-xs ${section === 'worldinfo' ? 'btn-primary' : ''}`}
            onClick={() => setSection('worldinfo')}
          >
            Embedded World Info ({card?.embeddedLorebookEntries.length ?? 0})
          </button>
        </div>

        <div className="st-drawer-body">
          {loading && <div className="muted">Loading character card…</div>}
          {error && <div className="worldbook-feedback" role="alert">{error}</div>}
          {savedMsg && <div className="muted" role="status">{savedMsg}</div>}

          {!loading && card && section === 'profile' && (
            <div className="st-drawer-fields">
              <label className="st-setting-field">
                <span>Name</span>
                <input
                  className="input"
                  value={name}
                  onChange={(e) => { setName(e.target.value); setSavedMsg(''); }}
                />
              </label>
              <label className="st-setting-field">
                <span className="row">
                  <span>Description</span>
                  <span className="muted">{formatTokenCount(estimateTokens(description))}</span>
                </span>
                <textarea
                  className="textarea"
                  style={{ minHeight: 140 }}
                  value={description}
                  onChange={(e) => { setDescription(e.target.value); setSavedMsg(''); }}
                />
              </label>
              <label className="st-setting-field">
                <span className="row">
                  <span>Personality</span>
                  <span className="muted">{formatTokenCount(estimateTokens(personality))}</span>
                </span>
                <textarea
                  className="textarea"
                  style={{ minHeight: 80 }}
                  value={personality}
                  onChange={(e) => { setPersonality(e.target.value); setSavedMsg(''); }}
                />
              </label>
              <label className="st-setting-field">
                <span className="row">
                  <span>Scenario</span>
                  <span className="muted">{formatTokenCount(estimateTokens(scenario))}</span>
                </span>
                <textarea
                  className="textarea"
                  style={{ minHeight: 80 }}
                  value={scenario}
                  onChange={(e) => { setScenario(e.target.value); setSavedMsg(''); }}
                />
              </label>
              <label className="st-setting-field">
                <span className="row">
                  <span>Example Messages</span>
                  <span className="muted">{formatTokenCount(estimateTokens(messageExample))}</span>
                </span>
                <textarea
                  className="textarea"
                  style={{ minHeight: 80 }}
                  value={messageExample}
                  onChange={(e) => { setMessageExample(e.target.value); setSavedMsg(''); }}
                />
              </label>
              <details>
                <summary className="muted" style={{ cursor: 'pointer', fontSize: 12 }}>
                  Advanced Overrides (System Prompt / Post-History Instructions)
                </summary>
                <div className="st-drawer-fields" style={{ marginTop: 6 }}>
                  <label className="st-setting-field">
                    <span>Main / System Prompt Override</span>
                    <textarea
                      className="textarea"
                      style={{ minHeight: 70 }}
                      value={systemPrompt}
                      onChange={(e) => { setSystemPrompt(e.target.value); setSavedMsg(''); }}
                    />
                  </label>
                  <label className="st-setting-field">
                    <span>Post-History Instructions</span>
                    <textarea
                      className="textarea"
                      style={{ minHeight: 70 }}
                      value={postHistoryInstructions}
                      onChange={(e) => { setPostHistoryInstructions(e.target.value); setSavedMsg(''); }}
                    />
                  </label>
                </div>
              </details>
            </div>
          )}

          {!loading && card && section === 'greetings' && (
            <div className="st-drawer-fields">
              <label className="st-setting-field">
                <span className="row">
                  <strong>First Message (#0 · Greeting 1)</strong>
                  <span className="muted">{formatTokenCount(estimateTokens(firstMessage))}</span>
                </span>
                <textarea
                  className="textarea"
                  style={{ minHeight: 130 }}
                  value={firstMessage}
                  onChange={(e) => { setFirstMessage(e.target.value); setSavedMsg(''); }}
                />
              </label>

              <div className="row" style={{ marginTop: 4 }}>
                <strong style={{ fontSize: 12.5 }}>Alternate Greetings ({alternateGreetings.length})</strong>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  onClick={() => {
                    setAlternateGreetings((prev) => [...prev, '']);
                    setSavedMsg('');
                  }}
                >
                  + Add Alternate Greeting
                </button>
              </div>

              {alternateGreetings.length === 0 && (
                <div className="muted">No alternate greetings yet. Click "+ Add Alternate Greeting" to create one.</div>
              )}

              {alternateGreetings.map((greeting, idx) => (
                <div key={idx} className="st-alt-greeting-box">
                  <div className="row">
                    <span className="muted">
                      Alternate Greeting #{idx + 1} (Greeting {idx + 2}) · {formatTokenCount(estimateTokens(greeting))}
                    </span>
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      onClick={() => {
                        setAlternateGreetings((prev) => prev.filter((_, i) => i !== idx));
                        setSavedMsg('');
                      }}
                    >
                      Remove
                    </button>
                  </div>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 100 }}
                    value={greeting}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAlternateGreetings((prev) => prev.map((g, i) => (i === idx ? val : g)));
                      setSavedMsg('');
                    }}
                  />
                </div>
              ))}
            </div>
          )}

          {!loading && card && section === 'worldinfo' && (
            <div className="st-drawer-fields">
              <div className="row">
                <strong style={{ fontSize: 12.5 }}>
                  {card.embeddedLorebookName || `${card.name} Lorebook`}
                </strong>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  disabled={saving || entryLocked}
                  onClick={() => void handleAddLoreEntry()}
                >
                  + Add Entry
                </button>
              </div>

              {card.embeddedLorebookEntries.length === 0 && (
                <div className="muted">No embedded World Info entries yet. Click "+ Add Entry" to create one.</div>
              )}

              <div className="st-prompt-list">
                {card.embeddedLorebookEntries.map((entry) => {
                  const selected = editingEntryKey === entry.entryKey;
                  const canDrag = Boolean(onReorderLoreEntries) && !editingEntryKey && !entryLocked && !saving;
                  const isDropTarget = dropKey === entry.entryKey && dragKey !== entry.entryKey;
                  const title = entry.comment || `Entry #${entry.uid}`;
                  const dotClass = !entry.enabled ? 'wi-dot off' : entry.constant ? 'wi-dot blue' : 'wi-dot green';
                  const posLabel = formatPositionBadge(entry.position, entry.depth, entry.outletName);
                  return (
                    <div
                      key={entry.entryKey}
                      draggable={canDrag}
                      onDragStart={(e) => {
                        if (!canDrag) return;
                        setDragKey(entry.entryKey);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragOver={(e) => {
                        if (!canDrag) return;
                        e.preventDefault();
                        setDropKey(entry.entryKey);
                      }}
                      onDragLeave={() => {
                        if (dropKey === entry.entryKey) setDropKey(null);
                      }}
                      onDrop={async (e) => {
                        e.preventDefault();
                        const fromKey = dragKey;
                        setDragKey(null);
                        setDropKey(null);
                        if (!fromKey || fromKey === entry.entryKey || !onReorderLoreEntries) return;
                        const keys = card.embeddedLorebookEntries.map((x) => x.entryKey);
                        const fromIdx = keys.indexOf(fromKey);
                        const toIdx = keys.indexOf(entry.entryKey);
                        if (fromIdx < 0 || toIdx < 0) return;
                        const next = [...keys];
                        const [moved] = next.splice(fromIdx, 1);
                        next.splice(toIdx, 0, moved);
                        await onReorderLoreEntries(card.id, next, fromKey);
                        await refreshDetails();
                      }}
                      onDragEnd={() => {
                        setDragKey(null);
                        setDropKey(null);
                      }}
                    >
                      <div className={`st-prompt-row${entry.enabled ? '' : ' disabled'}${isDropTarget ? ' st-drop-target' : ''}`}>
                        <button
                          type="button"
                          className="st-prompt-left worldbook-disclosure"
                          disabled={entryLocked && !selected}
                          onClick={() => setEditingEntryKey(selected ? null : entry.entryKey)}
                        >
                          {canDrag && <span className="st-drag-handle" title="Drag to reorder">⋮⋮</span>}
                          <span className={dotClass} title={!entry.enabled ? 'Disabled' : entry.constant ? 'Constant (Blue)' : 'Keyword (Green)'} />
                          <span className="worldbook-disclosure-text">
                            <span className="st-prompt-name" title={title}>{title}</span>
                          </span>
                        </button>
                        <div className="st-prompt-right" style={{ gap: 5 }}>
                          <span className="badge">{posLabel}</span>
                          <span className="badge st-wi-tok">{formatTokenCount(entry.tokens)}</span>
                          <label className="st-switch">
                            <input
                              type="checkbox"
                              checked={entry.enabled}
                              disabled={selected}
                              onChange={async (e) => {
                                await onToggleLoreEntry(card.id, entry.uid, entry.entryKey, e.target.checked);
                                await refreshDetails();
                              }}
                            />
                            <span className="st-slider" />
                          </label>
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            disabled={saving || entryLocked}
                            onClick={() => void handleDeleteLoreEntry(entry.uid, entry.entryKey)}
                          >
                            Del
                          </button>
                        </div>
                      </div>
                      {selected && (
                        <EmbeddedWorldbookEntryEditor
                          key={`${card.id}:${entry.entryKey}`}
                          id={embeddedEditorId}
                          entryKey={entry.entryKey}
                          outletNames={outletNames}
                          load={() => onLoadEmbeddedEntry(card.id, entry.entryKey)}
                          save={async (doc, rev) => {
                            const nextRev = await onSaveEmbeddedEntry(card.id, card.name, entry.entryKey, doc, rev);
                            await refreshDetails();
                            return nextRev;
                          }}
                          onClose={() => setEditingEntryKey(null)}
                          onDraftStateChange={setEntryLocked}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
