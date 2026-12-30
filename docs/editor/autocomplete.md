# Autocomplete

Typing a trigger such as `[[`, `#`, `/` or `:` in a note opens a popup of completions: notes, tags, frontmatter properties, blocks, emoji, task fields and more. Press `Ctrl+Space` to open the popup by hand at any caret position. This page lists every trigger and what it completes, for the note editor, table cells, the chat composer and the `.settings` file.

## Which triggers open a popup?

| You type | Where | It completes |
|---|---|---|
| `[[` | note body, table cell, composer | Note names, then folders; see [Complete wikilinks and headings](#complete-wikilinks-and-headings) |
| `[[Note#` | note body, table cell, composer | The headings of `Note` |
| `#` after a space or at line start | note body, table cell, composer | Existing tags |
| `~` and a letter, after a space, `(` or at line start | note body, composer | Memory notes (3rd brain), needs the daemon enabled |
| `/` as the first thing on a line | note body, table cell | A block to insert: heading, table, code, callout and more |
| `@` after a space or at line start | chat composer only | A vault file or folder, inserted as a wikilink |
| `:` after a space or at line start | note body, table cell, composer | Emoji, by name or keyword |
| `\` and a letter inside `$...$` or `$$` | note body, table cell, composer | LaTeX commands; see [Complete LaTeX commands](#complete-latex-commands) |
| `{{` | note body and frontmatter | Template tokens |
| A key at column 0 in frontmatter | note frontmatter | Property names from the property registry |
| The value of an enum or boolean property, `icon:` or `tags:` in frontmatter | note frontmatter | Allowed values, icon names, or tag lists |
| A keyword on a `- [ ]` task line | note body | Task fields such as `[due ` and `[high]` |
| Inside a `[due `, `[every ` bracket | task line | Dates and recurrence rules |
| A key, `view:`, `where:` or `group:` inside a `query` fence | note body | Query keys, filters and group fields |
| A key or value in `.settings` | the `.settings` file | Setting keys, enum values, icons, keybindings, paths |

`[[`, `#` and `:` are prose triggers. They stay silent inside inline code, fenced code (in a ` ```query ` block, `of: [[` and `from: [[` list the vault's bases, then its notes), and (for `:`) inside an open `$...$` math span, where the same characters are literal.

Press `Tab` or `Enter` to accept the highlighted option and `Escape` to dismiss the popup. `Tab` is the `accept-completion` keybinding and `Ctrl+Space` (or `Mod+Shift+Space`, which avoids the macOS input-source switcher) is `open-completion`; both are rebindable in `.settings`. `Enter` accepting is fixed. See [Keybindings](../settings/keybindings.md).

Either key pressed while the list is still narrowing to what you typed waits for the new list and takes its first row; what you type meanwhile follows it. When nothing is left in the list, the key does what it does without a popup.

The popup stays inside its pane: near the right edge it moves left, near the foot it opens above the line, and in a pane narrower than the list the names and folders are cut short with `…`.

Every source stays silent unless its own trigger matches, so popups rarely overlap. Where triggers could collide, the sources yield to each other: wikilinks give way to heading completion once the link contains a `#` after a real note, and emoji stays quiet inside an open `[[`.

## Complete wikilinks and headings

Typing `[[` opens a list of every note in the vault, showing the note's name with its folder path beside it. Picking one inserts the name and closes the link with `]]`, with the caret after the brackets.

```markdown
[[Proj        ->  [[Project Alpha]]
```

If two notes share a base name, the option inserts the full vault path instead, so the link stays unambiguous: `[[work/Project Alpha]]`.

Folders follow the notes in the list, each shown as its name with a slash (`Books/`) and its parent folder beside it. Picking one inserts the folder's full path with a trailing slash: `[[reading/Books/]]`. In the chat composer the pick also adds the folder to the chat's context. See [folder links](../vault/wikilinks-tags.md#how-does-a-folder-link-work).

Once the link contains a `#` after a name that matches a real note, the popup lists that note's headings instead. Picking one inserts the heading text and closes the link: `[[Project Alpha#Goals]]`. If the part before `#` does not match a note (a note literally named `C# Notes`), the popup stays in note mode so the full name still completes. A link to an unknown note offers no headings.

Wikilink targets resolve by file name first and by path second; see [Wikilinks and tags](../vault/wikilinks-tags.md).

## Reference a memory note

Typing `~` and a letter after a space, a `(` or at the start of a line lists the daemon's memory notes that match. Picking one inserts its slug after the `~`, and the text `~cron-run-preference` stays in the file as written. Clicking a rendered `~slug` opens `<vault>/.daemon/memory/<slug>.md`.

```markdown
as decided in ~cron      ->   as decided in ~cron-run-preference
```

Memory notes exist only while the daemon is enabled for the vault. With the daemon off the list is empty and the popup never opens. The picker is available in the note editor and the chat composer, not in table cells.

A slug starts with a letter, so the other everyday uses of `~` stay plain text and open no popup: `~5 min`, `~/Documents`, `~~strike~~`, a bare `~`, and a `~` glued to a word such as `a~b`.

## Complete tags

Typing `#` after a space or at the start of a line, followed by letters, digits, `_`, `-` or `/`, lists the vault's existing tags. Picking one inserts the name after the `#`. Headings (`# Title`) and mid-word `#` such as `C#` do not trigger it.

```markdown
#prog   ->   #programming
```

The popup stays open while you type nested separators such as `projects/alpha`.

## Complete frontmatter properties

Inside the `---` block at the top of a note, four completions apply. The property registry behind them is the `properties:` section of `.settings`; edit it and the completions update without a reload.

| Where the caret is | Offers | Inserts |
|---|---|---|
| An unindented partial key with no `:` yet | Registered property names starting with what you typed | `name: ` |
| After `key:` where `key` is registered as an enum or a boolean | The allowed values | The value |
| After `icon:` | Icon names, prefix matches first, at most 50 | The name (emoji are also allowed; the list only suggests) |
| After `tags:` | Existing tags, for the segment after the last comma | The tag name |

Typing `ty` on a blank frontmatter line suggests `type` when `type` is registered. If a key is not registered, no values are offered.

## Pick a date for a date property

When the caret sits in the value of a frontmatter property registered as `date` or `datetime`, a small popover opens with a month calendar (plus a typed time for `datetime`, such as `2:30 pm` or `14:30`) and a list of relative dates: today, tomorrow, in a week and the like. Clicking a day picks it; the arrows at the top step a month. `ArrowUp` and `ArrowDown` move through the relative list, `Enter` picks the highlighted entry, and `Escape` dismisses the popover until the caret leaves the property. The calendar starts its weeks on Monday when `calendar.weekStartsOnMonday` is set, and the time follows `calendar.militaryTime`.

A `date` property closes the popover once you pick. A `datetime` property stays open after you set the date so you can enter the time.

## Insert blocks with the slash menu

Typing `/` as the first character of a line, ignoring indentation, a leading `- ` or `1. ` list marker and a task's `[ ]`, opens a menu of blocks. It stays quiet for a slash mid-text (`and/or`, a path, `6/9`) and inside frontmatter and fenced code. Keep typing to narrow the list; the match works on exact label or keyword, then prefix, then subsequence, a label before a keyword at each step, so `tbl` finds Table and `h1` finds Heading 1. A space or any non-word character closes the menu.

On a task line a block goes on the lines under the task, which keeps its checkbox and any words after the `/`. A list, table, code block or math block goes in under the task's text, and every other block starts at the left edge, where the note draws it, below the task's subtasks. A link, an embed and today's date go in the task's words.

| Item | Inserts |
|---|---|
| Heading 1, 2, 3 | `# `, `## `, `### ` |
| Bullet list | `- ` |
| Numbered list | `1. ` |
| To-do | `- [ ] ` |
| Quote | `> ` |
| Callout | `> [!note] ` |
| Table | A starter pipe table |
| Code block | A fenced block |
| Query block | A `query` fence, then offers query keys inside it; offered in a note only |
| Query builder | Opens a visual builder and inserts the finished `query` fence; offered in the note editor only |
| Calendar days | A `query` fence with `days: 3`, offered in a note only, which asks which calendars to show; see [Show a few days of a calendar](../bases/query-block.md#show-a-few-days-of-a-calendar) |
| Template | Opens the [template picker](../templates/syntax.md#how-do-i-insert-a-template); offered in the note editor only |
| Graph block | A `graph` fence; see [The graph block](graph-block.md); offered in a note only |
| Math block | A `$$` block |
| Live graph, Base, Gauges, Large number, Line chart, Tree, Plot, Button | A [page part](page-parts.md); offered in a note only |
| Divider | A blank line and `---` |
| 2 columns, 3 columns, 4 columns | Empty columns [side by side](markdown.md#side-by-side-columns), the caret in the first; not offered in a table cell or the chat box |
| Page break | `<!-- pagebreak -->`, invisible on screen; the PDF export starts a new page there |
| Link to note | `[[]]`, then opens the wikilink popup |
| Note | `![[]]`, then the wikilink popup to pick a note that shows [whole on the page](../vault/attachments.md#put-whole-notes-on-one-page); offered in a note only |
| Embed | `![[]]`, then opens the wikilink popup; offered in a note only |
| Properties | A frontmatter block with `tags: `; offered only at the very start of a note that has no frontmatter yet |
| Today's date | Today as `YYYY-MM-DD` |

The items offered in a note only draw nowhere else, so text fields (comments, events, the chat box, table cells) leave them out.

The divider starts with a blank line on purpose: `---` directly under a paragraph is a setext heading underline, not a rule.

## Mention a file in the chat composer

In the chat composer, `@` after a space or at the start of a line lists every file in the vault, then every folder, ranked by name then path, at most 50. Picking a file inserts `[[Name]] ` and picking a folder inserts `[[path/to/Folder/]] `; either way the pick is added to the chat's context. Files and folders hidden from AI are not listed. The `@` stays literal inside code spans and in email addresses. The note editor and table cells do not offer this popup.

## Complete template tokens

Typing `{{` opens the four template tokens: `{{date}}`, `{{time}}`, `{{title}}` and `{{cursor}}`. It works in the note body and in frontmatter, and in the `fileName` field of a daily-note entry in `.settings`. Picking one replaces the `{{...` you typed with the full token and puts the caret after the closing braces. The popup stays open while you type an offset or format such as `{{date+1d` or `{{date:YYYY`. Token meanings are on [Template tokens and daily notes](../templates/syntax.md).

## Complete LaTeX commands

Inside math, typing `\` and a letter lists LaTeX commands with the symbol each makes: Greek letters, relations, arrows, operators, accents, fonts, brackets and matrices. A command with parts to fill in inserts them with the caret in the first, and `Tab` moves to the next.

```markdown
$\fr     ->   $\frac{}{}$
$\al     ->   $\alpha$
```

Macros from the `editor.mathMacros` setting are offered too. Outside math a `\` opens no popup, and neither does the second backslash of a `\\` line break. See [Write LaTeX in a note](markdown.md#write-latex-in-a-note).

## Insert emoji

Typing `:` after a space or at the start of a line, then a name or keyword, lists matching emoji. The best match is selected first, so `:rocket` and Enter inserts the rocket.

Matching ranks an exact shortcode first, then shortcode prefix, exact keyword, shortcode substring, keyword prefix and keyword substring. Queries of three or more characters also match with typos, so `:rocekt` finds the rocket. A bare `:` shows the most-used emoji. If nothing matches, no popup opens, and a query with no letters or digits (`:_`) matches nothing.

The popup lists emoji only. For the full gallery, use the `emoji-library` toolbar command or the Emoji library action on the left edge of the right-click menu; see [Toolbar commands](../settings/toolbar-commands.md).

## Task metadata completion

On a checkbox line (`- [ ] ...`), typing `[` on its own lists every field, and typing the start of a field name of two or more letters offers the matching bracket field; `Ctrl+Space` shows all of them. A `[` glued to a word (`arr[`) or inside inline code or `[[` offers none. Picking a dated or recurring field inserts its opening and reopens the popup for the value. Typing the bracket yourself works too: the letters after it narrow the list, and `[due` becomes `[due ]` with the caret before the `]`, ready for the date.

| Keywords | Inserts | Then offers |
|---|---|---|
| `due` | `[due ` | A date |
| `scheduled` | `[scheduled ` | A date |
| `start`, `starts` | `[start ` | A date |
| `repeat`, `recurring`, `recur`, `every` | `[every ` | A recurrence rule |
| `priority`, `highest`, `urgent` | `[highest]` | Nothing |
| `priority`, `high` | `[high]` | Nothing |
| `priority`, `medium` | `[medium]` | Nothing |
| `priority`, `low` | `[low]` | Nothing |
| `priority`, `lowest` | `[lowest]` | Nothing |
| `done`, `completed` | `[done ` | A date |
| `created` | `[created ` | A date |
| `cancelled`, `canceled` | `[cancelled ` | A date |

A field whose keyword you typed in full comes first, so `[high` offers `[high]` before `[highest]`.

Inside an open date field (`[due `, `[scheduled `, `[start `, `[done `, `[created `, `[cancelled `) the popup offers these values, each showing its resolved date beside it. Picking one inserts the ISO date and the closing bracket, as in `[due 2026-09-14]`. The values are listed by date, starting with today, so a weekday sits beside the offset that lands on the same day; `yesterday` comes last.

| Label | Resolves to |
|---|---|
| `today` | Today |
| `yesterday` | Today minus 1 day |
| `tomorrow` | Today plus 1 day |
| `in 2 days`, `in 3 days` | Today plus 2 or 3 days |
| `in a week`, `in two weeks` | Today plus 7 or 14 days |
| `monday` to `sunday` | The next such weekday, 1 to 7 days ahead |

Inside `[every ` the popup offers `every day`, `every week`, `every weekday`, `every month`, `every year` and `every 2 weeks`, and closes the bracket. The field syntax itself is on [Task syntax](../tasks/syntax.md).

## Query block completion

Inside a `query` fence, the popup depends on the line:

| Line so far | Offers |
|---|---|
| A partial key with no `:` | The keys `of`, `tasks`, `from`, `where`, `sort`, `view`, `group`, `limit`, and the [title, gauge and tree keys](../bases/query-block.md#what-does-autocomplete-offer-inside-a-block), each with a one-line help tooltip |
| `view: ` or `as: ` | Every layout; the layouts are listed on [Bases overview](../bases/overview.md) |
| `where: ` | Starter filters such as `!note.resolved`, `note.due == today()`, `note.priority == "high"`, `file.hasTag("book")` |
| `group: ` | `status`, `priority`, `due`, `scheduled`, `file.folder`, `file.name` |
| `of: ` or `from: ` with no value | A `[[ ]]` skeleton, then the wikilink popup for base and note names |

Picking `of`, `from`, `where`, `view` or `group` reopens the popup for the value. `sort:`, `limit:` and `tasks:` values get no completion. The block works while unclosed, so completion is live as you type the fence. Key meanings are on [The query block](../bases/query-block.md).

## Settings file completion

The `.settings` file at the vault root has its own schema-aware completion. It applies only to that exact file, not to a `settings.yaml` elsewhere in the vault. See [Settings overview](../settings/overview.md) for the file and [Settings reference](../settings/reference.md) for every key.

| Where the caret is | Offers |
|---|---|
| A key position, at the right nesting level | Keys valid there, each showing its type and range (such as `number 11–28`) with the doc and default in the tooltip; silent inside `properties:`, whose names are free-form |
| The value of an enum or boolean key | The allowed values |
| The value of an icon key | **Open icon gallery** first, then icon names, prefix matches first, at most 50 |
| The value of a keybinding key | **Record shortcut...**, then modifiers, then keys |
| The value of a design-token key | Font families, `light` or `dark`, easing keywords, or the value the current theme gives the token. A color goes in with quotes, since yaml reads an unquoted `#` as a comment |
| The value of a vault-path key | Vault files or folders, ranked by full-path prefix, name prefix, then substring; template keys list template files only |
| `fileName:` of a daily-note entry, inside `{{` | Template tokens |
| `command:` in a toolbar item | Every command id with its label, plus `daily-note:<id>` for each daily-note entry in the file |
| A bare `- ` list item whose list holds enum values | That enum's values |
| A value in the `properties:` section | The property type names, plus `enum`, `list` and `object` snippets that insert an inline YAML form |

**Record shortcut...** listens for three seconds, takes the first non-modifier key you press and replaces the whole value with that combination. It prefers the physical key, so `Alt+S` is recorded as `Alt+S`, not `Alt+ß`.

While you build a combination by hand, the popup offers `Mod`, `Alt`, `Shift`, `Cmd`, `Ctrl` and `Meta`; each choice appends `+`, and once you use one modifier its family (`Mod`/`Cmd`/`Ctrl`/`Meta`, `Alt`/`Option`/`Opt`) is hidden. Typing `Mod+Sh` suggests `Shift`. Combinations are covered on [Keybindings](../settings/keybindings.md).

## How it works

`app/src/editor/autocomplete.ts` exports `vaultCompletion`, one `autocompletion()` extension whose `override` array holds every note-editor source. Several `autocompletion()` extensions conflict, so all body and frontmatter sources share this array. Each source is a `CompletionSource` paired with a pure matcher in `wikilink.ts`, `tag.ts`, `emoji.ts`, `templateToken.ts`, `atMention.ts`, `mathComplete.ts` or `core/src/memoryRef.ts`, so triggers are unit-tested without a browser. `Editor.tsx` and the table cell editor (`cellEditorExtensions.ts`) both build it through `markdownEditingExtensions`, which is why a cell completes like the note body. A source that needs a host input is added only when the host supplies it: `getMemories` for `~`, `getFiles` for `@`, `getHostPath` for the Query builder and Template items, and `slashMenu: false` removes the slash menu from the composer. The `[[` source takes its folders from `getFolders`, which defaults to `knownFolderPaths()` in `wikilink.ts`, the vault tree's folders that `FileView.tsx` registers through `registerFolderPaths`; `folderOptions` in `wikilinkOptions.ts` turns them into options, and a folder pick calls the host's `onFileMention`.

Every source applies through `applyCompletion` in `app/src/editor/applyCompletion.ts`, which replaces the range, places the caret and tags the transaction with `pickedCompletion` so CodeMirror closes the popup. Passing `trigger = true` (or `makeApply(..., true)`) reopens the popup after the insert, which chains `[[` into wikilinks or `[due ` into dates. `completionDisplayConfig` and `completionNavKeymap` in `completionDisplay.ts` draw the icon column and bind the navigation keys. A `wikilinkAutoTrigger` listener force-opens the popup for `[[`, `@` and `~`, which CodeMirror's word-character auto-activation misses.

`wikilinkHeadingSource` reads the target note through `readNote`, which the host backs with the note cache (`app/src/noteCache.ts`), so the list matches the note's saved headings. `taskSource` in `taskComplete.ts` classifies the text before the caret with `classifyTaskContext`; the card editor mounts it alone through `taskCompletion()`. `querySource` in `queryComplete.ts` finds the enclosing `query` fence with a small fence state machine. `slashSource` in `slashComplete.ts` ranks `SLASH_ITEMS` from `slashMenu.ts` and adds the dynamic date item. The date popover in `datePickerExtension.tsx` is a state-driven tooltip rather than a completion source, because a completion popup closes when the editor loses focus and the time field needs to take focus. The popover is `DatePicker.tsx`, composed of `ui/MonthCalendar.tsx` (a day picks on `mousedown` with `preventDefault`, so the editor keeps the caret) and `ui/TimeField.tsx`.

`app/src/editor/settingsComplete.ts` is a separate `autocompletion()` extension that `Editor.tsx` wires in, with the YAML schema lint, only when `isSettingsBuffer(path)` is true. It walks up from the caret line to the nearest less-indented `key:` header to find the schema in scope. The property registry in `app/src/propertyRegistry.ts` is a signal seeded empty, filled from `GET /schema` at boot and refetched when a settings path changes.

Adding a source: write a pure matcher and a `CompletionSource`, add the source to the `override` array at the right priority, and keep any file-type-specific source (like settings) in its own extension.

Source: `app/src/editor/autocomplete.ts`, `app/src/editor/applyCompletion.ts`, `app/src/editor/completionDisplay.ts`, `app/src/editor/taskComplete.ts`, `app/src/editor/queryComplete.ts`, `app/src/editor/slashComplete.ts`, `app/src/editor/slashMenu.ts`, `app/src/editor/atMention.ts`, `app/src/editor/mathComplete.ts`, `app/src/editor/mathCommands.ts`, `app/src/editor/datePickerExtension.tsx`, `app/src/editor/DatePicker.tsx`, `app/src/ui/MonthCalendar.tsx`, `app/src/ui/TimeField.tsx`, `app/src/editor/settingsComplete.ts`, `app/src/editor/cellEditorExtensions.ts`, `app/src/propertyRegistry.ts`, `app/src/noteCache.ts`, `core/src/memoryRef.ts`, `core/src/templates.ts`
