# Bismuth documentation

Bismuth is a local-first knowledge vault: your notes are plain markdown files in a folder you
choose, with wikilinks, tags and YAML frontmatter, and the app builds a live graph and queryable
bases from them. There is no account, sync service or database. These docs serve three readers:
people using the app, engineers working on it, and AI agents, which read them through Bismuth's MCP
server.

![A Bismuth window with a page of its own making: a year of nights as a chart, the next four days, progress bars and a to-do list](../.github/images/home.webp)

| | what it is | where it lives |
|---|---|---|
| 2nd brain | your vault: notes, links, tags, properties | the folder you chose |
| 3rd brain | the daemon's memory of your work, linked back to your notes | `<vault>/.daemon/memory` |

The graph joins both, so a note and a memory about it sit in one structure. The 3rd brain exists
only when the [daemon](daemon/overview.md) is enabled.

## Quickstart: install Bismuth

Download the file for your system from
[github.com/michaelslain/bismuth/releases](https://github.com/michaelslain/bismuth/releases); the
[first-open steps](overview/install.md#download-bismuth) cover the warning macOS and Windows show.
To build it from source on macOS instead, you need [Bun](https://bun.sh/docs/installation) and
Rust:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
```

Clone, install and build:

```bash
git clone https://github.com/michaelslain/bismuth.git
cd bismuth
bun install
bun run build:app
```

## See it work

Every picture and clip here is the app itself, open on a made-up vault about the night sky.

**Write, and link as you write.** Type `[[` to link a note, and math is set as you leave the line.

![Typing a sentence with a link to another note and a formula, then opening the linked note](../.github/images/write.webp)

**Find anything.** Search reads every note, and the graph lights up what it finds.

![Searching for nebula, with the results in a list and marked on the graph, then opening one](../.github/images/search.webp)

**Put things side by side.** Drag any file to the edge of a pane to split it.

![Dragging a board beside a note, then a chart under the board](../.github/images/layout.webp)

**Make it look like yours.** Settings are a file, and the app follows as you type.

![Typing three theme names into the settings file, with the whole window changing colour each time](../.github/images/themes.webp)

### Up close

| | |
|---|---|
| **Follow the links.** The graph draws every note. Point at one to see what it touches, zoom in, or find it by name.<br><br>![Turning the graph around in 3D and zooming in](../.github/images/explore.webp) | **Draw on a note.** The ink is saved in the note, next to the words it marks.<br><br>![Circling a formula in a note and sketching a mirror beside it](../.github/images/ink.webp) |
| **Move work along.** Drag a card and the change is saved in a file you own.<br><br>![Dragging two cards to the last column of a board](../.github/images/plan.webp) | **Move a day around.** Drag an event to another day or hour.<br><br>![Dragging a calendar event to the day before](../.github/images/schedule.webp) |
| **Read and mark up.** Highlights are saved in the PDF itself, so other PDF readers show them too.<br><br>![Highlighting two passages in a PDF](../.github/images/read.webp) | **Leave yourself a comment.** It sits in the margin, beside the words it is about.<br><br>![Selecting a few words in a note and adding a comment to them](../.github/images/comment.webp) |
| **Write a task anywhere.** It turns up in your list.<br><br>![Typing a task into a note while the to-do list beside it picks it up](../.github/images/tasks.webp) | **Do the sums.** Spreadsheets live in the vault too.<br><br>![Typing a formula into a spreadsheet and dragging it down the column](../.github/images/sheet.webp) |
| **Remember it.** Cards come back when you are about to forget them.<br><br>![Turning over and grading two flashcards](../.github/images/review.webp) |  |

### More ways it can look

| | |
|---|---|
| ![The graph of a vault in the cathode theme](../.github/images/graph.webp) | ![A note with formulas beside a highlighted PDF, in the paper theme](../.github/images/study.webp) |
| ![A month calendar in the riso theme](../.github/images/calendar.webp) | ![A board, a table and a flashcard in one tab](../.github/images/board.webp) |
| ![A library of books as cards, in the paper theme](../.github/images/library.webp) | |

## Start here

- [Getting started](overview/getting-started.md) — first run: pick a vault, write and link notes, open the graph
- [Install and run Bismuth](overview/install.md) — download Bismuth for macOS, Linux or Windows, or build and run it from source
- [Glossary](overview/glossary.md) — the terms everyone uses for the app, the docs and the code, each defined in a line and linked to its page
- [Troubleshooting](overview/troubleshooting.md) — symptom to fix, for the problems people actually hit
- [Migrating from an older version](overview/migrating.md) — what an older vault or install contains and what to do

## Use Bismuth

**Notes and the vault**

- [Vault structure](vault/structure.md) — what a vault holds and how files become notes, nodes and tree rows
- [Vault map](vault/map.md) — the folders, hubs, clusters and surfaces overview agents get at session start, and `bismuth map`
- [Summary layers](vault/summary-layers.md) — month, week, day and note summaries linked down to the passages, `bismuth summary build` and `bismuth ask` for questions across many notes
- [Semantic search](vault/semantic-search.md) — find notes by meaning and by words in one `bismuth search`, the `embeddings.enabled` switch and what it costs
- [Frontmatter and properties](vault/frontmatter.md) — YAML properties, their types, and companion notes for images and PDFs
- [Rewrite a PDF's pages](vault/pdf-pages.md) — reorder, delete and add pages (images, other PDFs, blanks) with highlights, ink and transcript following each page, with `bismuth pdf pages`
- [Merge a newer version of a PDF](vault/pdf-merge.md) — take a newer scan of a PDF page by page, adding its new pages and keeping highlights, ink and text on the pages you had, with `bismuth pdf merge`
- [OCR for PDFs](vault/ocr.md) — make a scanned PDF's text selectable, with `bismuth ocr`
- [Transcribe pages and handwritten scans](vault/transcription.md) — turn a book's page images, handwritten scans and scanned PDFs into text in their companion notes, with math as LaTeX, with `bismuth transcribe`
- [Save web pages](vault/web-clips.md) — save a link as a clean note from the command palette or with `bismuth clip`
- [Wikilinks and tags](vault/wikilinks-tags.md) — `[[links]]` matched by file name, `#tags`, and how each resolves
- [Broken and lonely notes](vault/broken-links.md) — the base of links that lead nowhere and unlinked notes, its suggested fixes, accept, refuse and undo, `bismuth links`
- [Attachments and embeds](vault/attachments.md) — `![[file]]` and `![](url)` embeds, sizing, and where pasted files go

**The editor**

- [Live preview](editor/markdown.md) — what each markdown construct looks like as you type, and when source shows
- [Tables](editor/tables.md) — editing GFM tables cell by cell: rows, columns, merge, reorder
- [Autocomplete](editor/autocomplete.md) — every completion trigger: links, tags, tasks, slash menu, emoji, settings
- [Note ink](editor/ink.md) — draw over any note in draw mode; strokes live in ` ```draw ` fences
- [Buttons](editor/buttons.md) — a ` ```button ` fence: chips that run a daemon job, send a message or run a command
- [Page parts](editor/page-parts.md) — build a page in a note: columns, numbers, charts, gauges, trees, the live graph, plots, page width
- [Authoring pages](editor/page-authoring.md) — for agents: the steps, a working page, where each part's keys are, and `bismuth note check`
- [The graph block](editor/graph-block.md) — a ` ```graph ` fence that renders an editable graph inside a note
- [Comments in notes](editor/comments.md) — `%%text%%` remarks in a note, marked `[n]` with threads as sidenotes in the margin; the AI replies through `bismuth comment`
- [Spell check](editor/spell-check.md) — the red line under a misspelled word, its fixes and your dictionary
- [Dictation](editor/dictation.md) — talk, and the words are typed at the cursor
- [Template tokens and daily notes](templates/syntax.md) — `{{date}}`-style tokens, templates, and the daily note

**Bases: queries and layouts**

- [Make your first base](bases/first-base.md) — step by step: a base note, a source, a filter, a layout
- [Bases overview](bases/overview.md) — what a base is, its keys, and the list of layouts
- [Base sources](bases/sources.md) — where rows come from: notes, files, tasks, or another base
- [Base filters](bases/filters.md) — `where:` filters, filter trees, and how values count as true
- [Bases expression syntax](bases/query-syntax.md) — the expression grammar: operators, equality, dates, durations
- [Bases functions and methods](bases/functions.md) — every built-in function and method, and footer summaries
- [Base properties](bases/properties.md) — declaring a base's own property set and editors
- [The query block](bases/query-block.md) — embed a base or a task query inside a note
- Layouts: [table](bases/views/table.md) · [cards](bases/views/cards.md) · [list and bullets](bases/views/list-bullets.md) · [kanban](bases/views/kanban.md) · [calendar](bases/views/calendar.md) · [flashcards](bases/views/flashcards.md) · [map](bases/views/map.md) · [bar, line, stat, heatmap](bases/views/charts.md)

**Tasks, cards and time**

- [Task syntax](tasks/syntax.md) — a task line and its bracket fields: due dates, priority, recurrence
- [Tasks-plugin query text](tasks/query-dsl.md) — how `tasks:` values written for the Obsidian Tasks plugin are read
- [Flashcards and spaced repetition](flashcards/srs.md) — writing cards in notes, decks, and review scheduling with FSRS
- [Importing an Anki deck](guides/importing-anki.md) — from the app or `bismuth import anki <file>`, with schedules, review history and media
- [Calendar events](calendar/overview.md) — events, recurrence and categories in a calendar base
- [Google Calendar sync](gcal/overview.md) — two-way sync between a calendar base and Google Calendar

**Other surfaces**

- [Knowledge graph](graph/overview.md) — the default home tab: modes, 2D and 3D, zoom, and how layout works
- [Drawing](drawing/overview.md) — `.draw` sketches, annotating images and PDFs, and the file format
- [Sheets](sheets/overview.md) — `.sheet` spreadsheets inside the vault
- [Export](export/overview.md) — notes, bases, sheets and drawings to markdown, HTML, PNG or PDF

## Connect AI

- [Connect an AI agent](chat/connect-an-agent.md) — the ways an agent reaches your vault, and which to pick
- [Chat](chat/overview.md) — the in-app chat: backends, controls, permissions, history
- [Agent backends](chat/backends.md) — every chat backend and what each one supports
- [opencode providers](chat/opencode-providers.md) — connect a model provider to opencode chats from the app
- [Local models](chat/local-models.md) — run chats on LM Studio or Ollama models
- [Terminal tabs and the relay](terminal/overview.md) — in-app terminals and how agent sessions report back
- [MCP server](mcp/overview.md) — a thin adapter over the CLI: `bismuth_cli` for hosts with no shell, plus the memory tools
- [App control](mcp/app-control.md) — drive a running window's tabs with `bismuth app`
- [Visibility controls](vault/visibility.md) — hide notes and folders from agents, per channel
- [Visibility acceptance](vault/visibility-acceptance.md) — which routes are verified to honour visibility, and which are not

**The daemon**

- [Set up the daemon](daemon/setup.md) — turn on the background brain, name it, approve its pages
- [Daemon](daemon/overview.md) — what the daemon is, the machine and vault halves, its page
- [Daemon pages](daemon/pages.md) — inbox pages awaiting your approval: format and lifecycle
- [Inbox by email](daemon/email.md) — inbox pages mailed to you, answered by reply, and requests sent by email
- [Crons and background processes](daemon/crons-and-processes.md) — scheduled jobs and long-running processes per vault
- [See and undo what a daemon run changed](daemon/run-changes.md) — each run's files with diffs, put back and redo
- [Daemon memory](daemon/memory.md) — the markdown memory graph, recall, and the dream cycle
- [Memory injection and device ownership](daemon/communication.md) — how memory reaches agent sessions, and which device runs the brain
- [Daemon service and lifecycle](daemon/lifecycle.md) — the launchd or systemd service, boot, and the reconcile loop
- [Daemon storage](daemon/storage.md) — the machine directory and each vault's `.daemon` folder

## Configure

- [Settings](settings/overview.md) — the `.settings` file: how it is read, edited, and validated
- [Settings reference](settings/reference.md) — every settings key, its type and its default
- [Themes and fonts](settings/themes.md) — pick a built-in theme and the two font settings
- [Design tokens](settings/tokens.md) — every token, its default, and where to override it
- [Keybindings](settings/keybindings.md) — rebind any shortcut; the full keybinding catalog
- [Toolbar and commands](settings/toolbar-commands.md) — the sidebar toolbar and the command catalog
- [Shell layout](settings/layout.md) — which side the sidebar and tab rail sit on
- [Status bar and home page](settings/status-bar.md) — the bottom bar's segments, counts and shell commands

## Reference

- [CLI reference](cli/reference.md) — every `bismuth` command, its flags, and whether it needs the app
- [HTTP API reference](api/http-reference.md) — every core server route, its body, response and auth
- [Status messages](overview/status-messages.md) — what each toast and banner means and what to do
- [Doctor](overview/doctor.md) — `bismuth doctor`: find and repair version skew and leftovers
- [Bismuth Jots and the menu bar icon](overview/bismuth-jots.md) — file a thought from any app, and reach the daemon from the menu bar or system tray
- [Feedback](overview/feedback.md) — send feedback to Bismuth's developer, written or by an interview with your daemon
- [Self-update](overview/self-update.md) — how the app updates itself in place
- [Draggables](overview/draggables.md) — what each drag does on each drop surface
- [Storage](overview/storage.md) — where everything lives on disk and in the browser

## Agent guides

Agents read these before acting; the MCP server's instructions name each one.

- [Authoring bases](bases/authoring.md) — read before creating, editing or debugging a base or query block; one page per layout under `bases/authoring/`
- [Converting an Obsidian vault to Bismuth](guides/converting-obsidian-to-bismuth.md) — `bismuth import obsidian <folder>` and how to handle its report, with topic pages under `guides/converting-obsidian-to-bismuth/`
- [Converting a Bismuth vault to Obsidian](guides/converting-bismuth-to-obsidian.md) — with topic pages under `guides/converting-bismuth-to-obsidian/`
- [Make a custom colour theme](guides/custom-themes.md) — the `.themes/<name>.yaml` format and its validate loop
- [Write a mod](guides/mods.md) — a command, toolbar control, page, sidebar widget or note hook your ai adds, in `.mods/<id>/`

## Contribute

- [Architecture](overview/architecture.md) — the workspaces, what each owns, and how they talk
- [Codebase map](contributing/codebase-map.md) — a directory-level map and where to add things
- [Data flow](overview/data-flow.md) — file watch to caches to SSE to the frontend
- [Testing](contributing/testing.md) — the test runner, the commit and push gates, guard tests
- [Visual checks](contributing/visual-checks.md) — Storybook and the `bench/` tools that verify the UI
- [Daily dogfood run](contributing/dogfood.md) — a headless Claude works in the app on a made-up vault each day and files the UX problems it hits
- [Releasing](contributing/releasing.md) — cut a release with a version tag, what the release workflow builds, signs and tests, and the secrets it reads
- [Chat providers](chat/providers.md) — the provider seam behind every chat backend
- [Mobile (iPad and iOS)](mobile/overview.md) — the in-process backend and its two seams; no mobile app ships
- [Third-party notices](overview/third-party-notices.md) — attribution for bundled fonts and icons

## License

Bismuth is copyright © 2026 Michael Slain and free software under the [GNU Affero General Public
License, version 3](../LICENSE) (`AGPL-3.0-only`). You may use, change and share it. Anyone who
distributes a copy or a changed version, or lets people use a changed version over a network, must
offer those people its source code under the same license. One
[additional permission](../ADDITIONAL-PERMISSION.md) lets copies include Anthropic's Claude Agent SDK,
which is not open source. Bundled fonts and icons keep their own
licenses, listed in [Third-party notices](overview/third-party-notices.md).
