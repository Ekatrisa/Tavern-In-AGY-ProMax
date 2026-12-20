# TavernInAGY ProMax

> **SillyTavern-Parity Interactive Fiction & Character-Card Roleplay Studio Plugin for Google Antigravity**
>
> Built natively on Antigravity's official extension architecture (**MCP Apps + Local MCP Server + Lifecycle Hooks + Custom Agents + Skills**).

> **Upstream Attribution (Apache-2.0):** This repository is an open-source fork and major feature expansion of [**FACK-ANTHROPEEC/Tavern-In-AGY**](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY). Full credit goes to the original creator for the clean-room Antigravity MCP App architecture, Single-Window Director Mode, MVU/EJS runtime, and sandboxed frontend host. Licensed under the original [Apache License 2.0](./LICENSE).

---

## ✨ What's New in ProMax

### 1. 100% English SillyTavern-Parity UI & Decluttered Navigation
- **Complete SillyTavern-style English UI** across every tab, modal, menu, placeholder, tooltip, and status banner.
- **Compact Bottom-Left `☰` Chat Menu** consolidating *Author's Note*, *Back to Parent Chat*, *Save Checkpoint*, *Start New Chat*, *Manage Chat Files*, *Delete Messages* (interactive multi-select), *Regenerate*, *Impersonate*, and *Continue*.
- **Sleek `⋯` Message Popovers** keeping message headers clean (Swipes `< 1/N >` + `⋯` menu for *Edit*, *Prompt Itemization*, *Branch from Here*, *Hide/Unhide*, *Delete Message*, and *Delete from Here*).
- **Modern Latin Typography & Color Controls**: Selectable font stacks (*Clean Sans*, *Segoe UI*, *Book Serif*, *Literary Serif*, *Mono*) plus live color pickers for **Narrator / Plain Prose**, **Spoken Dialogue (`"..."`)**, **Thoughts / Actions (`*...*`, with italic toggle)**, and **Single-Quote / Ambient (`'...'`)** that never corrupt embedded HTML widgets.

### 2. Zero-Byte-Limit Large-File Imports & Sandboxed-Webview-Safe Exports
- **Zero-Limit File Imports** for huge `.jsonl` chats (50 MB–500 MB+), large merged World Info `.json` books, and V2/V3 `.png` / `.json` character cards via two paths:
  - **256 KB Chunked Frontend Upload** streamed directly to disk and parsed line-by-line via Node streams (`fs.createReadStream` + `readline`).
  - **Direct Local Disk Picker (`Browse PC File`)** using Windows' native `OpenFileDialog` on the Node backend with zero webview transfer overhead.
