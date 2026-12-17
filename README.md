# Agent Office

Agent Office is a self-hosted 3D workspace for running multi-agent software tasks on a local machine. One configured AI provider powers all 8 engineering roles (`em`, `pm`, `tl`, `fe`, `be`, `qa`, `reviewer`, `devops`), each working inside an isolated Git worktree. A Three.js cel-shaded 3D scene and a React HUD built with Astryx (`@astryxdesign/core`) display live tool calls, terminal output, worktree diffs, pipeline stages, and Director approval gates over WebSocket.

![Agent Office 3D workspace in day mode](docs/screenshots/01-overview-day.png)

## Architecture

The repository is an npm workspace monorepo. Backend hexagonal boundaries (`domain <- ports <- application <- adapters`), protocol purity (`packages/protocol/src/`), and zero circular imports in `apps/web/src/` are enforced automatically by `scripts/arch-check.ts`.

| Path | Layer | Responsibility |
|---|---|---|
| `packages/protocol/src/` | Shared contract | Modular Zod schemas (`schemas/{common,ticket,pipeline,config,events}.ts`), shared constants (`constants/{roles,providers,pipeline}.ts`), initial snapshot builder (`state.ts`), and pure event reducer (`reducer.ts`) covering all `AgentEvent` variants, `Ticket`, `TaskTableRow`, `PipelineRunState`, `Obsidian*` DTOs, and `OfficeConfig`. |
| `apps/server/src/domain/` | Domain | Ticket state machine (`ticket-machine.ts`), shell command policy (`command-policy.ts`), provider registry (`providers.ts`), curated model catalog (`model-catalog.ts`), pipeline heuristics (`pipeline.ts`), and role tool rules (`roles.ts`). Pure TypeScript with zero Node I/O imports. |
| `apps/server/src/ports/` | Ports | Split interfaces for `AgentRuntimePort` (`runtime.ts`), `EventStorePort` / `SecretStorePort` (`event-store.ts`), `WorkspacePort` (`worktree.ts`), `ModelDiscoveryPort` / `ModelMetadataPort` / `ModelCatalogCachePort` (`model-discovery.ts`), `OAuthWatcherPort` (`oauth.ts`), and `ObsidianPipelinePort` (`obsidian.ts`). |
| `apps/server/src/config/` | Config | `load-config.ts` loads `office.config.yaml`, expands `~` paths, resolves the `jcode` binary, manages the per-machine `0600` `.office-data/.master-key`, and bootstraps the isolated standalone `.office-data/sandbox-repo`. |
| `apps/server/src/application/` | Application | `OfficeOrchestrator` (`orchestrator.ts` with concurrency semaphore, ticket cancellation, and batched commits), `ModelSyncService` (`model-sync-service.ts` with SWR polling, SQLite warm-start, OAuth/secret triggers, and drift detection), `TaskTable` builder (`task-table.ts`), modular stage runner (`stage-runner/{types,context,prompts,run-stage,drive-ticket}.ts`), and standup flow (`standup.ts`). |
| `apps/server/src/adapters/` | Adapters | `SQLiteOfficeStore` (`node:sqlite` WAL mode, `busy_timeout = 5000`, secondary indexes, model/metadata caches, transactional `appendBatch`, `checkpointAndClose`, AES-256-GCM secrets), `GitWorktreeAdapter` (standalone repo guard, merge mutex, process-tree cleanup, symlink containment), async cached `ObsidianVaultPipelineAdapter`, modular HTTP/WS server (`http/{server,ws-hub,static-files,http-utils}.ts`, `http/routes/{system,tickets,providers,obsidian,workspace}.ts`), live model discovery (`models/{model-discovery,model-metadata-registry}.ts`), OAuth PKCE SSO (`oauth/oauth-sso.ts`), and runtime adapters (`runtimes/{scripted,default-harness/*,jcode/*,ai-sdk/*}`). |
| `apps/web/src/scene/` | 3D scene | `OfficeCanvas.tsx` (on-demand WebGL loop, A* pathing over `36x26` grid, adaptive frame pacing, deferred laptop throttle wake timer, movement-gated shadows), `toon.ts`, `toon-outline.ts`, modular actors under `actors/` (`worker-pool.ts`, `worker-stance.ts`, `laptop-pool.ts`, `office-dog.ts`, `confetti.ts`), `models.ts`, `nav-and-intent.ts`, and room builders under `world/`. |
| `apps/web/src/features/` | 2D HUD | Feature-grouped React modules (`hud/`, `drawer/`, `activity/`, `approvals/`, `pipeline/`, `inspector/`, `dispatch/`, `providers/`, `workspace/`, `command-palette/`) plus `shared/ui/` (`ModalDialog`, `RingGauge`, `ErrorBoundary`) and `types/ui.ts`. |
| `apps/web/src/styles/` | Styles | Modular cascade-layered stylesheets (`index.css`, `tokens.css`, `layout.css`, `topbar.css`, `drawer.css`, `pipeline.css`, `modals.css`, `responsive.css`, `fonts.css`). |
| `apps/web/src/themes/` | Theme | Unified Astryx theme registry (`astryx-themes.ts`) and standalone `agent-office/` theme (`agentOfficeTheme.ts`, `agent-office.css`, `agent-office.js`), paired with Latin-only `Figtree` and `JetBrains Mono` fonts. |
| `apps/web/src/store/` | Client state | Zustand store (`office-store.ts` with 56 ms streaming batching, event ID deduplication, `limits` sync, and `Low GPU` persistence), shared selectors (`selectors.ts`), WebSocket/REST client (`office-transport.ts`), provider catalog helpers (`provider-catalog.ts`), and default roles (`default-roles.ts`). |
| `assets/` | 3D assets | Headless Blender Python builders (`assets/scripts/build_*.py`, `export_all.py`) and GLB budget checker (`assets/scripts/check_budgets.ts`). |
| `scripts/` | Tooling | Architecture and cycle checker (`arch-check.ts`) and online SQLite backup script (`backup-sqlite.ts`). |

