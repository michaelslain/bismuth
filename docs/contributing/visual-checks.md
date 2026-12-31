# Visual checks

Visual checks verify what `bun test` cannot: what a component actually renders in a browser.
The tools in `bench/` open Storybook stories in a headless Chrome they launch themselves, then measure computed styles, run `play()` assertions, or screenshot the result.
Read this page before changing a component, a stylesheet or a design token.
For unit and integration tests, see [Testing](testing.md).

```bash
cd app && bun run storybook -- -p 6312 --no-open   # start Storybook on a port of your choice
bun run visual                                      # invariants over the stories your diff can affect
bun run visual --port 6241                          # a Storybook on another port, such as a worktree's
bun run verify --port 6312 --prefix ui-modal        # the one-shot proof for a task
```

## Which command do I run?

`bench/` is a top-level directory, not a workspace. Its scripts run as `bun bench/<file>.ts` and no production code imports them.

| Command | Tool | Use it to |
|---|---|---|
| `bun run visual` | `bench/checkChanged.ts` | Check the stories your current diff can affect, with no baseline to maintain. The everyday check |
| `bun run visual:all` | `bench/invariants.ts` | Run the same invariant checks over every story |
| `bun bench/themeLayout.ts --port <n>` | `bench/themeLayout.ts` | Measure the main surfaces in every theme: clipped letters, uneven rows and buttons, lines that miss, anything past the window |
| `bun run visual:affected` | `bench/affected.ts` | Print which stories the diff maps to |
| `bun run play` | `bench/playCheck.ts` | Execute each story's `play()` function and grade the result |
| `bun run verify --port <n> --prefix <p>` | `bench/verify.ts` | Prove a task: play, invariants and audit over the stories you name, one verdict |
| `bun run visual:baseline` | `bench/cssBaseline.ts` | Compare computed styles against a baseline you recorded, for a refactor that must change nothing |
| `bun bench/storyAudit.ts` | `bench/storyAudit.ts` | Screenshot every story and flag what looks broken |
| `bun bench/probeStory.ts <story-id>` | `bench/probeStory.ts` | Read the computed styles of one story in seconds |
| `bun run tokens:lint` | `bench/tokenLint.ts` | Fail on a new literal value in a stylesheet where a token belongs |
| `bun bench/moduleClassCheck.ts` | `bench/moduleClassCheck.ts` | Catch a stale class-name literal after a CSS Modules change |
| `bun bench/coreFreeze.ts --vault <dir> --core-port <n> --vite-port <n>` | `bench/coreFreeze.ts` | Boot core and the app with a headless window on a vault, report core's longest event-loop stall and how fast it exits on SIGTERM, as one JSON line |
| `bun bench/cspProbe.ts [--no-build]` | `bench/cspProbe.ts` | Serve the production build under the desktop app's content security policy and fail on any violation across the note, base, sheet, terminal, chat, PDF, graph and export surfaces |
| `bun bench/tabWalk.ts --base <app url> --scenario <name>` | `bench/tabWalk.ts` | Press Tab in the running app and fail when focus lands on chrome, leaves a dialog or leaves an editor |
| `bun bench/dictationPauses.ts --home <dir>` | `bench/dictationPauses.ts` | Fit where [dictation](../editor/dictation.md) cuts speech into phrases: generated voices with noise, cut at each setting and read by the real speech model in `<home>/models`, scored by word errors |
| `bun bench/portAccessE2E.ts --port <core port> --vite <vite port> [--compiled]` | `bench/portAccessE2E.ts` | Prove the access gate against real clients: the app, a note edit and reload, events, the image and html embed, the pdf, the epub, a terminal and the chat socket on a temp vault with one owner token, then plain requests, a foreign origin and a foreign host refused, the CLI and a relay hook finding the core with no flag but the vault, a second core on the vault, and a core restart with the same and with a different token. `--compiled` also builds core into a temp dir and checks the binary |

`bench/coreFreeze.ts` runs core on a throwaway `BISMUTH_HOME` it deletes on exit unless `--home` names one, and it refuses the real `~/.bismuth`. `--daemon-bundle <dir>` must point at a stand-in bundle whose `bin/bismuth-daemon` is a stub script, never the app's own bundle: core runs that binary with `--ensure-installed`, which against a real install reloads the machine's daemon.

`SKIP` and `UNSAFE` results are not passes. A `SKIP` means nothing was asserted; an `UNSAFE` means the measurement was taken in a hidden tab and is not trustworthy.

## How do I find a story id?

A story's id comes from its `meta.title`, not its file path.
`calendar/components/EventChip.stories.tsx` declares `title: 'Calendar/EventChip'`, so its id is `calendar-eventchip--default`, and the directory nesting contributes nothing.
The part after `--` is the export name in kebab case: `export const WrappingLocation` becomes `--wrapping-location`.

Copy ids from the running server instead of building them by hand:

```bash
curl -s :6006/index.json | jq -r '.entries|keys[]'
```

