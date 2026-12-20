import type { UiStudioConfig } from './types.js';

export interface BuiltInUiThemePreset {
  id: string;
  name: string;
  description: string;
  css: string;
}

const BASE_TIS_STRUCTURE_CSS = `
/* --- Shared Native <internal_states> & Scene Header Structure --- */
.tis-scene-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 6px 0 10px;
  padding: 6px 11px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.tis-scene-sep {
  opacity: 0.45;
  margin: 0 2px;
}
.tis-internal-states {
  margin: 10px 0;
}
.tis-outer-details {
  border-radius: 8px;
  overflow: hidden;
}
.tis-outer-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  cursor: pointer;
  user-select: none;
  font-weight: 600;
  font-size: 12.5px;
  list-style: none;
}
.tis-outer-summary::-webkit-details-marker { display: none; }
.tis-outer-summary::before {
  content: '▸';
  font-size: 11px;
  opacity: 0.75;
  transition: transform 0.14s ease;
}
.tis-outer-details[open] > .tis-outer-summary::before {
  transform: rotate(90deg);
}
.tis-outer-body {
  padding: 8px 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.tis-section {
  border-radius: 6px;
  overflow: hidden;
  border-left-width: 3px;
  border-left-style: solid;
}
.tis-section-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  cursor: pointer;
  user-select: none;
  font-weight: 600;
  font-size: 12px;
  list-style: none;
}
.tis-section-summary::-webkit-details-marker { display: none; }
.tis-section-summary::before {
  content: '▸';
  font-size: 10px;
  opacity: 0.7;
  transition: transform 0.12s ease;
}
.tis-section[open] > .tis-section-summary::before {
  transform: rotate(90deg);
}
.tis-section-body {
  padding: 6px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  line-height: 1.55;
}
.tis-row {
  padding: 3px 6px;
  border-radius: 4px;
  word-break: break-word;
}
.tis-sep {
  opacity: 0.45;
  margin: 0 3px;
}
.tis-pop-graphics {
  margin: 8px 0;
}
`;

