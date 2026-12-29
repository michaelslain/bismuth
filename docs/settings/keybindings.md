# Keybindings

Every global shortcut in Bismuth is a named action with a default key combination. To change one, write its id under `keybindings:` in `.settings`. Read this page to rebind a shortcut that collides with your system, to give an action a second shortcut, or to look up what a shortcut does.

```yaml
keybindings:
  command-palette: Mod+Shift+K
  terminal: "Mod+`, Mod+J, Mod+Alt+T"
  find: ""
```

`Mod` means Cmd on macOS and Ctrl elsewhere. A comma separates alternatives, so `terminal` above opens with any of the three combos. An empty string unbinds an action.

## Rebind a shortcut

1. Run **Open Settings** from the command palette (Cmd+P).
2. Add a `keybindings:` key, indent under it, and type the action id. The [tables below](#the-full-keybinding_catalog) list every id.
3. After the colon, press Ctrl+Space. Choose **Record shortcut…** and press the combination you want. Escape cancels, a click outside the editor cancels, and a 3-second wait with no key cancels. Bare modifier presses are ignored until a real key lands.
4. Save. The new shortcut works immediately.

The recorder writes `Mod` for either Cmd or Ctrl. To pin a shortcut to one physical key, type it by hand with `Ctrl` or `Cmd`, as in the combo syntax below.

Autocomplete also offers the remaining modifiers and the keys: you can type a combo in any order, joined by `+`.

## Combo syntax

A combo is tokens joined by `+`. All tokens except the last are modifiers; the last token is the key. Tokens are case-insensitive and ignore spaces around the `+`.

| Modifier | Tokens | Matches |
|---|---|---|
| Portable | `Mod` | Cmd or Ctrl, whichever is held |
| Control | `Ctrl`, `Control` | Only the physical Ctrl key |
| Command | `Cmd`, `Command`, `Meta`, `Super` | Only the physical Cmd or Meta key |
| Alt | `Alt`, `Option`, `Opt` | Alt or Option |
| Shift | `Shift` | Shift |

`Ctrl` and `Cmd` are separate exact tokens, not other spellings of `Mod`. Use them when the portable fold is the problem.
For example, `open-completion` defaults to `Ctrl+Space, Alt+Space, Mod+Shift+Space` because macOS reserves Ctrl+Space for switching input sources whenever more than one is enabled. Rebind it away from `Ctrl+Space` and every other `Mod` shortcut keeps working.

The key is compared to the key the keyboard produced, ignoring case. These aliases are accepted for the key:

| Alias | Key |
|---|---|
| `Esc` | `Escape` |
| `Return` | `Enter` |
| `Left`, `Right`, `Up`, `Down` | the matching arrow key |
| `Space`, `Spacebar` | the space bar |
| `Plus` | `+` |

Punctuation keys are written literally: `` ` `` `-` `=` `[` `]` `\` `;` `'` `.` `/`.

## Modifiers must match exactly

A combo fires only when the modifiers held are exactly the modifiers it names. `Mod+D` (split right) does not fire while Shift is held, and `Mod+Shift+D` (split down) does not fire without Shift.
Holding Cmd or Ctrl with a combo that names neither `Mod`, `Ctrl` nor `Cmd` also blocks it: `Alt+T` does not fire under `Cmd+Alt+T`.

## Alt combos on macOS

On macOS, holding Option produces a special character: Option+S types `ß`. The matcher therefore also compares the physical key, so `Alt+S`, `Alt+T` and `Mod+Alt+=` fire as written. You do not need to do anything for this to work.

## Several shortcuts for one action

List alternatives separated by commas; any one fires the action:

```yaml
keybindings:
  terminal: "Mod+`, Mod+J"
