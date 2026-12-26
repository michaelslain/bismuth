// core/src/keybindings.ts
// The keybinding catalog: pure metadata for every global, app-level keyboard
// shortcut. Lives in core (no frontend imports) so the settings schema can
// derive the `keybindings` section from it, and the frontend can match a
// KeyboardEvent against each id (see app/src/keybindings.ts + App.tsx). Single
// source of truth for keybinding ids AND their default combos — App.tsx reads
// settings.keybindings.<id>, never a hardcoded combo.
//
// Combo syntax (see app/src/keybindings.ts for the matcher):
//   "Mod"   — the portable default: Cmd on macOS / Ctrl elsewhere (matches metaKey OR ctrlKey)
//   "Ctrl"/"Control" — EXACT: requires ctrlKey, independent of Mod
//   "Cmd"/"Command"/"Meta"/"Super" — EXACT: requires metaKey, independent of Mod
//   "Alt"   — Option/Alt;  "Shift" — Shift
//   final token is the key, e.g. "P", "D", "=", "`", "ArrowLeft"
//   comma-separate alternatives (ANY one matching fires): "Mod+`, Mod+J"
// Matching is EXACT on modifiers, so "Mod+D" (split-right) and "Mod+Shift+D" (split-down) never
// collide — and the same exactness holds for Ctrl/Meta, which is what lets open-completion's
// "Ctrl+Space, Alt+Space, Mod+Shift+Space" pin the physical Ctrl key to dodge the macOS input-source
// switcher instead of folding into the portable Mod.
// SPELLING TRAP: a bare shifted character never fires — Shift is matched EXACTLY, so an event
// carrying shiftKey never matches a combo whose key token is the shifted character itself. Write
// "Shift+=", "Shift+-", "Shift+Z" (or the alias "Plus"), never a bare "+", "_", or a shifted "Z".

export interface KeybindingSpec {
    /** Stable id; the YAML key under `keybindings:` and the lookup App.tsx uses. */
    id: string
    /** Human label (for docs / a future shortcuts cheat-sheet). */
    label: string
    /** Default combo string, equal to the value previously hardcoded in App.tsx. */
    default: string
    /** One-line doc surfaced by settings autocomplete + the parity test. */
    doc: string
}