## Single-provider execution and task table

You configure one active provider for the whole office (`snapshot.activeProvider`, defaulting to `antigravity` via `jcode` OAuth). Switch it live from the top command bar or through `POST /api/provider`. Each active provider supports an optional default model override (`snapshot.activeModel`) and per-role overrides (`snapshot.roleModels`). The server resolves each role using `roleModels[role] ?? activeModel ?? providerDefaultModel` and clears old role overrides when you switch to a different provider. There is no cross-provider fallback.

Dispatching a ticket or replaying a fixture creates an ordered Task Table (`TaskTableRow[]`) matched to the ticket size (`S`, `M`, or `L`) and primary engineer (`fe` or `be`):

1. Size `S` generates 4 rows: EM triage (`task-table/<id>.json`), FE or BE implementation in `.worktrees/ticket-<id>`, Reviewer diff audit (`git diff main...agent/<id>`), and DevOps build verification plus Director merge approval (`git merge agent/<id> -> main`).
2. Size `M` generates 5 rows, adding a QA verification step in the shared ticket worktree between Review and DevOps.
3. Size `L` generates 7 rows, adding PM specification (`docs/specs/<id>.md`) and TL architecture notes (`docs/adr/<id>.md`) before implementation, followed by Review, QA, and DevOps.

![Unified provider selector and task table](docs/screenshots/02-provider-task-table.png)

## Interface and controls

The 2D HUD uses `@astryxdesign/core` components styled with the standalone `agent-office` theme in light (Day) and dark (Night) modes. A single top command bar (`TopBar` and `HudDock`) holds the connection status indicator, active worker count, Pipeline status pill, active provider selector, active model shortcut, 3-way camera switcher (`Office`, `Standup`, `Loft`), primary `Dispatch` button, `Demos` menu, `Search` (`Ctrl+K` / `Cmd+K`), settings button, Day/Night switch, and drawer toggle.