export const BUILT_IN_UI_THEMES: ReadonlyArray<BuiltInUiThemePreset> = [
  {
    id: 'catppuccin-mocha-neon',
    name: 'Catppuccin Mocha Neon',
    description: 'Default sleek dark theme with distinct neon accent borders & subtle gradient headers per section.',
    css: `${BASE_TIS_STRUCTURE_CSS}
/* === Theme: Catppuccin Mocha Neon (Default) === */
.tis-scene-header {
  background: linear-gradient(90deg, rgba(203, 166, 247, 0.14), rgba(137, 180, 250, 0.08));
  border: 1px solid rgba(203, 166, 247, 0.35);
  color: #cdd6f4;
}
.tis-outer-details {
  background: #181825;
  border: 1px solid #313244;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
}
.tis-outer-summary {
  background: linear-gradient(90deg, rgba(137, 180, 250, 0.14), rgba(203, 166, 247, 0.1));
  color: #cdd6f4;
  border-bottom: 1px solid rgba(69, 71, 90, 0.5);
}
.tis-section {
  background: #1e1e2e;
  border: 1px solid #313244;
  border-left-color: #b4befe;
}
.tis-section-summary {
  background: linear-gradient(90deg, rgba(180, 190, 254, 0.14), transparent);
  color: #cdd6f4;
}
.tis-section-body { color: #bac2de; }
.tis-row { background: rgba(49, 50, 68, 0.38); }
.tis-section-body b, .tis-section-body strong { color: #f9e2af; font-weight: 600; }

/* Distinct Accent Borders & Gradient Headers per data-section */
.tis-section[data-section="npc"]       { border-left-color: #94e2d5; }
.tis-section[data-section="npc"] > .tis-section-summary       { background: linear-gradient(90deg, rgba(148, 226, 213, 0.18), transparent); color: #94e2d5; }

.tis-section[data-section="thoughts"]  { border-left-color: #cba6f7; }
.tis-section[data-section="thoughts"] > .tis-section-summary  { background: linear-gradient(90deg, rgba(203, 166, 247, 0.18), transparent); color: #cba6f7; }

.tis-section[data-section="bonds"]     { border-left-color: #f38ba8; }
.tis-section[data-section="bonds"] > .tis-section-summary     { background: linear-gradient(90deg, rgba(243, 139, 168, 0.18), transparent); color: #f38ba8; }

.tis-section[data-section="inventory"] { border-left-color: #f9e2af; }
.tis-section[data-section="inventory"] > .tis-section-summary { background: linear-gradient(90deg, rgba(249, 226, 175, 0.18), transparent); color: #f9e2af; }

.tis-section[data-section="dnd"]       { border-left-color: #eba0ac; }
.tis-section[data-section="dnd"] > .tis-section-summary       { background: linear-gradient(90deg, rgba(235, 160, 172, 0.2), transparent); color: #f38ba8; }

.tis-section[data-section="worldsim"]  { border-left-color: #89dceb; }
.tis-section[data-section="worldsim"] > .tis-section-summary  { background: linear-gradient(90deg, rgba(137, 220, 235, 0.18), transparent); color: #89dceb; }

.tis-section[data-section="chekhov"]   { border-left-color: #a6e3a1; }
.tis-section[data-section="chekhov"] > .tis-section-summary   { background: linear-gradient(90deg, rgba(166, 227, 161, 0.18), transparent); color: #a6e3a1; }

.tis-section[data-section="gm"]        { border-left-color: #fab387; }
.tis-section[data-section="gm"] > .tis-section-summary        { background: linear-gradient(90deg, rgba(250, 179, 135, 0.2), transparent); color: #fab387; }

.tis-section[data-section="physics"]   { border-left-color: #74c7ec; }
.tis-section[data-section="physics"] > .tis-section-summary   { background: linear-gradient(90deg, rgba(116, 199, 236, 0.18), transparent); color: #74c7ec; }
`,
  },
  {
    id: 'cyberpunk-hud',
    name: 'Cyberpunk HUD',
    description: 'High-contrast holographic cyan & magenta HUD panels with sharp sci-fi accents.',
    css: `${BASE_TIS_STRUCTURE_CSS}
/* === Theme: Cyberpunk HUD === */
.tis-scene-header {
  background: linear-gradient(90deg, rgba(0, 240, 255, 0.14), rgba(255, 0, 128, 0.1));
  border: 1px solid rgba(0, 240, 255, 0.5);
  border-radius: 2px;
  color: #7ef9ff;
  font-family: "Cascadia Code", "JetBrains Mono", Consolas, monospace;
}
.tis-outer-details {
  background: #0c0f18;
  border: 1px solid rgba(0, 240, 255, 0.4);
  border-radius: 2px;
  box-shadow: 0 0 14px rgba(0, 240, 255, 0.12);
}
.tis-outer-summary {
  background: linear-gradient(90deg, rgba(0, 240, 255, 0.18), rgba(255, 42, 133, 0.12));
  color: #00f0ff;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 11.5px;
}
.tis-section {
  background: #121726;
  border: 1px solid rgba(0, 240, 255, 0.22);
  border-left: 3px solid #00f0ff;
  border-radius: 2px;
}
.tis-section-summary {
  background: linear-gradient(90deg, rgba(0, 240, 255, 0.14), transparent);
  color: #e2f8ff;
}
.tis-section-body { color: #b8d8e8; }
.tis-row { background: rgba(0, 240, 255, 0.05); border-radius: 2px; }
.tis-section-body b, .tis-section-body strong { color: #fcee09; }
.tis-section[data-section="bonds"], .tis-section[data-section="dnd"] { border-left-color: #ff2a85; }
.tis-section[data-section="bonds"] > .tis-section-summary,
.tis-section[data-section="dnd"] > .tis-section-summary { background: linear-gradient(90deg, rgba(255, 42, 133, 0.2), transparent); color: #ff7ab6; }
.tis-section[data-section="inventory"], .tis-section[data-section="gm"] { border-left-color: #fcee09; }
.tis-section[data-section="chekhov"] { border-left-color: #39ff14; }
`,
  },
  {
    id: 'dark-grimoire-gold',
    name: 'Dark Grimoire Gold',
    description: 'Warm candlelit parchment-on-espresso styling with antique burnished gold borders.',
    css: `${BASE_TIS_STRUCTURE_CSS}
/* === Theme: Dark Grimoire Gold === */
.tis-scene-header {
  background: linear-gradient(90deg, rgba(212, 175, 55, 0.16), rgba(139, 90, 43, 0.1));
  border: 1px solid rgba(212, 175, 55, 0.45);
  color: #f0d99a;
  font-family: Georgia, "Times New Roman", serif;
}
.tis-outer-details {
  background: #171310;
  border: 1px solid #59462d;
  box-shadow: inset 0 0 24px rgba(0, 0, 0, 0.45);
}
.tis-outer-summary {
  background: linear-gradient(90deg, rgba(212, 175, 55, 0.18), rgba(90, 62, 34, 0.12));
  color: #e6c677;
  font-family: Georgia, "Times New Roman", serif;
}
.tis-section {
  background: #1f1a15;
  border: 1px solid #3f3324;
  border-left: 3px solid #c9a252;
}
.tis-section-summary {
  background: linear-gradient(90deg, rgba(201, 162, 82, 0.16), transparent);
  color: #e6cfa0;
}
.tis-section-body { color: #cfc3af; }
.tis-row { background: rgba(201, 162, 82, 0.06); }
.tis-section-body b, .tis-section-body strong { color: #f5d076; }
.tis-section[data-section="bonds"] { border-left-color: #c96d7a; }
.tis-section[data-section="dnd"] { border-left-color: #c45b4d; }
.tis-section[data-section="chekhov"] { border-left-color: #7ea87b; }
`,
  },
  {
    id: 'minimal-frosted-glass',
    name: 'Minimal Frosted Glass',
    description: 'Clean translucent glassmorphism panels with subtle neutral hairlines.',
    css: `${BASE_TIS_STRUCTURE_CSS}
/* === Theme: Minimal Frosted Glass === */
.tis-scene-header {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(8px);
  color: #e5e7eb;
}
.tis-outer-details {
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.12);
  backdrop-filter: blur(10px);
}
.tis-outer-summary {
  background: rgba(255, 255, 255, 0.05);
  color: #f3f4f6;
}
.tis-section {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-left: 3px solid rgba(255, 255, 255, 0.35);
}
.tis-section-summary {
  background: rgba(255, 255, 255, 0.03);
  color: #e5e7eb;
}
.tis-section-body { color: #d1d5db; }
.tis-row { background: rgba(255, 255, 255, 0.03); }
.tis-section-body b, .tis-section-body strong { color: #fde68a; }
`,
  },
  {
    id: 'persona-crimson',
    name: 'Persona Crimson',
    description: 'Bold crimson & charcoal high-contrast styling with punchy headers.',
    css: `${BASE_TIS_STRUCTURE_CSS}
/* === Theme: Persona Crimson === */
.tis-scene-header {
  background: linear-gradient(100deg, #b91c1c, #450a0a);
  border: 1px solid #ef4444;
  border-radius: 2px;
  color: #fef2f2;
  font-weight: 700;
}
.tis-outer-details {
  background: #141214;
  border: 2px solid #dc2626;
  border-radius: 2px;
}
.tis-outer-summary {
  background: linear-gradient(95deg, rgba(220, 38, 38, 0.32), rgba(20, 18, 20, 0.9));
  color: #fecaca;
  letter-spacing: 0.04em;
}
.tis-section {
  background: #1c191c;
  border: 1px solid #3f2226;
  border-left: 4px solid #ef4444;
  border-radius: 2px;
}
.tis-section-summary {
  background: linear-gradient(90deg, rgba(239, 68, 68, 0.2), transparent);
  color: #fca5a5;
}
.tis-section-body { color: #e5e5e5; }
.tis-row { background: rgba(239, 68, 68, 0.07); border-radius: 2px; }
.tis-section-body b, .tis-section-body strong { color: #facc15; }
`,
  },
];

