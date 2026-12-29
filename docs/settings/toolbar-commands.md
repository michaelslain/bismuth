# Toolbar and commands

A command is a named action: open a graph tab, split a pane, create a note.
Every command appears in the command palette (Cmd+P), and the same command ids fill the buttons of the sidebar toolbar (`toolbar:`), the tab rail toolbar (`tabBar:`), a clickable [status bar](status-bar.md) segment (`command:`), and the `bismuth app run` CLI.
This page lists the commands and shows how to put them on a button.
Every region has a toolbar on top: each pane, the mini graph and the tab rail have one too. The `toolbar:` key configures the sidebar toolbar, and `tabBar:` configures the buttons on the tab rail's toolbar.

```yaml
toolbar:
  - command: create-menu
    icon: Plus
  - command: search
    icon: Search
    tooltip: Find in vault
  - command: daily-note:journal
    icon: BookOpen
  - commands: [new-note, terminal]
    icon: Rocket
    tooltip: Note, or a terminal if there is none
```

## Add a button

1. Open `.settings` (command **Open Settings**) and find `toolbar:` or `tabBar:`. Writing the key replaces the whole list, so include the buttons you want to keep.
2. Add an item with a `command` id from [the catalog below](#the-command-catalog) and an `icon`.
3. Save. The bar updates at once. To restore the defaults, delete the key.

[Settings reference](reference.md#toolbar) has the defaults and the field list. The fields in short:

| Field | Meaning |
|---|---|
| `command` | One command id, `daily-note:<id>` for a daily-note type, or `mod:<mod>:<command>` for a command of a mod. |
| `commands` | A list of ids; the button runs the first one that resolves. |
| `icon` | An icon name (any Phosphor icon) or an emoji. Required. |
| `tooltip` | Hover text. Defaults to the command's label. A command with a keybinding also shows its shortcut there ([hover hints](keybindings.md#see-a-buttons-shortcut-by-hovering-it)). |

A button whose command has an on state is tinted while that state is on: the `create-menu` button while its menu is open, and a `graph-local` button while the graph's local lens is on. Every other button is a bare icon.

Use `command` or `commands`, not both. If both are present and `commands` is non-empty, `commands` wins.

## How a button resolves its command

- `commands` is a fallback list, not a sequence. `commands: [a, b]` runs `a`; it runs `b` only if `a` is not a known command. Once `a` resolves, `b` never runs.
- An unknown id is skipped. If no id in the button resolves, the button shows disabled with the tooltip `Unknown command: <id>`.
- An empty `commands` list falls back to `command`.
- A button without an `icon` disappears. An item missing a non-empty `icon`, or missing both `command` and `commands`, is dropped when settings load, with no error. An explicit empty list `[]` is honoured and gives an empty bar.
- The button icon is yours. It replaces the command's default icon on that button.
- `open-inbox` hides while the daemon is off. It shows how many pages wait, as the status bar does, whenever the sidebar does not [list every waiting page](../daemon/pages.md#how-you-are-told-a-page-exists).
- A `mod:<mod>:<command>` id names a command of a [mod](../guides/mods.md) that is on; it does nothing while the mod is off. `open-mods` (`Open mods`) opens the mods page.
- An unknown id fails lint. Lint accepts any catalog id and any `daily-note:`- or `mod:`-prefixed value, and reports others with the nearest matches. Whether a `daily-note:<id>` exists is only known when the app runs.

## Daily-note commands

Each entry in [`dailyNotes`](reference.md#dailynotes) registers a command `daily-note:<id>`. It appears in the palette as `Create Daily Note: <label>` and opens today's note of that type, creating it from the entry's template the first time. The file tree expands to the note's folder, so its row shows.
Put the id in a button's `command` to get a button for it. Autocomplete offers the ids of your configured daily notes.

## The create menu

The command `create-menu` (**Create new…**) is one button that opens a menu instead of running a single action. The menu lists, in order:

1. New note
2. New note from a template
3. New folder
4. **New base**, a submenu with one entry per Bases layout (the layouts are listed in [Bases overview](../bases/overview.md)); each creates `Untitled <label>.base.jsonl` with that layout, such as `Untitled Table.base.jsonl`
5. New spreadsheet
6. New drawing
7. New chat
8. **Import from Anki…**, which opens the [deck import](../guides/importing-anki.md)
9. A separator, then each daily-note command

The menu opens under the button you clicked, or at a fixed spot when run from the palette.

## The command catalog

These are the built-in commands, grouped by area. `COMMAND_CATALOG` in `core/src/commands.ts` is the source of truth; every command in it is valid for `command` and `commands`. A "yes" in the dialog column marks a command whose action only opens a dialog that a person finishes.

### Tabs and navigation

| id | label | default icon | dialog |
|---|---|---|---|
| `new-tab` | New tab | `Plus` |  |
| `close-tab` | Close tab | `X` |  |
| `reopen-tab` | Reopen closed tab | `RotateCcw` |  |
| `history-back` | Back | `ArrowLeft` |  |
| `history-forward` | Forward | `ArrowRight` |  |
| `open-graph` | Open graph view | `Share2` |  |
| `set-home-page` | Use as new tab page | `SquarePlus` |  |
| `reset-home-page` | Reset new tab page | `RotateCcw` |  |
| `open-mods` | Open mods | `Wrench` |  |
| `open-templates` | Open templates | `Layers` |  |
| `open-inbox` | Open inbox | `Inbox` |  |
| `open-crons` | Open crons | `Repeat` |  |
| `open-services` | Open services | `Server` |  |
| `open-daemon-log` | Open daemon log | `List` |  |
| `edit-daemon-identity` | Edit daemon identity | `Bot` |  |
| `give-feedback` | Give feedback… | `Megaphone` |  |
| `search` | Search | `Search` |  |
| `terminal` | Open Terminal | `SquareTerminal` |  |
| `new-window` | New window | `AppWindow` |  |
| `open-folder` | Open folder… | `FolderOpen` |  |

### Create

| id | label | default icon | dialog |
|---|---|---|---|
| `create-menu` | Create new… | `Plus` | yes |
| `new-note` | New note | `FilePlus` |  |
| `new-note-from-template` | New note from a template | `ClipboardList` |  |
| `new-folder` | New folder | `FolderPlus` |  |
| `new-base` | New base | `Database` |  |
| `link-problems` | broken and lonely notes | `Link` |  |
| `new-spreadsheet` | New spreadsheet | `Table` |  |
| `new-drawing` | New drawing | `PenTool` |  |
| `new-chat` | New chat | `MessageSquare` |  |
| `import-anki` | Import from Anki… | `Layers` | yes |
| `save-web-page` | Save web page… | `Globe` | yes |

### Notes and tasks

| id | label | default icon | dialog |
|---|---|---|---|
| `export` | Export current file… | `Download` |  |
| `file-theme` | Theme for this file… | `Palette` | yes |
| `archive-tasks` | Archive completed tasks (this note) | `Archive` |  |
| `archive-all-tasks` | Archive completed tasks (all notes) | `ArchiveX` |  |
| `detect-ai` | Detect AI text | `Bot` |  |
| `emoji-library` | Emoji library… | `Smile` | yes |
| `edit-dictionary` | Edit custom dictionary… | `BookOpen` | yes |
| `add-comment` | Add comment | `MessageSquare` | yes |
| `dictate` | Start dictation | `Mic` | yes |

### Graph modes

| id | label | default icon | dialog |
|---|---|---|---|
| `graph-2nd` | Graph: 2nd Brain (vault) | `Notebook` |  |
| `graph-3rd` | Graph: 3rd Brain (memory) | `Brain` |  |
| `graph-both` | Graph: Both Brains | `Network` |  |
| `graph-local` | Graph: Local (open note) | `Pin` |  |

### Panes

| id | label | default icon | dialog |
|---|---|---|---|
| `equalize-panes` | Equalize panes | `Columns3` |  |
| `split-right` | Split right | `PanelRight` |  |
| `split-down` | Split down | `PanelBottom` |  |
| `close-pane` | Close pane | `SquareX` |  |
| `focus-pane-left` | Focus pane left | `ArrowLeft` |  |
| `focus-pane-right` | Focus pane right | `ArrowRight` |  |
| `focus-pane-up` | Focus pane up | `ArrowUp` |  |
| `focus-pane-down` | Focus pane down | `ArrowDown` |  |

### Window layout and zoom

| id | label | default icon | dialog |
|---|---|---|---|
| `toggle-sidebar` | Toggle sidebar | `PanelLeft` |  |
| `toggle-tab-rail` | Toggle tab rail | `PanelRight` |  |
| `move-sidebar-side` | Move sidebar to other side | `Columns2` |  |
| `move-tab-rail-side` | Move tab rail to other side | `Columns2` |  |
| `toggle-status-bar` | Toggle status bar | `PanelBottom` |  |
| `toggle-pdf-dark-mode` | Toggle PDF dark mode default | `Moon` |  |
| `toggle-transparent-mode` | Toggle transparent mode | `Blend` |  |
| `zoom-in` | Zoom In | `ZoomIn` |  |
| `zoom-out` | Zoom Out | `ZoomOut` |  |
| `zoom-reset` | Reset Zoom | `RotateCcw` |  |

### Setup and updates

| id | label | default icon | dialog |
|---|---|---|---|
| `settings` | Open Settings | `Settings` |  |
| `reset-setting` | Reset setting to its default | `RotateCcw` |  |
| `daemon-owner` | Set daemon owner device… | `Server` | yes |
| `daemon-setup` | Set up daemon… | `Download` | yes |
| `daemon-update` | Update daemon… | `RefreshCw` |  |
| `bismuth-install` | Install Bismuth CLI + MCP… | `Download` | yes |
| `free-agent-setup` | Set up free agent… | `Download` | yes |
| `update-app` | Update Bismuth… | `RefreshCw` |  |
| `cancel-update` | Cancel Bismuth update | `X` |  |
| `switch-to-release` | Switch to release updates… | `Download` |  |

### Google Calendar

| id | label | default icon | dialog |
|---|---|---|---|
| `gcal-connect` | Connect Google Calendar… | `Calendar` | yes |
| `gcal-sync` | Sync Google Calendar | `RefreshCw` |  |
| `gcal-disconnect` | Disconnect Google Calendar | `CalendarX` |  |

### Ask the daemon

| id | label | default icon | dialog |
|---|---|---|---|
| `quick-ask` | Ask the daemon… | `MessageSquare` | yes |

Notes on individual commands:

- `new-tab` and `open-graph`. `new-tab` opens the home tab: the knowledge graph, or what [`homePage`](status-bar.md#home-page) names. `open-graph` focuses an existing graph tab and opens one only if none is open.
- `set-home-page` and `reset-home-page`. The first makes the focused pane's file or page what `new-tab` opens; the second brings the graph back.
- `open-inbox`, `open-crons`, `open-services`, `open-daemon-log` and `edit-daemon-identity`. Each opens one of the daemon's pages, or the note with its name and personality. The [daemon overview](../daemon/overview.md#the-inbox-crons-services-and-log-pages) covers the inbox, crons, services and log pages.
- `new-base`. As a plain command it creates a table base, `Untitled Base.base.jsonl`. As the create menu's **New base** submenu it offers one entry per layout.
- `archive-tasks` and `archive-all-tasks`. They permanently remove completed and cancelled tasks, from the active note or from every note.
- `detect-ai`. It estimates how AI-generated the active page reads and shows the score in a toast. The detector runs on your device with no network call, other than a one-time model download of about 34 MB on first use. It needs at least 40 words of prose.
  It was trained on a corpus without Claude text, so treat the score as a rough hint and not as proof.
- `quick-ask`. It opens the [quick ask popover](../chat/overview.md#how-do-i-ask-a-quick-question), the same as its `Mod+K` shortcut, where `chat.quickAskPlacement` puts it. It only opens the popover, so it counts as a dialog command. App control refuses it, because opening it starts or resumes a live agent session.
- `emoji-library`. It opens the emoji picker and inserts your pick at the cursor of the focused note.
- `save-web-page`. It asks for a link, saves the page as a note and opens it. See [Save web pages](../vault/web-clips.md#save-a-link-from-the-app).
- `edit-dictionary`. It opens the list of words you added to the spellcheck dictionary, so you can remove them.
- `reset-setting`. It takes the setting at the caret out of `.settings`, as the [back arrow](overview.md#how-defaults-work) on its line does. App control refuses it, because `.settings` holds what agents may read.
- `add-comment`. It opens a [comment](../editor/comments.md) card on the focused note's selection, or at its caret, and you write the comment. Its default shortcut is `Mod+Alt+M`.
- `dictate`. It starts [dictation](../editor/dictation.md) at the focused note's caret, and a second run stops it. Its default shortcut is `Alt+D`. App control refuses it, because it turns on the microphone.
- Graph modes. `graph-2nd` shows the vault, `graph-3rd` the memory graph, `graph-both` both with their cross-links, and `graph-local` turns on or off the lens that narrows the graph to the open note's neighbourhood. See [graph overview](../graph/overview.md).
- Pane commands run the same logic as the matching [keybindings](keybindings.md).
- Layout commands. `move-sidebar-side`, `move-tab-rail-side` and `toggle-status-bar` flip the `layout` keys and write `.settings`; `toggle-sidebar` and `toggle-tab-rail` show or pin the panels. See [shell layout](layout.md).
  The panel edge lines run the same toggles: drag one to resize, click it to toggle.
- `daemon-update` and `update-app`. They run the daemon and app updates by hand, for when the update banner was dismissed or missed. While an app update runs, `update-app` brings its progress toast back instead of starting another, and `cancel-update` cancels it like the banner's **cancel**. `switch-to-release` turns a build from source into a copy that updates from GitHub Releases ([self-update](../overview/self-update.md#switch-a-build-from-source-to-releases)).
- `free-agent-setup`. It downloads opencode and defaults chats to a rotating free model, with no account. The intro's free-agent option runs the same setup.
- `zoom-in`, `zoom-out`, `zoom-reset`. They zoom the whole window like a browser's page zoom. The level is a per-machine preference, not a `.settings` value.
- Several commands share an icon. That is allowed; only ids are unique.

## Run commands from outside the app

`bismuth app run <id>` (and the matching MCP tool) runs a command in an open window. `bismuth app commands` lists the ids it accepts. [App control](../mcp/app-control.md) covers the routes and tools.

- Dialog commands stay runnable. An agent can open the Google Calendar connect dialog to show you how. The reply says `interactive: true` with a note that a person needs to finish it, instead of implying the task is done.
- Some commands are refused. `new-window`, `open-folder`, `update-app`, `switch-to-release`, `cancel-update`, `daemon-update`, `new-chat`, `quick-ask`, `dictate` and `reset-setting` return `command "<id>" is not allowed via app control`.
  They are heavyweight, open a live agent session or a quick ask, turn on the microphone or edit your settings, and an unattended caller should not trigger them blindly. Everything else in the catalog is allowed.

## How it works

`COMMAND_CATALOG` is an ordered list of `CommandSpec` (`id`, `label`, `icon`, optional `interactive`) in `core/src/commands.ts`, with no frontend imports.
`COMMAND_IDS` is derived from it, and the schema uses that list for the `toolbar.command`, `tabBar.command` and `statusBar.command` enums, with `allowPrefixes: ['daily-note:', 'mod:']`.
`core/test/commands.test.ts` asserts that ids are unique and that every command has a label and an icon.

`bindCommands(handlers, dailyNotes)` in `app/src/commands.ts` turns the catalog into a `Map<string, BoundCommand>`.
A `BoundCommand` is `{ id, label, icon, interactive, action, isOn? }`, and `action` takes an optional `MouseEvent` so the create menu can anchor under the clicked button. `isOn` is set only for a command with an on state (`create-menu`, from the optional `createMenuOpen` handler, and `dictate`, while it listens); `ToolbarButton` in `App.tsx` passes it to `CommandButton`'s `on` prop, which draws the icon `selected` (tinted) or `unselected`.
`App.tsx` passes one `CommandHandlers` object, every action field required, so dropping a handler fails the typecheck. The palette, the toolbar, the tab bar and app control all read this one map. A catalog id with no binding is skipped silently.

`resolveButtonCommands(btn, map)` returns the resolvable ids of a button in order. `ToolbarButton` in `App.tsx` takes index `[0]` and renders a disabled `CommandButton` (`app/src/shell/CommandButton.tsx`) when the list is empty. A non-empty `commands` beats `command`; an empty one defers to it.

App control reaches a command through `POST /ui/command`, then `runCommand` in `App.tsx`. It checks `UI_CONTROL_BLOCKLIST`, looks up the command, awaits `cmd.action()`, and adds the `interactive` note.
`isUiControlAllowed` and `uiControlAllowedIds` in `core/src/commands.ts` back `bismuth app commands`.

`detect-ai` uses transformers.js in the webview, never the core sidecar (`app/src/ai/aiDetect.ts`). It splits prose into windows of about 280 words, scores at most 16 evenly spaced ones, and returns the mean and peak probability.

### Add a command

1. Add `{ id, label, icon }` to `COMMAND_CATALOG`.
2. Add a field to `CommandHandlers` and an entry in `bindCommands`'s `actions` map in `app/src/commands.ts`, and supply the handler from `App.tsx`.

The toolbar enum, autocomplete and palette pick the id up automatically.

Source: `core/src/commands.ts`, `app/src/commands.ts`, `app/src/baseViews.ts`, `app/src/ai/aiDetect.ts`, `core/src/schema/settingsSchema.ts`, `core/src/schema/validate.ts`, `core/test/commands.test.ts`, `app/src/commands.test.ts`, `app/src/App.tsx`, `app/src/editor/settingsComplete.ts`, `app/src/shell/CommandButton.tsx`
