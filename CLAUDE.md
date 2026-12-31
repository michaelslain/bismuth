# CLAUDE.md

Bismuth is a local-first knowledge vault (an Obsidian-like app): markdown notes on disk, a live
knowledge graph, bases (rows drawn as tables, boards, calendars, charts and more), tasks, flashcards,
drawing, sheets, in-app terminals and AI chat. This file holds the commands, the rules that fail
silently, the traps, and where to read more. Detail lives in `docs/` (start at `docs/README.md`),
which the MCP server also serves to agents.

## Terms

Use these words in code comments, docs, UI text and chat; `docs/overview/glossary.md` owns them.

- **Window**: top strip; **sidebar** (toolbar, file tree, mini graph); **tab rail** (toolbar, tabs);
  a **tab** holds split **panes**; status bar. Sidebar and tab rail are named by role: either can
  sit on either edge ("left/right sidebar" are aliases only).
- **Toolbar** (alias: view bar): the bar on top of any region: every pane, the sidebar, the mini
  graph, the tab rail. A pane's toolbar is `ViewBar`.
- **A pane shows one file or one page.** A **page** has no file behind it: graph, terminal, chat,
  inbox, crons, services, daemon log, templates, mods, export, feedback, and each mod's own
  page (`::` ids).
- **File types**: note (`.md`), base, **sheet** (`.sheet`, the spreadsheet; not a base), drawing
  (`.draw`), config file, and previewed files (image, PDF, epub, code file, unsupported). A PDF is not an
  image; "binary" in code means image, PDF or epub.
- **Base** is the umbrella. Its **kind**: a **view** (rows from a `source`: notes, tasks, another
  base) or a **collection** (rows stored in the file). Its **layout** (the `view:` key): row layouts
  (table, cards, list, bullets, tree, kanban, calendar, map, flashcards) or **charts** (stat, bar, line,
  heatmap). Calendar and stats are layouts, so each is a base. Never "view kind".
