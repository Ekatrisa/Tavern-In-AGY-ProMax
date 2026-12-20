import React, { useState } from 'react';
import type { LorebookSummaryLite } from './WorldInfoGlobalPanel';

interface Props {
  card: {
    id: string;
    name: string;
    hasEmbeddedLorebook: boolean;
    embeddedLorebookName?: string;
    embeddedLorebookCount: number;
    primaryLorebookId?: string;
    additionalLorebookIds?: string[];
  };
  lorebooks: LorebookSummaryLite[];
  onSaveLinks: (cardId: string, primaryLorebookId: string | null, additionalLorebookIds: string[]) => Promise<boolean>;
  onExtractCardLore: (cardId: string, linkAsPrimary: boolean) => Promise<boolean>;
  onClose: () => void;
}

export function CardLoreLinkModal({
  card,
  lorebooks,
  onSaveLinks,
  onExtractCardLore,
  onClose,
}: Props) {
  const [primaryId, setPrimaryId] = useState<string>(card.primaryLorebookId ?? '');
  const [additionalIds, setAdditionalIds] = useState<string[]>(card.additionalLorebookIds ?? []);
  const [saving, setSaving] = useState(false);
  const [extracting, setExtracting] = useState(false);

  const toggleAdditional = (id: string) => {
    setAdditionalIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="st-modal-backdrop" onClick={onClose}>
      <div className="st-modal-card" style={{ width: 'min(480px, 100%)' }} onClick={(e) => e.stopPropagation()}>
        <div className="st-modal-header">
          <div className="st-modal-title-wrap">
            <strong>🔗 Link World Info — {card.name}</strong>
            <span className="muted st-modal-subtitle">
              Linked Primary &amp; Additional books stack simultaneously with embedded card lore.
            </span>
          </div>
          <button type="button" className="btn btn-xs" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="st-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Embedded Card Lore extraction */}
          <div className="st-settings-panel" style={{ padding: '8px 10px' }}>
            <div className="row">
              <div>
                <strong style={{ fontSize: 12 }}>Embedded Card Lore</strong>
                <div className="muted" style={{ fontSize: 11 }}>
                  {card.hasEmbeddedLorebook
                    ? `${card.embeddedLorebookName || card.name} · ${card.embeddedLorebookCount} entries (always active)`
                    : 'This character card has no embedded character_book.'}
                </div>
              </div>
              {card.hasEmbeddedLorebook && (
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={extracting || saving}
                  title="Extract embedded card lore into a standalone editable World Info book"
                  onClick={async () => {
                    setExtracting(true);
                    try {
                      await onExtractCardLore(card.id, false);
                    } finally {
                      setExtracting(false);
                    }
                  }}
                >
                  {extracting ? 'Extracting…' : '📥 Import Card Lore'}
                </button>
              )}
            </div>
          </div>

          {/* Primary Lorebook */}
          <label className="st-setting-field">
            <span>Primary World Info (Lorebook)</span>
            <select
              className="input"
              value={primaryId}
              disabled={saving}
              onChange={(e) => {
                const next = e.target.value;
                setPrimaryId(next);
                if (next) setAdditionalIds((prev) => prev.filter((x) => x !== next));
              }}
            >
              <option value="">(None)</option>
              {lorebooks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.entryCount} entries)
                </option>
              ))}
            </select>
          </label>

          {/* Additional Lorebooks (unlimited stacking) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>
              Additional Linked World Info ({additionalIds.length} selected)
            </span>
            {lorebooks.length === 0 ? (
              <div className="muted" style={{ fontSize: 11.5 }}>
                Import standalone World Info JSON files in the World Info tab first.
              </div>
            ) : (
              <div className="wi-link-checklist">
                {lorebooks.map((b) => {
                  const isPrimary = b.id === primaryId;
                  const checked = additionalIds.includes(b.id);
                  return (
                    <label
                      key={b.id}
                      className="st-setting-check"
                      style={{ opacity: isPrimary ? 0.55 : 1 }}
                    >
                      <input
                        type="checkbox"
                        disabled={saving || isPrimary}
                        checked={checked || isPrimary}
                        onChange={() => toggleAdditional(b.id)}
                      />
                      <span>
                        {b.name} <span className="muted">({b.entryCount} entries{isPrimary ? ' · Primary' : ''})</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 6, marginTop: 4 }}>
            <button type="button" className="btn btn-xs" disabled={saving} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  const ok = await onSaveLinks(
                    card.id,
                    primaryId || null,
                    additionalIds.filter((id) => id !== primaryId),
                  );
                  if (ok) onClose();
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? 'Saving…' : 'Save Links'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