- **Reliable Node Backend Exports** saving directly to `%USERPROFILE%\Downloads\TavernInAGY_Exports\` (with a toast notification and one-click **Open Folder** button):
  - **Export Preset (`.json`)** in full SillyTavern Chat Completion format.
  - **Export Chat** as SillyTavern-compatible `.jsonl` (preserving swipes and hidden flags) or clean `.md` transcript.
  - **Full Character Card Management**: View/Edit drawer (Name, Description, Personality, Scenario, First Message, Alternate Greetings, Embedded World Info), Avatar image upload/replacement, Duplicate Card, Tag filtering, and Export Card (`.json` & V2 embedded `.png`).

### 3. Multi-Lorebook Stacking, Global Activation Settings, Timed Effects & Outlets
- **Stack Multiple Lorebooks Simultaneously**: Combine **Active World(s) for All Chats** (Global multi-select), **Character-Linked Lorebooks** (Primary + unlimited Additional Lorebooks alongside Card-Embedded World Info + **Import Card Lore** extractor), **Chat/Branch-Linked Lorebooks**, and a built-in **Merge Lorebooks** tool.
- **Global World Info Activation Settings**: *Scan Depth*, *Context % Budget Cap*, *Hard Budget Cap*, *Min Activations*, *Max Depth*, *Max Recursion Steps*, *Insertion Strategy* (*Character Lore First* / *Sorted Evenly* / *Global Lore First*), plus *Include Names*, *Recursive Scan*, *Case-Sensitive*, *Match Whole Words*, *Use Group Scoring*, and *Alert On Overflow*.
- **Full SillyTavern Entry Controls**:
  - All 8 positions including **Outlet** (`position: 7` / `extensions.outlet_name`) injected strictly where `{{outlet::Name}}` appears in Presets or Author's Note (automatically omitting empty blocks when un-triggered).
  - **Timed Effects**: `Sticky` (stay active for N turns), `Cooldown` (block re-trigger for N turns), `Delay` (wait until turn N), and `Trigger %` (1–100), plus *Use Global* toggles.
  - Clean 3-column comma-separated **`[Primary Keywords] | [Logic: AND ANY / AND ALL / NOT ANY / NOT ALL] | [Optional Filter]`** UI (safely supporting `/regex/flags` with commas), collapsed row token & position badges, drag-and-drop row reordering, and automatic sorting by numeric `Order`.

### 4. Effective Context Budget, Prompt Itemization, Swipes, `/hide`, `/del` & Branching
- **Exact SillyTavern Budget Math**: Reserves Max Response Length from Context Size (`Available = Context Size − Max Response`, e.g. `145k − 6k = 139k`), displays a live `Used / Available` token meter, and automatically trims oldest unhidden history strictly by tokens (with legacy message-count sliding window truncation removed).
- **Live Active World Info Inspector (`📚 WI: N active`)**: Inspect every World Info entry currently active in context with Strategy (`🔵 Constant` vs `🟢 Keyword` + exact matched keyword), Position/Outlet, Order, and Token Count.
- **Pinned `📌` Preset Markers & `📊 Prompt Itemization`**:
  - Clickable pinned markers (*Lorebook Before*, *Char Description*, *Char Personality*, *Scenario*, *Persona Description*, *Chat Examples*, *Chat History*, *AI Lore Notebook*, *Lorebook After*) with live token counts and an `Inspect` drawer, plus `+ New Prompt`, `Delete`, drag-and-drop reordering, and `@ Depth` role/depth badges.
  - Click **`📊`** on any Assistant message (or **Preview Prompt** before sending) to view a color-coded token breakdown chart plus **`[≡]` Full Ordered Raw Prompt Transcript**, **`[📋]` Copy Full Prompt**, and **`[⇄]` Role Headers** toggle (dynamically reconstructed for older imported `.jsonl` messages).
- **Branch / Checkpoint From Any Message (`🔀`)**: Fork Messages `#0`–`#N` (preserving swipes, `/hide` states, MVU snapshots, prompt snapshots, and AI Lore Notebook) into a named branch with clickable fork badges on parent messages.
- **Message Editing, Swipes & Slash Commands**: Edit both User (*Save* / *Save & Regenerate*) and Assistant messages in-place; `< 1/N >` Swipes; `/hide X-Y`, `/hide X`, `/unhide X-Y`, `/unhide`; `/del` and `/del N` leaving the previous message and **all of its swipes 100% intact**; and collapsible **`💭 Thought Process`** panels (automatically stripped from future prompt history).

### 5. KV-Cache-Friendly `📓 AI Lore Notebook` & `🌐 Enable Web Search` Toggle
- **Self-Curated `📓 AI Lore Notebook`** (*Memory* tab):
  - Branch-scoped scratchpad positioned via the **`📌 AI Lore Notebook`** marker immediately **BELOW `📌 Chat History`** (and available via `{{scratchpad}}`), so updating it **never invalidates the 130k+ Chat History KV prefix cache above it**.
  - Live token counter, *Last updated at Message #N* badge, target token budget (default `2000t`), Enable toggle, **Allow AI Self-Updates** vs **Read-Only** mode, and full manual editor.
  - Automatically intercepts `<scratchpad_update>...</scratchpad_update>` across all backends, saves to the branch notebook, and strips the tag cleanly from saved chat prose.
- **Per-Preset `🌐 Enable Web Search` Toggle** (default `OFF`):
  - When `ON`: permits **only** Antigravity's built-in `search_web` tool on the `story-writer` subagent (strictly forbidding all PC file, edit, and terminal tools via the `PreToolUse` firewall!) and passes `{ tools: [{ googleSearch: {} }] }` on Google AI Studio & Vertex AI connections.
  - When `OFF`: enforces strict zero-tool single-pass generation.

### 6. Native Zero-Regex `<internal_states>` Styler & Live `🎨 Custom UI & HTML Template Studio`
- **Zero-Regex Native Styler**: Automatically transforms `<internal_states>`, nested `<details>/<summary>`, `- <b>Name</b> | text` dash rows, `[ 🕰️ ... | 📅 ... | 📍 ... ]` scene headers, and `.tis-pop-graphics` HTML widgets into semantic `.tis-*` classes with 10 auto-detected `data-section` accents (`npc`, `thoughts`, `bonds`, `inventory`, `dnd`, `worldsim`, `chekhov`, `gm`, `physics`, `generic`) plus a **Normalize Legacy Inline Styles** toggle for older messages.
- **Live `🎨 Custom UI & HTML Template Studio`** (*State & Settings → Appearance*):
  - **5 Built-in Theme Presets**: *Catppuccin Mocha Neon* (default), *Cyberpunk HUD*, *Dark Grimoire Gold*, *Minimal Frosted Glass*, and *Persona Crimson*, plus Save/Delete Custom Theme Presets.
  - **Live Custom CSS Editor**: Injects straight into `<style id="tavern-custom-ui-studio">` on **Apply**—reskin all messages instantly with **zero rebuild required**.
  - **One-Click `📋 Copy UI Selector Guide for AI`**: Copies a complete Markdown cheat-sheet of all `.tis-*` classes, `data-section` values, prose classes, and CSS variables so any AI can write custom themes for you on demand.

