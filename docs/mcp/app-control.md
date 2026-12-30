# App control

App control lets an AI agent or a shell script operate a running Bismuth window: list windows and tabs, open, close, focus, rename, pin and reorder tabs, split or scroll a pane, run a safe command, and author an inbox page. It is the only outside route into the live window. It adds no MCP tools: an agent runs `bismuth app …` in its own shell, using the `app` command group for window operations and the `page` group for inbox pages. A host with no shell calls the MCP tool `bismuth_cli` with the same words as `args`, as `["app","open","::inbox"]`. See [the MCP overview](overview.md) for why the tool list stays short.

```bash
bismuth app windows --pretty
bismuth app tabs --pretty
bismuth app open ::inbox
```

The `app` commands need a running app. When none answers they fail with `could not reach a running Bismuth app at <url> — open the app, or pass --api <url>`.

## App control from an agent in a vault that hides notes

In a vault that restricts anything, a chat's own shell runs in an OS sandbox that denies the folder where each running app records its port and owner token. Bismuth gives that shell a key of its own instead, which the app takes for its window routes, for `bismuth render pdf` and for `bismuth search` and refuses everywhere else, so `bismuth app …` works from the shell as it does anywhere. The app treats the key as the chat: `app windows` and `app tabs` leave out every pane showing a file hidden from the chat (a tab named after one takes the name of a pane it still shows), and `app open` or `app split` of a hidden file fails as if the file did not exist. `bismuth search` gets the app's blended keyword and meaning results, without the notes hidden from the chat. Another command that can do its work without the app, such as `bismuth map --around`, does it in the shell as it would with no app running; any other command that talks to the running app fails from that shell with `this sandboxed shell can only drive the app's windows (bismuth app …), render PDFs and run bismuth search; call the bismuth_cli MCP tool with the same arguments`. The daemon's shell gets no key and sends `app` commands through `bismuth_cli`. [Visibility](../vault/visibility-for-agents.md#agents-and-the-bismuth-cli-filtered-not-refused) owns what the sandbox hides.

## Commands

| Command | Effect |
|---|---|
| `bismuth app windows` | List open windows: id, label, active tab, tab count |
| `bismuth app tabs [--window <id>]` | List a window's tabs and the panes in each |
| `bismuth app open <content> [--pane <leafId>] [--window <id>]` | Open a vault file of any type, or a page such as `::graph`, in a pane or its own tab, and print `{"opened": "<content>"}` |
| `bismuth app close <tabId> [--window <id>]` | Close a tab and its panes |
| `bismuth app focus <tabId> [--window <id>]` | Make a tab active |
| `bismuth app rename <tabId> <name> [--window <id>]` | Give a tab a custom label |
| `bismuth app pin <tabId> [--off] [--window <id>]` | Pin a tab so it leads the strip; `--off` unpins |
| `bismuth app reorder <tabId> <index> [--window <id>]` | Move a tab to a 0-based position |
| `bismuth app split <content> [--pane <leafId> \| --tab <tabId>] [--side <side>] [--size <share>] [--window <id>]` | Open a file or page in a new pane beside a pane, and print the new pane's id |
| `bismuth app scroll [<tabId>] [--pane <leafId>] [--by <px> \| --pages <n> \| --to <where>] [--window <id>]` | Scroll a pane in the active tab and print where it sits |
| `bismuth app zoom [<tabId>] [--pane <leafId>] [--in \| --out \| --fit \| --to <pct>] [--window <id>]` | Zoom the PDF or image preview in a pane and print its page, zoom and mode |
| `bismuth app run <commandId> [--window <id>]` | Run a command from the palette's catalog |
| `bismuth app commands` | List the ids `app run` accepts |

`content` for `app open` is a vault-relative path such as `reading/x.md` or `papers/y.pdf`, or a page by its id: `::graph`, `::inbox`, `::crons`, `::services`, `::daemon-log`, `::templates`, `::mods`, `::mod:<mod>:<page>` or `::term:<uuid>`. `.settings` opens as text in the editor. An absolute path inside the vault is accepted and opened as its vault-relative path, and a path with no extension that names a note opens that note (`reading/x` opens `reading/x.md`). `app open` picks its pane in this order:

- `--pane <leafId>` (a pane id from `app tabs`, in any tab) shows the file in that pane, replacing what it showed, and makes that tab active.
- Otherwise, when the active tab's focused pane is empty, as right after `app run split-right`, the file fills it.
- Otherwise the file opens as a click in the sidebar opens it: a tab already showing it is focused, else it opens in its own tab.

