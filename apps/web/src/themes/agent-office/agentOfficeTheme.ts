import { defineTheme } from "@astryxdesign/core/theme";

export const agentOfficeTheme = defineTheme({
  name: "agent-office",
  radius: {
    base: 4,
    multiplier: 0.75,
  },
  tokens: {
    "--font-family-body":
      'Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    "--font-family-heading":
      'Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    "--font-family-code":
      '"JetBrains Mono", "SF Mono", Monaco, Consolas, monospace',

    "--color-accent": ["#18181b", "#f4f4f5"],
    "--color-accent-muted": ["rgba(24, 24, 27, 0.08)", "rgba(244, 244, 245, 0.12)"],
    "--color-on-accent": ["#ffffff", "#111113"],
    "--color-text-accent": ["#18181b", "#f4f4f5"],
    "--color-icon-accent": ["#18181b", "#f4f4f5"],

    "--color-background-body": ["#f5f5f4", "#111113"],
    "--color-background-surface": ["#ffffff", "#18181b"],
    "--color-background-card": ["#ffffff", "#202024"],
    "--color-background-popover": ["#ffffff", "#242429"],
    "--color-background-muted": ["rgba(24, 24, 27, 0.045)", "rgba(255, 255, 255, 0.055)"],

    "--color-text-primary": ["#18181b", "#f4f4f5"],
    "--color-text-secondary": ["#52525b", "#a1a1aa"],
    "--color-text-disabled": ["#a1a1aa", "#52525b"],
    "--color-icon-primary": ["#18181b", "#f4f4f5"],
    "--color-icon-secondary": ["#52525b", "#a1a1aa"],

    "--color-border": ["rgba(24, 24, 27, 0.10)", "rgba(255, 255, 255, 0.10)"],
    "--color-border-emphasized": ["rgba(24, 24, 27, 0.22)", "rgba(255, 255, 255, 0.22)"],
    "--color-neutral": ["rgba(24, 24, 27, 0.06)", "rgba(255, 255, 255, 0.08)"],
    "--color-overlay": ["rgba(9, 9, 11, 0.42)", "rgba(0, 0, 0, 0.65)"],
    "--color-overlay-hover": ["rgba(24, 24, 27, 0.045)", "rgba(255, 255, 255, 0.06)"],
    "--color-overlay-pressed": ["rgba(24, 24, 27, 0.09)", "rgba(255, 255, 255, 0.11)"],

    "--color-success": ["#15803d", "#4ade80"],
    "--color-success-muted": ["rgba(21, 128, 61, 0.10)", "rgba(74, 222, 128, 0.14)"],
    "--color-on-success": ["#ffffff", "#052e16"],
    "--color-warning": ["#b45309", "#fbbf24"],
    "--color-warning-muted": ["rgba(180, 83, 9, 0.10)", "rgba(251, 191, 36, 0.14)"],
    "--color-on-warning": ["#ffffff", "#1c1917"],
    "--color-error": ["#b91c1c", "#f87171"],
    "--color-error-muted": ["rgba(185, 28, 28, 0.10)", "rgba(248, 113, 113, 0.14)"],
    "--color-on-error": ["#ffffff", "#1f0909"],
  },
});