The browsable URL for an id is `http://localhost:6006/?path=/story/<id>`. A hand-built id does not raise an error: Storybook renders a red "Couldn't find story matching" panel, and a tool that screenshots the page records it as if it were the component.

Every `--story` and `--prefix` flag matches an id exactly or as a prefix.

## How do I start Storybook, and on which port?

Run Storybook from `app/` on a port you choose, and suppress the browser tab:

```bash
cd app && bun run storybook -- -p 6312 --no-open
```

`app/.storybook/preview.ts` already does what the real app does at boot: it loads the fonts and `global.css`, projects the real theme tokens onto `:root` with `settingsToCssVars` over the schema `DEFAULTS`, and installs an in-memory `fakeTransport` so components can call the API.
Do not re-create either per story, and never hardcode a stand-in for a token; a made-up value turns a visual check into a check of the wrong colours.
A toolbar `Theme` control switches among the built-in themes, and a story can set `parameters.tokens` to override `appearance.tokens`.
Shared story fixtures live in `app/src/ui/_*`.

### Why is `--port` required in a worktree?

Every `bench/` tool defaults `--base` to `http://localhost:6006`.
In a git worktree, 6006 is whatever Storybook the main checkout is running, so a forgotten flag measures someone else's files and reports the result as yours.
A running Storybook only sees the checkout it started in.
Start one from your worktree on its own port and pass that port: `bench/verify.ts` and `bench/tableRenderPerf.ts` require `--port`, and the others take `--base http://localhost:<port>`.

## What does each check cover?

### `bench/invariants.ts`: properties that hold under any design

`bun run visual:all` asserts properties that stay true however the design changes, so it needs no baseline and never needs re-recording. It reports these rules:

| Rule | Fires on |
|---|---|
| `text-too-small` | Text under 10px |
| `invisible-text` | Text whose colour equals the background it sits on |
| `control-no-hit-area` | An interactive control that renders with no area |
| `overflows-viewport-x` | A named element past the viewport's right edge, measured to the nearest ancestor that clips it, so a page scrolling inside its pane passes |
| `ellipsis-on-inline` | `text-overflow: ellipsis` on an inline box, where it does nothing |
| `ellipsis-needs-min-width` | `text-overflow: ellipsis` on a flex child without `min-width: 0` |
| `font-size-off-scale` | A font size off the chrome type ladder (the `--fs-*` tokens) |

Note prose is deliberately off that ladder.
Its sizes derive from `--prose-font-size`, `--code-font-size` and `--fs-ui-prose`, so the check resolves them from the live page instead of listing literals.
Third-party DOM is skipped, because a stylesheet cannot fix it: CodeMirror, Milkdown, xterm, the pdf.js text layer, KaTeX and Univer popups.
The wrappers you style around them are still checked.

```bash
bun bench/invariants.ts --story ui-        # a prefix; repeat the flag or comma-join several
bun bench/invariants.ts --ids a--b,c--d     # exactly these stories
bun bench/invariants.ts --json             # machine-readable output
```

It exits 1 on any finding or any story that rendered blank. It waits for Storybook to report each story mounted (`--load-timeout`, default 60000 ms), then for paint (`--ready-timeout`, default 6000 ms), and re-checks a blank story alone before reporting it; a story that throws while rendering is reported blank with the error.
`bun run visual` (`bench/checkChanged.ts`) runs it over only the stories `bench/affected.ts` maps from your diff: a `Foo.tsx` or `Foo.module.css` maps to `Foo.stories.tsx`. An edit to `global.css` checks every story, unless it changes only comments; a deleted story file maps to nothing.
When `app/src/global.css`, `core/src/theme/tokens.ts` or `app/.storybook/preview.ts` changed, it prints that no scoping is possible and checks every story.
`--base <ref>` diffs against another ref, and `--all` ignores the diff.
A diff that touches `core/src/theme/`, `app/src/ui/`, `global.css`, `themes.ts`, `settingsCssVars.ts` or `customThemes.ts` also runs `bench/themeLayout.ts`, and so does `--all`; either failing fails the run.

### `bench/themeLayout.ts`: does every theme hold its geometry?

A theme brings its own fonts, sizes and lines, so a stylesheet that fits `ink` can break under another.
This draws the stories of the main surfaces (app, shell, view bar, table, board, calendar, chat, note, buttons) under each built-in theme and under `awkward`, a made-up theme in `core/test/theme/fixtures/awkward.yaml`.

```bash
bun bench/themeLayout.ts --port 6312                                   # every theme, every surface
bun bench/themeLayout.ts --port 6312 --theme awkward,ink --story bases-tableview
```

| Check | Fires on |
|---|---|
| `clipped` | a row-sized box cuts the letters in it |
| `tall` | a line of text is taller than the row or box that holds it |
| `rows` | the one-line rows of a table differ in height |
| `buttons` | buttons side by side differ in height, or are off one centre line |
| `edges` | cells, bars or shell columns that should share a pixel miss by a few |
| `sideways` | something runs past the window, or a button's or cell's words past its box |
| `blank`, `error` | a story drew nothing, or did not finish |

