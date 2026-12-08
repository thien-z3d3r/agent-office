import { agentOfficeTheme } from "./themes/agent-office/agent-office.js";
import "./themes/agent-office/agent-office.css";
import "./styles/fonts.css";

export const themes = {
  "agent-office": agentOfficeTheme,
} as const;

export type ThemeSlug = keyof typeof themes;

export const defaultThemeSlug: ThemeSlug = "agent-office";