```

A comma splits the whole setting before it is parsed, so the comma key cannot be bound: `Mod+,` becomes the combos `Mod+` and an empty one, and neither matches.

## See a shortcut in a right-click menu

A row of a right-click menu that does what a keybinding does shows its keys at the end of the row: `Add comment` shows `⌘⌥M`. The menu reads your current `keybindings:` value, so a rebound shortcut shows its new combo, one with several shows the first, and an unbound one shows none. A row for something the key would not act on, such as a chat the arrow keys are not on, shows none either. `Copy`, `Cut` and `Paste` show the system's own keys.

## See a button's shortcut by hovering it

Hovering an icon button whose click does the same thing as a keybinding shows that shortcut in the button's hover name, after the label and in a fainter colour: hovering the sidebar chevron shows `hide sidebar ⌥S`.
The hint reads your current `keybindings:` value each time it opens, so a rebound shortcut shows its new combo, and an unbound one (`""`) shows the label alone.

Buttons that carry a hint include the sidebar and tab-rail toolbar buttons and edge chevrons, the PDF bar's draw toggle, the chat composer's send and stop, and undo and redo in the ink toolbar of a note or PDF.
A button whose action only resembles a shortcut's shows no hint. The empty pane's open file, chat and terminal icon buttons are examples: each fills its own pane, while `quick-switcher`, `new-chat` and `terminal` open elsewhere.

## Silent failures

Nothing reports a bad combo; it just never fires.

- A bare shifted character matches nothing useful. Matching is exact, so `Z` alone matches a plain `z` press, never Shift+Z. `+` alone does not parse at all, and `_` alone never fires for Shift+`-`.
  Write the modifier: `Shift+Z`, `Shift+=`, `Shift+-`, or the alias `Plus`. The same holds for `!`, `@`, `#`, `$`, `%`, `^`, `&`, `*`, `(`, `)`, `{`, `}`, `:`, `"`, `<`, `>`, `?` and `~`: bind the unshifted key with `Shift+`.
- A combo with no key, such as `Mod` or an empty segment, never matches.
- An empty string unbinds the action. The one exception is `ui-dismiss`, which falls back to `Escape` so you can never rebind yourself out of closing a dialog.
- Another program may take the combo first. The operating system, a browser or an input method can consume a shortcut before Bismuth sees it. If a rebound combo does nothing, try a different one.

## Where shortcuts do not fire

- While a key is held. Auto-repeat is ignored, so holding a combo fires it once.
- In a text field, for three actions. `insert-template`, `toggle-sidebar` and `toggle-tab-rail` do nothing while focus is in a plain text input or text area, such as the palette search. They do work from a focused note.
- `toggle-draw-mode` is local to the note editor. It fires only when a note is focused, not globally, so that Escape-to-exit stays within that pane.
- `highlight-text` is local to a PDF's preview and to a book. In a PDF's preview it fires while that preview is focused and does what its **highlight** button does. In a book's pages it arms the highlight button, or disarms it. In a book's text (a PDF or image read as text, or an epub) it marks the selected words, or unmarks them inside a highlight, as the bar's highlight button does.

## The full `KEYBINDING_CATALOG`

Each id below is a key under `keybindings:`, with its default combo and the action it runs. The catalog in `core/src/keybindings.ts` is the source of truth for ids, defaults and descriptions, and every id in it is a valid key.

### Windows, tabs and navigation