- **Task**: a checkbox line in a note, or a row of a base in `mode: tasks`. **Query block**: a base
  written inside a note in a ` ```query ` fence.

## Workspaces

A Bun-workspaces monorepo. `docs/overview/architecture.md` owns how they fit together.

| workspace | what it is |
|---|---|
| `core` | backend server: vault, graph, Bases, tasks, settings, HTTP/SSE/WS routes |
| `app` | Tauri + Solid + TypeScript desktop frontend; an in-process backend for mobile exists, no mobile build ships |
| `cli` | the `bismuth` binary; file commands run headless, `app` commands drive a running window |
| `mcp` | stdio MCP server, a thin adapter over the CLI: `bismuth_cli`, daemon-gated memory tools |
| `relay` | hooks-only Claude Code plugin reporting app-terminal sessions to core |
| `memory` | `@bismuth/memory`, the pure 3rd-brain memory graph; every entry point takes an explicit dir |
| `daemon` | `@bismuth/daemon`, one machine process running every enabled vault's brain (launchd/systemd) |

`core` has no package entry point: `app`, `cli` and `daemon` import it by relative path
(`../../core/src/…`). Add a dependency with `cd <workspace> && bun add <pkg>`.

## Commands

```bash
bun install                     # repo root, all workspaces
cd app && bun run dev:browser   # core on :4321 + Vite on :1420, on a generated .dev-vault/
cd app && bun run dev:app       # the same + the Tauri window, in one process group
cd app && bun run storybook     # :6006, the visual-verification surface
bun run typecheck               # tsc per workspace + scripts/, bench/, services/
bun test core                   # one workspace; pass an exact file path for one file
bun run gate                    # what pre-commit runs: typecheck + the fast tests the change can reach
BISMUTH_GATE=piece git commit   # one piece of a larger change: touched workspaces' typecheck + its own tests
bun run gate:tree               # typecheck + fast tests for HEAD's tree, skipped once it passed: verify a merge
bun run visual                  # visual invariants over the stories your diff affects
cd app && bun run build         # Vite production build; `bun run tauri build` for the native app
```

Build-from-source, env vars and running two instances: `docs/overview/install.md`. Tests and
gates: `docs/contributing/testing.md`; Storybook and every `bench/` tool with its flags:
`docs/contributing/visual-checks.md`.

## Rules that fail silently

- **Tests are required to commit.** `.githooks/pre-commit` runs `scripts/gate.ts`; pre-push runs
  `scripts/check-docs.ts` and `gate:tree --full`. Never bypass with `BISMUTH_SKIP_GATE`. A fresh
  clone runs `bun run hooks:install`.
- **Gates run the tests the dependency graph selects** and skip a tree that already passed; build a
  test's repo paths from `import.meta.dir` so the graph sees them (`docs/contributing/testing.md`).
- **Test runs share the machine through one lock**: gates and `test:fast` wait on
  `.claude/coord/test.lock` in the main checkout; parallel phases share it while the machine has
  room, watcher and slow phases hold it alone. A merged tip is verified with `bun run gate:tree`,
  never `bun run gate`, which checks only staged files.
- **`bun test core -- <pattern>` does not filter**: Bun's positional args are OR'd path substrings
  and `core` already matches everything. Pass the file path.
- **`BISMUTH_FAST_TESTS=1` skips slow suites**; plain `bun test` runs everything.
- **TypeScript is split**: `core`/`cli`/`mcp`/`memory`/`daemon` pin 7.0.2, `app`/`relay` pin ~5.6.2.
- **`SKIP` and `UNSAFE` from a `bench/` tool are not passes.** `bun run verify` needs `--port`;
  in a worktree, the default 6006 measures the main checkout's Storybook.
- **A story id comes from `meta.title`, not the file path**; a hand-built id renders a red
  "Couldn't find story" panel, not an error. List ids with `curl -s :6006/index.json`.
- **`app/.storybook/preview.ts` already projects the real theme tokens and installs a fake
  transport.** Never re-solve either per story or hardcode a stand-in token.

## Frontend house rules (`app/`)

They override framework habits, and most violations compile, render and pass tests.

- **This is Solid, not React.** Type components as `Component<Props>` from `solid-js`. Never
  destructure props: `({ color }) => …` reads the value once and never updates. Read `props.color`
  at use; copy `ui/Text.tsx`.
- **One component per file**, PascalCase filename matching the export; logic modules camelCase.
- **Every component has a colocated `<Component>.module.css` with exactly one importer.** A second
  importer means a missing component: extract it and compose it, never copy the stylesheet.
  `app/src/global.css` is the only other stylesheet: tokens, reset, classes written into
  runtime-generated HTML. No CSS `@import` (it hoists and flips precedence).
- **Module classes are hashed at build time**: a call site holding a literal class string compiles
  and matches nothing. Never `closest('.class')` or `classList` against a class name; the child
  claims its event with `stopPropagation` (which does not stop `onPointerDown`/`onDblClick`).
- **Every pane is `contain: strict`** (`PaneLeaf.module.css`), so it is the containing block of a
  `position: fixed` descendant: anything placed in viewport coordinates from inside a pane renders
  through `<Portal>` (`PaneLeaf.contain.test.ts`).
- **Element hooks**: `data-<name>` is a runtime hook; `data-testid` is test-only. No third form.
- **Everything is a component, even text.** Use `ui/` primitives (`Text`, `Heading`, `Label`,
  `Badge`, `Field`, …); if none fits, add the primitive.
- **One button family**: `TextButton`, `IconButton`, `IconTextButton`, `SegmentedToggle`,
  `ChipToggle`. Never a raw `<button>` or `ui/Button` directly (`ui/oneButton.test.ts`).
- **Variants are props; accept an optional `className`** merged onto the root.
- **Chrome is never a Tab stop.** A focusable primitive takes `tabindex={props.tabindex ?? useTabStop()}`
  (0 only inside a `TabScope`); a form wraps its fields in `TabScope`; a pane's key-receiving
  surface is `data-tab-home`. Never a literal `tabindex={0}` (`ui/tabStops.test.ts`); a keydown
  `stopPropagation` lets plain Tab through (`docs/settings/keybindings.md#where-tab-goes`).
