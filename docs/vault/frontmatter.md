# Frontmatter and properties

Frontmatter is the YAML block at the top of a note that holds its properties: tags, an icon, a status, a due date.
Bismuth reads it for the graph, for Bases queries and for editor autocomplete, edits one key at a time without reformatting the rest, and lets a vault declare a type for each key.
Read this page to write frontmatter, set it from the CLI, declare property types, or hold a folder of notes to a named schema; images, PDFs and epubs keep theirs in a [companion note](#companion-notes-frontmatter-for-binary-files-imagespdfs).

```markdown
---
status: in-progress
rating: 4
due: 2026-06-01
tags: [book, fiction]
icon: BookOpen
---
# Gamma
Body text with an inline #reading tag.
```

And a type declaration for those keys, in the vault's `.settings`:

```yaml
properties:
  rating:
    type: number
    min: 0
    max: 5
  status:
    type:
      enum: [draft, in-progress, done]
  due: date
  tags:
    type:
      list: string
```

## How do I write frontmatter?

The block must start at the first character of the file, open with a line containing only `---`, and end at the next line containing only `---`. Text before the opening fence means the note has no frontmatter. A missing closing fence also means none.

| YAML | Value in Bismuth |
|---|---|
| `key: value` | string |
| `key: 42` | number |
| `key: true` | boolean |
| `key: [a, b]` or a block list | list of strings |
| `key:` with nested keys | object |
| `key: 2026-06-01` | string (dates stay text) |

If the YAML does not parse (duplicate keys, a stray `:`), Bismuth treats the properties as empty. The note stays in the vault, its body links and tags still count, and the editor stops reporting schema problems for that block until you fix the syntax. Nothing is rewritten. A property write to a block that does not parse, or is not a map, is refused with `PARSE_ERROR` naming the line, and the note is left as it was.

### Which keys does Bismuth give meaning to?

| Key | Effect |
|---|---|
| `tags` | A list or a comma-separated string. Each tag becomes a graph tag node. See [Wikilinks and tags](wikilinks-tags.md#which-tag-forms-are-supported). |
| `icon` | The note's sidebar icon: a Phosphor icon name or an emoji. A Lucide name works when Phosphor spells it the same or Bismuth has an alias for it. |
| `aliases`, `cssclasses` | Declared as string lists, so the editor does not flag them as unknown. |
| `theme` | The theme this file shows in, by name: `chalkboard`, `paper` or a custom one. See [Give one file its own theme](../settings/themes.md#give-one-file-its-own-theme). |
| `spellcheck` | `false` hides the note's red spelling squiggles; `true` checks the note even when `editor.spellcheck` is off. See [Turn off spell check in one note](#turn-off-spell-check-in-one-note). |
| `page-width` | How wide the note's text column is: `wide`, `full` or a number of pixels. See [Set how wide a note is](#set-how-wide-a-note-is). |
| `visibility` | `chat-only` or `hidden` limits what the daemon and chat can read. See [Visibility controls](visibility.md). |
| `type: base` | Makes the note a base. See [Bases overview](../bases/overview.md). |
| `schema` | Names the [named schemas](#hold-notes-to-a-named-schema) the note follows: one name, a comma-separated string or a list. |

Every other key is yours. It is available in Bases as `note.<key>`; declare it under `properties:` (below) to get autocomplete and lint for it.

## Turn off spell check in one note

Set `spellcheck: false` in a note's frontmatter and the editor stops drawing red spelling squiggles in that note; every other note keeps them.

```yaml
---
spellcheck: false
---
```

- From the editor, right-click a red-underlined word and pick **Spell check off for this note**, which writes the key for you.
- From the CLI, run `bismuth prop set "notes/Krebs cycle.md" spellcheck false`.
- `spellcheck: true` checks the note even when `editor.spellcheck` is off in `.settings`. Delete the key to follow `editor.spellcheck` again.
- The key covers spelling only: grammar lines follow `editor.grammarCheck`.
- A value that is not a boolean (`spellcheck: off`, `spellcheck: "no"`) is underlined as `expected true or false`, and until it is fixed the note follows `editor.spellcheck`.

## Set how wide a note is

Set `page-width` in a note's frontmatter to change the width of its text column in the editor; every other note keeps the ordinary reading width.

```yaml
---
page-width: wide
---
```

| Value | Column width |
|---|---|
| `wide` | 1080px, room for three columns of tables and gauges. |
| `full` | The whole pane. |
| a number, such as `900` or `900px` | That many pixels, at least 320. |

Any other value leaves the ordinary width.

## How do I set or delete a property from the CLI?

Use `bismuth prop set <file> <key> <value>` and `bismuth prop delete <file> <key>`. The value is parsed as JSON and falls back to the raw string, so numbers, booleans and arrays need no special quoting.

```bash
bismuth prop set "reading/Gamma.md" status done
bismuth prop set "reading/Gamma.md" tags '["book","fiction"]'
bismuth prop delete "reading/Gamma.md" status
```

Both commands return `{ "ok": true, "path": "<note that was written>" }`.
Setting a key that does not exist appends it after the other keys.
Setting an existing key keeps its position, its quoting and the style of any list.
Deleting a key removes only that line; deleting the last key removes the whole `---` block.
Deleting a key that is not there leaves the file unchanged.
Both fail with `ENOENT` if the note does not exist.

The app uses the same logic through `POST /set-property` and `POST /delete-property`, which answer `404 note not found` for a missing note instead of creating one.

## How do I declare property types?

A `properties:` map in `.settings` declares the type of each frontmatter key vault-wide. The declaration drives editor autocomplete (key and value suggestions) and lint squiggles; it does not change how Bases compares values. Each entry is either a bare type name or an object.

```yaml
properties:
  due: date                 # shorthand for { type: date }
  mood:
    type:
      enum: [calm, tense]
      caseInsensitive: true
    doc: "How the entry felt"
```

Object entries accept `type` (required), `required`, `default`, `doc`, `min` and `max`.
`default` and `doc` are stored with the declaration and returned by `GET /schema`.
`min` and `max` apply to numbers and only produce warnings.

| Type | Accepts | Lint result when wrong |
|---|---|---|
| `string` | any value | never flagged |
| `number` | a number | error |
| `boolean` | `true` or `false` | error |
| `date` | `YYYY-MM-DD` that is a real calendar date (`2026-02-30` fails) | error |
| `datetime` | an ISO-8601 string | error |
| `file` | a note path or `[[WikiLink]]` | warning `not found in vault` if no such note |
| `icon` | any string | never flagged |
| `{ enum: [...] }` | one of the listed values | error, with up to 3 nearest suggestions |
| `{ list: <type> }` | a list whose items match; a comma-separated string counts as a list | error on the first bad item |
| `{ fields: { key: type } }` | an object whose nested keys match | error on the first bad field |

An empty value (`null`) is always valid. An enum with `caseInsensitive: true` compares without case but keeps your configured casing in suggestions.

Two declarations fall back to `string` without an error: an unknown type name (`type: url`) and `type: keybind`, which is reserved for the settings file's own keybindings.
The registry silently reading a typo as `string` is the main reason a declared type seems to do nothing, so check the spelling first.

### What do the built-in properties look like?

`tags`, `aliases` and `cssclasses` are string lists, `icon` is an icon, `spellcheck` is a boolean and `page-width` is `wide`, `full` or a number, with no declaration needed. An entry of your own with the same name overrides the built-in one. A [saved web page](web-clips.md) also knows `title`, `source`, `author`, `site`, `published` and `saved`.

### How severe are the lint diagnostics?

The same validator checks note frontmatter and the `.settings` file, with different severities.

| Situation | In a note | In `.settings` |
|---|---|---|
| Key not in the registry | info | warning |
| Missing `required` key from a [named schema](#hold-notes-to-a-named-schema) | error | error |
| Wrong type | error | error |
| Number outside `min`/`max` | warning | warning |

### What does autocomplete offer?

Typing in frontmatter suggests the keys the note's schemas declare that start with what you typed, and completes values for booleans (`true`, `false`) and enums, including enums inside a list. Open-ended types (`string`, `number`, `date`, `file`, `icon`) suggest nothing.

## Hold notes to a named schema

A named schema is a property set declared once under `schemas:` in `.settings` and applied to a folder of notes or to one note.
Bind a schema to a folder with `folderSchemas:` in `.settings`; every note under that folder, at any depth, follows it.
Opt one note in with a `schema:` key in its frontmatter.

```yaml
# .settings
schemas:
  book:
    author:
      type: string
      required: true
    rating:
      type: number
      min: 0
      max: 5
  review:
    verdict:
      type:
        enum: [yes, no]
folderSchemas:
  Reading/Books: book
  Reading/Books/Fiction: [book, review]
```

```markdown
---
schema: review
verdict: yes
---
```

Each schema's entries use the same forms as `properties:` (a bare type name or an object with `type`, `required`, `default`, `doc`, `min` and `max`).
A `folderSchemas:` value is one schema name or a list; a leading `./` and leading or trailing slashes on the folder path are ignored.
A note follows, in order: the vault-wide `properties:`, the schemas bound to each enclosing folder from the outermost to the innermost, then the names in its own `schema:` key.
When two of them declare the same key, the later one wins.

A named schema's `required` keys are enforced: a note missing one gets an error on its first frontmatter line, or on its first line when it has no frontmatter block.
A `required` flag in the vault-wide `properties:` stays ignored in notes, because it would ask every note in the vault for the key.
A base note (`type: base`) follows no named schema, since its frontmatter is the base's configuration.
A daemon cron file (`.daemon/crons/<name>.md`) follows the [cron keys](../daemon/crons-and-processes.md#cron-keys) alone, with no vault-wide properties and no named schema.

The `schema:` key completes from the declared schema names, and a name that is not declared is an error with the nearest names as fixes.
A `folderSchemas:` entry that names an undeclared schema binds nothing; the `.settings` editor marks it with a warning.
A folder renamed or moved in the app, or with `bismuth move`, takes its `folderSchemas:` key along. One moved outside Bismuth, such as in Finder, follows its schema again once you update the path.

### Check notes against their schemas from the CLI

Run `bismuth prop check` on a note, a folder, or with no argument for the whole vault.
It prints the notes that break their schema and exits `1` when any of them has an error.

```bash
bismuth prop check Reading/Books
```

```json
{"ok":false,"checked":3,"problems":[{"path":"Reading/Books/Bad.md","schemas":["book"],"diagnostics":[{"key":"author","severity":"error","message":"missing required property: author"}]}]}
```

`bismuth prop schema <file>` prints which schemas a note follows (each with `source` `folder` or `note`) and the merged property map it is checked against.
Unknown keys, which the editor reports as info, are left out of `prop check`.

## How does frontmatter feed Bases?

Every note is one row in Bases, and the parsed frontmatter is the row's `note` namespace: `note.status`, `note.rating`, `note.due`.
The values are used as parsed, with no coercion from the property registry, so a `rating` stored as the string `"4"` compares as a string.
`file.tags` is separate: it merges the frontmatter `tags` with inline `#tags`, without the leading `#`.
See [Bases properties](../bases/properties.md) for the `file` namespace and property declarations inside a base.

## Companion notes: frontmatter for binary files (images/PDFs)

An image or PDF has no markdown file of its own, so its tags and properties live in a hidden companion note named `<file>.<ext>.md` beside it: `photo.png` has `photo.png.md`, and `paper.pdf` has `paper.pdf.md`.
The companion is an ordinary note.
Its frontmatter uses all the rules above, its `tags` feed the same tag graph and Bases queries, and it gets its own graph node labelled with the binary's file name (`photo.png`).
Ink annotations are separate and live in `<file>.<ext>.draw`.
An `.epub` file gets a companion too: `book.epub` has `book.epub.md`, which holds the book's tags and, as its transcript, the text of every chapter (`transcribed: epub`). The companion is written when the book first opens, not on the first tag edit, and `book.epub.draw` holds its bookmarks. See [Read an epub](../bases/views/book.md#read-an-epub).

### Tag an image or PDF from the CLI or an agent

Run `bismuth prop set` on the binary. It writes to the companion and creates the companion if it does not exist.

```bash
bismuth prop set "Papers/paper.pdf" tags '["reading"]' --vault ~/vault
```

The result is `{ "ok": true, "path": "Papers/paper.pdf.md" }`. `bismuth prop delete` on a binary whose companion does not exist returns `{ "ok": true }` and writes nothing. Both commands fail with `ENOENT` when the binary itself is missing, so a typo in the file name cannot create a stray note.

Never create a separate `<name>.md` that only embeds the binary (`![[paper.pdf]]`) to hold its tags. That makes a second, unrelated note; the app never associates it with the binary. The MCP server's instructions say the same, so an agent sees it before its first tool call.

### How the app treats a companion note

- Created on first edit. Opening an image or PDF creates nothing. The companion is written when you edit the tags strip under the preview's header or type a scratch note, never before.
- Folds to one line. The chevron beside the tags strip collapses it to a single row that previews its properties between the fences, such as `--- tags: trip, 2026 // source: phone ---`. Empty properties are left out, a preview too long for the row ends in `…`, and a strip with nothing set shows `--- … ---`.
- Hidden in the tree. The sidebar hides `<file>.md` while `<file>` is present. The companion still exists on disk and still appears in the graph, search and Bases.
- Opening it opens the binary. A graph click, the Cmd+O switcher, a wikilink, a Bases card or app control that targets the companion opens the binary's preview tab instead, with the tags strip below its header.
- An orphan is a normal note. If the binary is deleted outside the app, the companion shows in the tree and opens as itself.
- Moves and deletes travel together. Moving, trashing or restoring the binary carries the companion and the drawing sidecar with it.
- Hand-written text is kept. You can write a body below the frontmatter. Tag edits keep it untouched.
- Outside edits show live. When the daemon, the CLI or another pane writes the companion while its image or PDF is open, the tags strip and scratch notes update in place. Edits you have not saved yet are kept, and a save that meets a newer version on disk reloads it and says so.

### What are scratch-note blocks?

Typed notes you place on a PDF's or image's scratch paper are stored in the companion's body, one region per non-blank block. Text you wrote by hand stays first and is never changed.

```markdown
Anything you wrote by hand stays here, untouched.

<!-- scratch id=k3f9 p=3 x=842 y=412 w=300 -->
**why?** see [[Lecture 7]]
<!-- /scratch -->
```

`p` is the 1-based page, `x` and `y` are the position and `w` the width in the 816 by 1056 page space that ink uses.
A marker that is malformed or has no closing marker is never treated as a block, so editing the companion by hand cannot lose text.
The blocks are searchable text, and their wikilinks and tags reach the graph like any note's.
Placing and editing blocks is covered in [Drawing](../drawing/overview.md).

## How it works

### Parsing and editing

`core/src/frontmatter.ts` owns both directions.
`parseFrontmatter(md)` returns `{ data, body }` using `FRONTMATTER_REGEX` (`/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/`), which handles `\n` and `\r\n` and consumes the newline after the closing fence.
A YAML parse failure is caught and `data` becomes `{}`.
The body is never altered.

`setFrontmatterKey` and `deleteFrontmatterKey` take and return a markdown string and never touch the file system.
Both go through `mutateFrontmatter`, which edits the AST with the `yaml` Document API so key order, quoting, comments and flow versus block lists survive.
It writes with `lineWidth: 0` (no folding, because the daemon's cron and process parser is line-based) and `flowCollectionPadding: false` (`[a, b]`, not `[ a, b ]`).
`setFrontmatterKey` and `deleteFrontmatterKey` throw `PARSE_ERROR`, before anything changes, on a block that does not parse or is not a map. Parsing runs at the `error` log level, so a collection key such as `{{date}}` prints no warning.
`parseFrontmatter` reads malformed, list or scalar frontmatter as `{}`.
`setFrontmatterKey` on a note without frontmatter prepends a fresh block.

### Property registry

`getVaultSchema(vault)` in `core/src/settings.ts` returns `BUILTIN_PROPERTIES` overridden by `loadRegistry(settings.properties)`, and `GET /schema` serves it.
`loadRegistry` in `core/src/schema/registry.ts` accepts a bare type string or an object, unwraps nested `type` keys, and parses `enum`, `list` and `fields` forms.
The recognised scalar names are `SCALAR_PROPERTY_TYPES`; anything else becomes `string`.

`core/src/schema/namedSchemas.ts` resolves a note's effective schema.
`loadSchemaSet` parses `properties`, `schemas` and `folderSchemas` into a `PropertySchemaSet`, `appliedSchemas` lists the schemas a path and its frontmatter pick up, and `resolveNoteSchema` merges them, strips `required` from the vault registry and adds the `schema` key as a list of declared names.
`getPropertySchemaSet(vault)` in `core/src/settings.ts` reads it for `GET /property-schemas` and the `prop schema` and `prop check` commands in `cli/src/commands/prop.ts`.
`app/src/propertyRegistry.ts` holds the set in a signal; `noteSchemaForText` resolves the open note from its live text for the editor's lint, autocomplete and date picker, and `rowSchema` gives Bases' typed cell editors a note row's own schema.

`validateDocument(parsed, schema, { mode })` in `core/src/schema/validate.ts` produces the diagnostics, with `mode` either `frontmatter` or `settings`.
A missing `required` key is an error in both modes; in `settings` mode it also flags `folderSchemas` entries naming an undeclared schema.
`app/src/editor/yamlSchema.ts` maps them to editor ranges and calls it with a `resolveLink` callback for `file` properties.
Open-map sections (an object with empty `fields`, such as `properties` and `folderIcons`) are never recursed into.
`keySuggestions` and `valueSuggestions` in `core/src/schema/suggest.ts` back autocomplete.

The `list` type accepts a comma-separated string through `parseList` in `core/src/schema/coerce.ts`, which splits on commas only, never on whitespace. `normalizeTag` strips one leading `#`.

### Bases rows

`core/src/basesData.ts` builds one `Row` per note: `{ file: fileMeta(...), note: data, formula: {} }`, where `data` is the raw `parseFrontmatter` result and `file.tags` comes from `extractTags(data, body)`.

### Companion notes

`core/src/fileKinds.ts` defines `isCompanionable`, `companionPathFor` and `binaryForCompanion`.
`cli/src/commands/prop.ts` routes `prop set` and `prop delete` at the companion whenever the file is companionable.
`app/src/preview/companionDoc.ts` (`shouldWriteCompanionDoc`, `splitCompanion`, `joinCompanion`) decides when to write and keeps the hand-written body.
`app/src/preview/CompanionFrontmatter.tsx` is the tags strip; folded, it renders `FoldedFence.tsx` with the one-line preview from `summarizeFrontmatter` (`app/src/preview/frontmatterSummary.ts`).
`app/src/preview/createCompanionStore.ts` is the one store behind both the strip and every scratch block, so a save from either cannot drop the other's content.
`core/src/scratchNotes.ts` parses and serializes the scratch regions.
`resolveCompanionTarget` in `app/src/App.tsx`, shared by `openFile` and `openTool`, swaps a companion path for its binary when the sidebar still lists that binary.
`listTree` in `core/src/files.ts` does the hiding.

Source: `core/src/frontmatter.ts`, `core/src/schema/registry.ts`, `core/src/schema/namedSchemas.ts`, `core/src/schema/cronSchema.ts`, `app/src/propertyRegistry.ts`, `core/src/schema/validate.ts`, `core/src/schema/suggest.ts`, `core/src/schema/coerce.ts`, `core/src/schema/types.ts`, `core/src/settings.ts`, `core/src/basesData.ts`, `core/src/fileKinds.ts`, `core/src/scratchNotes.ts`, `core/src/routes/vault.ts`, `cli/src/commands/prop.ts`, `app/src/editor/yamlSchema.ts`, `app/src/editor/noteSpellcheck.ts`, `app/src/editor/harper.ts`, `app/src/preview/companionDoc.ts`, `app/src/preview/createCompanionStore.ts`, `app/src/preview/frontmatterSummary.ts`, `app/src/App.tsx`
