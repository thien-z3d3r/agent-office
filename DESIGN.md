# DESIGN.md: Agent Office Visual Direction

## Design Read
- **Product:** Self-hosted 3D multi-agent engineering workspace with a spatial React HUD over an interactive Three.js office floor.
- **Dials:** `ENERGY 1 (Calm)` | `RHYTHM 2 (Balanced)` | `MOTION 1 (Minimal: hover states + active-stage pulse only)`
- **Visual Direction:** Neutral architectural surfaces paired with warm cel-shaded 3D geometry. Chrome stays crisp, quiet, and anchored at the viewport edges so the 3D office stage remains the primary focus.

## Decision Reasons (R-31)
- **Palette:** Monochrome zinc chrome keeps UI controls neutral so the 8 role tint colors and cel-shaded 3D stage remain the visual focal point without color clutter.
- **Layout:** Edge-anchored top bar, collapsible right drawer, and compact bottom docks maximize unobstructed 3D viewport area while matching the operator workflow (monitor -> inspect -> approve -> dispatch).
- **Typography:** Local Latin `Figtree` provides clean UI legibility at compact HUD sizes while `JetBrains Mono` aligns tabular token counts, model IDs, and worktree diffs.
- **Icons:** Functional `lucide-react` icons paired with explicit labels or accessible names communicate concrete actions (camera views, pipeline stages, settings) without decorative AI clichés.
- **Elevation & Motion:** Flat bordered panels separate structural chrome from elevated floating docks and dialogs (`--studio-shadow` reserved for floating layers only); motion stays restricted to hover/focus transitions and an active-stage SVG flow rail that stops when idle or under `prefers-reduced-motion`.

## Design System & Theme Architecture
- **Component System:** `@astryxdesign/core` (`Theme`, `Button`, `IconButton`, `Selector`, `SegmentedControl`, `DropdownMenu`, `TabList`, `Tab`, `Badge`, `Banner`, `Card`, `Dialog`, `DialogHeader`, `CommandPalette`, `MetadataList`, `Token`, `TextInput`, `TextArea`, `Switch`, `ProgressBar`, `Stepper`, `Code`, `CodeBlock`, `Collapsible`, `EmptyState`, `StatusDot`, `Timestamp`, `Kbd`, `List`, `Avatar`, `HStack`, `VStack`, `Text`, `Heading`, `Divider`).
- **Standalone Theme:** `apps/web/src/themes/agent-office/agentOfficeTheme.ts`, compiled with `astryx theme build` into `agent-office.css` and `agent-office.js` and registered through `apps/web/src/astryx-themes.ts` (no unused `@astryxdesign/theme-stone` runtime CSS or JS).
- **Modular Styles & Cascade Layers:** `@layer reset, astryx-base, astryx-theme, app-hud;` declared in `apps/web/src/styles/index.css`, importing modular feature stylesheets (`tokens.css`, `layout.css`, `topbar.css`, `drawer.css`, `pipeline.css`, `modals.css`, `responsive.css`).

## Color Palette & Verified Contrast (Day & Night Modes)
All text pairings exceed WCAG 2.1 AA (`>= 4.5:1`), and all interactive control boundaries and track indicators exceed WCAG 1.4.11 (`>= 3.0:1`):

- **Day Mode (`light`):**
  - Surfaces: `--color-background-body: #f5f5f4`, `--color-background-surface: #ffffff`, `--color-background-card: #ffffff`, `--color-background-popover: #ffffff`
  - Text: `--color-text-primary: #18181b` (17.72:1 on `#ffffff`), `--color-text-secondary: #52525b` (7.73:1 on `#ffffff`, 7.09:1 on `#f5f5f4`)
  - Accent: `--color-accent: #18181b` with `--color-on-accent: #ffffff` (17.72:1)
  - Borders & Tracks: structural divider `--color-border: rgba(24, 24, 27, 0.14)`; interactive control border & track `--color-border-emphasized: #85858f` (3.65:1 on `#ffffff`, 3.35:1 on `#f5f5f4`)
  - Semantic Status: success `#15803d` (5.02:1), warning `#b45309` (5.02:1), error `#b91c1c` (6.47:1)
- **Night Mode (`dark`):**
  - Surfaces: `--color-background-body: #111113`, `--color-background-surface: #18181b`, `--color-background-card: #202024`, `--color-background-popover: #242429`
  - Text: `--color-text-primary: #f4f4f5` (16.12:1 on `#18181b`), `--color-text-secondary: #a1a1aa` (6.91:1 on `#18181b`, 6.33:1 on `#202024`)
  - Accent: `--color-accent: #f4f4f5` with `--color-on-accent: #111113` (16.12:1)
  - Borders & Tracks: structural divider `--color-border: rgba(255, 255, 255, 0.14)`; interactive control border & track `--color-border-emphasized: #7c7c87` (4.29:1 on `#18181b`, 3.94:1 on `#202024`, 3.74:1 on `#242429`)
  - Semantic Status: success `#4ade80` (10.17:1), warning `#fbbf24` (10.61:1), error `#f87171` (6.40:1)

## Spatial Layout & UX Decisions
- **Single-Row Floating Command Bar:** `TopBar` and `HudDock` group brand status, Pipeline status pill, Provider selector, active Model shortcut, 3-way Camera switcher (`Office` / `Standup` / `Loft`), single primary `Dispatch` button, `Demos` menu, `Search` (`Ctrl+K` / `Cmd+K`), Settings, Day/Night toggle, and Drawer toggle without overlapping 3D wall boards.
- **Unified Collapsible Workspace Drawer:** `SidePanel` hosts four tabs (`Workers`, `Pipeline`, `Tasks`, `Feed`) above a compact `SpendPanel` footer (`ProgressBar` bound to configured `limits.dailyUsd` plus `Reduced motion` and `Low GPU` switches). On narrow viewports (`<= 760px`), the drawer opens as a full-viewport sheet with its own close button so it never overlaps wrapped topbar controls.
- **Activity Access Across Viewports:** Desktop shows the collapsible bottom-left `EventFeed` (`#office-events`), while tablet and mobile users access the full filterable `ActivityPanel` inside the `Feed` tab of the drawer. Skip-links always target a visible landmark (`#office-panels`, `#office-events`, or `#stage-main`).
- **Pipeline Studio & Honest Telemetry:** `PipelineBoardModal` renders the S0-S9 workflow across 4 zones with `RingGauge` meters, Obsidian Vault KPIs, and deduplicated Compound Lessons. Unmeasured metrics display `--` rather than fallback percentages, and the SVG signal rail animates only while a stage is actively running (and halts under `prefers-reduced-motion` or the `Reduced motion` toggle).
- **Typography & Icons:** Local Latin-subset `Figtree` (400-700) and `JetBrains Mono` (400-700) loaded via `apps/web/src/styles/fonts.css`, paired with functional `lucide-react` icons through Astryx `<Icon />`.
