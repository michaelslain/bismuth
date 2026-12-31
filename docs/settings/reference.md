# Settings reference

Every key you can put in a vault's `.settings` file, with its type, default, allowed values and effect. Look a key up here; to learn how the file behaves (sparse, per vault, silent fallbacks), read the [settings overview](overview.md).

```yaml
appearance:
  theme: cathode
  editorFontSize: 16
editor:
  lineNumbers: true
layout:
  statusBar: false
```

An absent key uses its default. A value of the wrong type, outside a number's bounds, or not in an enum's list reads as the default; it is not clamped. Open `.settings` and press Ctrl+Space to list keys with their descriptions.

## Property types

Each key has one of these types. The type decides what autocomplete offers and what lint accepts.

| Type | Value |
|---|---|
| `string` | Free text. |
| `number` | A number, usually with `min` and `max` bounds. |
| `boolean` | `true` or `false`. |
| `icon` | An icon name (`FilePlus`, or any Phosphor icon such as `Books`) or an emoji. |
| `keybind` | A key combination such as `Mod+P`; see [keybindings](keybindings.md). |
| `path` | A vault path. `only` narrows completion to folders or files; `scope: templates` completes from the templates folder. Any string is valid, and the path need not exist. |
| `enum` | One of a fixed list of strings. `daily-note:<id>` is also accepted where a command id is expected. |
| `list` | A YAML sequence of one item type. |
| `object` | A nested map: a section, or a free-form map where a section has no fixed fields. |

---

## `appearance`

Theme, logo mark, fonts, sizes and the text cursor. The theme is the single source of colour: there are no per-colour keys. To change one colour or length, use `tokens`.

