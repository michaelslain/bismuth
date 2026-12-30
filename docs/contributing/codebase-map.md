# Codebase map

Every directory of the Bismuth monorepo, what lives there and the file to open first, plus where to make the common changes.
It is for engineers finding the code behind a feature.
How the workspaces fit together at runtime is in [Architecture](../overview/architecture.md), and the commands to run and test them are in [Testing](testing.md).

## Workspaces and top-level directories

The root `package.json` lists the Bun workspaces.
`core` is named `@bismuth/core` but has no package entry point: `app`, `cli` and `daemon` import it by relative path (`../../core/src/…`), and `mcp` imports the few modules of it that [Architecture](../overview/architecture.md#how-it-works-entry-points) lists.
Add a dependency with `cd <workspace> && bun add <package>`.

| Directory | Package | Holds | Open first |
|---|---|---|---|
| `core/` | `@bismuth/core` | The backend: HTTP server, vault and graph logic, settings schema, Bases, tasks, chat providers, daemon read window | `core/src/server.ts` |
| `app/` | `@bismuth/app` | The Solid frontend, Storybook, and the Tauri shell | `app/src/App.tsx` |
| `cli/` | `@bismuth/cli` | The `bismuth` binary, a thin layer over `core` | `cli/src/index.ts` |
| `mcp/` | `@bismuth/mcp` | A stdio MCP server: docs, the CLI bridge, daemon-gated memory tools | `mcp/src/server.ts` |
| `memory/` | `@bismuth/memory` | The pure 3rd-brain memory graph, shared by the daemon, relay hooks and MCP | `memory/src/index.ts` |
| `daemon/` | `@bismuth/daemon` | One machine process running every enabled vault's crons, processes and session | `daemon/src/daemon/index.ts` |
| `relay/` | `@bismuth/relay` | A Claude Code plugin whose hooks report terminal sessions and inject memory | `relay/hooks/hooks.json` |
| `services/feedback/` | none | The hosted feedback relay: a standalone Bun service, deployed on its own, that emails feedback on; see [Feedback](../overview/feedback.md) | `services/feedback/server.ts` |
| `bench/` | none | Visual-check and benchmark scripts; the probes that drive the app share `bench/appHarness.ts`; see [Visual checks](visual-checks.md) | `bench/verify.ts` |
| `scripts/` | none | The pre-commit gate, the docs check, the design-system gate, code generators, and `release/`, the release build's scripts ([Releasing](releasing.md)) | `scripts/gate.ts` |
| `docs/` | none | This documentation tree | `docs/README.md` |
| `design/` | none | `baseline.json`, the design-system gate's accepted-debt ratchet, and `catalogue.md`, the list of every `ui/` component | `design/baseline.json` |

`DESIGN.md` at the repo root holds the design system and the `governance:` block the design-system gate reads. `.githooks/` holds the git hooks, and `.github/workflows/` the CI gate (`gate.yml`) and release (`release.yml`) workflows.

## Where do I add things?

Find the change in the table, then follow its steps in the section below. A test name in the last column is a guard test that fails when you skip a step it covers; `none` means no test catches a missed step.

| To add | Start in | Guard test |
|---|---|---|
| A read or mutating endpoint | `core/src/routes/<area>.ts` | `routeTable.test.ts`, `access.test.ts` |
| A graph node or edge kind | `core/src/graph.ts` | none |
| A setting | `core/src/schema/settingsSchema.ts` | `settings.parity.test.ts`, `schemaSnapshot.test.ts` |
| A design token | `core/src/theme/designTokens.ts` | `tokenRegistry.test.ts`, `tokensDoc.test.ts` |
| A command | `core/src/commands.ts` | `commands.test.ts` (catalog shape only) |
| A keybinding | `core/src/keybindings.ts` | `keybindingCoverage.test.ts`, `schemaSnapshot.test.ts` |
| A Bases layout | `core/src/bases/types.ts` | `guides.test.ts` |
| A Bases function | `core/src/bases/functions.ts` | `functions.test.ts` |
| A file type a pane shows | `app/src/PaneContent.tsx` | none |
| A shell component | `app/src/shell/` | design-system gate |
| A chat backend | `core/src/agentBackends/catalog.ts` | `catalogParity.test.ts` |
| A CLI command | `cli/src/commands/<group>.ts` | `guideCommands.test.ts` |
| An MCP tool | `mcp/src/server.ts` | `mcpParity.test.ts`, `mcpArgParity.test.ts` |
| A component | `app/src/<area>/` | design-system gate |

### Add an HTTP endpoint

1. Add a `'GET /path'` handler to the default factory in `core/src/routes/<area>.ts`. A write goes in that file's `<area>MutatingRoutes` factory, wrapped in `ctx.mutatingHandler(run, pathOf)`, where `pathOf` returns the written path so the watcher drops its own echo.
2. For a new area, create the file with a default `(ctx: RouteContext) => Record<string, Handler>` factory and spread it into `routes` (and any `xMutatingRoutes` into `mutatingRoutes`) in `core/src/server.ts`.
3. Add the route key to `EXPECTED` in `core/test/routes/routeTable.test.ts`.
4. Call it from `app/src/api.ts`, and document it in `docs/api/http-reference.md`. The gate in `core/src/server/access.ts` already covers the new route. An address a browser requests without headers (an `<img>`, an `EventSource`, a `WebSocket`) is added to `SIGNED_PATHS` there and signed with `signUrl` (`app/src/signedUrl.ts`) in the app.
5. To serve it from the in-process backend for [mobile](../mobile/overview.md), handle it in `dispatch` in `core/src/localBackend.ts`. A route that function has no case for answers 404 there. A property or row edit that both backends serve goes in `core/src/noteEdits.ts`.

### Add a graph node or edge kind

1. Add the kind to `NodeKind` or `EdgeKind` in `core/src/graph.ts`. If it belongs to the 2nd or 3rd brain, add it to `SECOND_BRAIN_KINDS` or `THIRD_BRAIN_KINDS` there too.
2. Build it in `vault.ts`, `memory.ts` or a new builder that uses `buildGraphFromNotes` from `graphBuilder.ts`, and merge it in `engine.ts`.
3. Filter it in `selectDisplayGraph` in `app/src/graph/displayGraph.ts` and draw it in `app/src/graph/AsciiGraphRenderer.ts`.

### Add a setting

1. Add the leaf, with a `default` and a `doc` string, to `core/src/schema/settingsSchema.ts`.
2. Add the field to the `Settings` interface in `app/src/settings.ts`. `DEFAULTS` derives from the schema.
3. Run `bun run test:bless-schema` and commit the snapshot diff.
4. Document the key in `docs/settings/reference.md`.
5. If CSS reads the value, add one `--var` line to `settingsToCssVars` in `app/src/settingsCssVars.ts` and a `var()` reference in the stylesheet.

### Add a design token

1. Add the `:root` line to `app/src/global.css`.
2. Add a `DESIGN_TOKENS` entry (key, kind, group, default, doc) to `core/src/theme/designTokens.ts`.
3. Add the row to the group's table in `docs/settings/tokens.md`.

### Add a command

1. Add a `COMMAND_CATALOG` entry (`id`, `label`, `icon`) in `core/src/commands.ts`. Set `interactive: true` if the action only opens a modal.
2. Add an action for the id in `bindCommands` in `app/src/commands.ts`, and a member to `CommandHandlers` if it needs one.
3. Document it in `docs/settings/toolbar-commands.md`.

### Add a keybinding

1. Add a `KEYBINDING_CATALOG` entry (`id`, `label`, `default`, `doc`) in `core/src/keybindings.ts`. The `keybindings` schema section derives from the catalog.
2. In the handler that runs the action, test the event with `matchesKeybinding(e, <the setting>)` from `app/src/keybindings.ts`. Never write a key literal: `keybindingCoverage.test.ts` fails on one.
3. Run `bun run test:bless-schema`, and document the binding in `docs/settings/keybindings.md`.

### Add a Bases layout

1. Add the layout to `VIEW_TYPE_VALUES` in `core/src/bases/types.ts`.
2. Write the renderer in `app/src/bases/` and add a `<Match>` arm in `ViewRenderer.tsx`. `calendar` and `flashcards` are mounted by `BaseView.tsx` itself.
3. Add a menu entry to `BASE_VIEW_KINDS` in `app/src/baseViews.ts`.
4. Write `docs/bases/views/…` and `docs/bases/authoring/<layout>.md`, and mention the layout in `docs/bases/authoring.md`. `core/test/guides.test.ts` requires exactly one authoring page per layout.

### Add a Bases function

1. Add the case to `callFunction` (global functions) or to the per-type method helper that `callMethod` dispatches to, in `core/src/bases/functions.ts`. A new summary name goes in `summarize` in `core/src/bases/query.ts`. The Obsidian importer keeps its own list of known functions and summaries in `core/src/obsidianImport/bases.ts`; `core/test/obsidianImport/bases.test.ts` fails until that list matches.
2. Test it in `core/test/bases/functions.test.ts`.
3. Add a row to `docs/bases/functions.md`.

### Add a file type a pane shows

1. Make `listTree` in `core/src/files.ts` list the extension.
2. Give it a label and icon in `app/src/tabIds.ts`.
3. Add a `<Match>` arm in `app/src/PaneContent.tsx`.
4. Add a create entry in `app/src/FileTree.tsx` if users create the file themselves.

### Add a shell component

Add a slot-driven component in `app/src/shell/` that takes props only, owns no signal and fetches nothing, so it renders in Storybook with stubs. Give it a `.module.css` and a `.stories.tsx`, then wire it into `AppFrame.tsx` or `App.tsx`.

### Add a status bar segment

Extend `STATUS_BUILTINS` or the item model in `core/src/statusBarItems.ts`, evaluate it in `core/src/statusBarEval.ts`, and render it in `app/src/shell/StatusBar.tsx` and `StatusSegment.tsx`. The `statusBar` entry in `settingsSchema.ts` carries the setting.

### Add a chat backend

1. Add the id to `BACKEND_IDS` and an entry to `BACKENDS` in `core/src/agentBackends/catalog.ts`.
2. Implement it in `CHAT_BACKENDS` in `core/src/chatProviders/backends.ts`. An ACP-based agent is one entry in `ACP_AGENTS` in `core/src/chatProviders/acp/agents.ts`.
3. `core/test/agentBackends/catalogParity.test.ts` checks each capability flag against the implementation. Document the backend in `docs/chat/backends.md`.

### Add a CLI command or MCP tool

1. Export a CLI command from a group in `cli/src/commands/<group>.ts` (`commands: CommandMap`). A new group is imported and listed in `GROUPS` in `cli/src/registry.ts`. Document it in `docs/cli/reference.md`.
2. Add an MCP tool to the tool list in `mcp/src/server.ts` and a `CLI_TWINS` entry in `mcp/src/cliTwins.ts`. `cli/test/mcpParity.test.ts` fails without the twin.
3. Declare the twin command's `args` and give every tool parameter a flag or positional, or add an `ARG_EXCEPTIONS` entry with a reason. `cli/test/mcpArgParity.test.ts` fails on a one-sided argument.

### Add a component

Give it a colocated `<Name>.module.css` and `<Name>.stories.tsx`; the shared story fixtures are the `app/src/ui/_*` files. Check it with `bun run verify`, as [Visual checks](visual-checks.md) explains.

## What is in `core/`?

`core/src/` holds backend logic with no UI dependency, so `app`, `cli` and `daemon` all import it. Modules are listed by area; open the first one in each row to orient.

| Area | Modules |
|---|---|
| HTTP server and change feed | `server.ts` (the only Bun server; `server/` holds its parts, below), `sse.ts`, `asyncCache.ts`, `changeClassifier.ts`, `selfWriteMarks.ts`, `watchSkip.ts`, `liveWatch.ts`, `error.ts` |
| Graph and layout | `graph.ts` (types), `engine.ts`, `vault.ts`, `memory.ts`, `graphBuilder.ts`, `graphBlock.ts`, `community.ts`, `layout.ts`, `layout-cache.ts`, `layoutRunner.ts`, `layoutWorker.ts`, `layoutCompute.ts`, `linkTarget.ts` |
| Files and notes | `files.ts` (I/O and path-traversal rejection), `heldRename.ts` (every rename of a vault entry, between two folders held open), `guardedRename.ts` (the same on Windows), `heldFolder.ts` (new folders, each made in the one above), `samePlace.ts` (whether two paths are one place on the disk), `protectedCopy.ts` (the copies it keeps of `.settings` and process definitions), `fileAccess.ts`, `fileKinds.ts`, `pathUtils.ts`, `frontmatter.ts`, `wikilinks.ts`, `tags.ts`, `templates.ts`, `dailyNote.ts`, `search.ts`, `replace.ts`, `backup.ts`, `gitPrograms.ts` and `gitDirReach.ts` (what a folder's own `.git` may not do during a snapshot), `scratchNotes.ts`, `noteEdits.ts` (property and row edits shared by the server and the in-process backend), `noteWriteLock.ts`, `noteIdentity.ts` (follows a note renamed outside the app), `atomicWrite.ts` (temp-then-rename writes), `checkedWrite.ts` (the write that follows a check of an agent's write), `writtenFiles.ts` (takes back what a command wrote when it fails half way), `diskError.ts` (a full disk in plain words), `memory/src/plainFile.ts` (reads that refuse a named pipe, which `readNote` and `readBinary` go through), `snapshotGuard.ts` and `staleGitLock.ts` |
| Shared helpers | `deadline.ts` (gives up waiting on a promise), `lazyWorker.ts` (the life of a model child process), `escapeRegExp.ts` (text made literal inside a pattern) |
| Settings and UI contracts | `settings.ts`, `settingsSerialize.ts`, `commands.ts`, `keybindings.ts`, `statusBar*.ts`, `shellLayout.ts` |
| Tasks | `tasks.ts`, `taskStatus.ts`, `taskParse.ts`, `taskFields.ts`, `taskCreate.ts`, `taskEdit.ts`, `taskReorder.ts`, `taskMigrate.ts`, `taskMigrateRun.ts`, `taskLegacy.ts` |
| Calendar | `calendar.ts`, `dates.ts`, and `gcal/` |
| AI visibility | `visibility.ts`, `folderVisibility.ts` (the folder rules read from settings), `movedFolderRules.ts` (a moved folder takes its rules, icon and property set along), `visibilityFilter.ts` (the one shared filter), `visibilityCliGate.ts`, `repoKinship.ts` (whether two git repositories are copies of one, for a folder an agent imports), `ownership.ts`, `clearedChats.ts` (which past chats an agent may be shown), `hiddenFreeCopy.ts` (the copies agents work in), `claudeArgs.ts` (a session's rules in a file where they are too long for its command line), `identityFile.ts` (what a chat may know of the daemon's name) |
| Daemon read window | `daemon.ts`, `daemonGraph.ts`, `daemonState.ts`, `vaultRegistry.ts`, `daemonViz.ts`, `daemonInstall.ts`, `daemonActivity.ts`, `daemonPages.ts`, `cronTemplates.ts`, `serviceUnit.ts`, and `daemonRuns/` (what each run changed: recording, put back, redo) |
| Memory recall | `memoryRecall.ts`, `memoryEmbed.ts`, `embedModel.ts`, `embedWorker.ts`, `embedWorkerBoot.ts`, `memoryRerank.ts`, `rerankWorker.ts`, `memoryRef.ts`, `lazyWorker.ts` |
| Vault-note semantic search | `vaultEmbed.ts` (the vault-note semantic index: embeds notes, answers search and nearest-neighbour queries, drops denied notes before `k`), `embeddingsSetting.ts` (the one reader of `embeddings.enabled`), `pdfText.ts` + `pdfTextWorker.ts` (a PDF's page texts, read by pdf.js in a worker), `pdfTextCache.ts` (those page texts kept on disk per PDF) |
| Handwriting as text | `inkText.ts` (the stored text of ink, per stroke hash, and what each note, drawing or PDF page holds), `inkRead.ts` (the background pass and `bismuth ink`), `drawing/inkPages.ts`, `drawing/inkRaster.ts` (strokes to a picture) |
| Chat, agents and terminal | `chat.ts` (re-exports the `chat/` modules, below), `chatModelStore.ts`, `agents.ts`, `freeAgent.ts`, `claudeWhich.ts`, `relay.ts`, `terminal.ts`, `uiControl.ts`, `chatProviderSetting.ts` (reads `chat.provider`) |
| Install, update and run state | `bismuthInstall.ts`, `bismuthHome.ts`, `installedTools.ts`, `selfUpdate.ts` (the update state and the git update), `updateReason.ts` (why a source build cannot check for an update, in words, shared with the app), `releaseUpdate.ts` and `minisign.ts` (the update of a downloaded build: fetch the release manifest, check the signature, swap the app), `openFolder.ts`, `runRegistry.ts` (the run record: port, pid and owner token per running core) |
| Who may call the server | `server/access.ts` (the one gate in front of every request and socket), `ownerToken.ts` (the per-boot token and the channel a credential resolves to), `urlSignature.ts` (what a `sig` signs, shared with the app), `processEnv.ts` (removes a variable from the process and everything it spawns) |
| Mobile | `localBackend.ts`, the in-process backend used where no HTTP server can run |

| Subdirectory | Holds | Open first |
|---|---|---|
| `core/src/server/` | The parts of `createServer`: the access gate, WebSocket handling, route dispatch, change invalidation (`classifyVault`, `bumpVersion`), the vault watchers, the deny-list memo, `mutatingHandler`, the Google sync ticker, daemon-noise filtering and the base index the watcher classifies against | `dispatch.ts`, `invalidation.ts` |
| `core/src/routes/` | One route factory per area, each spread into the route table in `core/src/server.ts`, plus `context.ts`, `ownerWrite.ts` (marks a write as the person's own) and `ownerOnly.ts`, the one wrapper that refuses a route to a request off the owner channel | `context.ts` |
| `core/src/chat/` | A Claude chat's parts: frames, the session registry, SDK-to-frame translation, history, `spawnChatQuery`, `captureToMemory` and the system prompt | `spawn.ts` |
| `core/src/bases/` | The Bases engine: lexer, parser, evaluator, filters, functions, sources, query, chart data, task rows, and the base file format (`baseFile.ts`: `.base.jsonl` and markdown read and write) | `query.ts`, `baseFile.ts` |
| `core/src/voice/` | [Dictation](../editor/dictation.md): the speech model child and the language setting | `speech.ts` |
| `core/src/webClip/` | Saving a web page as a note: download, extract, convert, defuse, write (the app's dialog is `app/src/clip/`) | `saveClip.ts`, `pageToNote.ts` |
| `core/src/obsidianImport/` | The Obsidian importer behind `bismuth import obsidian`: one pure step per area (settings, tags, links, bases, tasks, flashcards, scan) over the vault's text, plus the report; `cli/src/obsidianImport.ts` does the writes and validation, `cli/src/importCopy.ts` reads the source and copies | `types.ts`, `bases.ts` |
| `core/src/ankiImport/` | The Anki importer behind `bismuth import anki` and the app's import dialog: package reader, template renderer, HTML to markdown, rows per deck; `run.ts` does the checks and writes, and `core/src/ankiImportRunner.ts` runs it in a worker for the app | `run.ts`, `convert.ts` |
| `core/src/buttons/` | [Buttons](../editor/buttons.md): the ` ```button ` fence parser and the store of a daemon press | `buttonBlock.ts`, `buttonState.ts`, `buttonSidecar.ts` |
| `core/src/linkFix/` | [Broken links and lonely notes](../vault/broken-links.md): finding the problems, suggesting fixes, accepting, refusing and undoing them; [links that follow a move](../vault/wikilinks-tags.md#what-happens-to-links-when-a-note-moves-or-is-renamed) | `problems.ts`, `service.ts`, `moveLinks.ts` |
| `core/src/schema/` | The settings schema, validation, coercion, completion suggestions | `settingsSchema.ts` |
| `core/src/theme/` | Theme tokens, the design-token registry, custom themes, font families | `tokens.ts`, `designTokens.ts` |
| `core/src/mods/` | Personal mods: the manifest format and protocol types, manifest validation, the store over `.mods/` and its fault record, the network proxy | `types.ts`, `modStore.ts` |
| `core/src/sampleVault/` | The [sample vault](../overview/getting-started.md#step-1-choose-your-vault) of the first-run intro and `bismuth sample`: its notes and bases from the day's date, its marked-up PDF, and the write | `content.ts`, `write.ts` |
| `core/src/srs/` | Flashcards: the FSRS scheduler, markdown card parser, row cards | `scheduler.ts` |
| `core/src/drawing/` | The `.draw` document model, geometry, 2D rendering, export, ink codec | `model.ts` |
| `core/src/gcal/` | Google Calendar sync: OAuth, client, mapping, sync loop | `sync.ts` |
| `core/src/chatProviders/` | The chat drivers: `acp/`, `codex/`, `opencode/`, the `CHAT_BACKENDS` table, and `undoableTrash.ts` (the undo window a deleted Codex or opencode chat waits in) | `backends.ts` |
| `core/src/agentBackends/` | The backend capability catalog, MCP registrars, sandbox wrapper, local-model setup | `catalog.ts` |
| `core/src/doctor/` | `bismuth doctor`: sections, runner and the fix routes | `run.ts` |
| `core/src/render/` | Headless Chrome launcher and HTML rasterising, shared with `bench/` and export | `chromeSession.ts` |

`core/test/` mirrors `core/src/`, with no tests left in `core/src/`; most of its subdirectories are named after the `core/src/` folder they test, and `upgrade/`, `support/` and `fixtures/` hold the rest. See [Testing](testing.md#where-do-tests-live).

## What is in `app/`?

`app/` holds the Solid frontend, the Storybook catalog and the Tauri shell.

| Path | Holds | Open first |
|---|---|---|
| `app/src/` | The frontend source (below) | `index.tsx`, `App.tsx` |
| `app/.storybook/` | Storybook 9 config; `preview.ts` projects the real theme tokens and installs a fake transport | `preview.ts` |
| `app/src-tauri/` | The Tauri shell: spawns the `core` sidecar and injects the API base and owner token; `src/agent_dirs.rs` is where the first-run intro looks for agent CLIs; `src/quit.rs` holds a quit or a window close until the pages have saved | `src/lib.rs` |
| `app/scripts/` | The dev launcher, the sidecar and helper builds, installer and icon generators | `dev.ts` |
| `app/test/` | Tests that sit outside `src/` | `settings.test.ts` |

### Top-level files in `app/src/`

| Area | Files |
|---|---|
| Boot | `index.tsx` mounts `App` or, on first run, `intro/VaultIntro`; `fonts.ts`; `global.css` |
| Panes and tabs | `panes.ts` (the pure Leaf/Split tree), `closedStack.ts` (what Reopen closed tab brings back: whole tabs and panes closed out of a split), `closedSession.ts` (closed second windows, which Reopen closed tab brings back once a window's own list is empty), `PaneTree.tsx`, `PaneLeaf.tsx`, `PaneHeader.tsx`, `PaneContent.tsx` (routes a leaf to the file or page it shows), `tabIds.ts` (the ids of pages, such as `::graph`), `tabPaths.ts` (what a rename, move or delete does to open panes and history) |
| Files a pane shows | `Editor.tsx` (notes), `FileView.tsx` (routes a `.md` file to a base, an inbox page or the editor), `InboxPageView.tsx`, `PreviewView.tsx` (images, PDFs, code files), `SheetView.tsx` |
| Pages a pane shows | `GraphView.tsx`, `Terminal.tsx` (with `terminalDrop.ts`, the path a dropped file types), `ExportView.tsx` |
| File tree | `FileTree.tsx`, `fileTree*.ts`, `treeStore.ts`, `dropIntake.ts`, `fileIntake.ts`, `blankDoc.ts` (a new sheet or drawing), `deleteMany.ts`, `companionTarget.ts` (opening a companion note shows its image, PDF or epub) |
| Backend client | `api.ts` (a swappable `Transport`), `signedUrl.ts` (signs an address a browser requests without headers), `serverVersion.ts` (SSE plus a `/version` poll), `serverError.ts`, `vaultRoot.ts` (the served vault's absolute path) |
| Settings and theme | `settings.ts`, `settingsDiff.ts`, `settingsCssVars.ts`, `themes.ts`, `customThemes.ts`, `effectiveTokens.ts` |
| Commands and keys | `commands.ts`, `keybindings.ts`, `keybindingsCoverage.ts` |

### Subdirectories of `app/src/`

| Directory | Holds | Open first |
|---|---|---|
| `shell/` | The slot-driven app chrome: frame, top strip, tab rail, sidebar, status bar | `AppFrame.tsx` |
| `ui/` | The primitives (`Text`, `Heading`, `Button` family, `Modal`, `Field`, `ViewBar` (a pane's toolbar) …), `ascii/`, `popover/`, `gallery/`, and the `_*` story fixtures | `Text.tsx` |
| `app/` | Boot logic that `App.tsx` calls: the vault path, fullscreen watch, chat tab providers, task-migration report, file and context-menu event registration, native drop, window controls. The window's `keydown` handler stays in `App.tsx` | `useVaultPath.ts` |
| `editor/` | The CodeMirror extension set for notes: live preview, tables, tasks, query blocks, ink, completion. `fences.ts` says which lines are fenced code, and `fencedWidgetBlock.ts` is the frame embedded blocks share. `livePreview/` holds one builder per markdown construct plus the theme slices, `tableWidget/` the table's selection, geometry, reorder and resize, `ink/` the ink overlay's geometry, blocks, session and paint | `livePreview.ts` |
| `milkdown/` | The Milkdown WYSIWYG bridge used by `ui/MilkdownField.tsx` | `milkdownEditor.ts` |
| `bases/` | The Bases layout renderers, editors and `BaseView.tsx`, which owns the pane's single toolbar (`ViewBar`); `book/` holds the book layout's page-sorter save, text scale and leaf navigation | `BaseView.tsx`, `ViewRenderer.tsx` |
| `calendar/` | Calendar state, `EventStore`, and the calendar and task-calendar components | `state.ts` |
| `graph/` | The ASCII graph renderer, camera, layers and label selection | `graphRenderer.ts` |
| `chat/` | The chat UI and `chatSessions.ts`, the registry that keeps each chat's socket and transcript alive | `chatSessions.ts` |
| `mods/` | The mod runtime: one Web Worker per mod with a watchdog, the permission-gated host API, the frame that draws a mod's pages and widgets, and the mods page | `modRuntime.ts` |
| `quickAsk/` | The `Mod+K` popover: the chat in a popover beside the caret or at the pane top, one resumable conversation per note, with apply | `QuickAskHost.tsx` |
| `daemon/` | The daemon's inbox, crons, services and log pages, and its face (`::inbox`, `::crons`, `::services`, `::daemon-log`) | `DaemonInboxPage.tsx`, `DaemonCronsPage.tsx`, `DaemonServicesPage.tsx`, `DaemonLogPage.tsx` |
| `templates/` | The templates page: its tabs, and the browser each tab lists its templates in | `TemplatesPageHost.tsx` |
| `feedback/` | The feedback page: the draft form and the daemon interview (`feedbackKickoff.ts` sends its opening turn) | `FeedbackPageHost.tsx` |
| `buttons/` | [Buttons](../editor/buttons.md): the row a ` ```button ` fence draws, its presses and the per-device trust prompt | `ButtonBlockView.tsx` |
| `clip/` | The [Save web page…](../vault/web-clips.md) dialog | `SaveWebPage.tsx` |
| `jot/` | The panel [Bismuth Jots](../overview/bismuth-jots.md) opens from the menu bar or its shortcut | `JotWindow.tsx` |
| `menuBar/` | The menu bar icon and the system-wide shortcut, kept in step with `.settings` | `useMenuBar.ts`, `shell.ts` |
| `running/` | The list of work running in the background (chats, transcriptions, PDF merges, slow saves) | `runningWork.ts` |
| `voice/` | [Dictation](../editor/dictation.md): the microphone capture, the phrase cutter and the session | `dictation.ts` |
| `preview/` | Image, PDF and code previews, annotation stores, outline and bookmarks | `previewKind.ts` |
| `drawing/` | The `.draw` canvas, toolbar and input handling; `contactGate.ts` picks the one pointer that draws | `DrawingPage.tsx` |
| `sheet/` | Univer workbook snapshot and sync, code-split | `univerSheet.ts` |
| `export/` | Export formats, HTML and PDF pipelines | `exporters.ts` |
| `palette/` | The command palette and the Cmd+O switcher | `SwitcherBar.tsx` |
| `intro/` | The first-run vault intro; `intro/morph/` holds the pure slide-to-slide ASCII morph (snapshot, pairing, frames) | `VaultIntro.tsx` |
| `icons/` | The icon registry and picker | `Icon.tsx` |
| `dnd/` | Drag-and-drop geometry and payloads | `viewDrag.ts` |
| `mobile/` | The in-process backend wiring for a mobile entry point | `bootMobile.ts` |
| `ai/`, `color/`, `assets/` | AI-text detection, hex parsing, vendored fonts and icon manifests | |

Component files are PascalCase with a colocated `.module.css` and `.stories.tsx`; logic modules are camelCase. See the frontend rules in `CLAUDE.md`.

## What is in the other workspaces?

| Path | Holds | Open first |
|---|---|---|
| `cli/src/commands/` | One module per command group, listed in `GROUPS` in the registry | `cli/src/registry.ts` |
| `cli/src/` | The dispatcher (`index.ts`, longest-match over the registry), argument helpers (`args.ts`), `requireVisibleFile.ts` (a hidden file reads as a missing one), the loopback HTTP helper (`http.ts`), `semantic.ts` (CLI semantic queries: `search` asks the vault's running core over `POST /search/hybrid` and `map --around` over `POST /search/semantic`, else queries in process) | `index.ts` |
| `mcp/src/` | `server.ts` (tool list and dispatch), `docs.ts` (index, search and read of `docs/`), `cli.ts` (the CLI bridge), `memory.ts` and `daemon.ts` (daemon-gated tools), `instructions.ts` (the server instructions), `cliTwins.ts` | `server.ts` |
| `memory/src/` | `graph.ts` (note CRUD, frontmatter, backlinks), `search.ts` and `rank.ts` (BM25), `recall.ts` and `pack.ts` (prompt to injected block), `query.ts`, `transcript.ts`, `replaceFile.ts` (the temp-then-rename write) | `index.ts` |
| `daemon/src/daemon/` | The runtime: `cron.ts` (with `cronPrompt.ts` building a cron's prompt, `definitionGuard.ts` putting back the definitions a run changed, `keptNotice.ts` telling of it on a page, `leftovers.ts` with `sessionWatch.ts` and `processOrigin.ts` finding the scripts a session left behind, `heldDefinitions.ts` keeping the definitions on disk meanwhile, `oldCopies.ts` deleting old copies and `triggers.ts` draining its triggers), `process.ts`, `fileWatch.ts`, `pages.ts`, `session.ts`, `codexSession.ts`, `seeds.ts`, `persona.ts`, `defaultCrons.ts`, `sidecarRun.ts` (what inbox pages and buttons share), `vaultCli.ts` (one `bismuth` run against a vault) | `index.ts` |
| `daemon/src/lib/` | Machine plumbing: `config.ts`, `registry.ts` (which vaults run), `owner.ts` and `device.ts` (multi-device ownership), `activityLog.ts`, `writeQueue.ts`, `vaultSettings.ts` | `config.ts` |
| `relay/bin/` | One script per Claude Code hook (`session-start-hook.ts`, `recall-hook.ts`, `tool-batch-hook.ts`, `tool-write-hook.ts`, `subagent-*-hook.ts`, `session-end-hook.ts`) and `wrap.ts` for backends without hooks | `hooks/hooks.json` |
| `relay/shim/` | Shell shims that make a bare `claude` load the plugin inside app terminals | `shim/zdotdir/.zshrc` |

## Where do the agent guides live?

The guides an agent reads before a task are plain pages in `docs/`: `docs/bases/authoring.md` with `docs/bases/authoring/<kind>.md` for Bases, `docs/guides/converting-*` for vault conversion, `docs/guides/custom-themes.md` for themes, and `docs/guides/mods.md` for mods.
The trigger to read one is `SERVER_INSTRUCTIONS` in `mcp/src/instructions.ts`, which every MCP client receives before its first tool call; a new guide is a docs page plus one line there.
`core/test/guides.test.ts` and `cli/test/guideCommands.test.ts` keep the guides honest, as [Testing](testing.md#which-guard-tests-fail-when-a-change-is-incomplete) lists.

Source: `package.json`, `core/src/server.ts`, `core/src/server/`, `core/src/chat/`, `app/src/app/`, `core/src/routes/context.ts`, `core/src/graph.ts`, `core/src/bases/types.ts`, `core/src/schema/settingsSchema.ts`, `app/src/PaneContent.tsx`, `cli/src/registry.ts`, `mcp/src/server.ts`