export function resolveUiStudioThemeCss(config: UiStudioConfig): string {
  const builtIn = BUILT_IN_UI_THEMES.find((t) => t.id === config.activeThemeId);
  const customPreset = !builtIn
    ? config.savedPresets.find((p) => p.id === config.activeThemeId)
    : undefined;
  const baseCss = builtIn?.css ?? (customPreset ? `${BASE_TIS_STRUCTURE_CSS}\n${customPreset.css}` : BUILT_IN_UI_THEMES[0].css);
  const extra = config.customCss.trim();
  return extra ? `${baseCss}\n\n/* === User Live Custom CSS === */\n${extra}` : baseCss;
}

export const UI_SELECTOR_GUIDE_MD = `# TavernInAGY Custom UI & HTML Template Selector Guide

Paste this guide into any AI assistant and ask it to write Custom CSS for **State & Settings → Appearance → Custom UI & HTML Template Studio**.

## 1. Native \`<internal_states>\` DOM Structure (Zero Regex Needed)
\`\`\`html
<div class="tis-internal-states">
  <details class="tis-outer-details">
    <summary class="tis-outer-summary">Internal States</summary>
    <div class="tis-outer-body">
      <details class="tis-section" data-section="npc">
        <summary class="tis-section-summary">👥 NPCs</summary>
        <div class="tis-section-body">
          <div class="tis-row"><b>Name</b> <span class="tis-sep">|</span> Status text</div>
        </div>
      </details>
    </div>
  </details>
</div>
\`\`\`

## 2. Auto-Detected \`data-section\` Values
Target individual collapsible state panels via \`.tis-section[data-section="..."]\`:
- \`npc\` — NPCs / Characters / Cast (Teal in default theme)
- \`thoughts\` — Inner Thoughts / Mind / Psyche (Mauve)
- \`bonds\` — Bonds / Relationships / Affection (Rose)
- \`inventory\` — Inventory / Items / Equipment / Currency (Amber)
- \`dnd\` — DnD / Stats / Combat / Rolls / HP (Crimson)
- \`worldsim\` — World Simulation / Events / Rumors / Factions (Sky)
- \`chekhov\` — Chekhov's Guns / Foreshadowing / Plot Hooks (Emerald)
- \`gm\` — GM Notebook / Director Meta / Pacing (Gold)
- \`physics\` — Spatial / Physics / Outfit / Posture (Sapphire)
- \`generic\` — Fallback for any other nested \`<details>\`

## 3. Scene Header & Pop-in Graphics Classes
- \`.tis-scene-header\` — Auto-styled \`[ 🕰️ Time | 📅 Date | 📍 Location ]\` header bar
- \`.tis-scene-sep\` — Pipe separator \`|\` inside scene headers
- \`.tis-pop-graphics\` — Custom "Pop in Graphics" HTML visual widgets
- \`.tis-row\` / \`.tis-row-plain\` — Individual state lines inside sections
- \`.tis-section-body b\` — Highlighted labels inside state rows

## 4. Chat Message, Prose & Thinking Classes
- \`.story-paper\` — Assistant message card container
- \`.user-bubble\` — User message bubble container
- \`.story-prose\` — Plain prose paragraph block
- \`.story-prose q\` — Spoken dialogue (\`"..."\` / \`“...”\`)
- \`.story-prose em\` — Internal thoughts / actions (\`*...*\`)
- \`.story-prose .st-single-quote\` — Single-quoted / ambient text (\`'...' \` / \`‘...’\`)
- \`.thought-process-fold\` / \`.thought-process-body\` — Collapsible \`💭 Thought Process\` panel

## 5. Useful Root Theme CSS Variables
- \`--ink-bg\`, \`--ink-surface\`, \`--ink-surface-2\`, \`--ink-header\`
- \`--ink-border\`, \`--ink-border-strong\`, \`--ink-accent\`, \`--ink-accent-soft\`
- \`--ink-text\`, \`--ink-text-bright\`, \`--ink-text-muted\`
- \`--prose-color\`, \`--prose-dialogue-color\`, \`--prose-thought-color\`, \`--prose-single-quote-color\`
`;