The reply names the pane it filled: `{"opened": "<content>", "tabId": "<id>", "leafId": "<id>"}`. An unknown pane fails with `no pane "<id>"`. To open a file in a new pane beside another, use `app split`. `--new-tab` is accepted without effect.

A path that names no file fails with exit code 1 and `404: no file "<path>" in the vault`, and no tab opens. `app open` opens the whole file: a `#page=` or `#heading` suffix is not a jump target, so `papers/y.pdf#page=12` is refused as a missing file. Search is the Cmd+O switcher inside the window, so there is no page id for it. Tab ids come from `app tabs`.

With one window open, every command targets it. With none, the command fails with `no Bismuth window is open`; with several it fails and asks for `--window <id>`, which `app windows` lists.

Which running app the command reaches is decided in this order: `--api <url>`, the `BISMUTH_API` variable, `CLAUDE_RELAY_URL`, the app registered for the command's vault in `~/.bismuth/run`, and finally `http://localhost:4321`. The command's vault is `--vault`, else `BISMUTH_VAULT`, else the nearest ancestor of the working directory holding a `.settings` file; with no vault at all, the only running app. The command sends that app's owner token, read from the same run record; with no readable token the app answers `401`. So `bismuth app …` run anywhere inside a vault reaches the app serving that vault, even with several apps running. A terminal tab inside the app already has `BISMUTH_API` set, so `bismuth app …` there drives its own window with no flags.

## Inbox pages without a window

The `page` group works on the daemon inbox with no running app. `page create` writes a validated page so a caller never hand-writes the nested `actions` YAML.

| Command | Effect |
|---|---|
| `bismuth page list [--retention-days <n>]` | Pages with their status |
| `bismuth page create <slug> [--title …] [--body …] [--actions '<json>'] [--source …] [--deliver-at <iso>]` | Write a page |
| `bismuth page resolve <page-path> <actionId>` | Press a page's button |
| `bismuth page reply <page-path> <text...>` | Answer a page in plain words |
| `bismuth page mark-failed <page-path>` | Force a stuck `working` page to `failed` |

All of them take `--vault <dir>`, which defaults to the vault the working directory sits in. The format and lifecycle are in [pages](../daemon/pages.md).

## Split a pane

`app split <content>` opens a vault file or a page in a new pane beside an existing pane, so an agent can lay out a tab: slides on the left, notes on the right, a formula sheet under the notes. It splits the focused pane of the active tab unless `--pane <leafId>` names a pane or `--tab <tabId>` names a tab, whose focused pane it splits. Pane and tab ids come from `app tabs`.

```bash
bismuth app open "lecture slides/Topic 3.pdf"
bismuth app split "notes/Topic 3.md" --side right --size 40%
bismuth app split "Formula sheet.md" --pane <leafId from the last reply> --side down --size 0.3
```

| Flag | Effect | Default |
|---|---|---|
| `--side right\|left\|down\|up` | Where the new pane goes beside the target: `right` and `left` split side by side, `down` and `up` stack | `right` |
| `--size <0-1>` or `--size <n>%` | The new pane's share of the space the two panes split | half |
| `--pane <leafId>`, `--tab <tabId>` | The pane to split beside; pass at most one | the active tab's focused pane |

A size is kept between 8% and 92%, the same bounds dragging the divider keeps, so `--size 0.99` gives 92% without an error. The tab becomes active and the new pane takes focus. The reply names the tab, the new pane and the content it opened:

```json
{ "tabId": "8519ca52-…", "leafId": "4dba5305-…", "content": "Lecture notes.md" }
```

`content` resolves the way `app open` resolves it: an absolute path inside the vault becomes vault-relative, and a path that names no file fails with `404: no file "<path>" in the vault`. An unknown pane or tab fails with `no pane "<id>"` or `no tab "<id>"`. A split layout is saved with the window's tabs, so it comes back after the app restarts.

## Scroll a pane

`app scroll` scrolls a pane in the window's active tab: a note, a PDF, a base, a terminal's scrollback, or any other file or page with content taller than its pane. It targets the focused pane unless `--pane <leafId>` names another pane of the active tab; leaf ids come from `app tabs`.

```bash
bismuth app scroll --pages 1        # down one page
bismuth app scroll --by -400        # up 400 pixels
bismuth app scroll --to 0.5         # halfway down
bismuth app scroll --to bottom
bismuth app scroll                  # read the position, move nothing
```

| Flag | Moves |
|---|---|
| `--by <px>` | By pixels; negative scrolls up |
| `--pages <n>` | By pages; one page is 90% of the visible height, so a line of context carries over |
| `--to top`, `--to bottom`, `--to <0-1>` | To the top, the bottom, or a fraction of the way down |