| Flag | Default | Effect |
|---|---|---|
| `--port <n>`, `--base <url>` | 6006 | The Storybook to measure |
| `--theme <names>` | every built-in and `awkward` | Themes to draw, comma-separated or repeated |
| `--story <id>`, `--ids <ids>` | the main surfaces | Stories to draw instead |
| `--width`, `--height` | 1280, 900 | Window size |
| `--concurrency <n>` | from free cores and memory, at most 4 | Tabs in the one browser |
| `--timeout <ms>` | 60000 | Per story and theme |
| `--settle <ms>` | 700 | Wait after fonts load, before measuring |
| `--inject <file.css>` | none | Add a stylesheet to each page, to see a check fail |

It exits 1 on any fault. Contrast and token sizes are a separate check, `bismuth theme validate` ([custom themes](../guides/custom-themes.md#contrast-and-size-warnings)).

### `bench/playCheck.ts`: running `play()`

`bun run play` runs each story's `play()` function in a real Storybook preview and grades what happened. No other tool executes `play()` assertions, and the repo has no Storybook test runner.

| Outcome | Meaning |
|---|---|
| `PASS` | The story rendered, `play()` ran, nothing threw, and the tab stayed visible |
| `FAIL` | `play()` threw; the real error and story id are printed |
| `SKIP` | The story has no `play()` function; nothing was asserted |
| `ERROR` | The story never reached `play()`: a broken import, a throw on mount, or a hang past `--timeout` |
| `UNSAFE` | `play()` ran cleanly but `document.visibilityState` was `hidden` at some point |

It exits 1 on any `FAIL`, `ERROR` or `UNSAFE`. A run of only `SKIP` exits 0, because having nothing to assert is not a failure of the tool, though it may be a gap in the story. Scope it with `--story <prefix>`, or several separated by commas, or name exact stories with `--ids <id>,<id>`. A flag it does not know, or one missing its value, stops it with exit 2. It looks at no pixels: a story can pass here and still look wrong.

Treat an `UNSAFE` result as a bug in `core/src/render/chromeSession.ts`'s focus emulation, not as a flaky story. Canvas stories that paint on `requestAnimationFrame` (`InkOverlay`, `GraphView`, `DrawingCanvas`) measure a blank surface in a hidden tab.

### `bench/verify.ts`: the one-shot proof for a task

`bun run verify` boots Storybook if nothing answers on `--port`, or reuses one that does. It runs `playCheck.ts`, `invariants.ts` and `storyAudit.ts` over each `--prefix`, then prints one summary ending in `RESULT: PASS` or `RESULT: FAIL` and exits 0 or 1 to match.

```bash
bun run verify --port <n> --prefix <story-id-prefix> [--prefix <p> ...] \
    [--baseline <dir>] [--out <dir>] [--app <dir>] [--keep] [--boot-timeout <ms>]
```

`--port` and at least one `--prefix` are required.
`--baseline` names a `storyAudit` output directory (or its `shots` directory) to hash shots against.
`--out` defaults to `.claude/audit`, `--app` to `app/`, and `--boot-timeout` to 120000 ms.
`--keep` leaves a Storybook that `verify` started itself running.

The verdict is `FAIL` when Storybook fails to boot, a tool prints non-JSON output (for example `no stories matched` for an unknown prefix), `playCheck` reports any fail, error or unsafe, `invariants` exits non-zero, or `storyAudit` raises a hard flag (`empty-render`, `crashed` or `probe-failed`).
Other audit flags are leads and never fail the run.
A prefix with only `SKIP` results never fails but prints `(nothing asserted)`.
Shot differences against a baseline are information, not failures.

### `bench/storyAudit.ts`: which stories look broken

`bench/storyAudit.ts` screenshots every story and flags geometry that is visibly wrong.
It holds no history and never fails a build; a flag is a question, and a story with no flags is un-flagged, not certified.
It writes `report.json` and 2x screenshots under `--out` (default `.claude/audit/`), and prints a count per flag kind.

| Flag | Meaning |
|---|---|
| `empty-render`, `crashed`, `probe-failed` | Hard flags: nothing rendered, the page crashed, or the probe failed |
| `clip-x`, `clip-y` | Content wider (or text taller) than its box, with the overflow hidden |
| `offscreen-left`, `offscreen-right` | A painted element beyond the viewport edge |
| `zero-size` | An element with text that occupies no space |
| `invisible-text`, `tiny-font` | Text the same colour as its background, or under 8px |
| `ellipsis-active` | Text truncated by an ellipsis; may be intended, so a human decides |

No flag is raised for what is invisible by design: a screen-reader-only box (positioned out of flow, at most 1x1px, its overflow or `clip` hiding its text, such as KaTeX's hidden MathML) and everything inside it, or text made only of zero-width characters (KaTeX's spacer).
`bench/hiddenOnPurpose.ts` holds both shapes, shared by the probe and its unit test.

Signals miss geometrically legal wrongness, which is why the screenshots exist: a calendar that clips two week rows still reports its full cell count, and a card stuck on "Loading…" renders seven happy elements.
Read the screenshots of any story you changed.
A story whose emptiness is the behaviour under test (a hidden overlay host, a dismissed modal) is exempt by exact id in `EMPTY_BY_DESIGN`, each with the `play()` that asserts it; an exempt story that starts rendering raises a `stale-exemption` lead.

It first waits for Storybook to report the story rendered, `play()` included (`--load-timeout`, default 60000 ms), so a heavy story module loading slowly on a busy machine is waited out rather than shot blank. Then it waits for the story to paint (`--ready-timeout`, default 6000 ms) before it converges, and re-checks anything still empty alone with a doubled paint timeout, so "slow under load" reads differently from "renders nothing". A story that throws while rendering raises `crashed` with the error message. Each story's `stats` carry `loadMs` and `readyMs`.

### `bench/cssBaseline.ts`: the computed-style baseline

`bun run visual:baseline` records the exact computed value of every property on every element in every story, then compares later runs against that recording.
It is maximally sensitive: it cannot tell a deliberate restyle from a regression, so it is not the habitual check.
Use it before a refactor that must change nothing visually.

```bash
bun run visual:baseline -- --update   # record on the base commit
bun run visual:baseline               # after the change: diff against the recording
bun run visual:baseline -- --story ui-modal   # one component
```

The recording lives at `bench/css-baseline.json` and is gitignored; a failing run also writes `bench/css-baseline.drift.txt`.
The run exits 1 when anything drifted.
Before it reads values, the tool removes four sources of noise: it disables keyframe animations, waits for web fonts, freezes the clock and timezone, and re-probes each story until its output is stable instead of sleeping a fixed time.

A small inline element can flip height by 2px (with `top` shifting by 1) between runs in stories that host a CodeMirror editor, such as `editor-`, `app-chatview`, `chat-chatcomposer`, `preview-` and `daemon-daemonchat`.
It is CodeMirror's own cursor overlay, whose position is written by a one-shot measurement that can land late under pooled load.
Drift of only that shape on only that element is a known flake, not a regression; any other drift is real.
Tune the run with `--concurrency`, `--settle`, `--stable`, `--wait` and `--tries`.

### `bench/probeStory.ts`: one story, five seconds

`bun bench/probeStory.ts <story-id>` prints computed styles for one story in its resting state.
Use it in the loop of editing one component's CSS, where the full baseline is too slow.
It keys every element by tag and `nth-of-type` path from the story root, never by class name, because a CSS Modules change renames every class.
Narrow it with `--select "<css selector>"` and `--props a,b,c`; `--json` and `--html` change the output.
It reads no baseline, hovers and focuses nothing, and measures only what the story renders.

### `bench/templateDiff.ts`: did a refactor change the markup?

`bun bench/templateDiff.ts <A> <B>` compiles both sides through the repo's own Solid compiler and diffs the static template string it emits, which ignores reindentation, renamed handlers and how props are threaded.
Each side is a file path or `<git-ref>:<path>` (for example `HEAD:app/src/App.tsx`).
By default the templates must be byte-equal; `--modulo-class` requires equality after stripping every `class` attribute, which is the CSS half of a migration.
`--lines N-M` (or `--lines-a` and `--lines-b`) restricts each side, `--index N` selects one template, and `--verbose` prints more.
It proves nothing about CSS or the dynamic parts of the tree.

### `bench/moduleClassCheck.ts`: stale class literals

A CSS module class is hashed at build time (`.ft-row` becomes `._ft-row_163am_18`) and reachable only through the imported `styles` object.
A call site that kept `class="ft-row"` still compiles and renders but matches nothing.
`bench/moduleClassCheck.ts` builds the app and cross-checks the emitted CSS against the emitted JS with three checks:

1. **Reachable.** Every hashed class in the CSS is reached from the JS through its module's `styles` map.
2. **No unhashed literal.** No module-owned class name appears as a literal `class` attribute in a compiled template.
3. **Name collisions.** A name declared by both a module and a global stylesheet is a warning to judge, not a failure.

It compares names only: a changed declaration, a specificity change or a cascade-order change passes.
A module whose `styles` object is indexed by a runtime key is reported as unchecked, not passed.
Flags: `--skip-build` reuses an existing build, `--dist <dir>` names the build output, `--verbose` prints warnings.
The commit gate runs it only when a staged path is a stylesheet; run it by hand after a `.tsx`-only change to class names.

### How do the design-system gate and tokenLint work?

The commit gate runs both whenever a staged path touches `app/src/`, `DESIGN.md`, `design/` or `scripts/designSystem/`.

**The design-system gate** (`node scripts/designSystem/gate.mjs --root .`, also run by `bun test scripts/designSystem.test.ts`; `scripts/designSystem.shapeRules.test.ts` pins each shape rule against an old and a typed sample) reads the `governance:` block in `DESIGN.md` and scans `app/src/` for these checks:

| Check | Finds |
|---|---|
| `bareElement` | A bare `<p>`, `<span>`, `<h1>`–`<h6>`, `<button>`, `<input>`, `<textarea>`, `<select>` or `<label>` where a `ui/` primitive belongs |
| `oneImporter` | A `.module.css` with more than one importer |
| `storyCoverage` | A component with no sibling `{name}.stories.tsx` |
| `propsDestructure` | A Solid component that destructures its props |
| `hardcodedColor`, `hardcodedFontSize`, `hardcodedRadius`, `hardcodedFont` | A literal value where a token belongs |
| `globalReach` | A component stylesheet reaching a class it does not own through `:global()` |
| `oneGlobalFile` | A global layer that spans more than one stylesheet; `@import` does not count |
| `ignoreReason` | A `design-system-ignore` comment with no reason, or naming no known check |
| `shapeStyle`, `shapeSource` | A stylesheet (`shapeStyle`) or a source file (`shapeSource`) matching a rule in the `governance` block's `shape:` map |

The `shape:` rules state what a surface must look like, which no token or structure check can see. Each names the files it covers (`files`, `exclude`), a `pattern` that breaks it and a `reason`. `typedGridBox` flags a CSS `border` or `outline` in a kanban stylesheet, where The Typed Grid Rule draws edges as glyphs; `typedKanbanCard` flags a kanban `<CardFrame>` opened without `typed`; `bracketCheckbox` flags a Lucide square icon name in app source, where a task status is a bracket glyph.

`design/catalogue.md` lists every component in `app/src/ui` with the first line of its own comment.
The gate writes it (`node scripts/designSystem/gate.mjs --root . --catalogue`) and fails when it is missing or differs from what it would write, so a component added, removed or re-described is committed with a fresh catalogue.
Design work starts from this file.

Accepted debt lives in `design/baseline.json` as `{ "accepted": [{ "check", "path", "count" }] }`.
The count caps how many findings of one check one file may carry, never a line number.
The baseline only ratchets down: findings beyond a count fail, and an entry that accepts more than now exists is stale and also fails.
`--prune` shrinks it to what still exists and `--init` writes it once; neither can add or raise an entry.
Deleting the file runs the gate at zero.
Permanent exceptions belong in the `governance` block (`stories.exempt`, `global`), and a single line is exempted with a `design-system-ignore <check-id>: <reason>` comment on that line or the line above.

**`bench/tokenLint.ts`** scans every `app/src/**/*.css` declaration for a magic value that should be a token:

| Rule | Flags |
|---|---|
| `radius-literal` | A non-zero px `border-radius` (`50%` is allowed) |
| `spacing-literal` | A non-zero px `padding`, `margin`, `gap` or `inset` |
| `shadow-blur` | A `box-shadow` with a non-zero blur |
| `backdrop-filter` | Any `backdrop-filter` other than `none` |
| `hex-color` | A hex or `rgb()` colour, including inside custom properties |

It compares against `bench/token-lint-baseline.json`, keyed by file, rule and exact literal text with a count, so fixing four of six `padding: 8px` literals never masks a seventh, different one.
Only a new violation fails.
The two tools overlap on colour and radius but disagree about what to skip.
The design-system gate checks a fixed list of properties and excuses a literal inside a `var()` fallback; tokenLint checks colour on every property, custom properties included, and flags the fallback literal.
Font size is checked only by the design-system gate.

```bash
bun bench/tokenLint.ts                          # new violations only; exit 1 if any
bun bench/tokenLint.ts --list                   # every current violation, grouped by file
bun bench/tokenLint.ts --list --rule spacing-literal --file ViewBar
bun bench/tokenLint.ts --bless                  # overwrite the baseline with the current set
```

`--bless` ends a deliberate sweep, like `bun run test:bless-schema` for the settings schema.

### `bench/cspProbe.ts`: the desktop content security policy

The desktop window's policy is `app.security.csp` in `app/src-tauri/tauri.conf.json`. `bun bench/cspProbe.ts` builds `app/dist` (`--no-build` reuses it), serves it on :6337 with that policy as a `Content-Security-Policy` header, runs core on :6338 over a temporary vault and loads the app in headless Chrome. It opens a note (with a remote image, an embedded page, a video and audio), a base, a sheet, a terminal, a chat, a PDF, an image, the graph, an export and the crons page, and prints every violation: the document's `securitypolicyviolation` events plus Chrome's "Refused to ..." log entries, which also cover workers and wasm. Any violation, or a surface that never mounts, exits 1.

Tauri hashes each inline `<script>` of `index.html` into `script-src` at build time, and the probe applies the same rewrite. `dangerousDisableAssetCspModification: ["style-src"]` keeps Tauri from doing that to `style-src`, because a hash there switches `'unsafe-inline'` off for the `<style>` tags CodeMirror, xterm and Univer inject. `--csp "<policy>"` probes another policy without editing the config. `--detect-ai [--detect-ai-wait <ms>]` also runs the Detect AI command on a long note and fails unless it ends with an "AI-likelihood" toast.

The sources beyond `'self'` and why each is there:

- `script-src 'wasm-unsafe-eval'`: harper and onnxruntime compile wasm.
- `script-src blob:`: onnxruntime-web turns its fetched loader module into a blob script.
- `script-src` and `connect-src` `https://cdn.jsdelivr.net/npm/onnxruntime-web@<version>/dist/`: Detect AI loads onnxruntime's loader and wasm from there. The path is pinned to the installed version and has to follow it on an upgrade; `--detect-ai` fails when it drifts.
- `connect-src` `https://huggingface.co`, `https://*.huggingface.co`, `https://*.hf.co`: Detect AI downloads its model from the hub and follows its redirects.
- `connect-src http://localhost:* ws://localhost:*`: core's http, SSE and websockets on a port chosen per launch; `ipc:` and `http://ipc.localhost` are Tauri's invoke channel.
- `img-src data:`: CSS masks and Univer icons. `img-src http: https:`: remote images in notes. `img-src http://localhost:*`: vault images from core.
- `font-src data:`: the ASCII renderer's inline faces. `worker-src blob:`: harper's linter worker.
- `frame-src` and `media-src` `http://localhost:*`: embedded pages, video and audio from core.
- `style-src 'unsafe-inline'`: CodeMirror, xterm and Univer inject `<style>` tags, and note HTML carries style attributes.

### `bench/tabWalk.ts`: where Tab goes

`tabWalk.ts` presses Tab in the running app (not Storybook) in headless Chrome and prints one line per press: the focused element and its region. A region is `chrome`, `home` (inside a `[data-tab-home]` element), `scope` (inside a `[data-tab-scope]` or an open dialog) or `body`. Regions come from attributes, never class names. It writes nothing to the vault.

```bash
bun bench/tabWalk.ts --base http://localhost:1420 --scenario note
```

| Flag | Meaning |
|---|---|
| `--base <url>` | The app's Vite URL (required) |
| `--scenario <name>` | `graph`, `note`, `note-readonly`, `chat`, `book`, `palette`, `base-settings` or `toolbar-click` (required) |
| `--presses <n>` | Tab presses to make, 20 by default; a scope scenario makes at least one more than its stop count so the walk wraps |
| `--click <label>` | `toolbar-click` only: the label of the toolbar button to click, the first non-destructive button by default |

The last line is `chrome-stops: N  left-scope: N  left-editor: N`. The tool exits 1 when any count is non-zero, when a scenario check fails (a `check:` line) or when the page logs a console error. The scenarios start from these states:

- `graph`: nothing focused; the first press stays on the body (the graph has no home).
- `chat`, `book`: nothing focused; the first press lands on the pane's home.
- `note`: the note's text focused; the first line is indented by the presses and focus never leaves the editor.
- `note-readonly`: the editor made non-editable in the page; the text must not change.
- `palette`, `base-settings`: a dialog open; the first lap of presses visits every stop in it once.
- `toolbar-click`: a toolbar button clicked with the mouse; the first press lands on the note's home.

`book` prints `SKIP` when the vault's file tree has no `.pdf`. `SKIP` is not a pass.

### Performance and measurement tools

These tools measure rather than judge. Each takes its own flags; read the header comment of the file before trusting a number.

| Tool | Measures | Run |
|---|---|---|
| `bench/tableRenderPerf.ts` | The Bases table on `bases-tableview--large-table`: median cold render time and scroll frames per second | `bun bench/tableRenderPerf.ts --port <n>` (`--port` required) |
| `bench/chatSleepResume.ts` | Whether a chat reply survives a sleep, a reload and a long disconnect, in the running app: it boots core and Vite on a scratch vault with a 3 s chat grace and a fake ACP agent answering slowly, then runs three cases and prints one `PASS` or `FAIL` line per case as each lands; exit 0 only when all pass. `sleep` kills the page's chat socket mid-reply and keeps it down past three graces, then expects the full reply, the turn ended, no "ended while disconnected" line and the next message continuing the same conversation. `reload` reloads the page mid-reply and expects the user message and reply so far back, the reply streaming to its end and the session id unchanged. `gone` keeps the socket down past the grace after a turn ends and expects the conversation still shown, no error line and the next message answered | `bun bench/chatSleepResume.ts [--provider cline\|claude] [--vite-port 6606] [--core-port 6607]` (`--provider claude` skips the stub and runs the real `claude` on `PATH`) |
| `bench/chatStreamPerf.ts` | What one streamed chat token costs at 10 and at 400 exchanges (`chat-chattranscript--short-conversation` / `--long-conversation`): main-thread time per token, split into store write and layout, and the frame interval; the long chat should stay close to the short one | `bun bench/chatStreamPerf.ts --base <url> [--deltas <n>] [--css '<rules>']` |
| `bench/kanbanScroll.ts` | What a 400-card kanban board costs (`bases-kanbanview--big-board`): main-thread time to open, compositor layers, how far a sideways wheel over a card moves the board, and per phase (idle, sideways, a lane, a keyboard move, a drag) the frame gaps and the script, style and layout time. For comparing two runs on one machine; it has no pass mark | `bun bench/kanbanScroll.ts --base <url> [--throttle <n>]` |
| `bench/pdfScroll.ts` | Whether PDF pages paint before the reader scrolls to them, in `preview-pdfpages--many-pages` by default | `bun bench/pdfScroll.ts [<story-id>] --base <url> --duration <ms>` |
| `bench/pdfMergeFit.ts` | The PDF merge's cuts (`SAME_MIN`, `ADDED_MIN`) and the middle score of two different pages (`UNLIKE`), fit on a scanned PDF (one JPEG per page) scanned again by simulation plus a real pair of versions whose page pairs you give (`old:new` from 1), then checked on real pairs against the pairs you expect (`--pair` and `--expect` repeat); `--twice` names the scan's pages that are one page scanned twice (`a:b` from 1), so they are not counted as different pages; exits 1 when a held-out pair differs | `bun bench/pdfMergeFit.ts <scan.pdf> [--twice "11:12"] --fit-pair <old.pdf> <new.pdf> --truth "1:1 2:2 ..." --pair <old.pdf> <new.pdf> --expect "1:3 2:4 ..."` |
| `bench/pdfMergeE2E.ts` | Merging a newer version through the page sorter in the running app (core + Vite over a temp vault, headless Chrome), down to the PDF and transcript on disk; `--pick` sets the other method in `.settings` and picks this one in the display panel. `--method ai` runs a real agent backend | `bun bench/pdfMergeE2E.ts [--old <a.pdf> --new <b.pdf> --companion <a.pdf.md>] [--method algorithm\|ai] [--pick] [--provider <id>] [--watchdog <s>] [--core 6302] [--vite 6303]` |
| `bench/pdfMergeMethods.ts` | Both merge methods scored on a pair whose page matches you give: pages right, pages put on a wrong one, time taken; runs a real agent backend | `bun bench/pdfMergeMethods.ts --pair <old.pdf> <new.pdf> --truth "1:3 2:4 15:16~ 8:" [--method algorithm\|ai] [--provider <id>] [--model <m>]` |
| `bench/appShots.ts` | Deterministic screenshots of the running app (not Storybook), waiting for canvas ink to settle | `bun bench/appShots.ts --base http://localhost:1422 --out shots/ [--shot <name>]` |
| `bench/layoutquality.ts` | Graph layout quality over a real vault through the production cold path; read-only, so use a copy | `bun bench/layoutquality.ts --vault <path> [--label <name>] [--out <file>]` |
| `bench/bench.ts` | Backend hot paths (`listTree`, search, task evaluation) over a synthetic vault, with worst event-loop stall | `bun bench/bench.ts --vault-size 2000 --label current` |
| `bench/paneLoad.ts` | Idle cost of a PDF pane beside the crons page against a running core and Vite: requests per minute, main-thread busy time, core CPU, PDF first paint and bytes. It prints one JSON object | `bun bench/paneLoad.ts --base <vite url> --api <core url> --pdf <vault path> [--seconds 60]` (`--base`, `--api`, `--pdf` required) |
| `bench/manyPanes.ts` | What a tab of many panes costs against a running core and Vite: switching into and out of it, idle main-thread time, main-thread time per typed character in one note and per divider-drag move, heap and DOM size. `--layout` picks notes, chats, previews or a mix of all three; `--css` injects rules to A/B a layout change without an edit. It prints one JSON object | `bun bench/manyPanes.ts --base <vite url> --api <core url> [--layout mix\|notes\|chats\|previews] [--panes 8] [--seconds 15] [--css '<rules>'] [--profile <dir>]` (`--base`, `--api` required) |
| `bench/studyPanes.ts` | A study setup in one tab, three panes in a row: a dense PDF, a long math note and a math-heavy chat (answered in the page, no backend). `seed` writes a vault with a made-up dense two-page PDF and the note. Each phase (load, idle, PDF scroll and zoom, note and chat scroll, typing) prints one JSON line: frame p50, p95 and max, long tasks, main-thread busy time | `bun bench/studyPanes.ts seed <vault dir> [--pdf <file>]`, then `bun bench/studyPanes.ts --base <vite url> --api <core url> [--pdf <vault path>] [--only <phases>] [--trace] [--profile <dir>] [--css '<rules>']` (`--base`, `--api` required) |
| `bench/webkitPanes.ts` | The same three-pane study setup in WebKit, the engine of the Mac app's web view, where scroll costs differ from Chrome: a small native window kept off screen and never brought forward loads the running Vite, then scrolls the PDF, the note and the chat. Each phase prints one JSON line: frames, frame p50, p95 and max, and frames over 33 ms. `--js` runs a script in the page before the phases, and whatever its `window.__probe(t0, t1)` returns joins each phase's line | `bun bench/webkitPanes.ts --base <vite url> --api <core url> [--pdf <vault path>] [--only idle,pdf-scroll,note-scroll,chat-scroll] [--runs <n>] [--css '<rules>'] [--js <file>]` (`--base`, `--api` required; macOS with Xcode's `swiftc`) |
| `bench/basesPerfBench.ts` | Bases and tasks timing over a synthetic vault; compare the printed tables before and after a change | `bun run bench:bases-perf` |
| `bench/recallEval.ts` | Memory-recall rankers against labelled cases; `--service [--embeddings off\|on] [--sources off\|on] [--explain]` runs them through the real recall service, and with sources on counts the vault, chat and docs injections | `bun bench/recallEval.ts --dir <memoryDir> --cases <file>` |
| `bench/ruleFollowEval.ts` | Whether agents follow a recalled preference note on later turns it governs, today's placement against the note restated on that turn, from real chat logs | `bun bench/ruleFollowEval.ts --logs <claude project dir> --out <dir> --dry` |
| `bench/chatLearning.ts` | [Learning from chats](../daemon/memory.md#learn-from-chats) over real days: `--replay` runs the dream on a throwaway vault for each hour that held chat text and records what each run used (`--dry` only counts), `--facts` compares what memory holds before and after, `--pointers` counts how often a past chat was pointed to and opened. `--out` holds real chats and notes, so keep it out of the repo | `bun bench/chatLearning.ts --replay --vault <dir> --logs <dir> --out <dir> --from <ISO time> --days <n>` |
| `bench/openingReplay.ts` | Whether a chat opens with the memory notes it needs (`--index`, no model), and whether replies you objected to come out better than another checkout's (`--moments`) | `bun bench/openingReplay.ts --index --vault <dir> --out <dir> --logs <dir>` |
| `bench/watch.sh` | A live progress view of a running `cssBaseline` or `storyAudit` sweep | `bash bench/watch.sh` in a second terminal |

## How it works

**One Chrome, many targets.** `bench/chromeSession.ts` re-exports `core/src/render/chromeSession.ts`, the only place that launches headless Chrome and tears it down; the export pipeline uses the same launcher. It finds Chrome or Chromium [where the export does](../export/overview.md), and `BISMUTH_CHROME` names another copy.
Each tool launches its own browser instead of driving your tab because `GraphView` pauses its animation loop when `document.visibilityState` is `hidden`, and an automation tab that is not in the foreground reports exactly that, so the canvas samples as blank.
The launcher passes the three `--disable-*background*` flags and calls `Emulation.setFocusEmulationEnabled` on every concurrent target, which keeps `requestAnimationFrame` running on all of them.

**Pool size is derived.** `bench/poolSize.ts` returns the smaller of a CPU budget (cores minus one) and a memory budget (half of free memory at about 120 MB per target), clamped to at least 2 and at most a ceiling the caller passes: 8 for `invariants`, `playCheck` and `cssBaseline`, 12 for `storyAudit`. `playCheck` and `invariants` replace a tab after 40 stories and close the old one first, so a sweep never holds more tabs than its pool size.
`--concurrency` overrides it.
The ceiling stays low because a CPU-starved story mounts late, and a late mount produces a mid-mount capture.

**Readiness is polled, not slept.** `bench/storyReady.ts` exports the page expression that counts painted elements in the story root and in portals under `document.body` (modals render there), excluding Storybook's own dormant chrome. `invariants` and `storyAudit` poll it before measuring. The same file exports a hook on Storybook's addons channel (`STORY_LIFECYCLE_INJECT`) that records when a story mounts, when it finishes rendering and `play()`, and when it throws; `waitForStoryLifecycle` polls it. `invariants` waits for the mount and `storyAudit` for the finish before either polls for paint.

**Shared helpers.** `bench/args.ts` reads flags (`arg`, `has`, `argAll`) and loads the story index from `<base>/index.json`; a value that starts with `--` is never taken as a flag's value.
`bench/verifyReport.ts` holds the pure half of `verify`: argument parsing, the shot-hash diff, the verdict rule and the summary text, unit-tested in `bench/verifyReport.test.ts`.
`bench/clipBox.ts` holds the screenshot clip rectangle that `storyAudit` shares with its test.
`bench/affected.ts` is tested in `bench/affected.test.ts`.

Source: `bench/`, `app/src-tauri/tauri.conf.json`, `core/src/render/chromeSession.ts`, `scripts/gate.ts`, `scripts/designSystem/`, `DESIGN.md`, `design/baseline.json`, `app/.storybook/preview.ts`, `package.json`