| Key | Type | Default | Bounds / values | Effect |
|---|---|---|---|---|
| `theme` | enum | `ink` | `ink`, `paper`, `cathode`, `riso`, `blueprint`, `chalkboard`, or a custom theme name | Colours, fonts, lines and paper for the whole app and the graph. |
| `icon` | enum | `crystal-lit` | `crystal-lit`, `crystal`, `node-b`, `square-funnel`, `nested-diamonds`, `pinwheel`, `node-crystal`, `lattice`, `diamond-bloom`, `node-diamond`, `octagon-bloom`, `spin-cross`, `tri-bloom`, `radial-graph`, `node-rings` | App logo mark: the browser tab's icon and the macOS dock icon ([Themes](themes.md#pick-the-logo-mark)). |
| `uiFont` | enum | `theme` | `theme`, or a [mono family](themes.md#pick-fonts) | Monospace face for all chrome, code, frontmatter, in-note tags and config buffers. `theme` is the theme's own. |
| `proseFont` | enum | `theme` | `theme`, or a [prose or mono family](themes.md#pick-fonts) | Face for note body text, headings, tables, chat messages and the chat composer. A Monaspace value gives an all-mono editor. |
| `textSize` | number | `100` | 70 to 200 | Every text size together, in percent, and the row height with it. Interface text stops growing at 16 px while note text goes on. |
| `editorFontSize` | number | `13.5` | 11 to 28 | Note prose size in px. Without a line of its own it is 13.5 px at the `textSize` percent. |
| `uiFontSize` | number | `11.5` | 11 to 16 | Chrome text size in px (sidebar, tabs, menus). The character grid's cell width follows it. Without a line of its own it is 11.5 px at the `textSize` percent. |
| `monoScale` | number | `1` | 0.6 to 1 | Size factor for monospace text inside prose. `1` means no correction. |
| `iconSize` | number | `12` | 11 to 20 | Size in px of every icon in the app. |
| `sidebarWidth` | number | `266` | 200 to 600 | Sidebar width in px. Dragging the sidebar edge writes it, and the edge snaps onto this default within 12px. |
| `sidebarGraphHeight` | number | `305` | 200 to 500 | Height in px of the mini graph panel in the sidebar. |
| `tabRailWidth` | number | `232` | 160 to 480 | Open width in px of the tab rail. Dragging its edge writes it, and the edge snaps onto this default within 12px. Collapsed, the rail is always 46px wide. |
| `pdfBookmarksWidth` | number | `260` | 180 to 520 | Width in px of a PDF preview's bookmarks panel. Dragging its left edge writes it, and the edge snaps onto this default within 12px. A narrow pane shows at most 60% of the preview. |
| `cursorWidth` | number | `2` | 1 to 4 | Text cursor width in px, in every editor, field and terminal. |
| `cursorGlideMs` | number | `70` | 20 to 200 | Cursor glide between positions, in ms. |
| `cursorBlinkSeconds` | number | `1.2` | 0.6 to 2 | Cursor blink cycle in seconds. |
| `pdfDarkMode` | boolean | `false` | | Default dark mode for a PDF you have not switched yourself: pages show inverted with their hues kept (`invert(1) hue-rotate(180deg)`), and photos keep their own colours. The moon button in the PDF bar sets one PDF and remembers it in that PDF's sidecar; the `toggle-pdf-dark-mode` command flips this default. See [PDF dark mode](../drawing/overview.md#read-a-pdf-in-dark-mode). |
| `transparentMode` | boolean | `false` | | The desktop shows through the window, blurred ([transparent mode](themes.md#see-the-desktop-through-the-window)). In the desktop app only. |
| `transparency` | number | `15` | 5 to 60 | How much of the desktop transparent mode lets through, in percent. |
| `transparencyBlur` | number | `20` | 0 to 60 | How blurred that desktop is, in px. `0` leaves it sharp. On Windows 11 (22H2 or later) any other value gives the system's own blur; on Linux your desktop decides. |
| `tokens` | map | `{}` | token name to value | Per-vault design-token overrides, applied over the selected theme. |

`tokens` maps a token key (the CSS variable name without `--`) to a value:

```yaml
appearance:
  theme: cathode
  uiFont: Monaspace Neon
  tokens:
    accent: '#ff6b6b'
    r-card: 0
    sp-3: 10px
```

A bad value is an error and that key is dropped. An unknown key is a warning (`unknown token: <key>`) with a did-you-mean hint.
The keys `uiFont`, `proseFont`, `monoScale`, `editorFontSize`, `uiFontSize`, `iconSize` and the three cursor keys each set one token too, and an explicit `tokens` entry beats the matching key. The [design tokens](tokens.md) page lists every token.

Quote colours: an unquoted `#` starts a YAML comment and the value is lost.

---

## `graph`

Knowledge-graph rendering. The 2D/3D choice is not a setting: it is a per-window toggle on the graph and never writes `.settings`.

| Key | Type | Default | Bounds | Effect |
|---|---|---|---|---|
| `spin` | boolean | `true` | | Idle rotation of the graph. |
| `spinSpeed` | number | `0.0015` | 0 to 0.01 | Idle spin speed in radians per frame. |
| `showFps` | boolean | `false` | | Show the frame-rate counter on the graph. |
| `showGraphLabels` | boolean | `true` | | Show labels in the graph. |
| `graphLabelHubCount` | number | `10` | 0 to 30 | How many top-degree nodes always get a label. |
| `backgroundNoise` | boolean | `false` | | The faint ASCII noise texture under the graph field. |
| `gradient` | boolean | `false` | | The glow behind dense regions and the darkened vignette at the edges. Off gives a flat ground. |
| `refreshDebounceMs` | number | `300` | 100 to 1000 | Delay in ms before rebuilding the graph after a burst of edits. |
| `exclude` | list of strings | `[]` | | Notes the graph leaves out in every mode: a bare name, a note's path, or a folder path ending in `/`. Display-only. See [Hide notes from the graph](../graph/overview.md#hide-notes-from-the-graph). |
| `clusterNames` | enum | `computed` | `computed`, `ai` | How the graph names its clusters: `computed` from each cluster's own tags, linked notes and folders; `ai` by the chat provider in the background, the computed name showing until it is ready. See [Labels and clusters](../graph/overview.md#labels-and-clusters). |
| `mapDefaultZoom` | number | `2` | 1 to 18 | Default zoom of the Bases map view when it cannot fit all markers. |

```yaml
graph:
  spin: false
  graphLabelHubCount: 15
  gradient: true
  exclude:
    - user-profile
```

---

## `editor`

Note editor behaviour.

| Key | Type | Default | Bounds | Effect |
|---|---|---|---|---|
| `livePreview` | boolean | `true` | | Render markdown inline as you type. |
| `lineNumbers` | boolean | `false` | | Show line numbers. |
| `lineWrapping` | boolean | `true` | | Wrap long lines. |
| `spellcheck` | boolean | `true` | | Spell-check notes and the other fields that hold prose ([Spell check](../editor/spell-check.md)). A note's own `spellcheck:` frontmatter key overrides it for that note ([Frontmatter](../vault/frontmatter.md#turn-off-spell-check-in-one-note)). |
| `grammarCheck` | boolean | `false` | | Grammar and style check in the same places, independent of spellcheck. |
| `findAsksAi` | boolean | `false` | | In the find bar, `Enter` on a query with no literal match asks it as a question about the note, or about the code or text file a preview shows, sending its text to the `chat.provider` agent. The first-run privacy slide turns it on unless you switch it off there. |
| `aiLines` | boolean | `true` | | Underline the lines of a note that ai wrote ([Lines ai wrote](../editor/ai-lines.md)). Off hides the lines and keeps the record of them. |
| `noteEmbed` | `heading` \| `line` \| `box` \| `plain` | `line` | | How a note, part of a note or base shown inside a note is set off: its name as a heading, its name on a thin line, a dashed box around it, or nothing until the pointer is over it ([Attachments and embeds](../vault/attachments.md#put-whole-notes-on-one-page)). |
| `autoSaveDelay` | number | `800` | 200 to 3000 | Milliseconds of idle before a note saves. |
| `lineHeight` | number | `1.25` | 0.8 to 1.8 | Prose line height as a multiple of the 18px row unit, not of the font size. |
| `mathMacros` | string | `""` | | LaTeX preamble of `\newcommand` and `\def` definitions, available in every `$...$` and `$$...$$` in the vault. |
| `wrapSelection` | boolean | `true` | | With text selected, typing a wrapping character surrounds the selection. |
| `wrapSelectionChars` | list of string | `` ["*", "_", "~", "`"] `` | | Characters that wrap a selection when typed. |

`lineHeight` 1.25 gives 22.5px of leading, so four prose lines span exactly five tree rows. Every row of a note takes this height, whatever it holds: paragraphs, list items, tasks, code-block and frontmatter lines, the fence rows that open and close them, and lines with links, inline code, tags or inline math. Headings are taller. Chat messages and terminal tabs use the same row height, and code in all three is the same size, so `lineHeight` and `appearance.editorFontSize` set the text of every one of them. A `wrapSelectionChars` entry surrounds the selection with itself; `(`, `[`, `{` and `<` pair with their closers. Brackets and quotes already wrap through auto-close, so they are not in the default.

```yaml
editor:
  lineNumbers: true
  autoSaveDelay: 1200
  mathMacros: "\\newcommand{\\R}{\\mathbb{R}}"
```

---

## `vault`

| Key | Type | Default | Effect |
|---|---|---|---|
| `backupOnSave` | boolean | `true` | Take a local git snapshot after every save. |

---

## `attachments`

Where pasted and dropped files (images, PDFs, audio, video) land. Embeds resolve by filename, like wikilinks, so moving an attachment later never breaks its `![[name]]` embed: `folder` only decides where new files go.

| Key | Type | Default | Values | Effect |
|---|---|---|---|---|
| `folder` | string | `attachments` | | Folder for new attachments, relative to the vault root. Created if missing. `""` is the vault root and `"."` is the current note's folder. |
| `onDrop` | enum | `copy` | `copy`, `reference` | Dragging in a file from outside the vault: `copy` puts it in `folder`, `reference` links it in place. Option-drop always references. |
| `naming` | string | `Pasted image {timestamp}` | | Filename for pasted clipboard images. `{timestamp}` is a sortable date-time stamp, and a name clash gets a numeric suffix. |

Pasted clipboard images always copy in. In the browser build a referenced file is outside the vault, so its embed resolves only on desktop.

```yaml
attachments:
  folder: assets/images
  naming: "Screenshot {timestamp}"
```

---

## `calendar`

Defaults for the Bases calendar view. Per-view settings are in [the calendar view page](../bases/views/calendar.md).

| Key | Type | Default | Values / bounds | Effect |
|---|---|---|---|---|
| `defaultView` | enum | `auto` | `auto`, `month`, `week`, `3day`, `day` | Grid a calendar opens on. `auto` picks day, 3 day or week from the calendar's width when it opens. |
| `weekStartsOnMonday` | boolean | `true` | | Start the week on Monday. |
| `militaryTime` | boolean | `false` | | Use 24-hour time. |
| `monthCellMinHeight` | number | `80` | 50 to 160 | Minimum day-cell height in month view, in px. |
| `timeGutterWidth` | number | `50` | 40 to 80 | Width of the hour-label gutter in week and day views, in px. |
| `defaultCategoryColor` | string | `#8fa3d3` | hex colour | Colour given to a newly created event category. |

```yaml
calendar:
  defaultView: month
  weekStartsOnMonday: false
  defaultCategoryColor: "#e2844a"
```

---

## `googleCalendar`

Connection-level settings for two-way Google Calendar sync, shared by every synced calendar.
Which calendar base syncs with which Google calendar is set per base, in its frontmatter: `googleCalendarSync: true` turns sync on and `googleCalendarId` (default `primary`) picks the Google calendar.
[Google Calendar sync](../gcal/overview.md) covers connecting and syncing.

| Key | Type | Default | Values / bounds | Effect |
|---|---|---|---|---|
| `conflictPolicy` | enum | `lastWriteWins` | `lastWriteWins`, `googleWins`, `bismuthWins` | Which side wins when an event changed on both since the last sync. |
| `syncIntervalMinutes` | number | `15` | 1 to 1440 | Minutes between automatic syncs. Manual sync is always available. |
| `timeZone` | string | `""` | IANA zone | Zone applied to untimed events pushed to Google. Blank uses the system zone. |
| `enabled` | boolean | `false` | | Global on/off for the base named by `basePath`. |
| `calendarId` | string | `primary` | | Google calendar id for the base named by `basePath`. |
| `basePath` | string | `""` | | Single calendar base to sync; the target of `enabled` and `calendarId`. |

`enabled`, `calendarId` and `basePath` are a fallback for one calendar base. A base with its own `googleCalendarSync` and `googleCalendarId` frontmatter does not need them.

```yaml
googleCalendar:
  conflictPolicy: googleWins
  syncIntervalMinutes: 30
  timeZone: America/New_York
```

Per-calendar linkage lives in the calendar base:

```yaml
---
type: base
view: calendar
googleCalendarSync: true
googleCalendarId: primary
---
```

---

## `ui`

Sizes for the command palette, pane dividers and Bases views.

| Key | Type | Default | Bounds | Effect |
|---|---|---|---|---|
| `paletteTopOffset` | string | `auto` | `auto`, or a length in `px`, `vh` or `%` | How far down the window the command palette, the template list, the icon picker and a `center` quick ask open, `40vh` at most. `auto`, like any value that is not such a length, opens them in the middle. |
| `paneDividerWidth` | number | `5` | 3 to 12 | Grab width in px of the divider between split panes. The visible line is always 1px. |
| `cardGridMinWidth` | number | `220` | 150 to 360 | Minimum card width in the Bases cards view, in px. |
| `kanbanColumnMinWidth` | number | `248` | 180 to 360 | Minimum kanban column width, in px. |
| `kanbanColumnMaxWidth` | number | `288` | 220 to 420 | Maximum kanban column width, in px. |
| `mapMinHeight` | number | `480` | 300 to 800 | Minimum height of the Bases map view, in px. |
| `tableMinColWidth` | number | `60` | 30 to 150 | Minimum column width when resizing a Bases table, in px. |

```yaml
ui:
  paletteTopOffset: 20vh
  paneDividerWidth: 8
```

---

## `layout`

Which edge the sidebar and tab rail sit on, which sidebar sections show, the status bar, and closing old tabs. [Shell layout](layout.md) explains the placement rules.

| Key | Type | Default | Values | Effect |
|---|---|---|---|---|
| `sidebarSide` | enum | `left` | `left`, `right` | Window edge the sidebar sits on. |
| `tabRailSide` | enum | `right` | `left`, `right` | Window edge the tab rail sits on. |
| `sidebar` | list of enum | `[toolbar, files, graph]` | `toolbar`, `files`, `graph` | Sidebar sections, top to bottom. A section you leave out is hidden. |
| `statusBar` | boolean | `true` | | Show the status bar along the bottom edge. |
| `closeTabsAfterDays` | number | `0` | 0 to 365 | Close a tab not looked at for this many days; `0` never does. [What stays open](layout.md#close-old-tabs-by-themselves). |

```yaml
layout:
  sidebarSide: right
  sidebar: [files, graph, toolbar]
  statusBar: false
```

---

## `server`

Backend timing.

| Key | Type | Default | Bounds | Effect |
|---|---|---|---|---|
| `fileWatchDebounceMs` | number | `250` | 50 to 2000 | Milliseconds to coalesce rapid file changes before rebuilding caches. |
| `sseHeartbeatMs` | number | `5000` | 1000 to 30000 | Keepalive ping interval of the live-update stream, in ms. |

---

## `agents`

What holds for every agent at work in this vault: chats, terminals, the daemon and other apps that use Bismuth's tools.

| Key | Type | Default | Effect |
|---|---|---|---|
| `fullAuto` | boolean | `false` | Agents do anything without asking you. |
| `lockSettings` | boolean | `false` | Agents change no setting. Only you turn it off ([what an agent may change](../vault/visibility-for-agents.md#what-may-an-agent-change-in-the-settings)). |

```yaml
agents:
  fullAuto: true
```

An agent may change every setting of a vault, except to [show what is hidden, turn `fullAuto` on, turn `daemon.inheritUserMcp` on where something is hidden, or change a locked file](../vault/visibility-for-agents.md#what-may-an-agent-change-in-the-settings).

With `agents.fullAuto` off, an agent asks you before a `bismuth` command of its [writes outside the vault](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault) or [changes a background process](../daemon/crons-and-processes.md#when-an-agent-changes-a-background-process), in its chat or on a page in the inbox. With it on, nothing asks and nothing waits in the inbox, in chats and in runs nobody watches.

- **What stays closed:** notes hidden from AI, the settings and process files that only their own commands may write, and the folder Bismuth keeps its own files in (`~/.bismuth`). An agent is refused there without a question to you.
- **What it leaves alone:** the [permission mode](../chat/overview.md) of a chat. A chat starts in Bypass, and one you switch to Default still shows a prompt for each tool.
- **Who can turn it on:** only you. Save it in Bismuth, or run `bismuth settings set agents.fullAuto true` in your own terminal. An agent can turn it off.
- **Where it counts:** on the computer where you turned it on. An agent that writes it into the file changes nothing. After an edit in another editor agents still ask too, and the question says so: turn it off and on again in Bismuth. A `.settings` that is missing for more than a few seconds counts as off, so one that an agent writes later does not bring your yes back.

---

## `daemon`

The vault's daemon: a background assistant that runs crons and processes, injects the vault's memory into agent sessions, and adds the 3rd-brain graph mode and the [daemon's pages](../daemon/overview.md#talk-to-the-daemon-and-see-its-state).
When `enabled` is off the daemon is dormant: its state stays on disk and the `.daemon` folder is hidden. The daemon's name lives in `<vault>/.daemon/identity.md`, not here. [Daemon overview](../daemon/overview.md) covers setup.

| Key | Type | Default | Values / bounds | Effect |
|---|---|---|---|---|
| `enabled` | boolean | `false` | | Master switch for this vault's daemon. The first-run intro sets it. |
| `inboxRetentionDays` | number | `7` | 1 to 90 | Days a resolved inbox page (sent, discarded or failed) stays listed. |
| `keepLogs` | boolean | `false` | | Keep every daemon log: the activity log is never pruned, and each Claude daemon session's transcript is copied into `.daemon/logs/sessions/`. See [keep every log](../daemon/storage.md#keep-every-log-with-daemonkeeplogs). |
| `notifications` | boolean | `false` | | A desktop notification per new inbox page and per `notify: true` cron run. On macOS it shows Bismuth's name and icon. |
| `openNewPages` | boolean | `false` | | Open a new inbox page in the app as soon as it arrives. See [open new pages right away](../daemon/pages.md#open-new-pages-right-away). |
| `saveSessions` | boolean | `false` | | Save each finished agent session from a Bismuth terminal, and each in-app chat, as a memory note. Needs `daemon.enabled`. |
| `backend` | enum | `claude` | `claude`, `codex` | Agent CLI that runs the daemon's brain. |
| `inheritUserMcp` | boolean | `false` | | Let daemon sessions use the MCP servers and plugins of your own `claude` CLI. |
| `recall.enabled` | boolean | `false` | | Master switch for automatic memory injection into agent sessions. Needs `daemon.enabled`. |
| `recall.midTurn` | boolean | `false` | | Also recall memory once per tool batch inside a long turn. |
| `recall.files` | boolean | `true` | | Also inject pointers to vault notes, PDFs and described images that match by meaning. Needs `embeddings.enabled`. |
| `recall.chats` | boolean | `true` | | Also inject pointers to past chats that match by meaning. Needs `embeddings.enabled`. |
| `recall.docs` | boolean | `true` | | Also inject pointers to Bismuth documentation pages that match by meaning. Needs `embeddings.enabled`. Core indexes the pages at boot and keeps the index between runs, so only changed pages are indexed again. |
| `email.enabled` | boolean | `false` | | Mail this vault's new inbox pages to you; a reply naming a button presses it. Needs `daemon.enabled` and `~/.bismuth/email.json`. |
| `email.address` | string | `''` | | Fresh mail from you to this address becomes a request page. Empty: only replies are read. |

`backend` is a request. In a vault with a hidden or chat-only note, `codex` runs only when its sandbox passes the start-up check; otherwise the run goes to `claude` and says why ([visibility](../vault/visibility.md#which-ai-backends-can-honour-hidden-notes)). The `backend` enum lists the backends that can run a daemon at all.

`inheritUserMcp` is off by default because a cron runs unattended with permissions bypassed: turning it on hands the daemon every tool those servers expose.
Those servers run outside the sandbox, so in a vault that hides something from AI only you can turn it on. An agent can turn it off.
User-scope servers (`~/.claude.json`) and plugins (`~/.claude/settings.json`) are loaded; project and local scope never are, because the session's working directory is the vault and a `.mcp.json` in your notes would otherwise run on its own.

`email.enabled` and `email.address` are described in [inbox by email](../daemon/email.md); only the owner device sends and reads mail.

`recall.midTurn` costs one extra lookup per tool batch. Both `recall` switches need `daemon.enabled`; meaning-based matching in recall is the separate [`embeddings.enabled`](#embeddings) switch.

```yaml
daemon:
  enabled: true
  inboxRetentionDays: 14
```

---

## `embeddings`

Meaning-based (embedding) search for memory recall and for vault-note search. It is off by default.

| Key | Type | Default | Values / bounds | Effect |
|---|---|---|---|---|
| `enabled` | boolean | `false` | | Search by meaning as well as by words, in memory recall and in vault-note search. |
| `describeImages` | boolean | `false` | | Claude, or your local model when `localModel` is on, writes a description of each new or changed image into its companion note, so semantic search and recall find the image. |

`enabled` starts a helper process on first use that holds a roughly 35 MB embedding model (about 260 to 280 MB of RAM while it runs). The helper exits after 10 minutes idle and returns that memory.
The first pass over a large vault takes minutes of CPU while the notes are embedded.
Prompt and subagent recall also run a small relevance model in a second helper with the same idle exit.
With the setting off, recall and search are keyword-only and neither helper ever starts. Recall also needs `daemon.recall.enabled`. [Semantic search](../vault/semantic-search.md) covers the feature from a user's side.

```yaml
embeddings:
  enabled: true
```

---

## `app`

The `app` section holds what the Bismuth app itself does on this machine.

| Key | Type | Default | Effect |
|---|---|---|---|
| `openAtLogin` | boolean | `false` | Open the Bismuth window when you log in to your Mac. Off means logging in starts only the background daemon. |
| `menuBarIcon` | boolean | `true` | Show the daemon's crystal in the Mac menu bar, or in the system tray on Windows and Linux. See [Bismuth Jots and the menu bar icon](../overview/bismuth-jots.md). |

The app applies `openAtLogin` when it starts and whenever `.settings` changes, by adding or removing Bismuth as a login item.
A login item belongs to the machine, not the vault, so with several vaults the one whose setting changed last decides.
Turning Bismuth off in System Settings → General → Login Items & Extensions wins over the key: the app leaves it off.
`openAtLogin` does nothing on Linux, or in a dev build.

```yaml
app:
  openAtLogin: true
  menuBarIcon: false
```

---

## `jot`

How [Bismuth Jots](../overview/bismuth-jots.md) saves a thought.

| Key | Type | Default | Effect |
|---|---|---|---|
| `note` | path (files) | `Inbox` | The note each thought is added to, as a name, a wikilink or a path. It is created when missing. Not used while `separateNotes` is on. |
| `dateTime` | boolean | `true` | Save the date and time with each jot. Off saves the words alone. |
| `separateNotes` | boolean | `false` | Save each jot as its own note in `folder`, named after its first line, instead of a bullet in `note`. |
| `folder` | path (folders) | `Jots` | Where those notes go. It is created when missing; empty means the vault root. |

```yaml
jot:
  note: notes/Ideas.md
  dateTime: true
```

---

## `update`

| Key | Type | Default | Effect |
|---|---|---|---|
| `autoUpdate` | boolean | on for a downloaded copy, off for a build from source | Apply an available update by itself, then relaunch after a 10-second countdown in the update banner, which has a **cancel**. Off means updating from the banner. |

---

## `transcription`

Reading the text off page images and scans, for [book views](../bases/views/book.md) and `bismuth transcribe`. See [Transcribe pages and handwritten scans](../vault/transcription.md).

| Key | Type | Default | Values | Effect |
|---|---|---|---|---|
| `auto` | boolean | `true` | | A book view transcribes every page that has no text, on its own, and [ink](../vault/ink-text.md#when-is-ink-read) is read into text in the background. Off means only when asked. |
| `engine` | enum | `auto` | `auto`, `on-device`, `marker`, `ai` | The transcriber. `auto` reads on-device first, re-reads math pages with `marker` as `math` says, and re-reads the pages it reads poorly or not at all with `ai`. `marker` runs Marker on this machine and writes math as LaTeX. |
| `math` | enum | `ask` | `ask`, `careful`, `fast`, `ai` | What `auto` does with a page that looks like math. `careful` re-reads it with `marker` (`ai` where marker is missing), `ai` re-reads it with `ai`, `fast` keeps the on-device text. With `ask`, a book view asks after its run; the CLI, the MCP tool and an HTTP request with no `math` read it carefully. |
| `provider` | enum | `auto` | `auto`, or a backend id | The agent backend that runs `ai`. `auto` follows `chat.provider`. |
| `model` | string | `''` | | The model `ai` asks the backend for. Empty uses the backend's own default. |

---

## `pdfMerge`

Merging a newer version of a PDF into the one in the vault, from the page sorter and `bismuth pdf merge`. See [Merge a newer version of a PDF](../vault/pdf-merge.md).

| Key | Type | Default | Values | Effect |
|---|---|---|---|---|
| `method` | enum | `algorithm` | `algorithm`, `ai` | What matches the pages. `algorithm` compares how the ink of the pages lines up, on this machine. `ai` has an agent backend read both versions, which also finds pages that moved or were left out, and sends the page images to that backend. This is the default: the `merge by` row of a PDF's display panel gives that PDF its own, and `--method` picks one for a single run. |
| `provider` | enum | `auto` | `auto`, or a backend id | The agent backend that runs `ai`. `auto` follows `chat.provider`. |
| `model` | string | `''` | | The model `ai` asks the backend for. Empty uses the backend's own default. |

---

## `voice`

[Dictation](../editor/dictation.md) in a note, turned into words on this machine.

| Key | Type | Default | Values | Effect |
|---|---|---|---|---|
| `language` | string | `auto` | `auto`, or a two-letter code such as `en`, `es`, `de` | The language you dictate in. `auto` lets the model listen to each phrase and pick. An unknown code makes dictation fail with a message naming it. |

```yaml
voice:
  language: es
```

---

## `reader`

The reader's text mode, in [book views](../bases/views/book.md#text-mode).

| Key | Type | Default | Values | Effect |
|---|---|---|---|---|
| `textScale` | number | `1` | `0.8` to `1.75` | Text mode's type size, as a multiple of the size the page's width picks. The display panel's `A-` and `A+` step it, and the pages reflow. |

---

## `chat`

Chat tabs. There is no `chat.computerUse` setting; whether a backend can drive Chrome comes from its catalog capabilities (see [agent backends](../chat/backends.md)).

| Key | Type | Default | Values | Effect |
|---|---|---|---|---|
| `provider` | enum | `auto` | `auto`, or a backend id | Default agent backend for a new chat tab. |
| `presets` | list of object | `[]` | | Saved provider, model and effort combinations for the model dialog. |
| `mutedMcpServers` | list of string | `[]` | MCP server names | Servers the chat's `N mcp servers down` warning ignores. |
| `quickAskPlacement` | enum | `corner` | `corner`, `center`, `caret` | Where the quick ask (`Mod+K`) opens: attached to the bottom-right corner, where the command palette opens, or beside the caret. See [quick ask](../chat/overview.md#how-do-i-ask-a-quick-question). |
| `updateNotice` | boolean | `true` | | The chat says beside its model word when the AI tool it runs on is outdated. See [updating a provider](../chat/backends.md#how-do-i-update-configure-or-open-a-provider) for what the check sends. |
| `opencodeServers` | list of object | `[]` | | Local model servers saved from the chat's provider manager, added to opencode chats as providers. Never written to opencode's own config. |

`auto` runs the first agent whose CLI is installed on this machine, in the catalog's auto order. With none installed, the chat shows its setup screen. A named backend is never swapped for another. The chat header's picker overrides `provider` for that tab, and the pick is remembered per tab.

The backend ids are `claude`, `opencode`, `codex`, `cline`, `gemini`, `goose`, `openclaw`, `hermes`, `claude-code-acp` and `codex-acp`; [agent backends](../chat/backends.md) describes each.

Each `presets` item has four string fields:

| Field | Meaning |
|---|---|
| `name` | Label shown in the model dialog. |
| `provider` | Backend id the preset runs on. |
| `model` | Model id as the backend reports it. Empty uses the backend's default. |
| `effort` | Reasoning effort the model supports, such as `low` or `high`. Empty uses the model's default. |

The dialog's `+ save` appends a preset and `x` removes one. Applying a preset on another backend starts a new conversation, as any backend switch does.

Each `opencodeServers` entry has `id` (the provider id, `local-<name>`), `name` (LM Studio, Ollama…), `url` (for example `http://192.168.1.20:1234`) and `apiKey` (empty when the server ignores one; [kept outside the vault](overview.md#where-does-a-key-that-you-type-into-settings-go), for this `url` alone). The manager's `connect` adds an entry and the row's `x` removes it; see [opencode providers](../chat/opencode-providers.md).

The MCP warning's `never show again` adds every server that is down at that moment to `mutedMcpServers`. A muted server never raises the warning; any server not in the list still does when it goes down. Remove a name to be warned about it again.

```yaml
chat:
  provider: opencode
  presets:
    - name: quick
      provider: claude
      model: haiku
      effort: low
```

---

## `localModel`

Run chats and the ai features on a model served from your own machine: LM Studio, Ollama, llama.cpp, vLLM or anything OpenAI- or Anthropic-compatible.
Bismuth applies it when it starts a chat, through environment and arguments only, so it never edits Claude Code's, Codex's, opencode's or Goose's own config and only what Bismuth starts goes local. Other backends run as normal.
[Local models](../chat/local-models.md) is the full guide.

| Key | Type | Default | Effect |
|---|---|---|---|
| `enabled` | boolean | `false` | Run chats on the local server instead of each CLI's own account, from the next chat or turn. |
| `url` | string | `http://localhost:1234` | Server base URL without `/v1`. |
| `model` | string | `""` | Model id as the server lists it at `/v1/models`. Empty uses the first listed model. |
| `apiKey` | string | `""` | Sent as a bearer token when set. Most local servers ignore it. Type it here; it is [kept outside the vault](overview.md#where-does-a-key-that-you-type-into-settings-go), for this `url` alone. |

LM Studio listens on `http://localhost:1234` and Ollama on `http://localhost:11434`. When `enabled` is on and the server lists no models, the chat shows an error instead of falling back to your cloud account.
A model picked in the chat header wins when the server lists it. Pick a model with tool calling and a context window of 25k or more.

Each backend needs a different endpoint: Claude Code needs `/v1/messages` (LM Studio 0.4.1+, Ollama 0.14+), Codex needs `/v1/responses` (LM Studio 0.3.29+, Ollama 0.13.3+), and opencode and Goose use `/v1/chat/completions`.

```yaml
localModel:
  enabled: true
  url: http://localhost:11434
  model: gpt-oss:20b
```

---

## `mcp`

Bismuth's stdio MCP server is registered with Claude Code automatically. `registerWith` adds other agent CLIs, writing the server into their own global config.

| Key | Type | Default | Effect |
|---|---|---|---|
| `registerWith` | list of string | `[]` | Other agent CLIs to register Bismuth's MCP server with. |

Valid ids are `codex`, `cline`, `openclaw`, `gemini`, `qwen`, `copilot`, `amp`, `droid`, `crush` and `goose`. Listing one is the opt-in: registration runs on the next app start, or on demand with `bismuth install --mcp <cli>` or `--mcp all`.
It is idempotent and never overwrites an entry Bismuth did not write.

```yaml
mcp:
  registerWith: [codex, gemini]
```

---

## `codex`

Opt-ins for the OpenAI Codex CLI. Both write into files you may edit by hand, so both default off.

| Key | Type | Default | Effect |
|---|---|---|---|
| `writeAgentsMd` | boolean | `false` | Write and refresh a marker-delimited block in the vault's `AGENTS.md` with a persona and memory note. Text outside the markers is never touched. |
| `installRelayHooks` | boolean | `false` | Write a project-scoped `.codex/hooks.json` and a small reporting script, so a Codex session in a Bismuth terminal tab or chat reports its lifecycle to Bismuth. |

```yaml
codex:
  writeAgentsMd: true
  installRelayHooks: true
```

---

## `srs`

Spaced-repetition scheduling for flashcards. [Flashcards](../flashcards/srs.md) explains the model.

| Key | Type | Default | Bounds | Effect |
|---|---|---|---|---|
| `desiredRetention` | number | `0.9` | 0.7 to 0.97 | The chance of recall a card comes back at. Higher means more reviews. |

```yaml
srs:
  desiredRetention: 0.85
```

---

## `templates`

| Key | Type | Default | Effect |
|---|---|---|---|
| `folder` | path (folders) | `Templates` | Vault folder holding template `.md` files. Option+T inserts one at the cursor. |
| `newNote` | path (templates) | `""` | Template used to pre-fill a brand-new note, from the New note command and the file tree's New File. Empty makes a plain empty note. |

`newNote` expands the same `{{...}}` tokens as daily-note templates (see [template syntax](../templates/syntax.md)), and `{{cursor}}` places the caret.

A new note is created as `Untitled.md` and drops into the file tree's inline rename. The template is expanded and written after the rename settles, so `{{title}}` is the name you typed. Cancelling the rename still applies the template.
A missing or unreadable template file is not an error: the note is created empty.

```yaml
templates:
  folder: _templates
  newNote: _templates/Note.md
```

---

## `clip`

| Key | Type | Default | Effect |
|---|---|---|---|
| `folder` | path (folders) | `clippings` | Vault folder where saved web pages go. Empty saves them at the vault root. |
| `images` | `link` \| `download` | `link` | `download` saves a page's pictures into the attachment folder (`attachments.folder`) and points the note at them; `link` keeps them on the web. See [Save web pages](../vault/web-clips.md#keep-a-pages-pictures-in-the-vault). |

```yaml
clip:
  folder: reading
```

---

## `properties`

The vault property registry: a free-form map from a frontmatter key to a type. It starts empty, is edited by hand, and is served by `GET /schema` rather than `GET /settings`.

Valid types are `string`, `number`, `boolean`, `date`, `datetime`, `file` and `list`, or a mapping with an `enum` list.

```yaml
properties:
  rating: number
  due: date
  status:
    enum: [todo, doing, done]
```

---

## `schemas`

A free-form map from a schema name to a property map in the same form as `properties`. A note follows a named schema when a `folderSchemas` entry binds its folder or its own `schema:` frontmatter key names it, and a named schema's `required` keys are enforced. It is served by `GET /property-schemas` rather than `GET /settings`.

```yaml
schemas:
  book:
    author:
      type: string
      required: true
    rating: number
```

[Named schemas](../vault/frontmatter.md#hold-notes-to-a-named-schema) covers precedence and checking.

---

## `folderSchemas`

A free-form map from a folder path to a schema name or a list of names declared under `schemas`. Every note under the folder, at any depth, follows them. A name that is not declared binds nothing, and the `.settings` editor marks it with a warning.

```yaml
folderSchemas:
  Reading/Books: book
  Reading/Books/Fiction: [book, review]
```

---

## `folderIcons`

A free-form map from a folder path to an icon name or emoji. The file tree's **Set icon** context action writes it; you can also edit it by hand. Empty or non-string values are dropped. An icon follows its folder when the folder is renamed or moved in the app or with `bismuth move`.

```yaml
folderIcons:
  Projects: FolderGit2
  Journal: BookOpen
  Reading: "📚"
```

---

## `fileThemes`

A free-form map from the path of a file with no properties (a sheet, a drawing, a code file) to the theme it shows in, a built-in name or a valid custom theme of the vault. A note, a base, an image, a PDF or an epub has a [`theme` property](../vault/frontmatter.md) instead, and an entry for one here does nothing. **Theme** in the file's right-click menu writes it; you can also edit it by hand. A name that is no theme shows the app's `appearance.theme`. An entry follows its file when the file, or a folder it is in, is moved in the app or with `bismuth move`. See [Give one file its own theme](themes.md#give-one-file-its-own-theme).

```yaml
fileThemes:
  Classes/Grades.sheet: chalkboard
  Journal/map.draw: paper
```

---

## `folderVisibility`

A free-form map from a folder path to `chat-only` or `hidden`. A folder has no frontmatter to carry a `visibility:` key, so the map holds it. `all` is also accepted and restricts nothing.

Any other value, or a value that is not a map, makes the vault unavailable to agents. The nearest marked ancestor wins, and a trailing slash on a key is ignored. The marking limits the daemon's and the in-app chat's own tool calls, not you.
[Visibility](../vault/visibility.md) covers the full model, and a note's own `visibility:` frontmatter key is separate from this map.

```yaml
folderVisibility:
  private: hidden
  drafts: chat-only
```

---

## `chatVisibility`

A free-form map from a past chat's session id to `all`, `chat-only` or `hidden`, plus a `default` key that every chat without its own entry takes. A chat log has no frontmatter, so the map holds its level. An explicit `all` keeps one chat visible under a restricting default.

Any other value, or a value that is not a map, makes the vault unavailable to agents. The level limits the daemon's and the in-app chat's own tool calls, not you.
[Visibility](../vault/visibility.md#how-do-i-hide-a-past-chat) covers what a hidden chat loses.

```yaml
chatVisibility:
  default: chat-only
  3f2a8c1e-5b7d-4e19-9a0c-2d6f8b1e4c7a: hidden
```

---

## `mods`

A map from a mod id to `true` or `false`. A mod runs only while its id is `true`; a mod not listed is off, and an id that names no mod is ignored. The mods page and `bismuth mod enable` write this map. A mod [kept in a hidden folder](../guides/mods.md#what-a-mod-reads-in-a-vault-that-hides-notes) and changed outside the app waits for you although its id is `true`.

```yaml
mods:
  quick-capture: true
  word-count: false
```

---

## `toolbar`

The buttons in the sidebar header, in order. Each button runs a command. [Toolbar and commands](toolbar-commands.md) lists the command ids and explains how a button resolves.

Default:

```yaml
toolbar:
  - command: create-menu
    icon: Plus
  - command: search
    icon: Search
  - command: open-inbox
    icon: Inbox
```

| Field | Type | Effect |
|---|---|---|
| `command` | command id or `daily-note:<id>` | The command this button runs. Use `command` or `commands`, not both. |
| `commands` | list of command ids | A fallback list: the button runs the first id that resolves. |
| `icon` | icon | Glyph shown on the button. Required. |
| `tooltip` | string | Hover text. Defaults to the command's label. |

A button without a non-empty `icon`, or with neither `command` nor `commands`, is dropped silently. An explicit empty list `[]` is honoured and gives an empty bar.

---

## `tabBar`

The buttons in the tab rail toolbar, in order. It has the same item shape as `toolbar`.

Default:

```yaml
tabBar:
  - command: new-tab
    icon: SquarePlus
  - command: new-chat
    icon: MessageSquare
  - command: terminal
    icon: SquareTerminal
```

---

## `statusBar`

The bottom status bar, in order. Each item is a built-in readout, a `{token}` template, a query count or a shell command. With no `statusBar` key the bar shows `location`, `connection`, `running`, `inbox` and `daemon`. [Status bar and home page](status-bar.md) lists every item field and token.

---

## `homePage`

What a new tab, first launch and closing the last tab open. Empty (the default) means the knowledge graph. Type: file path, or one of `graph`, `inbox`, `crons`, `services`, `daemon-log`, `templates`, `mods`, `feedback`. Default: `""`. See [Home page](status-bar.md#home-page).

---

## `dailyNotes`

Daily-note types. Each registers a `daily-note:<id>` command that opens today's note of that type, creating it from `template` the first time. Reference the command from `toolbar` to get a button.
An item needs a non-empty `id` and `fileName`; malformed items are dropped and an explicit `[]` is honoured.

| Field | Type | Default | Effect |
|---|---|---|---|
| `id` | string | required | Stable id; forms the command `daily-note:<id>`. |
| `label` | string | the `id` | Command-palette label and default button tooltip. |
| `icon` | icon | `CalendarDays` | Icon name or emoji. |
| `folder` | path (folders) | `""` | Folder for entries. `""` is the vault root. |
| `fileName` | string | required | Filename pattern with `{{...}}` tokens, without `.md`. |
| `template` | path (templates) | `""` | Template used to pre-fill the note. |

Default: one `journal` type.

```yaml
dailyNotes:
  - id: journal
    label: Journal
    icon: BookOpen
    folder: Journal
    fileName: "{{date}} journal"
    template: Templates/Journal.md
  - id: standup
    label: Daily standup
    folder: Work/Standups
    fileName: "{{date}}"
```

---

## `keybindings`

One key per app-level shortcut, each a `keybind` combo string. The section is a nested map and appears in the file only for ids you rebind. [Keybindings](keybindings.md) has the combo syntax and every id with its default.

```yaml
keybindings:
  command-palette: Mod+Shift+K
  terminal: "Mod+`, Mod+J, Mod+Alt+T"
```

---

## How it works

`SETTINGS_SCHEMA` in `core/src/schema/settingsSchema.ts` defines every key on this page.
The enums for `theme`, `chat.provider` and `daemon.backend` are derived from the theme tokens and the agent-backend catalog, `keybindings` from `KEYBINDING_CATALOG`, `toolbar.command` from `COMMAND_IDS`, and `appearance.tokens` from `DESIGN_TOKENS`, so none needs a schema edit when the source grows.
Lint and autocomplete read the same schema.

`DEFAULTS` is `deriveDefaults(SETTINGS_SCHEMA)`: every leaf's `default`, recursively. Free-form map sections (`properties`, `schemas`, `folderSchemas`, `folderIcons`, `folderVisibility`, `chatVisibility`) materialize to `{}`. The settings overview describes [how defaults and wrong values behave](overview.md#what-happens-to-a-wrong-value).

Source: `core/src/schema/settingsSchema.ts`, `core/src/openAtLogin.ts`, `core/src/schema/types.ts`, `core/src/settingsSerialize.ts`, `core/src/theme/tokens.ts`, `core/src/theme/fontFamilies.ts`, `core/src/keybindings.ts`, `core/src/commands.ts`, `core/src/agentBackends/catalog.ts`