Pass at most one of the three. Every call prints where the pane ended up, which a reader of a long note uses to know when it reached the end:

```json
{ "leafId": "250d6653-…", "content": "long.md", "top": 8718, "max": 17436, "height": 759, "fraction": 0.5 }
```

`top` is the scroll offset in pixels, `max` the largest offset, `height` the visible height, and `fraction` is `top / max`. A scroll past either end stops there without an error. A note's `max` can shift by a few pixels after a jump, because the editor measures the lines it has scrolled into view.

Only the active tab's panes are on screen, so naming another tab fails with `tab "<id>" is not the active tab` and names `bismuth app focus <id>` as the step to run first. A pane whose content fits fails with `nothing scrolls in pane "<label>"`.

## Run a command

`app run <commandId>` runs a command from the palette catalog and waits for it to finish before it replies, so an async command such as `gcal-sync` reports success only after it completes.

Some commands only open a dialog that a person must finish: `add-comment`, `create-menu`, `emoji-library`, `save-web-page`, `edit-dictionary`, `daemon-owner`, `daemon-setup`, `bismuth-install`, `free-agent-setup`, `gcal-connect`, `import-anki` and `quick-ask`. All but `quick-ask` stay available so an agent can open, for example, the Google Calendar connection dialog when you ask how to connect it. For these the reply says so:

```json
{ "ok": true, "result": { "interactive": true, "label": "Connect Google Calendar…", "note": "Opened \"Connect Google Calendar…\" — this needs a person to finish it in the app." } }
```

An ordinary command replies `{ "ok": true }`. Read `result.interactive` to tell finished work from a dialog waiting for someone at the keyboard.

## What app control refuses

| Refused | Why |
|---|---|
| `app run` with `new-window`, `open-folder`, `update-app`, `switch-to-release`, `cancel-update`, `daemon-update`, `new-chat`, `quick-ask` or `dictate` | Heavy or system-level actions, a live agent session or the microphone, none of which an unattended caller should start. A quick ask opens a live agent session |
| `app open` or `app split` with any `::chat:` content | A chat is a live agent session, a different trust boundary from opening a note |
| `app open` or `app split` with a path that names no file in the vault (404) | A tab for a missing file opens blank, and the caller would read the reply as success |

The `app run` and `::chat:` refusals return HTTP 403 with a message. `app commands` lists the ids that remain.

## How it works

```
bismuth app <verb>  --HTTP-->  core /ui/command  --WebSocket-->  the window  --reply-->  back out
```

The CLI finds a core through the run record each core writes to `~/.bismuth/run/<vault>.json`. A core that exits removes the record only when it still names its own pid. When a second core for the same vault had overwritten a live core's record, it writes that record back on exit, so the running app stays reachable (`core/src/runRegistry.ts`).

Each open window holds a control WebSocket to core at `/ui?w=<windowId>` (`app/src/uiControlClient.ts`), keyed by a stable window id; the primary window is `main`. The window reports its tab layout through the same effect that persists tabs, and `GET /ui/windows` reads that report.

`POST /ui/command` takes `{windowId?, action, args?}`. Core picks the window (`windowId` if given and connected, else the only one: 404 for none, 409 for several), sends `{type: "command", reqId, action, args}`, and waits for the window's `{type: "reply", reqId, ok, result | error}`. A window that does not answer within 8 seconds resolves `{ok: false}` instead of hanging (`core/src/uiControl.ts`). Both routes are read-table routes with no cache invalidation; any vault change a command causes runs its own invalidation.

| Route | Body | Returns |
|---|---|---|
| `GET /ui/windows` | none | `[{id, label, activeTabId, tabCount}]`, or `[]` |
| `POST /ui/command` | `{windowId?, action, args?}` | `{ok, result?, error?}` |

A request carries the owner token, or the chat key in `x-bismuth-agent-key`, an HMAC of the owner token the app derives once and hands to a chat's sandboxed shell as `BISMUTH_AGENT_KEY` beside `BISMUTH_API` (`core/src/agentAppAccess.ts`). The shell's sandbox lets it reach only the app's own port, through the sandbox's proxy (`cli/src/sandboxRequest.ts`). The key opens `GET /ui/windows`, `POST /ui/command`, `POST /render/pdf`, `POST /search/hybrid`, `POST /ask` and `POST /find-ai` (`core/src/server/access.ts`), and the app answers it as the chat channel, with the chat's deny list: `core/src/uiControlRedact.ts` drops hidden panes from window and tab lists and from any reply naming a hidden file, and `core/src/routes/relay.ts` answers an open or split of a hidden file with the same 404 as a missing one.