- **`ViewBar` is every pane's toolbar** (graph, bases, chat, previews), with six named
  slots: `identity` `locus` `facet` lead, `readouts` `config` `actions` trail. A base layout
  returns `ViewBarSlots` instead of stacking its own bar. A control drops only when the bar
  cannot hold it, into the bar's `≡` panel: opt in with `data-bar-drop` + `data-bar-menu-label`;
  words shorten with `<BarLabel long short drop>` (`ui/barDropLevels.test.ts`).
- **Pure logic lives in plain `.ts` modules** with no framework imports.
- **Design from `design/catalogue.md`**, the committed list of every `ui/` component. The gate
  fails when it is stale: `node scripts/designSystem/gate.mjs --root . --catalogue` rewrites it.
- **Every component added or changed gets a story.** The design-system gate checks components,
  stories and tokens against `DESIGN.md`; exceptions are a `design-system-ignore <check-id>: <reason>`
  comment.
- **Colour comes from tokens**: `core/src/theme/tokens.ts` + the registry
  `core/src/theme/designTokens.ts`. A new token is a `global.css` `:root` line, a `DESIGN_TOKENS`
  entry and a row in `docs/settings/tokens.md` (a test pins the rows).
- **Formatting**: no semicolons, single quotes, 4-space indent, `x => x`.
- **Agent working artifacts** (plans, ledgers, reports) go in `.claude/`, never the source tree.

## Backend conventions (`core/`)

- **Errors are `AppError`** (`core/src/error.ts`): `mutatingHandler` maps its code to a status; a
  plain `Error` becomes a 500.
- **Rendered vault HTML goes through `app/src/sanitizeHtml.ts`** before `innerHTML`, built with
  `htmlEscape.ts`.
- **Edit frontmatter with `mutateFrontmatter`** (`frontmatter.ts`), which keeps comments, key order
  and flow arrays.
- **A new graph source uses `buildGraphFromNotes`** (`graphBuilder.ts`); a directory walk uses
  `walkDir`, which skips dot-entries unless `allowDot` opts them in.
- **Every route sits behind one gate** (`core/src/server/access.ts`): a request without a credential
  derived from the owner token is refused. An address a browser requests without headers goes in
  `SIGNED_PATHS` and is signed in the app (`app/src/signedUrl.ts`).
- **A file in a vault may be a named pipe**, and a plain read of one never ends. Read vault files with `readNote`,
  `readBinary` or `readPlain`/`readPlainSync` (`memory/src/plainFile.ts`), never a bare `readFileSync`.
- **A mutation marks the paths it writes** (`core/src/selfWriteMarks.ts`) so the watcher drops its
  own echo.
- **A route that writes vault files for the person goes through `mutatingHandler` or `ownerWrite`**
  (`core/src/routes/ownerWrite.ts`). Without that note, a daemon run open at the same time records
  the write as its own, and putting the run back undoes the person's save.
- **The CLI owns every feature; MCP is a thin adapter.** A new capability is a `bismuth` command,
  reachable from a shell and through `bismuth_cli`; never a new MCP tool. The only named tools are the
  daemon-gated memory tools. Each has a CLI twin (`mcp/src/cliTwins.ts`, `cli/test/mcpParity.test.ts`),
  and every tool parameter pairs with a flag of its twin, or an `ARG_EXCEPTIONS` entry says why not
  (`cli/test/mcpArgParity.test.ts`).
- **An agent guide is a docs page plus one line in `mcp/src/instructions.ts`** naming when to read
  it, with a `bismuth …` command.

## Traps

- **`dev:app` must not be started by `tauri.conf.json`'s `beforeDevCommand`**: that re-runs
  `dev:browser` and collides a second core + Vite pair on :4321/:1420.
- **A flagless `bismuth` command finds its vault** from `--vault`, then `BISMUTH_VAULT`, then the
  nearest ancestor of the working directory holding `.settings` (`core/src/findVaultRoot.ts`).
- **A Claude Code session's Bash tool ignores the PATH it was spawned with** and uses the login
  shell's. Every agent Bismuth starts gets `bismuth` back through `CLAUDE_ENV_FILE`
  (`core/src/agentEnvFile.ts`); a new spawn site uses `agentShellEnv`.