On the right, a collapsible workspace drawer (`SidePanel`) groups the `Workers`, `Pipeline`, `Tasks`, and `Feed` tabs above a compact footer (`SpendPanel`) with the session spend meter (bound to configured `limits.dailyUsd`), `Reduced motion` switch, and `Low GPU` switch. Desktop viewports also display a bottom-left `Activity` ticker (`EventFeed`) and bottom-center `PipelineDock`. When an agent hits an approval gate, a floating `ApprovalDock` appears at the bottom center.

### Agent inspector

Click any 3D worker or any row in `Workers`, `Tasks`, or `Feed` to open the Agent Inspector dialog. A role tab strip across the top switches between all 8 seats. Below it, the dialog shows the active provider and runtime, resolved model (marked as default or override), sub-agent ID (`sub-<provider>-<role>-<order>`), token and USD totals, allowed tool chips, a copyable Laptop Terminal Stream, and a syntax-highlighted Git Worktree Diff.

![Agent inspector modal showing terminal stream and worktree diff](docs/screenshots/03-agent-inspector.png)

### Standup room and Director loft

Selecting `Standup` in the top camera switcher calls `POST /api/standup`, moves the camera to the glass meeting room, opens the proximity-triggered sliding doors as all 8 workers walk to their chairs, and updates the meeting whiteboard with active ticket details.

![Standup meeting room view](docs/screenshots/04-standup-room.png)

Selecting `Loft` shifts the camera to the tripod telescope in the Director Loft overlooking the main floor. Press `Escape` or click `Exit Telescope` to return to the overview camera.

![Director loft telescope view](docs/screenshots/05-loft-telescope.png)

### Providers, credentials, and real-time model sync

The settings modal (`Providers, Models & Credentials`) splits into two tabs:

- Credentials & Runtime picks the active provider and execution runtime (`ai-sdk` or `jcode`), probes `jcode` OAuth status or encrypted SQLite API keys, summarizes the active default model, and notes when `jcode` CLI runs outside Agent Office's inline command approval hook.
- Model Catalog shows live sync health (`ok`, `auth_missing`, `auth_expired`, `cli_missing`, `rate_limited`, `network_error`), triggers immediate sync (`POST /api/providers/:id/models/sync`), updates in real time over WebSocket (`models.updated` and `auth.updated` when API secrets change or `~/.jcode` OAuth files update), warns on unavailable pinned models, supports dynamic `auto:<tier>` aliases (`auto:flagship`, `auto:coding`, `auto:balanced`, `auto:fast`, `auto:reasoning`), and configures per-role overrides across all 8 roles.
- Metadata enrichment fetches upstream capabilities, context/output limits, and pricing from `models.dev` with `ETag` caching in SQLite (`metadata_cache`) while preserving `source: "live"` provider truth first.

![Providers and OAuth settings dialog](docs/screenshots/06-providers-oauth.png)

![Provider model catalog and per-role overrides](docs/screenshots/08-model-catalog.png)

### Day/Night themes, visibility, and accessibility

Switching Day and Night modes updates the Astryx theme tokens (`mode="light"` / `mode="dark"`) together with the 3D sky, fog, sun/moon lighting, and floor tones. Text pairings exceed WCAG 2.1 AA (`>= 4.5:1`) and interactive control borders exceed WCAG 1.4.11 (`>= 3.0:1`) in both modes. On narrow viewports (`<= 760px`), the workspace drawer expands as a full-screen opaque sheet so it never overlaps topbar controls.

![Night mode workspace overview](docs/screenshots/07-overview-night.png)

## Rendering and runtime performance

