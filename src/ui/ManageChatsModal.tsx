import React, { useState } from 'react';
import type { LorebookSummaryLite } from './WorldInfoGlobalPanel';

export interface ManageChatSlotItem {
  slotId: string;
  storyKey: string;
  label: string;
  name?: string;
  parentSlotId?: string;
  forkMessageId?: number;
  turnCount: number;
  updatedAt: string;
}

interface Props {
  cardName: string;
  slots: ManageChatSlotItem[];
  activeSlotId: string;
  lorebooks: LorebookSummaryLite[];
  activeChatLorebookIds: string[];
  busy?: boolean;
  onSwitch: (slotId: string) => Promise<void>;
  onRename: (slotId: string, name: string) => Promise<void>;
  onDelete: (slotId: string) => Promise<void>;
  onNewChat: () => Promise<void>;
  onUploadJsonl: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onBrowsePcJsonl: () => Promise<void>;
  onExportChat: (format: 'jsonl' | 'md') => Promise<void>;
  onOpenExportsFolder: () => Promise<void>;
  onUpdateChatLorebooks: (ids: string[]) => Promise<void>;
  onClose: () => void;
}

export function ManageChatsModal({
  cardName,
  slots,
  activeSlotId,
  lorebooks,
  activeChatLorebookIds,
  busy,
  onSwitch,
  onRename,
  onDelete,
  onNewChat,
  onUploadJsonl,
  onBrowsePcJsonl,
  onExportChat,
  onOpenExportsFolder,
  onUpdateChatLorebooks,
  onClose,
}: Props) {
  const [renamingSlotId, setRenamingSlotId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteSlot, setConfirmDeleteSlot] = useState<string | null>(null);

  return (
    <div className="st-modal-backdrop" onClick={onClose}>
      <div className="st-modal-card st-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="st-modal-header">
          <div className="st-modal-title-wrap">
            <strong>📂 Manage Chat Files — {cardName}</strong>
            <span className="muted st-modal-subtitle">
              {slots.length} saved {slots.length === 1 ? 'chat / branch' : 'chats / branches'}
            </span>
          </div>
          <button type="button" className="btn btn-xs" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="st-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* Actions bar: New, Import (PC Disk + Browser Chunked), Export (.jsonl / .md) */}
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={busy}
              onClick={() => void onNewChat()}
            >
              + Start New Chat
            </button>
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy}
              title="Open Windows native file dialog to import huge .jsonl chats (50MB–200MB+) directly from PC disk"
              onClick={() => void onBrowsePcJsonl()}
            >
              🖥️ Browse PC File (.jsonl)
            </button>
            <label
              className={`btn btn-xs${busy ? ' is-disabled' : ''}`}
              title="Upload a SillyTavern .jsonl file via chunked streaming (no byte limit)"
            >
              + Upload .jsonl
              <input
                type="file"
                accept=".jsonl,application/x-ndjson,text/plain"
                disabled={busy}
                hidden
                onChange={onUploadJsonl}
              />
            </label>
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy}
              onClick={() => void onExportChat('jsonl')}
            >
              💾 Export .jsonl
            </button>
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy}
              onClick={() => void onExportChat('md')}
            >
              📝 Export .md
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => void onOpenExportsFolder()}
            >
              📂 Exports Folder
            </button>
          </div>

          {/* Saved Chats / Branches list */}
          <div className="manage-chat-list">
            {slots.map((slot) => {
              const isActive = slot.slotId === activeSlotId;
              const isRenaming = renamingSlotId === slot.slotId;
              const displayName = slot.name || (slot.slotId === 'default' ? 'Main Chat (Branch 1)' : slot.label);
              return (
                <div
                  key={slot.slotId}
                  className={`manage-chat-row${isActive ? ' is-active' : ''}`}
                >
                  <div className="manage-chat-main">
                    {isRenaming ? (
                      <form
                        style={{ display: 'flex', gap: 4, alignItems: 'center', width: '100%' }}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!renameDraft.trim()) return;
                          await onRename(slot.slotId, renameDraft.trim());
                          setRenamingSlotId(null);
                        }}
                      >
                        <input
                          className="input"
                          style={{ flex: 1, padding: '2px 6px', fontSize: 12 }}
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setRenamingSlotId(null);
                          }}
                        />
                        <button type="submit" className="btn btn-xs btn-primary">
                          Save
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() => setRenamingSlotId(null)}
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <>
                        <div className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
                          <strong style={{ fontSize: 12.5 }}>{displayName}</strong>
                          {isActive && <span className="badge">Active</span>}
                          {slot.forkMessageId !== undefined && (
                            <span className="badge">🔀 from #{slot.forkMessageId}</span>
                          )}
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {slot.turnCount} {slot.turnCount === 1 ? 'turn' : 'turns'}
                          {slot.updatedAt ? ` · Updated ${new Date(slot.updatedAt).toLocaleString()}` : ''}
                        </div>
                      </>
                    )}
                  </div>

                  {!isRenaming && (
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexShrink: 0 }}>
                      {!isActive && (
                        <button
                          type="button"
                          className="btn btn-xs btn-primary"
                          disabled={busy}
                          onClick={() => void onSwitch(slot.slotId)}
                        >
                          Switch
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={busy}
                        title="Rename this chat/branch"
                        onClick={() => {
                          setRenamingSlotId(slot.slotId);
                          setRenameDraft(slot.name || displayName);
                        }}
                      >
                        Rename
                      </button>
                      {slots.length > 1 && (
                        confirmDeleteSlot === slot.slotId ? (
                          <span className="st-del-confirm">
                            <button
                              type="button"
                              className="btn btn-xs btn-danger"
                              disabled={busy}
                              onClick={async () => {
                                setConfirmDeleteSlot(null);
                                await onDelete(slot.slotId);
                              }}
                            >
                              Del?
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs"
                              onClick={() => setConfirmDeleteSlot(null)}
                            >
                              No
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            disabled={busy}
                            onClick={() => setConfirmDeleteSlot(slot.slotId)}
                          >
                            Del
                          </button>
                        )
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Optional Extra Lorebooks Linked to Active Chat / Branch */}
          {lorebooks.length > 0 && (
            <div className="st-settings-panel" style={{ padding: '8px 10px' }}>
              <strong style={{ fontSize: 12 }}>📚 Extra World Info Linked to Active Chat</strong>
              <span className="muted" style={{ fontSize: 11 }}>
                Optional standalone lorebooks active only for this chat branch (in addition to Character &amp; Global books).
              </span>
              <div className="wi-multiselect-chips">
                {lorebooks.map((book) => {
                  const active = activeChatLorebookIds.includes(book.id);
                  return (
                    <button
                      key={`mc-${book.id}`}
                      type="button"
                      className={`card-tag-chip${active ? ' active' : ''}`}
                      disabled={busy}
                      onClick={() => {
                        const next = active
                          ? activeChatLorebookIds.filter((id) => id !== book.id)
                          : [...activeChatLorebookIds, book.id];
                        void onUpdateChatLorebooks(next);
                      }}
                    >
                      {active ? '✓ ' : '+ '}
                      {book.name} ({book.entryCount})
                    </button>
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
