/**
 * Shared, dependency-free token estimator used by BOTH the backend prompt assembler and the
 * side-pane UI so the per-message counts ("#152 • 2276t"), per-prompt counts, and the
 * "Total Tokens: X / Context Size" readout all agree with what the budget trimmer enforces.
 *
 * Heuristic tuned for mixed CJK + Latin roleplay text against cl100k/o200k-class tokenizers:
 * - CJK ideographs / fullwidth punctuation ≈ 1.1 tokens per character
 * - Everything else ≈ 3.8 characters per token
 */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 1.1 + other / 3.8);
}

/** Compact human label used across the UI, e.g. `2276t`. */
export function formatTokenCount(n: number): string {
  return `${Math.max(0, Math.round(n))}t`;
}
