import React, { useEffect, useState } from 'react';
import {
  resolveImBridgeConfig,
  type ImBridgeConfig,
  type ImDiscordDisplayStyle,
  type ImInboundMode,
  type ImOutputContentMode,
  type ImProvider,
  type ImStatsDetailLevel,
} from '../core/types';

export interface ImBridgeStatusSummary {
  hasTelegramToken: boolean;
  hasFeishuSecret: boolean;
  hasDiscordToken: boolean;
  hasMatrixToken: boolean;
  activeRpConversationId: string | null;
  sidecarOnline: boolean;
  relayOnline: boolean;
  effectiveOwner: 'sidecar' | 'relay' | 'none';
  pendingQueueLength: number;
  connectionState: 'idle' | 'connecting' | 'connected' | 'error';
  connectionError?: string;
  lastInboundAt?: number;
  lastInboundPreview?: string;
  lastOutboundAt?: number;
  lastOutboundStatus?: 'ok' | 'error' | 'skipped';
  lastOutboundDetail?: string;
  lastOutboundTurnId?: string;
  lastOutboundChunks?: number;
}

interface ImBridgeSettingsProps {
  config?: ImBridgeConfig;
  status?: ImBridgeStatusSummary;
  onSave: (payload: {
    imBridge?: Partial<ImBridgeConfig>;
    telegramBotToken?: string;
    clearTelegramBotToken?: boolean;
    feishuAppSecret?: string;
    clearFeishuAppSecret?: boolean;
    discordBotToken?: string;
    clearDiscordBotToken?: boolean;
    matrixAccessToken?: string;
    clearMatrixAccessToken?: boolean;
  }) => Promise<void>;
  onTestSend: () => Promise<void>;
}

const SIDECAR_CONFIG_SNIPPET = `{
  "sidecars": {
    "tavern-in-agy/im-bridge": {
      "enabled": true
    }
  }
}`;

function formatTime(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString();
  } catch {
    return '';
  }
}

