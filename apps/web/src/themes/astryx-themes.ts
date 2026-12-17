import { agentOfficeTheme } from "./agent-office/agent-office.js";
import "./agent-office/agent-office.css";
import "../styles/fonts.css";

export const themes = {
  "agent-office": agentOfficeTheme,
} as const;

export type ThemeSlug = keyof typeof themes;

export const defaultThemeSlug: ThemeSlug = "agent-office";