- Static room geometry and props merge by material (`mergeStaticWorld`), temporary build-time geometries dispose immediately after merging, and static text, monitor, and desk signs pack into one `2048x1024` `StaticSignAtlas` mesh. Workers and laptops render through `InstancedMesh` pools (`ToonWorkerPool`, `ToonLaptopPool`), the corgi (`dog-corgi.glb`) merges its primitives into 1 `SkinnedMesh`, and `ConfettiSystem` reuses 1 pre-allocated `InstancedMesh`.
- When the scene is idle or the browser tab is hidden, `requestAnimationFrame` stops (`0 Hz`). During active work or camera drags, frame pacing adapts automatically (60 FPS interactive / 30 FPS ambient at `<= 1.25` DPR in standard mode; 30 FPS / 15 FPS at `1.0` DPR with shadows and outlines disabled in `Low GPU` mode).
- Directional `768x768` shadows update only on actor movement or quality toggle (never on text-only snapshot changes). Laptop stream throttling uses a single deferred wake timer instead of spinning the render loop, and static desk world coordinates are cached once at world build.
- Production web assets (`apps/web/dist/assets/`) total `2.44 MiB` across `8` Latin `.woff2` fonts (`132 KB`), `240 KiB` raw (`87 KiB` gzip) of lazy-loaded modal, bottom-sheet, and `CodeBlock` chunks, and `2,125 KiB` raw (`593 KiB` gzip, `488 KiB` Brotli) of eager JS+CSS (`three-vendor`, `react-vendor`, `icons-vendor`, `index.js`, `index.css`). Measured WebGL draw calls stay at `63-72` per frame across all three passes (main, outline, overlay). Static files are served with Brotli/Gzip compression and `ETag` / `304 Not Modified` validation.
- On the backend, SQLite runs in WAL mode (`PRAGMA synchronous = NORMAL`, `busy_timeout = 5000`) with secondary indexes, transactional `appendBatch`, and `PRAGMA wal_checkpoint(TRUNCATE)` on graceful `SIGINT`/`SIGTERM` shutdown. `stage-runner` coalesces `agent.text` deltas over `50 ms` windows, `WorkersPanel` subscribes to shallow primitive status/token fields, and `EventFeed` excludes raw `agent.text` chunks.

## Setup and usage

### Prerequisites

- Node.js `>= 22.18.0` (built-in `node:sqlite`, `--experimental-strip-types`, and native TypeScript execution)
- npm `>= 10` and Git `>= 2.30`
- Optional: `jcode` CLI (`jcode -p antigravity` or `jcode -p openai`) for OAuth-backed live runs
- Optional: Blender `>= 4.0` if you regenerate `.glb` files from `assets/scripts/*.py`

### Production build and start

```bash
npm install
npm run build
npm start
```

Open `http://127.0.0.1:4173`. One Node process serves the built frontend, the 7 `.glb` models, the REST API, and `/ws`.

### Development servers

Run the backend watcher (`127.0.0.1:4173`) and Vite dev server (`127.0.0.1:5173`, proxying `/api` and `/ws` to `:4173`) in separate terminals:

```bash
npm run dev:server
npm run dev:web
```

### HTTP and WebSocket API