| id | default | action |
|---|---|---|
| `command-palette` | `Mod+P` | Toggle command palette |
| `quick-ask` | `Mod+K` | Ask the daemon: open the chat in a popover, where `chat.quickAskPlacement` puts it (the bottom-right corner by default); does nothing over a chat tab. Reopens the same conversation for the same note |
| `quick-jot` | `Ctrl+Alt+J` | Open the [Bismuth Jots](../overview/bismuth-jots.md) panel from any app, while Bismuth runs |
| `quick-switcher` | `Mod+O` | Toggle quick switcher |
| `terminal` | `` Mod+`, Mod+J `` | Open terminal |
| `new-tab` | `Mod+T` | New tab |
| `reopen-tab` | `Mod+Shift+T` | Reopen closed tab |
| `new-window` | `Mod+N` | New window |
| `open-folder` | `Mod+Shift+O` | Open folder |
| `export` | `Mod+Shift+P` | Export |
| `history-back` | `Mod+[` | Back |
| `history-forward` | `Mod+]` | Forward |
| `new-chat` | `Mod+Shift+C` | New chat |
| `insert-template` | `Alt+T` | Insert template |
| `toggle-sidebar` | `Alt+S` | Toggle sidebar |
| `toggle-tab-rail` | `Alt+Shift+S` | Toggle tab rail |
| `zoom-in` | `Mod+=, Mod+Shift+=` | Zoom in |
| `zoom-out` | `Mod+-` | Zoom out |
| `zoom-reset` | `Mod+0` | Reset zoom |

### Panes

| id | default | action |
|---|---|---|
| `split-right` | `Mod+D` | Split pane right |
| `split-down` | `Mod+Shift+D` | Split pane down |
| `equalize-panes` | `Mod+Alt+=` | Equalize panes |
| `close-pane` | `Mod+W` | Close pane |
| `focus-pane-left` | `Mod+Alt+ArrowLeft` | Focus pane left |
| `focus-pane-right` | `Mod+Alt+ArrowRight` | Focus pane right |
| `focus-pane-up` | `Mod+Alt+ArrowUp` | Focus pane up |
| `focus-pane-down` | `Mod+Alt+ArrowDown` | Focus pane down |

### Note editor

| id | default | action |
|---|---|---|
| `find` | `Mod+F` | Find in note |
| `toggle-bold` | `Mod+B` | Toggle bold |
| `toggle-italic` | `Mod+I` | Toggle italic |
| `indent` | `Tab` | Indent |
| `outdent` | `Shift+Tab` | Outdent |
| `math-next-field` | `Tab` | Next math field: inside a formula, the next `{…}` or matrix cell, then out of the formula |
| `math-previous-field` | `Shift+Tab` | Previous math field |
| `open-completion` | `Ctrl+Space, Alt+Space, Mod+Shift+Space` | Open autocomplete |
| `accept-completion` | `Tab` | Accept autocomplete suggestion |
| `toggle-draw-mode` | `Mod+Shift+I` | Toggle draw mode |
| `exit-draw-mode` | `Escape` | Exit draw mode |
| `ink-undo` | `Mod+Z` | Undo ink stroke |
| `ink-redo` | `Mod+Shift+Z` | Redo ink stroke |
| `highlight-text` | `Mod+Shift+H` | Highlight text |
| `add-comment` | `Mod+Alt+M` | Add a [comment](../editor/comments.md): open a comment card on the selection, or at the caret |
| `dictate` | `Alt+D` | Start or stop [dictation](../editor/dictation.md) at the caret |

### Chat

| id | default | action |
|---|---|---|
| `chat-send` | `Enter, Mod+Enter` | Send chat message |
| `chat-stop` | `Escape` | Stop chat response |
| `chat-history-prev` | `ArrowUp` | Recall previous chat message |
| `chat-history-next` | `ArrowDown` | Recall next chat message |
| `chat-history-delete` | `Delete, Backspace` | Delete chat from history |
| `chat-cycle-agent` | `Shift+Tab` | Cycle chat agent |

### File tree

| id | default | action |
|---|---|---|
| `undo-delete` | `Mod+Z` | Undo file-tree delete or move |
| `delete-selection` | `Delete, Backspace, Mod+Delete, Mod+Backspace` | Delete selected file |

### Flashcards

| id | default | action |
|---|---|---|
| `flashcard-flip` | `Space` | Reveal flashcard answer |
| `flashcard-again` | ``0, ` `` | Grade flashcard again |
| `flashcard-hard` | `1` | Grade flashcard hard |
| `flashcard-good` | `2` | Grade flashcard good |
| `flashcard-easy` | `3` | Grade flashcard easy |

### Book

| id | default | action |
|---|---|---|
| `book-next-page` | `ArrowRight` | Turn book page forward |
| `book-prev-page` | `ArrowLeft` | Turn book page back |

### Kanban

A focused kanban card takes these; plain arrow keys move the focus between cards.

| id | default | action |
|---|---|---|
| `kanban-move-left` | `Alt+ArrowLeft` | Move kanban card left |
| `kanban-move-right` | `Alt+ArrowRight` | Move kanban card right |
| `kanban-move-up` | `Alt+ArrowUp` | Move kanban card up |
| `kanban-move-down` | `Alt+ArrowDown` | Move kanban card down |

### Graph

| id | default | action |
|---|---|---|
| `graph-reset-view` | `Escape` | Reset graph view |
| `graph-focus-node` | `Z, Shift+Z` | Focus hovered graph node |
| `graph-zoom-in` | `=, Shift+=, Plus` | Zoom graph in |
| `graph-zoom-out` | `-, Shift+-` | Zoom graph out |

### Panels and dialogs

| id | default | action |
|---|---|---|
| `ui-dismiss` | `Escape` | Dismiss panel |
| `ui-confirm` | `Enter` | Confirm panel |

Notes on individual actions:

- `new-tab` opens the home tab: the knowledge graph, or what [`homePage`](status-bar.md#home-page) names.
- `open-completion` defaults to a second combo because `Ctrl+Space` is reserved by the macOS input-source switcher whenever more than one input source is enabled.
- `accept-completion` is rebindable; Enter also accepts a suggestion, and that Enter binding is fixed.
- `indent` runs only while no autocomplete popup is open to accept the suggestion instead, because both default to Tab.
- `toggle-draw-mode` is Ctrl+Shift+I on Linux and Windows, which collides with browser developer tools; rebind it if you hit that.
- `chat-send` includes `Mod+Enter` as well as Enter, because that sent a message before the binding was rebindable.
- `delete-selection` moves the selected file or folder to the trash. `undo-delete` takes back the last delete or drag in the tree: the item returns from the trash, or to the folder it was in.
- `graph-focus-node` resets the view when no node is hovered. It is bound to both `Z` and `Shift+Z` because a bare `Z` would not match Shift+Z.
- `graph-zoom-in` lists three alternatives for keyboards where the labelled plus needs Shift.
- `zoom-in`, `zoom-out` and `zoom-reset` zoom the whole app window, not a note. The level is a per-machine preference, not a `.settings` value.
- `toggle-tab-rail` pins the right tab rail open, or lets it return to expanding on hover. It is the sidebar's `Alt+S` plus Shift, and the button at the end of [the rail's toolbar](layout.md#show-and-hide-the-sidebar-and-the-tab-rail) does the same.

## Shared panel ids: ui-dismiss and ui-confirm

Dialogs, popovers, context menus, inline rename fields, the switcher and similar transient panels do not each have an id.
Two ids stand in for all of them: `ui-dismiss` (default `Escape`) closes or cancels the focused panel, and `ui-confirm` (default `Enter`) accepts it. Rebinding either retargets every panel that reads it.

- An empty `ui-dismiss` falls back to `Escape`. A real rebinding such as `Mod+.` replaces `Escape` outright.
- An empty `ui-confirm` disables keyboard confirm everywhere; every panel keeps a pointer alternative.
- Shift plus the confirm key (Shift+Enter by default) is a newline in multi-line fields and "previous match" in a find bar. It is derived from `ui-confirm`, so rebinding moves both.

Some panels keep their own local Enter and Escape handling and do not follow these two ids. If rebinding does nothing in one place, that panel is one of them.

## Where Tab goes

Tab never lands on the app's chrome: the window strip, the sidebar and its file tree, the tab rail, a pane's toolbar, the status bar and the edge handles are reached by the pointer, a keybinding or the command palette, never by Tab. Where Tab goes depends on what holds focus.

| focus is in | Tab and Shift+Tab |
|---|---|
| a text editor (a note, the chat composer, the terminal) | belong to the editor: indent and outdent, accept a completion. In a read-only note Tab does nothing; focus stays in the note |
| a form (a dialog, a popover, a context menu, base settings, the export options, the feedback page, a question card, the task composer in a calendar cell) | move through that form's fields and buttons in reading order and wrap from the last to the first; focus never leaves the form |
| anywhere else (nothing focused, a toolbar button just clicked, the find field, a tab's rename field) | moves focus to the focused pane's main surface: the note's text, the chat composer, the terminal, a PDF or book's pages, a drawing, a sheet, a code file, a chart. A pane with no main surface, such as the graph, keeps focus where it is |

An open dialog takes Tab even when focus sits behind it, for example on the page after a click outside the dialog. A table cell being edited in a base commits its value on Tab. Items inside a pane, such as kanban cards, calendar chips, task checkboxes, bookmark and outline rows, are clicked rather than tabbed to; once one has focus, its own arrow and Enter keys work as before.

## Shortcuts that are not rebindable

Some keys are part of how a control works rather than named commands, and have no id:

- Arrow-key navigation inside a list, menu, gallery or pager, and a table cell's Tab, Enter and Escape.
- The editor's built-in editing keys, such as undo, redo and bracket handling.
- Space on a toggle or other `role="button"` control, which is its activation key.
- The context-menu key and Shift+F10 for opening a context menu.

## How it works

`KEYBINDING_CATALOG` in `core/src/keybindings.ts` is an ordered list of `{id, label, default, doc}`.
`core/src/schema/settingsSchema.ts` derives one `keybind` field per entry, so the catalog drives `DEFAULTS`, autocomplete, lint and the schema-to-`Settings` parity test.
The `keybind` type validates any string; correctness is enforced when a key is pressed, and an unparseable combo returns `null` from `parseCombo` and never matches. The `keybindings` section is last in the schema, which a test enforces.

`app/src/keybindings.ts` holds the pure matcher. `parseCombo` splits a combo on `+` into modifier flags and a lowercased key.
`matchesCombo` requires the modifier flags to equal the event's, then accepts the combo if either `event.key` or the physical key from `codeToKey(event.code)` matches.
`matchesKeybinding` splits the setting on commas and returns true if any non-empty alternative matches; an empty or nullish setting returns false.

`codeToKey` maps `Key<A-Z>`, `Digit<0-9>`, `Numpad<0-9>` and punctuation codes to a key, and returns `null` for named keys such as arrows and Enter, which Option does not mangle and which match on `event.key`.

`App.tsx`'s global `keydown` handler reads `settings.keybindings` and tests each id with `matchesKeybinding`; the first match wins. It ignores auto-repeat. `split-down` is tested before `split-right`.
`toggle-draw-mode` is matched by a capture-phase listener on each note editor (`onDrawKey` in `app/src/Editor.tsx`), gated on the note being inkable.
Editor actions such as `toggle-bold` and `indent` reach CodeMirror through a settings-driven keymap (`app/src/editor/settingsKeymap.ts`), which converts each combo to CodeMirror's key syntax with `toCmKeys`, so there is one copy of each combo.

`app/src/ui/widgetKeys.ts` exposes `isDismissKey` and `isConfirmKey`, which panels call instead of testing `e.key === 'Escape'`.
`app/src/keybindingCoverage.test.ts` fails when `app/src` gains a hardcoded key literal outside its typed allow-list, and each allow-list entry carries a reason.
Entries marked `PENDING SWEEP` are surfaces whose local Enter or Escape handling has not moved to the shared ids yet.

`eventToCombo` turns a key press into a combo string for the recorder: it writes `Mod` when Cmd or Ctrl is held, then `Alt`, `Shift`, and the physical key. It returns `null` for a bare modifier, which keeps the recorder listening.
The recorder (`recordShortcut` in `app/src/editor/settingsComplete.ts`) is scoped to the settings editor and tears down on Escape, blur or a 3-second timeout.

### Tab focus

Every focusable `ui/` primitive renders `tabindex={props.tabindex ?? useTabStop()}`: `useTabStop()` (`app/src/ui/tabScopeContext.ts`) is `0` inside a `TabScope` and `-1` everywhere else, so an explicit `tabindex` from the caller always wins. `TabScope` (`app/src/ui/TabScope.tsx`) renders a layout-neutral `<div data-tab-scope>` and cycles a plain Tab among the stops `tabStopsIn` finds under it (`app/src/ui/focusStops.ts`). A window keydown listener in `App.tsx`, registered in the bubble phase so an editor keymap and a `TabScope` see the key first, asks `routeTab` (`app/src/tabRouter.ts`) what to do with any plain Tab nobody handled: focus the open dialog's scope, focus the `[data-tab-home]` element inside the focused `[data-pane-leaf]`, or keep focus where it is. A surface that wants Tab to land on it marks its key-receiving element `data-tab-home` with `tabindex={-1}`. A component that captures keydown with `stopPropagation` lets a plain Tab through, or the router never sees it. `app/src/ui/tabStops.test.ts` fails on a literal `tabindex={0}` in app source, and `bun bench/tabWalk.ts` presses Tab in a running app.

### Add a keybinding

1. Add `{ id, label, default, doc }` to `KEYBINDING_CATALOG`. The schema field, autocomplete, lint and default follow.
2. In the handler that should fire it, test `matchesKeybinding(e, settings.keybindings[id])` and act on a match.
3. If an icon button performs the same action, pass `keybinding="<id>"` to its `IconButton` or `IconTextButton` so its hover name shows the shortcut. A toolbar command button gets it from `keybindingForCommand` in `app/src/commandKeybindings.ts`, which also feeds the command palette's hints.
4. If a right-click menu has a row for the same action, give the row `keybinding: '<id>'`; `app/src/ui/ContextMenu.tsx` resolves it to the current keys. `app/src/ui/menuKeybindings.test.ts` fails on a row that reads like a keybinding and names none.

### Shortcut hints in hover names

`IconButton` and `IconTextButton` take `keybinding?: KeybindingId` and render it as the attribute `data-tooltip-keybinding`, carrying the id, never a combo.
`TooltipHost` (`app/src/ui/TooltipHost.tsx`) reads that attribute next to `data-tooltip` when it opens, resolves the id against the live `settings.keybindings` through `tooltipContent` (`app/src/ui/tooltipContent.ts`), and renders the label followed by a muted `Kbd`.
An element with only the keybinding attribute still opens a bubble holding the shortcut alone.

Both the catalog and the matcher are pure; `app/src/keybindings.test.ts` holds the canonical examples.

Source: `core/src/keybindings.ts`, `app/src/keybindings.ts`, `app/src/keybindings.test.ts`, `app/src/ui/widgetKeys.ts`, `app/src/keybindingCoverage.test.ts`, `core/src/schema/settingsSchema.ts`, `app/src/editor/settingsComplete.ts`, `app/src/editor/settingsKeymap.ts`, `app/src/App.tsx`, `app/src/Editor.tsx`, `app/src/ui/TooltipHost.tsx`, `app/src/ui/tooltipContent.ts`, `app/src/commandKeybindings.ts`, `app/src/tabRouter.ts`, `app/src/ui/TabScope.tsx`, `app/src/ui/tabScopeContext.ts`, `app/src/ui/focusStops.ts`