export function ImBridgeSettings({
  config: rawConfig,
  status,
  onSave,
  onTestSend,
}: ImBridgeSettingsProps) {
  const cfg = resolveImBridgeConfig(rawConfig);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  // Local text drafts for fields edited by typing
  const [tgBaseUrl, setTgBaseUrl] = useState(cfg.telegram.apiBaseUrl);
  const [tgDefaultChatId, setTgDefaultChatId] = useState(cfg.telegram.defaultChatId);
  const [tgAllowedIds, setTgAllowedIds] = useState(cfg.telegram.allowedChatIds.join(', '));
  const [tgTokenDraft, setTgTokenDraft] = useState('');

  const [fsAppId, setFsAppId] = useState(cfg.feishu.appId);
  const [fsDefaultChatId, setFsDefaultChatId] = useState(cfg.feishu.defaultChatId);
  const [fsAllowedIds, setFsAllowedIds] = useState(cfg.feishu.allowedChatIds.join(', '));
  const [fsSecretDraft, setFsSecretDraft] = useState('');

  const [dcBaseUrl, setDcBaseUrl] = useState(cfg.discord.apiBaseUrl);
  const [dcGatewayUrl, setDcGatewayUrl] = useState(cfg.discord.gatewayUrl ?? '');
  const [dcDefaultChannelId, setDcDefaultChannelId] = useState(cfg.discord.defaultChannelId);
  const [dcAllowedChannels, setDcAllowedChannels] = useState(cfg.discord.allowedChannelIds.join(', '));
  const [dcAllowedUsers, setDcAllowedUsers] = useState(cfg.discord.allowedUserIds.join(', '));
  const [dcTokenDraft, setDcTokenDraft] = useState('');

  const [mxHomeserverUrl, setMxHomeserverUrl] = useState(cfg.matrix.homeserverUrl);
  const [mxBotUserId, setMxBotUserId] = useState(cfg.matrix.botUserId ?? '');
  const [mxDefaultRoomId, setMxDefaultRoomId] = useState(cfg.matrix.defaultRoomId);
  const [mxAllowedRooms, setMxAllowedRooms] = useState(cfg.matrix.allowedRoomIds.join(', '));
  const [mxAllowedSenders, setMxAllowedSenders] = useState(cfg.matrix.allowedSenderIds.join(', '));
  const [mxTokenDraft, setMxTokenDraft] = useState('');

  const [maxChunkDraft, setMaxChunkDraft] = useState(String(cfg.outputFormat.maxChunkChars));

  useEffect(() => {
    setTgBaseUrl(cfg.telegram.apiBaseUrl);
    setTgDefaultChatId(cfg.telegram.defaultChatId);
    setTgAllowedIds(cfg.telegram.allowedChatIds.join(', '));
    setFsAppId(cfg.feishu.appId);
    setFsDefaultChatId(cfg.feishu.defaultChatId);
    setFsAllowedIds(cfg.feishu.allowedChatIds.join(', '));
    setDcBaseUrl(cfg.discord.apiBaseUrl);
    setDcGatewayUrl(cfg.discord.gatewayUrl ?? '');
    setDcDefaultChannelId(cfg.discord.defaultChannelId);
    setDcAllowedChannels(cfg.discord.allowedChannelIds.join(', '));
    setDcAllowedUsers(cfg.discord.allowedUserIds.join(', '));
    setMxHomeserverUrl(cfg.matrix.homeserverUrl);
    setMxBotUserId(cfg.matrix.botUserId ?? '');
    setMxDefaultRoomId(cfg.matrix.defaultRoomId);
    setMxAllowedRooms(cfg.matrix.allowedRoomIds.join(', '));
    setMxAllowedSenders(cfg.matrix.allowedSenderIds.join(', '));
    setMaxChunkDraft(String(cfg.outputFormat.maxChunkChars));
  }, [
    cfg.telegram.apiBaseUrl,
    cfg.telegram.defaultChatId,
    cfg.telegram.allowedChatIds.join(','),
    cfg.feishu.appId,
    cfg.feishu.defaultChatId,
    cfg.feishu.allowedChatIds.join(','),
    cfg.discord.apiBaseUrl,
    cfg.discord.gatewayUrl,
    cfg.discord.defaultChannelId,
    cfg.discord.allowedChannelIds.join(','),
    cfg.discord.allowedUserIds.join(','),
    cfg.matrix.homeserverUrl,
    cfg.matrix.botUserId,
    cfg.matrix.defaultRoomId,
    cfg.matrix.allowedRoomIds.join(','),
    cfg.matrix.allowedSenderIds.join(','),
    cfg.outputFormat.maxChunkChars,
  ]);

  const parseCsvIds = (raw: string): string[] =>
    raw
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  async function savePatch(payload: Parameters<ImBridgeSettingsProps['onSave']>[0]) {
    setBusy(true);
    try {
      await onSave(payload);
    } finally {
      setBusy(false);
    }
  }

  async function saveChannelDetails() {
    const parsedMax = parseInt(maxChunkDraft, 10);
    const maxChunkChars = Number.isFinite(parsedMax)
      ? Math.max(500, Math.min(4096, parsedMax))
      : cfg.outputFormat.maxChunkChars;
    setMaxChunkDraft(String(maxChunkChars));

    await savePatch({
      imBridge: {
        outputFormat: {
          ...cfg.outputFormat,
          maxChunkChars,
        },
        telegram: {
          ...cfg.telegram,
          apiBaseUrl: tgBaseUrl.trim() || 'https://api.telegram.org',
          defaultChatId: tgDefaultChatId.trim(),
          allowedChatIds: parseCsvIds(tgAllowedIds),
        },
        feishu: {
          ...cfg.feishu,
          appId: fsAppId.trim(),
          defaultChatId: fsDefaultChatId.trim(),
          allowedChatIds: parseCsvIds(fsAllowedIds),
        },
        discord: {
          ...cfg.discord,
          apiBaseUrl: dcBaseUrl.trim() || 'https://discord.com/api/v10',
          gatewayUrl: dcGatewayUrl.trim(),
          defaultChannelId: dcDefaultChannelId.trim(),
          allowedChannelIds: parseCsvIds(dcAllowedChannels),
          allowedUserIds: parseCsvIds(dcAllowedUsers),
        },
        matrix: {
          ...cfg.matrix,
          homeserverUrl: mxHomeserverUrl.trim() || 'https://matrix.org',
          botUserId: mxBotUserId.trim(),
          defaultRoomId: mxDefaultRoomId.trim(),
          allowedRoomIds: parseCsvIds(mxAllowedRooms),
          allowedSenderIds: parseCsvIds(mxAllowedSenders),
        },
      },
      ...(tgTokenDraft.trim() ? { telegramBotToken: tgTokenDraft.trim() } : {}),
      ...(fsSecretDraft.trim() ? { feishuAppSecret: fsSecretDraft.trim() } : {}),
      ...(dcTokenDraft.trim() ? { discordBotToken: dcTokenDraft.trim() } : {}),
      ...(mxTokenDraft.trim() ? { matrixAccessToken: mxTokenDraft.trim() } : {}),
    });
    setTgTokenDraft('');
    setFsSecretDraft('');
    setDcTokenDraft('');
    setMxTokenDraft('');
  }

  const ownerBadge =
    status?.effectiveOwner === 'sidecar'
      ? 'Sidecar Online'
      : status?.effectiveOwner === 'relay'
        ? 'Sidebar Relay Active'
        : cfg.enabled && cfg.inboundMode === 'outbound_only'
          ? 'Outbound Only'
          : cfg.enabled
            ? 'Standby'
            : 'Disabled';

  return (
    <div className="card-box">
      <div className="row">
        <div>
          <strong>External IM Bridge (Telegram / Feishu / Discord / Matrix)</strong>
          <div className="muted">
            Direct local connection (no public domain needed). Outbound hooks into <code>story_commit_turn</code> cleanly; inbound stages turns without polluting the main chat.
          </div>
        </div>
        <label className="st-switch">
          <input
            type="checkbox"
            checked={cfg.enabled}
            disabled={busy}
            onChange={(e) => savePatch({ imBridge: { enabled: e.target.checked } })}
          />
          <span className="st-slider" />
        </label>
      </div>

      <div className="row" style={{ marginTop: 6, flexWrap: 'wrap', gap: 6 }}>
        <span className="badge">{ownerBadge}</span>
        <span className="badge">
          RP Window: {status?.activeRpConversationId ? 'Bound' : 'Unbound (send /rp)'}
        </span>
        {status?.connectionState && status.connectionState !== 'idle' && (
          <span className="badge">
            Connection: {status.connectionState === 'connected' ? 'Connected' : status.connectionState === 'connecting' ? 'Connecting' : 'Error'}
          </span>
        )}
        {(status?.pendingQueueLength ?? 0) > 0 && (
          <span className="badge">Queued: {status?.pendingQueueLength}</span>
        )}
      </div>

      {status?.connectionError && (
        <div className="muted" style={{ marginTop: 4, color: '#e57373', fontSize: 12 }}>
          Connection info: {status.connectionError}
        </div>
      )}
      {status?.lastOutboundDetail && (
        <div className="muted" style={{ marginTop: 4, fontSize: 12 }}>
          Last outbound ({formatTime(status.lastOutboundAt)}): {status.lastOutboundDetail}
        </div>
      )}
      {status?.lastInboundPreview && (
        <div className="muted" style={{ marginTop: 2, fontSize: 12 }}>
          Last inbound ({formatTime(status.lastInboundAt)}): {status.lastInboundPreview}
        </div>
      )}

      <div className="row" style={{ marginTop: 8 }}>
        <span className="muted">IM Platform</span>
        <select
          className="input"
          style={{ width: 210 }}
          value={cfg.provider}
          disabled={busy}
          onChange={(e) =>
            savePatch({ imBridge: { provider: e.target.value as ImProvider } })
          }
        >
          <option value="telegram">Telegram (Long Polling)</option>
          <option value="feishu">Feishu / Lark (WebSocket)</option>
          <option value="discord">Discord (Gateway WS)</option>
          <option value="matrix">Matrix (Self-Hosted /sync)</option>
        </select>
      </div>

      <div className="row" style={{ marginTop: 6 }}>
        <span className="muted">Inbound Mode</span>
        <select
          className="input"
          style={{ width: 190 }}
          value={cfg.inboundMode}
          disabled={busy}
          onChange={(e) =>
            savePatch({ imBridge: { inboundMode: e.target.value as ImInboundMode } })
          }
        >
          <option value="auto">Auto Dual Mode (Recommended)</option>
          <option value="sidecar">Sidecar Background Only</option>
          <option value="relay">Sidebar Relay Only</option>
          <option value="outbound_only">Outbound Only (No Receive)</option>
        </select>
      </div>

      <div className="row" style={{ marginTop: 6 }}>
        <span className="muted">Enable Inbound (trigger new turns from external IM)</span>
        <label className="st-switch">
          <input
            type="checkbox"
            checked={cfg.inboundEnabled}
            disabled={busy || cfg.inboundMode === 'outbound_only'}
            onChange={(e) => savePatch({ imBridge: { inboundEnabled: e.target.checked } })}
          />
          <span className="st-slider" />
        </label>
      </div>

      <div className="row" style={{ marginTop: 6 }}>
        <span className="muted">Enable Outbound (auto-push completed turns to IM)</span>
        <label className="st-switch">
          <input
            type="checkbox"
            checked={cfg.outboundEnabled}
            disabled={busy}
            onChange={(e) => savePatch({ imBridge: { outboundEnabled: e.target.checked } })}
          />
          <span className="st-slider" />
        </label>
      </div>

      <div className="row" style={{ marginTop: 6 }}>
        <span className="muted">Only reply to IM-triggered turns (skip local inputs)</span>
        <label className="st-switch">
          <input
            type="checkbox"
            checked={cfg.onlyReplyToImTurns}
            disabled={busy || !cfg.outboundEnabled}
            onChange={(e) => savePatch({ imBridge: { onlyReplyToImTurns: e.target.checked } })}
          />
          <span className="st-slider" />
        </label>
      </div>

      {/* Channel Credentials & Targets */}
      <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid rgba(128,128,128,0.2)' }}>
        <div className="row" style={{ marginBottom: 6 }}>
          <strong style={{ fontSize: 13 }}>
            {cfg.provider === 'telegram'
              ? 'Telegram Settings'
              : cfg.provider === 'feishu'
                ? 'Feishu / Lark Settings'
                : cfg.provider === 'discord'
                  ? 'Discord Bot Settings'
                  : 'Matrix Settings'}
          </strong>
          <span className="muted" style={{ fontSize: 11 }}>
            Secrets are stored separately in im-secrets.json, never exposed to frontend sandboxes
          </span>
        </div>

        {cfg.provider === 'telegram' ? (
          <>
            <div className="row" style={{ gap: 6, marginBottom: 6 }}>
              <input
                type="password"
                className="input"
                style={{ flex: 1 }}
                placeholder={
                  status?.hasTelegramToken
                    ? 'Bot Token saved (leave blank to keep, or enter a new value)'
                    : 'Enter Telegram Bot Token (e.g. 123456:ABC...)'
                }
                value={tgTokenDraft}
                onChange={(e) => setTgTokenDraft(e.target.value)}
              />
              {status?.hasTelegramToken && (
                <button
                  className="btn btn-xs btn-danger"
                  disabled={busy}
                  onClick={() => savePatch({ clearTelegramBotToken: true })}
                >
                  Clear Token
                </button>
              )}
            </div>
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="API Base URL (default https://api.telegram.org, or custom proxy)"
              value={tgBaseUrl}
              onChange={(e) => setTgBaseUrl(e.target.value)}
            />
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="Default target chat_id (e.g. 123456789 or group ID -100...)"
              value={tgDefaultChatId}
              onChange={(e) => setTgDefaultChatId(e.target.value)}
            />
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="Allowed inbound chat_ids (comma-separated; blank allows default chat_id only)"
              value={tgAllowedIds}
              onChange={(e) => setTgAllowedIds(e.target.value)}
            />
          </>
        ) : cfg.provider === 'discord' ? (
          <>
            <div className="row" style={{ gap: 6, marginBottom: 6 }}>
              <input
                type="password"
                className="input"
                style={{ flex: 1 }}
                placeholder={
                  status?.hasDiscordToken
                    ? 'Discord Bot Token saved (leave blank to keep, or enter a new value)'
                    : 'Enter Discord Bot Token'
                }
                value={dcTokenDraft}
                onChange={(e) => setDcTokenDraft(e.target.value)}
              />
              {status?.hasDiscordToken && (
                <button
                  className="btn btn-xs btn-danger"
                  disabled={busy}
                  onClick={() => savePatch({ clearDiscordBotToken: true })}
                >
                  Clear Token
                </button>
              )}
            </div>
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="Default target channel_id (DM channel or private server channel ID)"
              value={dcDefaultChannelId}
              onChange={(e) => setDcDefaultChannelId(e.target.value)}
            />
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="Allowed inbound channel_ids (comma-separated; blank allows default channel only)"
              value={dcAllowedChannels}
              onChange={(e) => setDcAllowedChannels(e.target.value)}
            />
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="(Optional) Allowed Discord user_ids (comma-separated, prevents triggers from others)"
              value={dcAllowedUsers}
              onChange={(e) => setDcAllowedUsers(e.target.value)}
            />
            <div className="row" style={{ gap: 6, marginBottom: 6 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="API Base URL (default https://discord.com/api/v10)"
                value={dcBaseUrl}
                onChange={(e) => setDcBaseUrl(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="(Optional) Custom Gateway WSS URL"
                value={dcGatewayUrl}
                onChange={(e) => setDcGatewayUrl(e.target.value)}
              />
            </div>
            <div className="row" style={{ marginTop: 4, marginBottom: 6 }}>
              <span className="muted">Discord Display Style</span>
              <select
                className="input"
                style={{ width: 220 }}
                value={cfg.discord.displayStyle ?? 'prose'}
                disabled={busy}
                onChange={(e) => {
                  const style = e.target.value as ImDiscordDisplayStyle;
                  void savePatch({
                    imBridge: {
                      discord: {
                        ...cfg.discord,
                        displayStyle: style,
                        useEmbeds: style === 'embed',
                      },
                    },
                  });
                }}
              >
                <option value="prose">Full-Width Prose (Recommended)</option>
                <option value="embed">Embed Card (with accent bar &amp; avatar)</option>
                <option value="plain">Minimal Plain Text</option>
              </select>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 10px', fontSize: 12, marginTop: 4 }}>
              <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={cfg.discord.quoteDialogue !== false}
                  disabled={busy || cfg.discord.displayStyle === 'plain'}
                  onChange={(e) =>
                    savePatch({
                      imBridge: { discord: { ...cfg.discord, quoteDialogue: e.target.checked } },
                    })
                  }
                />
                <span>Blockquote dialogue (&gt; )</span>
              </label>
              <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={cfg.discord.spoilerThinking !== false}
                  disabled={busy || cfg.discord.displayStyle === 'plain'}
                  onChange={(e) =>
                    savePatch({
                      imBridge: { discord: { ...cfg.discord, spoilerThinking: e.target.checked } },
                    })
                  }
                />
                <span>Spoiler-wrap thinking (||…||)</span>
              </label>
              <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={cfg.discord.attachAvatar !== false}
                  disabled={busy || cfg.discord.displayStyle !== 'embed'}
                  onChange={(e) =>
                    savePatch({
                      imBridge: { discord: { ...cfg.discord, attachAvatar: e.target.checked } },
                    })
                  }
                />
                <span>Attach avatar to Embed cards</span>
              </label>
              <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={cfg.discord.enableButtons !== false}
                  disabled={busy}
                  onChange={(e) =>
                    savePatch({
                      imBridge: { discord: { ...cfg.discord, enableButtons: e.target.checked } },
                    })
                  }
                />
                <span>Interactive buttons (Choices/MVU/Think/Undo)</span>
              </label>
              <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
                <input
                  type="checkbox"
                  checked={cfg.discord.enableTypingFeedback !== false}
                  disabled={busy}
                  onChange={(e) =>
                    savePatch({
                      imBridge: { discord: { ...cfg.discord, enableTypingFeedback: e.target.checked } },
                    })
                  }
                />
                <span>Typing &amp; progress feedback (⏳/✅)</span>
              </label>
            </div>
          </>
        ) : cfg.provider === 'matrix' ? (
          <>
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="Homeserver URL (e.g. https://matrix.org or local Pantalaimon http://127.0.0.1:8008)"
              value={mxHomeserverUrl}
              onChange={(e) => setMxHomeserverUrl(e.target.value)}
            />
            <div className="row" style={{ gap: 6, marginBottom: 6 }}>
              <input
                type="password"
                className="input"
                style={{ flex: 1 }}
                placeholder={
                  status?.hasMatrixToken
                    ? 'Matrix Access Token saved (leave blank to keep, or enter a new value)'
                    : 'Enter Matrix Bot Access Token (syt_...)'
                }
                value={mxTokenDraft}
                onChange={(e) => setMxTokenDraft(e.target.value)}
              />
              {status?.hasMatrixToken && (
                <button
                  className="btn btn-xs btn-danger"
                  disabled={busy}
                  onClick={() => savePatch({ clearMatrixAccessToken: true })}
                >
                  Clear Token
                </button>
              )}
            </div>
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="Default target Room ID (e.g. !abc123:example.com, found in Element Room Settings → Advanced)"
              value={mxDefaultRoomId}
              onChange={(e) => setMxDefaultRoomId(e.target.value)}
            />
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="Allowed inbound Room IDs (comma-separated; blank allows default room only)"
              value={mxAllowedRooms}
              onChange={(e) => setMxAllowedRooms(e.target.value)}
            />
            <div className="row" style={{ gap: 6, marginBottom: 6 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="(Optional) Allowed senders @user:domain (comma-separated)"
                value={mxAllowedSenders}
                onChange={(e) => setMxAllowedSenders(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="(Optional) Bot ID @bot:domain (blank auto-detects via /whoami)"
                value={mxBotUserId}
                onChange={(e) => setMxBotUserId(e.target.value)}
              />
            </div>
          </>
        ) : (
          <>
            <div className="row" style={{ gap: 6, marginBottom: 6 }}>
              <select
                className="input"
                style={{ width: 130 }}
                value={cfg.feishu.domain}
                disabled={busy}
                onChange={(e) =>
                  savePatch({
                    imBridge: {
                      feishu: { ...cfg.feishu, domain: e.target.value === 'lark' ? 'lark' : 'feishu' },
                    },
                  })
                }
              >
                <option value="feishu">Feishu (CN)</option>
                <option value="lark">Lark (Global)</option>
              </select>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="Feishu / Lark App ID (cli_xxx)"
                value={fsAppId}
                onChange={(e) => setFsAppId(e.target.value)}
              />
            </div>
            <div className="row" style={{ gap: 6, marginBottom: 6 }}>
              <input
                type="password"
                className="input"
                style={{ flex: 1 }}
                placeholder={
                  status?.hasFeishuSecret
                    ? 'App Secret saved (leave blank to keep, or enter a new value)'
                    : 'Enter Feishu / Lark App Secret'
                }
                value={fsSecretDraft}
                onChange={(e) => setFsSecretDraft(e.target.value)}
              />
              {status?.hasFeishuSecret && (
                <button
                  className="btn btn-xs btn-danger"
                  disabled={busy}
                  onClick={() => savePatch({ clearFeishuAppSecret: true })}
                >
                  Clear Secret
                </button>
              )}
            </div>
            <div className="row" style={{ gap: 6, marginBottom: 6 }}>
              <select
                className="input"
                style={{ width: 110 }}
                value={cfg.feishu.defaultReceiveIdType ?? 'chat_id'}
                disabled={busy}
                onChange={(e) =>
                  savePatch({
                    imBridge: {
                      feishu: {
                        ...cfg.feishu,
                        defaultReceiveIdType: e.target.value === 'open_id' ? 'open_id' : 'chat_id',
                      },
                    },
                  })
                }
              >
                <option value="chat_id">chat_id</option>
                <option value="open_id">open_id</option>
              </select>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="Default target ID (oc_xxx or ou_xxx)"
                value={fsDefaultChatId}
                onChange={(e) => setFsDefaultChatId(e.target.value)}
              />
            </div>
            <input
              className="input"
              style={{ width: '100%', marginBottom: 6 }}
              placeholder="Allowed inbound chat_id / open_id (comma-separated; blank allows default ID only)"
              value={fsAllowedIds}
              onChange={(e) => setFsAllowedIds(e.target.value)}
            />
          </>
        )}
      </div>

      {/* Configurable Output Format */}
      <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(128,128,128,0.2)' }}>
        <div className="row" style={{ marginBottom: 6 }}>
          <strong style={{ fontSize: 13 }}>Output Content &amp; Formatting</strong>
          <select
            className="input"
            style={{ width: 190 }}
            value={cfg.outputFormat.mode}
            disabled={busy}
            onChange={(e) =>
              savePatch({
                imBridge: {
                  outputFormat: {
                    ...cfg.outputFormat,
                    mode: e.target.value as ImOutputContentMode,
                  },
                },
              })
            }
          >
            <option value="clean">Clean Prose (Recommended)</option>
            <option value="raw">Raw Output (with think &amp; all tags)</option>
            <option value="summary">Memory Summary Only</option>
          </select>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 10px', fontSize: 12 }}>
          <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
            <input
              type="checkbox"
              checked={cfg.outputFormat.includeThinking}
              disabled={busy}
              onChange={(e) =>
                savePatch({
                  imBridge: { outputFormat: { ...cfg.outputFormat, includeThinking: e.target.checked } },
                })
              }
            />
            <span>Include thinking block (&lt;think&gt;)</span>
          </label>
          <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
            <input
              type="checkbox"
              checked={cfg.outputFormat.includeHeader}
              disabled={busy}
              onChange={(e) =>
                savePatch({
                  imBridge: { outputFormat: { ...cfg.outputFormat, includeHeader: e.target.checked } },
                })
              }
            />
            <span>Include character &amp; message header</span>
          </label>
          <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
            <input
              type="checkbox"
              checked={cfg.outputFormat.includeStats}
              disabled={busy}
              onChange={(e) =>
                savePatch({
                  imBridge: { outputFormat: { ...cfg.outputFormat, includeStats: e.target.checked } },
                })
              }
            />
            <span>Include character status bar</span>
          </label>
          <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
            <input
              type="checkbox"
              checked={cfg.outputFormat.includeOptions}
              disabled={busy}
              onChange={(e) =>
                savePatch({
                  imBridge: { outputFormat: { ...cfg.outputFormat, includeOptions: e.target.checked } },
                })
              }
            />
            <span>Include suggested action choices</span>
          </label>
          <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
            <input
              type="checkbox"
              checked={cfg.outputFormat.includeSummary}
              disabled={busy || cfg.outputFormat.mode === 'summary'}
              onChange={(e) =>
                savePatch({
                  imBridge: { outputFormat: { ...cfg.outputFormat, includeSummary: e.target.checked } },
                })
              }
            />
            <span>Append memory summary</span>
          </label>
          <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
            <input
              type="checkbox"
              checked={cfg.outputFormat.stripHtmlWidgets}
              disabled={busy || cfg.outputFormat.mode === 'raw'}
              onChange={(e) =>
                savePatch({
                  imBridge: { outputFormat: { ...cfg.outputFormat, stripHtmlWidgets: e.target.checked } },
                })
              }
            />
            <span>Strip HTML/styled widgets</span>
          </label>
          <label className="row" style={{ justifyContent: 'flex-start', gap: 6 }}>
            <input
              type="checkbox"
              checked={cfg.outputFormat.stripCustomTags}
              disabled={busy || cfg.outputFormat.mode === 'raw'}
              onChange={(e) =>
                savePatch({
                  imBridge: { outputFormat: { ...cfg.outputFormat, stripCustomTags: e.target.checked } },
                })
              }
            />
            <span>Strip leftover custom XML tags</span>
          </label>
        </div>

        <div className="row" style={{ marginTop: 6 }}>
          <span className="muted">Status Detail Level</span>
          <select
            className="input"
            style={{ width: 210 }}
            value={cfg.outputFormat.statsDetail ?? 'mvu'}
            disabled={busy || !cfg.outputFormat.includeStats}
            onChange={(e) =>
              savePatch({
                imBridge: {
                  outputFormat: {
                    ...cfg.outputFormat,
                    statsDetail: e.target.value as ImStatsDetailLevel,
                  },
                },
              })
            }
          >
            <option value="mvu">Full MVU Status (Recommended · Compact)</option>
            <option value="basic">Basic 5 Fields (Time/Location/Mood, etc.)</option>
          </select>
        </div>

        <div className="row" style={{ marginTop: 6 }}>
          <span className="muted">Max chars per message chunk (auto-splits on paragraphs, 500–4096)</span>
          <input
            type="number"
            className="input"
            style={{ width: 80 }}
            min={500}
            max={4096}
            step={100}
            value={maxChunkDraft}
            onChange={(e) => setMaxChunkDraft(e.target.value)}
          />
        </div>
      </div>

      <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end', gap: 6 }}>
        <button
          className="btn btn-xs btn-primary"
          disabled={busy}
          onClick={() => void saveChannelDetails()}
        >
          {busy ? 'Saving…' : 'Save Channel & Credentials'}
        </button>
        <button
          className="btn btn-xs"
          disabled={busy || testing}
          onClick={async () => {
            setTesting(true);
            try {
              await onTestSend();
            } finally {
              setTesting(false);
            }
          }}
        >
          {testing ? 'Sending…' : 'Send Test Message'}
        </button>
      </div>

      <details style={{ marginTop: 8 }}>
        <summary className="muted" style={{ cursor: 'pointer', fontSize: 12 }}>
          Enable Sidecar Daemon (keep messaging even when side pane is closed)
        </summary>
        <div className="muted" style={{ fontSize: 12, marginTop: 6, lineHeight: 1.55 }}>
          <div>
            1. Enable the bundled Sidecar in <code>~/.gemini/config/config.json</code> (runs in the background after restarting Antigravity):
          </div>
          <pre
            style={{
              margin: '6px 0',
              padding: 8,
              borderRadius: 6,
              background: 'rgba(0,0,0,0.22)',
              overflowX: 'auto',
              fontSize: 11,
            }}
          >
            {SIDECAR_CONFIG_SNIPPET}
          </pre>
          <div>
            2. Without Sidecar, choose "Auto Dual Mode" or "Sidebar Relay Only" and keep this side pane open for bidirectional messaging across all 4 platforms.
          </div>
          <div>
            3. <strong>Feishu / Lark</strong>: In Developer Console → Events &amp; Callbacks, select <strong>Receive events via persistent connection</strong> and subscribe to <code>im.message.receive_v1</code>.
          </div>
          <div>
            4. <strong>Discord</strong>: Defaults to full-width prose, or switch to Embed cards (with avatar) or plain text. Supports <code>||spoiler thinking||</code>, status bars, action choices + native interactive buttons, and <code>⏳/✅</code> receipts. Quick commands: <code>/help</code>, <code>/status</code>, <code>/mvu</code>, <code>/last</code>, <code>/rollback</code>, <code>/cards</code>, <code>/slots</code>, <code>/format</code>.
          </div>
          <div>
            5. <strong>Matrix (Self-Hosted)</strong>: Use an unencrypted private room on Synapse / Conduit directly; for E2EE rooms, point Homeserver URL to a local <code>Pantalaimon</code> proxy (e.g. <code>http://127.0.0.1:8008</code>).
          </div>
        </div>
      </details>
    </div>
  );
}
