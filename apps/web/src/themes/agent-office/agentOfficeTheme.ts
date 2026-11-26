import { defineTheme } from "@astryxdesign/core/theme";
import { stoneTheme } from "@astryxdesign/theme-stone";

export const agentOfficeTheme = defineTheme({
  name: "agent-office",
  extends: stoneTheme,
  radius: {
    base: 7,
    multiplier: 1.25,
  },
  tokens: {
    "--color-accent": ["#d64e24", "#ff8252"],
    "--color-accent-muted": ["rgba(214, 78, 36, 0.13)", "rgba(255, 130, 82, 0.19)"],
    "--color-on-accent": ["#ffffff", "#141824"],
    "--color-text-accent": ["#b53d18", "#ffa17a"],
    "--color-icon-accent": ["#c6461f", "#ff9062"],

    "--color-background-body": ["#f5f0e8", "#0f121e"],
    "--color-background-surface": ["#fcfaf6", "#161a2b"],
    "--color-background-card": ["#ffffff", "#1d2236"],
    "--color-background-popover": ["#ffffff", "#232940"],
    "--color-background-muted": ["rgba(27, 30, 48, 0.05)", "rgba(243, 239, 231, 0.065)"],

    "--color-text-primary": ["#1b1e30", "#f3efe7"],
    "--color-text-secondary": ["#56596d", "#a8aec4"],
    "--color-text-disabled": ["#9798a6", "#64697f"],
    "--color-icon-primary": ["#1b1e30", "#f3efe7"],
    "--color-icon-secondary": ["#56596d", "#a8aec4"],

    "--color-border": ["rgba(27, 30, 48, 0.11)", "rgba(243, 239, 231, 0.12)"],
    "--color-border-emphasized": ["rgba(27, 30, 48, 0.24)", "rgba(243, 239, 231, 0.25)"],
    "--color-neutral": ["rgba(27, 30, 48, 0.07)", "rgba(243, 239, 231, 0.095)"],
    "--color-overlay": ["rgba(15, 18, 30, 0.46)", "rgba(7, 9, 16, 0.68)"],
    "--color-overlay-hover": ["rgba(27, 30, 48, 0.048)", "rgba(255, 255, 255, 0.06)"],
    "--color-overlay-pressed": ["rgba(27, 30, 48, 0.095)", "rgba(255, 255, 255, 0.12)"],

    "--color-success": ["#0b875b", "#18c28c"],
    "--color-success-muted": ["rgba(11, 135, 91, 0.12)", "rgba(24, 194, 140, 0.17)"],
    "--color-on-success": ["#ffffff", "#0b1e18"],
    "--color-warning": ["#c47f0a", "#f4b942"],
    "--color-warning-muted": ["rgba(196, 127, 10, 0.13)", "rgba(244, 185, 66, 0.17)"],
    "--color-on-warning": ["#ffffff", "#1e1a10"],
    "--color-error": ["#c9244b", "#f75577"],
    "--color-error-muted": ["rgba(201, 36, 75, 0.11)", "rgba(247, 85, 119, 0.17)"],
    "--color-on-error": ["#ffffff", "#1b0d12"],
  },
});