| Action | `args` |
|---|---|
| `list-tabs` | none. Replies `{tabs: [{tabId, label, active, leaves: [{leafId, content, label, icon?, active, preview?}]}], activeTabId}`; `preview` is `{page, pageCount, zoom, mode}` on a pane showing a PDF or image |
| `open-tab` | `{content, newTab?, leafId?}`. Replies `{opened, tabId?, leafId?}` as `result`, the ids set when a pane was filled |
| `close-tab`, `focus-tab` | `{tabId}` |
| `rename-tab` | `{tabId, name}` |
| `pin-tab` | `{tabId, pinned}` |
| `reorder-tab` | `{tabId, index}` |
| `split-pane` | `{content, tabId?, leafId?, side?, size?}`, `side` one of `left`, `right`, `up`, `down` (default `right`), `size` the new pane's share between 0 and 1. Replies `{tabId, leafId, content}` as `result` |
| `scroll-pane` | `{tabId?, leafId?, op?}`, `op` one of `{by}`, `{pages}`, `{to}`. Replies the position as `result` |
| `zoom-pane` | `{tabId?, leafId?, op?}`, `op` one of `{by}` (a factor), `{to}` (a zoom, 1 is fit width), `{fit: true}`. Replies the pane's `{path, kind, page, pageCount, zoom, mode}` as `result`; a pane that is not a PDF or image preview fails |
| `run-command` | `{id}` |
| `path-moved` | `{from, to}`, vault-relative. The window saves pending edits under `from` and points its tabs at `to`, also when a save fails: it then answers with the error, `bismuth move` prints a warning and moves the file, and the open tab saves the edit at `to`; `bismuth move` checks the move can happen, sends it to every window of the app on its vault, waits for each to answer, then moves the file; it sends the reverse when the move fails with the file still at `from` |

`scroll-pane` searches the pane's element for its main scroller, the largest descendant that overflows vertically and is styled to scroll, and sets its `scrollTop`; every view listens to its scroller's own scroll event, so this drives it the way a wheel does (`app/src/paneScroll.ts`). A terminal's xterm sits in an overlay above its pane, marked `data-terminal-overlay`, so the search starts there.

Before dispatching `open-tab` or `split-pane`, the route resolves `content` against the vault with `resolveOpenTarget` (`core/src/openTarget.ts`) and sends the window the vault-relative result; a path that names no file returns 404 without reaching the window. The two refusals run twice, in the route before dispatch and again in the window's handler. The window splits the pane with `splitBeside` in `app/src/panes.ts`, and picks the pane `open-tab` fills with `decideControlOpen` in the same file. `UI_CONTROL_BLOCKLIST` in `core/src/commands.ts` holds the blocked command ids, and the commands that only open a dialog carry `interactive: true` in `COMMAND_CATALOG` in the same file.

## Zoom a preview

`app zoom` zooms the PDF or image shown in a pane of the window's active tab, and prints where the pane ended up. It targets the focused pane unless `--pane <leafId>` names another pane of the active tab.

```bash
bismuth app zoom --in         # one step in (x1.2)
bismuth app zoom --to 150     # 150%
bismuth app zoom --fit        # fit width, 100%
bismuth app zoom              # read the state, change nothing
```

```json
{ "path": "slides/topic 13.pdf", "kind": "pdf", "page": 12, "pageCount": 66, "zoom": 1.5, "mode": "scroll" }
```

`zoom` of 1 is fit width, the readout's 100%. A request past the surface's own minimum or maximum stops there without an error, and the reply carries the zoom it reached. `mode` is `scroll`, `flip`, `text` or `side by side`. A pane in `text` mode has no page zoom: a motion flag there fails with `text mode has no page zoom`, and no flag still reads the state. A pane that shows anything else fails with `pane <id> is not a pdf or image preview`. `app tabs` carries the same `page`, `pageCount`, `zoom` and `mode` as `preview` on each pane that shows a PDF or image.

Source: `core/src/uiControl.ts`, `core/src/openTarget.ts`, `core/src/routes/relay.ts`, `core/src/uiControlRedact.ts`, `core/src/agentAppAccess.ts`, `core/src/server/access.ts`, `core/src/runRegistry.ts`, `core/src/findVaultRoot.ts`, `core/src/commands.ts`, `core/src/daemonPages.ts`, `app/src/uiControlClient.ts`, `app/src/panes.ts`, `app/src/paneScroll.ts`, `app/src/preview/previewPanes.ts`, `cli/src/commands/{app,page}.ts`, `cli/src/http.ts`, `cli/src/sandboxRequest.ts`, `cli/src/tellAppMoved.ts`, `app/src/app/externalMove.ts`
