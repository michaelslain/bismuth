# Spell check

A misspelled word has a wavy red line under it, in notes and in the other fields where you write prose. Right-click the word to fix it:

| Row | What it does |
|---|---|
| `→ received` | Puts that word in its place. There is one row for each suggestion. |
| `Add to dictionary` | Keeps the word as correct everywhere, in any case. |
| `Ignore` | Takes the line off this one use of the word. |

The check runs on your device, and the text is sent nowhere. To have the ai proofread a whole note overnight, tag it for the [grammar check cron](../daemon/crons-and-processes.md#mark-a-note-for-the-grammar-check).

## Turn spell check on or off

`editor.spellcheck` in `.settings` turns the red lines on or off, in notes and fields alike. `editor.grammarCheck` does the same for grammar and style, which have a blue line. Both are in the [settings reference](../settings/reference.md#editor).

One note can have its own answer: see [turn off spell check in one note](../vault/frontmatter.md#turn-off-spell-check-in-one-note). A comment in the note and a kanban card that shows its body follow it too.

## Which fields are spell checked

Fields that hold prose are checked: a chat message, a comment, a card's title and text, a flashcard, a task, a calendar event's title and description, an inbox reply, a jotted thought and a feedback message.

Fields that hold anything else are not: a file or column name, a path, a link, a location, tags, a search, a limit or code. Inside a field that is checked, a path, a web or email address, a file name, `[[note]]`, `#tag`, `@file`, `~memory` and `/command` are left alone, and so is quoted text.

Text inside a rendered table's cells has no lines, in a note or a message.

## Remove a word from your dictionary

Run **Edit custom dictionary…** from the command palette. It lists the words you added; a word you remove is marked again in every open note and field.

## How it works

`editor/harper.ts` runs Harper (`harper.js`, WASM in a worker) and holds the one linter of a window. `checkText` gives the marks of any text with their fixes; `checkField` adds the settings and leaves out words inside an address (`editor/address.ts`). Each kind of field draws the marks its own way:

| Field | Checked by |
|---|---|
| A note | `harperSpellcheck` |
| A CodeMirror field (`ui/MarkdownField`, `chat/ChatComposer`, `bases/CardEditor`) | `fieldSpellcheck` |
| An `<input>` or `<textarea>` (`ui/TextInput` with `checkSpelling`) | `watchInputSpelling` in `editor/inputSpelling.ts`, which measures the words on a hidden copy and paints the lines as the field's background |
| The rich-text field (`ui/MilkdownField`) | `spellingPlugin` in `milkdown/spelling.ts`, as ProseMirror decorations |

`checkSpelling` is off unless a caller passes it, and every field turns the browser's own spell check off. `editor/squiggle.ts` draws the line for all of them. The menu is the app's right-click menu: `editorContextMenu` in a CodeMirror field, `openSpellingMenu` in the others. Off a mark, the chat box, a card's note and the plain fields keep the system's menu.

A plain field is checked while it is in view. While a menu is open its keys belong to it (`isMenuKey` in `ui/menuKeys.ts`), so picking a fix with `Enter` types nothing.

`onRecheck` tells every field to check again when the dictionary, an ignored mark or a setting changes. The dictionary is in `localStorage`, so a `storage` event carries a word added in one window to the others, such as the [jot panel](../overview/bismuth-jots.md).

Source: `app/src/editor/harper.ts`, `app/src/editor/harperStore.ts`, `app/src/editor/address.ts`, `app/src/editor/squiggle.ts`, `app/src/editor/inputSpelling.ts`, `app/src/editor/spellingMenu.ts`, `app/src/milkdown/spelling.ts`, `app/src/ui/TextInput.tsx`, `app/src/ui/menuKeys.ts`, `app/src/editor/noteSpellcheck.ts`, `app/src/EditDictionaryModal.tsx`
