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

const PAPER_GRAIN_SVG =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.045'/%3E%3C/svg%3E\")";

export const BUILT_IN_UI_THEMES: ReadonlyArray<BuiltInUiThemePreset> = [
  {
    id: 'aged-sepia-gazette',
    name: 'Aged Sepia Gazette',
    description: 'Default classic Vintage Broadsheet Newspaper — warm aged newsprint (#ebe3d1), charcoal press ink, burgundy accents, double hairline rules & editorial datelines.',
    css: `${BASE_TIS_STRUCTURE_CSS}
/* === Theme: Aged Sepia Gazette (Default Vintage Broadsheet) === */
:root {
  --ink-bg: #ebe3d1;
  --ink-surface: #f3ecdd;
  --ink-surface-2: #e2d8c3;
  --ink-header: #dfd4be;
  --ink-border: #c2b49a;
  --ink-border-strong: #87775e;
  --ink-text: #1c1915;
  --ink-text-bright: #100e0b;
  --ink-text-muted: #5a5042;
  --ink-text-dim: #7b6f5e;
  --ink-quote-bar: #7d2020;
  --ink-quote-text: #4c4236;
  --ink-toggle-on: #7d2020;
  --ink-toggle-knob: #f5efe2;
  --ink-toggle-off-border: #8c7d64;
  --ink-accent: #7d2020;
  --ink-accent-soft: rgba(125, 32, 32, 0.10);
  --ink-danger: #9b2222;
  --prose-color: #1c1915;
  --prose-dialogue-color: #214e35;
  --prose-thought-color: #5b4b39;
  --prose-single-quote-color: #7a4419;
}
body {
  background-color: #ebe3d1;
  background-image: ${PAPER_GRAIN_SVG}, linear-gradient(180deg, rgba(135, 119, 94, 0.06) 0%, transparent 120px);
  color: #1c1915;
}
.story-paper {
  background: #f3ecdd;
  border-color: #c2b49a;
  border-radius: 1px;
  box-shadow: 0 1px 0 rgba(28, 25, 21, 0.06);
}
.user-bubble {
  background: #e5dbc7;
  border-color: #bfb196;
  border-left: 3px solid #7d2020;
  color: #1c1915;
  border-radius: 1px;
}
.btn {
  background: #e7decb;
  border-color: #b7a88c;
  color: #1c1915;
  border-radius: 2px;
}
.btn:hover:not(:disabled) {
  background: #ddd1ba;
  border-color: #7d2020;
}
.btn-primary {
  background: #7d2020;
  border-color: #631818;
  color: #f6efe2;
}
.btn-primary:hover:not(:disabled) {
  background: #671919;
  border-color: #4f1212;
}
.badge {
  background: #e2d8c3;
  border-color: #b9aa8e;
  color: #3d352a;
}
.input, .textarea, .select, .composer-input {
  background: #f6f0e3;
  border-color: #b7a88c;
  color: #1c1915;
}
.input:focus, .textarea:focus, .select:focus, .composer-input:focus {
  border-color: #7d2020;
}
.tis-scene-header {
  justify-content: center;
  background: linear-gradient(180deg, rgba(125, 32, 32, 0.05), rgba(135, 119, 94, 0.08));
  border-top: 3px double #87775e;
  border-bottom: 3px double #87775e;
  border-left: none;
  border-right: none;
  border-radius: 0;
  padding: 5px 10px;
  color: #3a2f24;
  font-family: Georgia, "Book Antiqua", serif;
  font-size: 11.5px;
  letter-spacing: 0.07em;
  text-transform: uppercase;
}
.tis-scene-sep { color: #7d2020; opacity: 0.7; }
.tis-outer-details {
  background: #ede5d3;
  border: 1px solid #b5a689;
  border-top: 3px double #87775e;
  border-radius: 1px;
  box-shadow: 0 2px 6px rgba(28, 25, 21, 0.08);
}
.tis-outer-summary {
  background: linear-gradient(90deg, rgba(125, 32, 32, 0.10), rgba(135, 119, 94, 0.05));
  color: #3f1818;
  border-bottom: 1px solid #c7b99f;
  font-family: Georgia, "Book Antiqua", serif;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  font-size: 11.5px;
}
.tis-section {
  background: #f5efe2;
  border: 1px solid #cbbda3;
  border-left-width: 3px;
  border-radius: 1px;
}
.tis-section-body { color: #26221c; }
.tis-row { background: rgba(135, 119, 94, 0.07); border-bottom: 1px dotted rgba(135, 119, 94, 0.25); border-radius: 0; }
.tis-section-body b, .tis-section-body strong { color: #6e1c1c; }
.tis-section[data-section="npc"] { border-left-color: #2f5d62; }
.tis-section[data-section="npc"] > .tis-section-summary { background: rgba(47, 93, 98, 0.09); color: #214549; }
.tis-section[data-section="thoughts"] { border-left-color: #6b4668; }
.tis-section[data-section="thoughts"] > .tis-section-summary { background: rgba(107, 70, 104, 0.09); color: #51324f; }
.tis-section[data-section="bonds"] { border-left-color: #8f2d3c; }
.tis-section[data-section="bonds"] > .tis-section-summary { background: rgba(143, 45, 60, 0.09); color: #6e1e2b; }
.tis-section[data-section="inventory"] { border-left-color: #8c5a1b; }
.tis-section[data-section="inventory"] > .tis-section-summary { background: rgba(140, 90, 27, 0.10); color: #6b4310; }
.tis-section[data-section="dnd"] { border-left-color: #8b1e1e; }
.tis-section[data-section="dnd"] > .tis-section-summary { background: rgba(139, 30, 30, 0.10); color: #6e1515; }
.tis-section[data-section="worldsim"] { border-left-color: #2a4d69; }
.tis-section[data-section="worldsim"] > .tis-section-summary { background: rgba(42, 77, 105, 0.09); color: #1e3a50; }
.tis-section[data-section="chekhov"] { border-left-color: #2d5a3c; }
.tis-section[data-section="chekhov"] > .tis-section-summary { background: rgba(45, 90, 60, 0.09); color: #1f442c; }
.tis-section[data-section="gm"] { border-left-color: #7c5c1e; }
.tis-section[data-section="gm"] > .tis-section-summary { background: rgba(124, 92, 30, 0.11); color: #5c4312; }
.tis-section[data-section="physics"] { border-left-color: #3d5266; }
.tis-section[data-section="physics"] > .tis-section-summary { background: rgba(61, 82, 102, 0.09); color: #2b3c4d; }
.tis-section[data-section="generic"] { border-left-color: #6f6556; }
.tis-section[data-section="generic"] > .tis-section-summary { background: rgba(111, 101, 86, 0.09); color: #3d352a; }
`,
  },
  {
    id: 'midnight-noir-press',
    name: 'Midnight Noir Press',
    description: 'Dark Broadsheet Edition for night reading — charcoal-inked newsprint (#161411), warm antique cream ink, muted brass & crimson press rules.',
    css: `${BASE_TIS_STRUCTURE_CSS}
/* === Theme: Midnight Noir Press (Dark Broadsheet Edition) === */
:root {
  --ink-bg: #161411;
  --ink-surface: #1e1b17;
  --ink-surface-2: #26221c;
  --ink-header: #12100d;
  --ink-border: #3a3329;
  --ink-border-strong: #5a4f3f;
  --ink-text: #dfd6c3;
  --ink-text-bright: #f0e8d6;
  --ink-text-muted: #9a8f7c;
  --ink-text-dim: #6e6556;
  --ink-quote-bar: #c59b57;
  --ink-quote-text: #b9ae9a;
  --ink-toggle-on: #c59b57;
  --ink-toggle-knob: #161411;
  --ink-toggle-off-border: #6e6455;
  --ink-accent: #c59b57;
  --ink-accent-soft: rgba(197, 155, 87, 0.14);
  --ink-danger: #c4564e;
  --prose-color: #e4dccb;
  --prose-dialogue-color: #9dc5a0;
  --prose-thought-color: #b5a790;
  --prose-single-quote-color: #d7ae6a;
}
body {
  background-color: #161411;
  background-image: ${PAPER_GRAIN_SVG}, linear-gradient(180deg, rgba(197, 155, 87, 0.04) 0%, transparent 140px);
  color: #dfd6c3;
}
.story-paper {
  background: #1e1b17;
  border-color: #3a3329;
  border-radius: 1px;
}
.user-bubble {
  background: rgba(197, 155, 87, 0.07);
  border-color: #3a3329;
  border-left: 3px solid #c59b57;
  border-radius: 1px;
}
.tis-scene-header {
  justify-content: center;
  background: linear-gradient(180deg, rgba(197, 155, 87, 0.08), rgba(180, 74, 74, 0.06));
  border-top: 3px double #5a4f3f;
  border-bottom: 3px double #5a4f3f;
  border-left: none;
  border-right: none;
  border-radius: 0;
  padding: 5px 10px;
  color: #e5d5b3;
  font-family: Georgia, "Book Antiqua", serif;
  font-size: 11.5px;
  letter-spacing: 0.07em;
  text-transform: uppercase;
}
.tis-scene-sep { color: #c59b57; opacity: 0.75; }
.tis-outer-details {
  background: #1a1713;
  border: 1px solid #3f372b;
  border-top: 3px double #6a5c46;
  border-radius: 1px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
}
.tis-outer-summary {
  background: linear-gradient(90deg, rgba(197, 155, 87, 0.12), rgba(180, 74, 74, 0.06));
  color: #ebd6ab;
  border-bottom: 1px solid #352e24;
  font-family: Georgia, "Book Antiqua", serif;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  font-size: 11.5px;
}
.tis-section {
  background: #211d18;
  border: 1px solid #383127;
  border-left-width: 3px;
  border-radius: 1px;
}
.tis-section-body { color: #dfd6c3; }
.tis-row { background: rgba(197, 155, 87, 0.05); border-bottom: 1px dotted rgba(197, 155, 87, 0.16); border-radius: 0; }
.tis-section-body b, .tis-section-body strong { color: #dfba77; }
.tis-section[data-section="npc"] { border-left-color: #6ba8a9; }
.tis-section[data-section="npc"] > .tis-section-summary { background: rgba(107, 168, 169, 0.12); color: #9fd1d2; }
.tis-section[data-section="thoughts"] { border-left-color: #b68fb8; }
.tis-section[data-section="thoughts"] > .tis-section-summary { background: rgba(182, 143, 184, 0.12); color: #d6b6d8; }
.tis-section[data-section="bonds"] { border-left-color: #c97380; }
.tis-section[data-section="bonds"] > .tis-section-summary { background: rgba(201, 115, 128, 0.12); color: #e6a2ac; }
.tis-section[data-section="inventory"] { border-left-color: #d49b54; }
.tis-section[data-section="inventory"] > .tis-section-summary { background: rgba(212, 155, 84, 0.12); color: #ecc086; }
.tis-section[data-section="dnd"] { border-left-color: #c95d5d; }
.tis-section[data-section="dnd"] > .tis-section-summary { background: rgba(201, 93, 93, 0.13); color: #ea9999; }
.tis-section[data-section="worldsim"] { border-left-color: #6d9dc5; }
.tis-section[data-section="worldsim"] > .tis-section-summary { background: rgba(109, 157, 197, 0.12); color: #a3c8e6; }
.tis-section[data-section="chekhov"] { border-left-color: #74ad86; }
.tis-section[data-section="chekhov"] > .tis-section-summary { background: rgba(116, 173, 134, 0.12); color: #a5d4b4; }
.tis-section[data-section="gm"] { border-left-color: #c59b57; }
.tis-section[data-section="gm"] > .tis-section-summary { background: rgba(197, 155, 87, 0.15); color: #e9c98d; }
.tis-section[data-section="physics"] { border-left-color: #7d98b3; }
.tis-section[data-section="physics"] > .tis-section-summary { background: rgba(125, 152, 179, 0.12); color: #b1c7dd; }
.tis-section[data-section="generic"] { border-left-color: #9a8f7c; }
.tis-section[data-section="generic"] > .tis-section-summary { background: rgba(154, 143, 124, 0.11); color: #dfd6c3; }
`,
  },
  {
    id: 'catppuccin-mocha-neon',
    name: 'Catppuccin Mocha Neon',
    description: 'Sleek dark theme with distinct neon accent borders & subtle gradient headers per section.',
    css: `${BASE_TIS_STRUCTURE_CSS}
/* === Theme: Catppuccin Mocha Neon === */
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