| Method and path | Behavior |
|---|---|
| `GET /api/health` | Returns `{ ok: true, office: string }`. |
| `GET /api/state` | Returns `{ state: OfficeStateSnapshot, roles: RoleConfig[], limits: OfficeLimits }`. |
| `GET /api/settings` | Returns active provider, runtime, model, `roleModels`, boolean flags for stored API keys (`configuredKeys`), and `jcode` OAuth status (`jcodeAuth`). Never exposes raw secrets. |
| `GET /api/models` | Returns curated or live-discovered catalogs (`source: "curated" \| "live"`) with sync status, metadata limits, pricing, and pinned drift warnings (`?refresh=1` bypasses cache). |
| `GET /api/providers/:id/models` | Returns `ProviderModelCatalog` for one provider (`?refresh=1` optional). |
| `POST /api/providers/:id/models/sync` | Force-refreshes a single provider catalog and broadcasts `models.updated` over `/ws`. |
| `POST /api/settings/secrets` | Encrypts and saves `{ keyName, value }` in SQLite (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `KIMI_API_KEY`, `GEMINI_API_KEY`) and triggers immediate model and auth sync. |
| `POST /api/provider` | Switches the active provider (`{ provider, runtime?, model?, roleModels? }`), emits `provider.changed`, and resyncs active Task Table rows. |
| `POST /api/provider/models` | Updates the active provider default model, partial `roleModels`, or `resetRoles` (`PATCH /api/provider/models` and `POST /api/models` also work) and emits `provider.changed`. |
| `POST /api/tickets` | Validates payload against `CreateTicketRequestSchema` and dispatches a ticket (`{ title, description, size, authorRole, mode, pipelineProfile?, riskTier?, autonomyLevel?, syncObsidian?, autoApproveMerge? }`). |
| `POST /api/approvals/:reqId` | Resolves a pending live or replayed Director approval gate (`{ approved: boolean, note? }`). |
| `POST /api/standup` | Emits `standup.summary` and sends all 8 workers to the meeting room. |
| `POST /api/fixtures/:name` | Replays a local JSONL fixture (`s-ticket`, `l-ticket-handoff`, `escalation`, `full-ai-pipeline`) and populates the Task Table. |
| `GET /api/pipeline/status` | Returns Obsidian vault status, KPIs (null when unmeasured), active pipelines, and compound lessons. |
| `GET /api/pipeline/canvas` | Parses and returns the configured Obsidian `.canvas` graph (`?profile=cloud\|local`). |
| `POST /api/pipeline/lessons` | Records a Stage 9 compound lesson in live state and syncs it to Obsidian `Compound Lessons.md`. |
| `WS /ws` | Sends `{ type: "snapshot", state, roles, limits }` on connect, followed by `{ type: "event", event: AgentEvent }`, `{ type: "models.updated", catalog }`, and `{ type: "auth.updated", jcodeAuth }` messages. |

## Configuration

Startup defaults live in `office.config.yaml` and are validated against `OfficeConfigSchema`.

### Supported providers

| Provider ID | Auth mode | Default runtime | Key or CLI source | Default model |
|---|---|---|---|---|
| `antigravity` | `jcode-oauth` | `jcode` | `jcode -p antigravity` | `gemini-2.5-pro` |
| `claude` | `api-key` | `ai-sdk` | `ANTHROPIC_API_KEY` | `claude-sonnet-4-5-20250929` |
| `openai_oauth` | `jcode-oauth` | `jcode` | `jcode -p openai` | `gpt-5.4` |
| `openai_api` | `api-key` | `ai-sdk` | `OPENAI_API_KEY` | `gpt-4.1` |
| `kimi_code` | `api-key` | `ai-sdk` | `KIMI_API_KEY` (`https://api.kimi.com/coding/v1`) | `kimi-for-coding` |
| `gemini` | `api-key` | `ai-sdk` | `GEMINI_API_KEY` | `gemini-2.5-flash` |

### Environment variables

| Variable | Purpose | Default |
|---|---|---|
| `HOST` | Bind address for HTTP and WebSocket traffic. Non-loopback hosts require `OFFICE_ACCESS_TOKEN`. | `127.0.0.1` |
| `PORT` | Listen port for HTTP and WebSocket traffic. | `4173` |
| `OFFICE_ACCESS_TOKEN` | Bearer token checked on HTTP and `/ws` requests whenever set (required when `HOST` is non-loopback). | Unset on loopback |
| `OFFICE_MASTER_KEY` | Passphrase passed to `crypto.scryptSync` to derive the 32-byte AES-256-GCM key for SQLite secrets. | Auto-generated per-machine `0600` key in `.office-data/.master-key` |
| `OFFICE_ALLOWED_ORIGIN` | Optional comma-separated list of explicit CORS/WebSocket origins allowed alongside loopback origins. | Loopback only |
| `OFFICE_ALLOW_INSECURE_BASE_URL` | Set to `1` to allow private/loopback or `http://` custom `baseUrl` targets (disabled by default to block SSRF). | Unset (`https://` public hosts only) |
| `OFFICE_DISABLE_REMOTE_METADATA` | Set to `1` to disable remote `models.dev` metadata fetches and rely on cached SQLite metadata only. | Unset (enabled with ETag caching) |
| `OBSIDIAN_WORKFLOW_DIR` | Overrides `obsidian.workflowDir` in `office.config.yaml` (`~` expanded automatically). | Configured YAML path |