- **`import.meta.main` is always false inside a compiled binary on Windows**, so a compiled entry
  that asks it exits silently. The backend compiles from `core/src/sidecar.ts`, the MCP server from
  `mcp/src/compiled.ts`; neither asks.
- **`PORT=` does nothing.** `core/src/server.ts` takes `--port` and otherwise uses 4321; a second
  `dev:browser` dies with `EADDRINUSE`. Two instances: `docs/overview/install.md`.
- **Dev needs one owner token for both halves** (`app/scripts/dev.ts` mints it). Without it, core
  refuses the app's requests with 401.
- **Settings are schema-first and sparse.** `core/src/schema/settingsSchema.ts` is the source of
  truth; `app/src/settings.ts` mirrors it (`settings.parity.test.ts`); an absent key is its default.
  There is no settings GUI: `.settings` opens in the editor like a note.
- **A key in `.settings` only reads as set**: the key is in `~/.bismuth/keys/`, for its `url` alone. A reader that sends one
  goes through `withKeys` (`core/src/settingsKeys.ts`), and a new `secret` setting joins `KEYED_ENTRIES`.
- **Commands and keybindings are pure data in `core/` plus a binding in `app/`**:
  `COMMAND_CATALOG` + `bindCommands`; `KEYBINDING_CATALOG` + `matchesKeybinding`. No key literal in
  an app command path (`keybindingCoverage.test.ts`).
- **A base has ONE flat layout** (`view: <layout>`, keys top-level) and two on-disk forms: a
  `<name>.base.jsonl` file (line 1 the config object, one row per line; what new bases use) or a
  `type: base` md file. The format is sniffed from content (`core/src/bases/baseFile.ts`), so
  text-in/text-out code dispatches; anything that lists, routes or names files must handle
  `.base.jsonl` (`isBasePath`, `pickRefPath`). Config edits go through `setBaseConfigKey`, never
  `setFrontmatterKey`. Obsidian's `.base` is a different format. `parseBaseFile` silently turns an
  invalid `view:` into `table`, so `bismuth base validate` reads the raw config.
- **Tasks parse only bracketed fields** (`[due 2026-09-14]`, `[high]`, `[every week]`).
- **Flashcards collect only notes tagged `flashcards`**; perfect syntax in an untagged note yields
  nothing.