### 7. External / Local Connections & Quick Reply Vibe Bar
- **Connections Tab** supporting 4 backend types as the active Main RP Generator (committing directly without using Antigravity quota):
  1. **Antigravity Native** (`story-writer` subagent — default)
  2. **Google AI Studio** (Gemini API key, model fetcher, Thinking Level `Off/Low/Medium/High`, and `Send Thought Signatures` toggle defaulting to `OFF`)
  3. **Vertex AI** (Endpoint / Project / Location, API Key or Bearer Token, Model ID)
  4. **OpenAI-Compatible / Local LM Studio** (Base URL e.g. `http://localhost:1234/v1`, optional API key, Model fetcher)
- **Quick Reply Vibe Bar** directly above the chat input: create custom buttons (Label + System Prompt + Target Connection Profile such as Local LM Studio) that transform ONLY your current chat draft and replace the input box text in-place.

---

## 🚀 1-Minute Installation

### Prerequisites
- **Node.js 18+** (20+ recommended) & **Git**
- **Google Antigravity** (latest version)

### Option A: 1-Click Antigravity Agent Install Prompt
Paste this directly into any **Antigravity** chat window:

> Check if `git` and `node` (v18+) are installed on my machine (install if missing). Clone `https://github.com/Ekatrisa/Tavern-In-AGY-ProMax.git` into my user home folder (`~/Tavern-In-AGY-ProMax`), then inside that folder run in order: `npm install`, `npm run build`, and `npm run install:plugin`.

### Option B: Terminal Commands

**Windows (PowerShell):**
```powershell
git clone https://github.com/Ekatrisa/Tavern-In-AGY-ProMax.git "$env:USERPROFILE\Tavern-In-AGY-ProMax"
Set-Location "$env:USERPROFILE\Tavern-In-AGY-ProMax"
npm install
npm run build
npm run install:plugin
```

**macOS / Linux:**
```bash
git clone https://github.com/Ekatrisa/Tavern-In-AGY-ProMax.git ~/Tavern-In-AGY-ProMax
cd ~/Tavern-In-AGY-ProMax
npm install
npm run build
npm run install:plugin
```

### First Launch
1. If Antigravity hasn't picked up the plugin yet, restart Antigravity once (local plugins in `~/.gemini/config/plugins/tavern-in-agy` are auto-discovered and enabled).
2. Open any new conversation and type **`/rp`** — the side-pane Roleplay Studio opens and binds **only that window** to Single-Window Director Mode (leaving your coding chats 100% untouched).
3. Import your Character Cards, Presets, and World Info books in the side pane and start writing. Type **`/rp off`** anytime to exit RP mode for that window.

---

## 🔄 Updating

```bash
cd ~/Tavern-In-AGY-ProMax
npm run update
```

`npm run update` runs `git pull`, `npm install`, `npm run build`, and `npm run install:plugin` without ever touching your saved user data directory (`data/`). Afterward, refresh `tavern-in-agy` in Antigravity's **MCP Servers** settings and reopen the side pane.

---

## 🧪 Development & Testing

```bash
npm run typecheck        # TypeScript check (backend & core)
npm test                 # Run full Vitest suite (46 files / 388 tests)
npm run build            # Compile TypeScript backend + single-file Vite UI
npm run install:plugin   # Install compiled plugin into ~/.gemini/config/plugins/tavern-in-agy
```

See [DEVELOPMENT.md](./DEVELOPMENT.md) for architecture details.

---

## ⚠️ Compliance & Disclaimer

- **100% Official Antigravity Extension Surface**: Uses only documented plugin primitives (`plugin.json`, `mcp_config.json`, `hooks.json`, SEP-1865 MCP Apps `ui://`, Custom Agents, and Skills). Contains zero client binary patches, reverse proxies, or credential extraction.
- **No Unattended Automation / Non-Relay**: Not a third-party coding agent relay/harness; every turn is explicitly initiated by the user.
- **No Bundled Content**: Ships with zero bundled character cards, presets, or worldbooks. Users are responsible for the legality and ToS compliance of their locally imported assets.

---

## 🙏 Acknowledgments & License

- **Upstream Project**: [**FACK-ANTHROPEEC/Tavern-In-AGY**](https://github.com/FACK-ANTHROPEEC/Tavern-In-AGY) — Original creator and architecture.
- **Ecosystem Format Standards**: SillyTavern, MagVarUpdate (MVU), ST-Prompt-Template (EJS), JS-Slash-Runner, and Model Context Protocol (MCP / MCP Apps).

Licensed under the [**Apache License 2.0**](./LICENSE). This is a clean-room implementation compatible with public community data formats and is not affiliated with or endorsed by Google Antigravity or SillyTavern.