### 3D asset checks and export

Validate all 7 binary models in `apps/web/public/models/` (`office_kit.glb`, `character_base.glb`, `desk_props.glb`, `kitchen.glb`, `lounge.glb`, `plants.glb`, `dog-corgi.glb`) against byte-size, node-count, and animation clip budgets:

```bash
npm run assets:check
```

Regenerate `office_kit.glb` and `character_base.glb` with headless Blender:

```bash
npm run assets:export
```

## Security model

The server binds to `127.0.0.1` by default, restricts CORS to loopback or origins listed in `OFFICE_ALLOWED_ORIGIN`, and verifies `Origin` hostnames on WebSocket upgrades using `new URL(origin).hostname`. Starting on a non-loopback `HOST` without `OFFICE_ACCESS_TOKEN` fails at boot, and whenever `OFFICE_ACCESS_TOKEN` is set it is enforced with constant-time comparison on both HTTP and `/ws` requests.

`apps/server/src/domain/command-policy.ts` evaluates every shell command into `Deny`, `Ask`, or `Allow`:

- `Deny` blocks destructive and privilege-escalation commands (`rm -rf /`, `rm -rf ~`, `sudo`, `mkfs`, `dd if=`, `curl ... | sh`, `wget ... | bash`, `chmod 777`, `git push --force`, fork bombs), credential/environment dumps (`printenv`, `env`, `~/.ssh`, `~/.jcode`, `~/.gemini`, `/etc/passwd`, `/etc/shadow`), and path escapes outside the worktree via `..`, `~/...`, `VAR=/outside`, `--flag=/outside`, or `<`/`>/outside`.
- `Ask` pauses execution and opens a Director approval card for compound shell expressions (`;`, `&`, `&&`, `||`, `|`, `()`, `$()`, backticks, `$VAR` expansion, CR/LF, redirections `>`/`<`) or any command outside the role's `allowCommands` list.
- `Allow` runs read-only checks and role-whitelisted commands inside the worktree without prompting.

Live sandbox tasks run inside an isolated standalone Git repository bootstrapped at `.office-data/sandbox-repo` from the tracked `sandbox-repo/` seed. `GitWorktreeAdapter` verifies `git rev-parse --show-toplevel` so agent worktrees can never create branches or `.worktrees/` inside the parent monorepo.

API keys saved via `/api/settings/secrets` are encrypted with AES-256-GCM (12-byte random IV and 16-byte auth tag) using `OFFICE_MASTER_KEY` or a generated per-machine `0600` key stored in `.office-data/.master-key`. Child processes started by `GitWorktreeAdapter`, `JcodeRuntimeAdapter`, or `createModelDiscoveryAdapter` strip `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `KIMI_API_KEY`, `GEMINI_API_KEY`, `MOONSHOT_API_KEY`, `GOOGLE_API_KEY`, `OFFICE_MASTER_KEY`, and `OFFICE_ACCESS_TOKEN` before spawning.

## Verification commands

```bash
npm run build        # Build web assets and run tsc --noEmit across all workspaces
npm run typecheck    # Typecheck protocol, server, and web workspaces
npm run arch:check   # Check protocol purity, server hexagonal boundaries, and zero web cycles
npm run assets:check # Check all 7 GLB models against byte and clip budgets
npm test             # Run unit and integration test suites
npm run db:backup    # Write an online SQLite backup to .office-data/backups/
```