- **A ` ```draw ` fence's mode is its info string** (` ```draw ` attached, ` ```draw block `
  standalone); never infer it from a blank line. Anything that renders a note must tell a draw fence
  from an ordinary one.
- **A `.draw` file is JSON Lines** (header line, then one line per inked page). Read and write it only
  through `parseDoc`/`serializeDoc` (`core/src/drawing/model.ts`); a raw `JSON.parse` breaks.
- **Google sync state is keyed by base path** (`~/.bismuth/gcal/sync.json`). Anything that moves or
  renames a base goes through `moveEntrySynced` (`core/src/gcal/moveSynced.ts`), never bare
  `moveEntry`, or the next sync duplicates every event. Tests set `BISMUTH_GCAL_DIR` to a temp dir.
- **A PDF's highlights live in the PDF** as standard `/Highlight` annotations (`core/src/drawing/pdfHighlights.ts`), so Preview and other viewers share them; its `.draw` sidecar holds ink, bookmarks and margin. An encrypted or signed PDF keeps highlights in the sidecar. Never write highlights into a writable PDF's sidecar.
- **pdfjs-dist is patched** (`patches/pdfjs-dist@6.1.200.patch`, edits the unminified workers the app and
  core load): an upgrade redoes the patch with `bun patch`, or inline content streams draw blank again
  (`core/test/drawing/pdfDirectContents.test.ts`).
- **The app holds one copy of each CodeMirror and Lezer core package**, at `bun.lock`'s version, or no editor opens: `resolve.dedupe` plus a build check in `app/scripts/singleCopies.ts`. A new package that compares its own classes with `instanceof` joins its list.
- **`@codemirror/view` is patched** (`patches/@codemirror%2Fview@6.43.15.patch`): text hidden with font-size 0
  would mislead its lookup of the character under the pointer, and an update would drop a selection made inside a
  read-only widget. An upgrade redoes both (`app/src/editor/codemirrorPatch.test.ts`, story `LinkedReply`).
- **A binary's tags live in its companion note `<file>.<ext>.md`**, created on first edit.
- **The daemon session's MCP wiring is explicit** (`buildQueryOptions()`, `settingSources: []`);
  `inheritUserMcp` adds user scope only, because the session's cwd is the vault. `chat.ts` differs
  on purpose; do not unify them.
- **Backup's `.git/info/exclude` is an allow-list and its line order is load-bearing**
  (`docs/overview/storage.md`).
- **The mobile path runs core in-process**: nothing may statically import Bun or `node:fs` on that path; go
  through `core/src/fileAccess.ts` and `app/src/api.ts`'s `Transport`.
- **A release is built by tag, never by hand**: `bun scripts/release/version.ts --set <x.y.z>` rewrites every file that carries the version, and a pushed `v<x.y.z>` leaves a DRAFT release that a person publishes. A run without `TAURI_SIGNING_PRIVATE_KEY` stays green and creates no release; a draft is invisible to installed copies (`docs/contributing/releasing.md`).
- **`GraphView` pauses rendering while `document.visibilityState === "hidden"`**, so a background
  tab samples a blank canvas; `bench/` drives its own Chrome for this reason.
- **Source comments citing `bismuth-design/ascii/…`** name files readable only via
  `git show debe3b3a^:design/ascii/<path>`; the live design system is `DESIGN.md` + `app/src/ui/`.

## Where to read before changing something

| to work on | read |
|---|---|
| anything, first time | `docs/README.md`, then `docs/overview/architecture.md` |
| where to add an endpoint, setting, command, keybinding, layout, token, page | `docs/contributing/codebase-map.md` ("Where do I add things?") |
| tests and gates | `docs/contributing/testing.md` |
| Storybook and `bench/` visual checks | `docs/contributing/visual-checks.md` |
| releasing: a `v<version>` tag, the release workflow, its four secrets, the downloadable builds and their updates, the Homebrew cask | `docs/contributing/releasing.md` |
| the daily dogfood run (a headless Claude using the app on a made-up vault, `bench/dogfood/`, its finds list) | `docs/contributing/dogfood.md` |
| HTTP routes | `docs/api/http-reference.md` |
| CLI commands | `docs/cli/reference.md` (MCP↔CLI parity, `bismuth_cli`: `docs/mcp/overview.md`) |
| file watch, caches, SSE | `docs/overview/data-flow.md` |
| Bases | `docs/bases/overview.md`; agents writing a base: `docs/bases/authoring.md` |
| tasks / flashcards / calendar | `docs/tasks/syntax.md`, `docs/flashcards/srs.md`, `docs/calendar/overview.md` |
| settings, themes, tokens, keybindings | `docs/settings/overview.md` and its siblings |
| a theme for one file (its `theme` property, `fileThemes` for a file with none; code in a pane reads its theme at its element, `app/src/themeScope.ts`) | `docs/settings/themes.md` |
| graph and renderer | `docs/graph/overview.md` |
| editor, ink | `docs/editor/markdown.md`, `docs/editor/ink.md` |
| page parts (` ```live-graph `, gauges, the tree layout, a block's title and frame, `page-width`, plots from a base, Add a part), `bismuth note check` | `docs/editor/page-parts.md`; agents writing a page: `docs/editor/page-authoring.md` |
| chat backends | `docs/chat/overview.md`, `docs/chat/backends.md` |
| daemon | `docs/daemon/overview.md` |
| what a daemon run changed, put back and redo (`core/src/daemonRuns/`, `bismuth daemon changes`, `bismuth daemon undo`) | `docs/daemon/run-changes.md` |
| memory injection (and the files, chats and docs recall injects beside it), the session-start brain, the vault map, the dream | `docs/daemon/communication.md`, `docs/vault/map.md`, `docs/daemon/memory.md` |
| inbox <-> email bridge, `bismuth daemon email`, `~/.bismuth/email.json` | `docs/daemon/email.md` |
| the menu bar / tray icon, Bismuth Jots: the system-wide shortcut, its panel window (`app/src-tauri/src/menu_bar.rs`, `app/src/menuBar/`), how a jot is saved, `bismuth jot` | `docs/overview/bismuth-jots.md` |
| feedback page, `bismuth feedback`, the hosted relay in `services/feedback/` | `docs/overview/feedback.md` |
| visibility (what agents may read), what an agent's commands leave out, asking before an agent writes outside the vault (`core/src/outsideWrite.ts`), `bismuth link-writes`; how sessions are held to it | `docs/vault/visibility.md`, `docs/vault/visibility-for-agents.md`; `docs/vault/visibility-enforcement.md` |
| vault semantic search (notes, PDFs, images, chats), embeddings switch, `bismuth image describe` | `docs/vault/semantic-search.md` |
| note summaries, `bismuth summary`, `bismuth ask` across digests and notes | `docs/vault/summary-layers.md` |
| broken links and lonely notes (the `links` source, suggested fixes, accept, refuse, undo), `bismuth links` | `docs/vault/broken-links.md` |
| a PDF's text layer, `bismuth ocr` | `docs/vault/ocr.md` |
| merging a newer version of a PDF into the vault's copy (`merge a new version` in the page sorter, `bismuth pdf merge`, the algorithm and ai methods, `pdfMerge` settings) | `docs/vault/pdf-merge.md` |
| book bases and the PDF/image reader (pages, markdown text and side by side, scrolled or flipped, locating a passage on its page, highlights, bookmarks, the page sorter, dark pages), reading one image, PDF or epub as a book (an epub's chapters are its pages), `bismuth book` | `docs/bases/views/book.md` |
| transcribing an image, scan or PDF into its note, math as LaTeX (`bismuth transcribe`, on-device, marker and ai engines, the background job with per-page progress, cancel and the mid-run math question, the `transcription` settings, transcript marks), installing Marker (`bismuth transcribe setup`) | `docs/vault/transcription.md` |
| the text of ink drawn in Bismuth (search, ask, opening a hit at its page), `bismuth ink` | `docs/vault/ink-text.md` |
| ` ```button ` fences in notes and chat replies, `bismuth button`, `.daemon/buttons/` | `docs/editor/buttons.md` |
| saving a web page as a note (**Save web page…** in the palette, `bismuth clip <url>`), the `clip` setting | `docs/vault/web-clips.md` |
| comments in notes (`%%…%%`, `==words==%%…%%`), the margin cards, what chat turns carry of them, `bismuth comment` | `docs/editor/comments.md` |
| the line under what ai wrote in a note (`editor.aiLines`, `core/src/aiLines/`), `bismuth note ai-lines` | `docs/editor/ai-lines.md` |
| spell check (which fields have it, the red line, its menu, the dictionary) | `docs/editor/spell-check.md` |
| dictation (talking into a note, the microphone, the on-device speech model, `voice.language`) | `docs/editor/dictation.md` |
| importing an Obsidian vault (`bismuth import obsidian`, its report, the app's first-run Obsidian import) | `docs/guides/converting-obsidian-to-bismuth.md` |
| importing an Anki deck (the app's import dialog, `bismuth import anki`, what each part becomes) | `docs/guides/importing-anki.md` |
| personal mods (`.mods/<id>/`, `bismuth mod`, the mods page, writing one) | `docs/guides/mods.md` |
| mobile | `docs/mobile/overview.md` |
| on-disk layout | `docs/overview/storage.md` |

## Docs

`docs/` is the code-anchored reference for people, engineers and agents. Pages follow one skeleton:
what the thing is and an example first, user-facing sections, then `## How it works` with the
source files, then one `Source:` line. Write present tense about what IS: the docs gate
(`scripts/check-docs.ts`) fails on history narration ("no longer", "was removed", "legacy", issue
numbers, commit hashes) outside `docs/overview/migrating.md`, on broken links and on broken
`#anchor` links. A ticket updates the docs its change makes wrong; `/clean` resyncs the whole tree.