export const KEYBINDING_CATALOG = [
    {
        id: 'find',
        label: 'Find in note',
        default: 'Mod+F',
        doc: 'Open the in-note find bar in the focused editor (searches the current note).',
    },
    {
        id: 'command-palette',
        label: 'Toggle command palette',
        default: 'Mod+P',
        doc: 'Open/close the command palette.',
    },
    {
        id: 'quick-ask',
        label: 'Ask the daemon',
        default: 'Mod+K',
        doc: 'Open the chat in a popover beside the caret (or at the top of a non-note pane); the same note reopens the same conversation.',
    },
    {
        id: 'quick-switcher',
        label: 'Toggle quick switcher',
        default: 'Mod+O',
        doc: 'Open/close the quick file switcher.',
    },
    {
        id: 'terminal',
        label: 'Open terminal',
        default: 'Mod+`, Mod+J',
        doc: 'Open a terminal tab (comma-separated alternatives allowed).',
    },
    {
        id: 'toggle-draw-mode',
        label: 'Toggle draw mode',
        default: 'Mod+Shift+I',
        doc: 'Toggle ink/draw mode in the focused note editor — draw freehand over the note (Escape also exits). Mnemonic: Ink. On Linux/Windows Ctrl+Shift+I collides with browser devtools — rebind if needed.',
    },
    {
        id: 'highlight-text',
        label: 'Highlight text',
        default: 'Mod+Shift+H',
        doc: "In an open PDF, press the bar's highlight button: highlight the selected text, or with nothing selected wait for the next selection; pressed again while waiting, cancel. In a book's text (a PDF read as text, or an epub), mark the selected words, or unmark them inside a highlight.",
    },
    {
        id: 'split-right',
        label: 'Split pane right',
        default: 'Mod+D',
        doc: 'Split the focused pane into a new pane to the right.',
    },
    {
        id: 'split-down',
        label: 'Split pane down',
        default: 'Mod+Shift+D',
        doc: 'Split the focused pane into a new pane below.',
    },
    {
        id: 'equalize-panes',
        label: 'Equalize panes',
        default: 'Mod+Alt+=',
        doc: 'Reset all split panes to equal sizes.',
    },
    {
        id: 'close-pane',
        label: 'Close pane',
        default: 'Mod+W',
        doc: "Close the focused pane (closes the whole tab when it's the last pane).",
    },
    {
        id: 'new-tab',
        label: 'New tab',
        default: 'Mod+T',
        doc: 'Open a new tab (the Knowledge Graph home).',
    },
    {
        id: 'reopen-tab',
        label: 'Reopen closed tab',
        default: 'Mod+Shift+T',
        doc: 'Reopen what closed last: a tab with its layout, or a pane back into its split.',
    },
    {
        id: 'new-window',
        label: 'New window',
        default: 'Mod+N',
        doc: 'Open the current vault in a new window (File > New window).',
    },
    {
        id: 'open-folder',
        label: 'Open folder',
        default: 'Mod+Shift+O',
        doc: 'Open another folder as its own vault in a new window (File > Open folder…). Shift+O because Mod+O is the quick switcher.',
    },
    {
        id: 'export',
        label: 'Export',
        default: 'Mod+Shift+P',
        doc: 'Export the focused note, base, sheet or drawing (File > Export…). Shift+P because Mod+P is the command palette.',
    },
    {
        id: 'history-back',
        label: 'Back',
        default: 'Mod+[',
        doc: "Go back in the focused pane's navigation history.",
    },
    {
        id: 'history-forward',
        label: 'Forward',
        default: 'Mod+]',
        doc: "Go forward in the focused pane's navigation history.",
    },
    {
        id: 'focus-pane-left',
        label: 'Focus pane left',
        default: 'Mod+Alt+ArrowLeft',
        doc: 'Move focus to the pane on the left.',
    },
    {
        id: 'focus-pane-right',
        label: 'Focus pane right',
        default: 'Mod+Alt+ArrowRight',
        doc: 'Move focus to the pane on the right.',
    },
    {
        id: 'focus-pane-up',
        label: 'Focus pane up',
        default: 'Mod+Alt+ArrowUp',
        doc: 'Move focus to the pane above.',
    },
    {
        id: 'focus-pane-down',
        label: 'Focus pane down',
        default: 'Mod+Alt+ArrowDown',
        doc: 'Move focus to the pane below.',
    },
    {
        id: 'new-chat',
        label: 'New chat',
        default: 'Mod+Shift+C',
        doc: 'Open a new chat session in its own tab.',
    },
    {
        id: 'insert-template',
        label: 'Insert template',
        default: 'Alt+T',
        doc: 'Open the template-insertion palette (ignored while typing in a form field).',
    },
    {
        id: 'toggle-sidebar',
        label: 'Toggle sidebar',
        default: 'Alt+S',
        doc: 'Show/hide the left sidebar (ignored while typing in a form field).',
    },
    {
        id: 'toggle-tab-rail',
        label: 'Toggle tab rail',
        default: 'Alt+Shift+S',
        doc: "Pin the right tab rail open, or let it go back to expanding only on hover (ignored while typing in a form field). Deliberately the left sidebar's Alt+S plus Shift — the two are the same gesture on the app's two edges.",
    },
    {
        id: 'zoom-in',
        label: 'Zoom in',
        default: 'Mod+=, Mod+Shift+=',
        doc: 'Increase the whole app\'s UI zoom one step. Mod+Shift+= covers keyboards where the labeled "+" requires Shift.',
    },
    {
        id: 'zoom-out',
        label: 'Zoom out',
        default: 'Mod+-',
        doc: "Decrease the whole app's UI zoom one step.",
    },
    {
        id: 'zoom-reset',
        label: 'Reset zoom',
        default: 'Mod+0',
        doc: "Reset the whole app's UI zoom to 100%.",
    },
    {
        id: 'open-completion',
        label: 'Open autocomplete',
        default: 'Ctrl+Space, Alt+Space, Mod+Shift+Space',
        doc: 'Open the autocomplete popup (wikilinks, tags, mentions, settings keys) in the focused editor or composer. Alt+Space and Mod+Shift+Space are fallbacks because Ctrl+Space is taken by the macOS input-source switcher whenever more than one input source is enabled.',
    },
    {
        id: 'accept-completion',
        label: 'Accept autocomplete suggestion',
        default: 'Tab',
        doc: 'Accept the highlighted suggestion in an open autocomplete popup. Tab is rebindable; Enter also accepts, and that binding is fixed rather than rebindable.',
    },
    {
        id: 'indent',
        label: 'Indent',
        default: 'Tab',
        doc: 'Indent the current line or selection one level (runs only when no autocomplete popup is open to accept instead).',
    },
    {
        id: 'outdent',
        label: 'Outdent',
        default: 'Shift+Tab',
        doc: 'Outdent the current line or selection one level.',
    },
    {
        id: 'math-next-field',
        label: 'Next math field',
        default: 'Tab',
        doc: 'With the caret inside a formula, move to its next place to fill in: the next {…}, the next matrix cell, then past the closing $. Anywhere else the key falls through to Indent.',
    },
    {
        id: 'math-previous-field',
        label: 'Previous math field',
        default: 'Shift+Tab',
        doc: 'With the caret inside a formula, move to its previous place to fill in, then before the opening $. Anywhere else the key falls through to Outdent.',
    },
    {
        id: 'toggle-bold',
        label: 'Toggle bold',
        default: 'Mod+B',
        doc: 'Toggle bold on the current selection.',
    },
    {
        id: 'toggle-italic',
        label: 'Toggle italic',
        default: 'Mod+I',
        doc: 'Toggle italic on the current selection.',
    },
    {
        id: 'chat-send',
        label: 'Send chat message',
        default: 'Enter, Mod+Enter',
        doc: 'Send the current chat message. Mod+Enter is included because it sent before this became rebindable.',
    },
    {
        id: 'chat-stop',
        label: 'Stop chat response',
        default: 'Escape',
        doc: 'Stop the chat reply currently streaming.',
    },
    {
        id: 'chat-history-prev',
        label: 'Recall previous chat message',
        default: 'ArrowUp',
        doc: 'Recall the previously sent message into the composer, from the first visual line of the draft.',
    },
    {
        id: 'chat-history-next',
        label: 'Recall next chat message',
        default: 'ArrowDown',
        doc: 'Step forward through recalled chat messages, from the last visual line of the draft.',
    },
    {
        id: 'chat-history-delete',
        label: 'Delete chat from history',
        default: 'Delete, Backspace',
        doc: 'In the chat history dialog, ask to delete the chat the arrow keys have reached (a confirmation always follows).',
    },
    {
        id: 'chat-cycle-agent',
        label: 'Cycle chat agent',
        default: 'Shift+Tab',
        doc: "In the chat composer, switch to the backend's next agent (opencode's build, plan and your own primary agents), wrapping. With a backend that has no agents, Shift+Tab moves focus as usual.",
    },
    {
        id: 'undo-delete',
        label: 'Undo file-tree delete or move',
        default: 'Mod+Z',
        doc: 'Undo the most recent delete or drag in the file tree: the file or folder comes back from the trash, or moves back to where it was.',
    },
    {
        id: 'delete-selection',
        label: 'Delete selected file',
        default: 'Delete, Backspace, Mod+Delete, Mod+Backspace',
        doc: 'Delete the selected file or folder in the file tree (moves it to trash; undoable). Mod+Delete/Mod+Backspace are included because that is the platform "move to trash" gesture, and the pre-catalog handler ignored modifiers entirely.',
    },
    {
        id: 'flashcard-flip',
        label: 'Reveal flashcard answer',
        default: 'Space',
        doc: 'Reveal the current flashcard\'s answer under its question.',
    },
    {
        id: 'flashcard-again',
        label: 'Grade flashcard again',
        default: '0, `',
        doc: 'Grade the current flashcard Again (forgotten) and advance to the next one.',
    },
    {
        id: 'flashcard-hard',
        label: 'Grade flashcard hard',
        default: '1',
        doc: 'Grade the current flashcard Hard and advance to the next one.',
    },
    {
        id: 'flashcard-good',
        label: 'Grade flashcard good',
        default: '2',
        doc: 'Grade the current flashcard Good and advance to the next one.',
    },
    {
        id: 'flashcard-easy',
        label: 'Grade flashcard easy',
        default: '3',
        doc: 'Grade the current flashcard Easy and advance to the next one.',
    },
    {
        id: 'book-next-page',
        label: 'Turn book page forward',
        default: 'ArrowRight',
        doc: 'Turn to the next spread of a book base.',
    },
    {
        id: 'book-prev-page',
        label: 'Turn book page back',
        default: 'ArrowLeft',
        doc: 'Turn back to the previous spread of a book base.',
    },
    {
        id: 'kanban-move-left',
        label: 'Move kanban card left',
        default: 'Alt+ArrowLeft',
        doc: 'Move the focused kanban card to the column on its left, at the same height.',
    },
    {
        id: 'kanban-move-right',
        label: 'Move kanban card right',
        default: 'Alt+ArrowRight',
        doc: 'Move the focused kanban card to the column on its right, at the same height.',
    },
    {
        id: 'kanban-move-up',
        label: 'Move kanban card up',
        default: 'Alt+ArrowUp',
        doc: 'Move the focused kanban card one place up in its column.',
    },
    {
        id: 'kanban-move-down',
        label: 'Move kanban card down',
        default: 'Alt+ArrowDown',
        doc: 'Move the focused kanban card one place down in its column.',
    },
    {
        id: 'graph-reset-view',
        label: 'Reset graph view',
        default: 'Escape',
        doc: 'Reset the knowledge graph camera to its default position and zoom.',
    },
    {
        id: 'graph-focus-node',
        label: 'Focus hovered graph node',
        default: 'Z, Shift+Z',
        doc: 'Focus and center the hovered graph node (resets the view instead when nothing is hovered).',
    },
    {
        id: 'graph-zoom-in',
        label: 'Zoom graph in',
        default: '=, Shift+=, Plus',
        doc: 'Zoom the knowledge graph in one step.',
    },
    {
        id: 'graph-zoom-out',
        label: 'Zoom graph out',
        default: '-, Shift+-',
        doc: 'Zoom the knowledge graph out one step.',
    },
    {
        id: 'ink-undo',
        label: 'Undo ink stroke',
        default: 'Mod+Z',
        doc: 'Undo the last ink stroke on the current drawing surface.',
    },
    {
        id: 'ink-redo',
        label: 'Redo ink stroke',
        default: 'Mod+Shift+Z',
        doc: 'Redo the last undone ink stroke on the current drawing surface.',
    },
    {
        id: 'exit-draw-mode',
        label: 'Exit draw mode',
        default: 'Escape',
        doc: 'Exit ink/draw mode and return to normal editing or reading.',
    },
    {
        id: 'add-comment',
        label: 'Add comment',
        default: 'Mod+Alt+M',
        doc: 'In the focused note editor, open a comment card on the selection (attached to those words) or at the caret (an inline comment).',
    },
    {
        id: 'quick-jot',
        label: 'Open Bismuth Jots',
        default: 'Ctrl+Alt+J',
        doc: 'Open the Bismuth Jots panel from anywhere on the computer while the Bismuth app runs, whichever app is in front; Enter saves the text where the `jot` settings say.',
    },
    {
        id: 'dictate',
        label: 'Dictate',
        default: 'Alt+D',
        doc: 'Start dictation in the focused note: what you say is typed at the caret. The same key stops it, and so does ui-dismiss.',
    },
    {
        id: 'ui-dismiss',
        label: 'Dismiss panel',
        default: 'Escape',
        doc: 'Close or cancel the focused transient panel — a modal, popover, or menu.',
    },
    {
        id: 'ui-confirm',
        label: 'Confirm panel',
        default: 'Enter',
        doc: 'Confirm or accept the focused transient panel — a modal, popover, or menu.',
    },
] as const satisfies readonly KeybindingSpec[]

// The literal union of every catalog id, derived from KEYBINDING_CATALOG itself —
// never hand-listed. This is what lets app/src/settings.ts's Settings['keybindings']
// (and every other keybindings-indexing call site) be checked against the catalog
// at compile time instead of through an `as` cast that would hide a typo'd or
// deleted id as silent `undefined`.
export type KeybindingId = (typeof KEYBINDING_CATALOG)[number]['id']
