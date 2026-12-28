# Comments in notes

A comment is a remark you or the AI leave inside a note, written as plain `%%text%%` in the file so it stays compatible with Obsidian. Bismuth marks it in the editor with a numbered `[n]`, shows the thread as a sidenote beside the line, and hides it everywhere the note is read as prose.

```markdown
the proof order matters here, ==the anchor words==%%why this order? [ai] because lemma 2 comes first [user] ok%%
check this number%%is it 12 or 14?%%
```

The first comment is attached to the words `the anchor words`; the second sits at a spot. In the first, `[ai]` and `[user]` start the replies. Edit a note in the [live preview editor](markdown.md) to see both drawn as comments; the CLI reads the same text ([CLI reference](../cli/reference.md#comment)).

## What does a comment look like in the file?

A comment sits at a spot, on words, or around whole lines, and a thread is one comment whose text holds tagged replies.

| Form | Example | Meaning |
|---|---|---|
| Inline | `%%why this order?%%` | A comment at that spot. |
| Attached | `==the anchor words==%%why this order?%%` | A comment on those words. The `%%` must follow the closing `==` directly. |
| Pair | `%%[%%the words%%]why this order?%%` | A comment on everything between the two marks: several lines, a code block, a table, or words that already hold `==`. |
| Thread | `%%why this order? [ai] because lemma 2 comes first [user] ok%%` | The text before the first tag is the first entry; each `[ai]` or `[user]` starts a reply. |

A comment whose first entry is the AI's starts with the tag: `%%[ai] consider citing the 2019 paper%%`. A tag counts only with whitespace before it and a space after it, so `a[ai] b` is plain text.

A line break in a comment is written `<br>`, so the comment never breaks the line it is on. One you type into the file by hand over several lines reads with its lines too.

Around a block, each mark of a pair has a line of its own, so the block still reads as one:

````markdown
%%[%%
```js
let x = 1
```
%%]why not const?%%
````

Bismuth writes a pair only where `==` cannot hold the words. An app that knows nothing of pairs hides both marks and shows every word between them. When one whole mark of a pair is deleted, no word goes with it: a `%%]comment%%` left alone is a comment at a spot, and a `%%[%%` left alone is only not shown.

Comments are numbered from 1 in document order. That number is how the CLI and the AI name a comment, and it changes when a comment above it is resolved.

Nothing is read as a comment inside frontmatter, a fenced code block, inline code or math. A comment on code or math goes around it, so its marks stand outside.

## How do I leave a comment?

Put the caret in a note, or select the words you want to comment on, then do any one of these:

- Right-click and choose `Add comment`.
- Press the `add-comment` keybinding, `Mod+Alt+M` by default. The menu row shows the keys. Rebind it in `.settings` ([keybindings](../settings/keybindings.md#rebind-a-shortcut)).
- Run `Add comment` from the command palette. It acts on the note editor you last had focus in, and does nothing when there is none.

With words selected, the comment attaches to all of them, over as many lines as you selected. With nothing selected, an inline comment lands at the end of the word under the caret, so a caret in the middle of a word never splits it. An empty line, a blank selection, the empty space below the last line and an empty table cell each hold a comment too. A right-click with nothing selected first moves the caret to where you clicked. Spaces at either edge of a selection are left out of the anchor.

Where marks inside something would break it, the comment goes on all of it: a selection inside a formula, code, a link, an image, an embed or a drawing takes the whole of it, and one that starts or ends inside a table takes the whole table. Markers that start a line, such as a bullet, a `>` or a `#`, stay outside, and so does the frontmatter when you select the whole note.

An empty `comment` field opens beside the line. Type the text and press Enter; Shift+Enter starts another line. Nothing is written to the note until you press Enter. `[x]` closes the field without writing, and so do Escape and a click away while the field is empty.

If the spot cannot hold a comment, a toast says why and no field opens. The cases are a spot in the frontmatter, a selection that takes in some of another comment's words but not all of them, the words or spot another comment is already on, and any spot after a stray `%%`, which would pair with the new comment's marks.

`Add comment` appears in note editors only, not in config files such as `.settings`.

## How do I comment inside a table or a callout?

A table cell takes comments like any other text. Right-click a cell and choose `Add comment`, or press the shortcut while you edit it. The comment goes on the words selected in the cell, or at the end of the word you clicked. With several cells selected, it goes on the whole table.

A comment stays with its words when you insert, move or delete other rows and columns. A `|` in a comment is written `\|` in the file, as in any cell, so it never splits the row.

In a callout, drag over the words you want, then right-click or press the shortcut. The callout shows as text while its words are selected.

## What do comments look like in the editor?

An inline comment is drawn as its number, `[1]`, in small faint type. Attached words keep their place in the prose on a soft accent fill, followed by the number. A code block, a formula or a table with a comment on it has the same fill over it. Put the caret inside the raw text of a comment to reveal it as source: an inline comment shows its whole `%%…%%`, and an attached one shows the `==` and `%%…%%` around its words. Selecting across a comment never reveals it, however much you select. A caret inside the anchor words keeps the comment drawn, because those words are ordinary prose.

Click a number, or click attached words, to open that comment's thread. The open comment's number turns accent and its words gain an accent underline.

Each thread is a sidenote with no box around it, set on the note's own lines so every line of it sits level with a line of prose. It starts with the same `[n]` its words carry. The opening comment follows on that line, its replies hang beneath it on a typed tree (`|--`), and while the thread is open a `- - -` line runs from the prose into its `[n]`. Each entry starts with who wrote it: `>` for you, the daemon's crystal for the AI. A long entry wraps back under that mark. A thread you are not working in folds to its first line and a reply count such as `+2`; click it to open it.

Comments, replies and the fields you type them in are the size of the note's own text, and follow the font size setting with it.

Comment text is markdown, read the way the note reads it: bold, `*italic*`, inline code, `[[links]]`, tags and math. A comment can hold line breaks, but block markdown such as lists and headings does not apply.

Where the thread sits depends on the pane:

- **A wide pane** holds the prose column plus a strip beside it. Each thread sits right after the prose column, level with its line. When two threads would overlap, the lower one is pushed down.
- **A narrow pane** has no margin threads. Clicking a number opens that one thread as a popover from it.

## How do I reply to or resolve a comment?

Open the thread and point at it: the reply field shows as its last branch. It goes away when the pointer leaves, unless the cursor is in it or it holds words you have not sent. The opening comment's line ends with a reply icon and `[x]`. On a touch screen the field always shows.

- **Reply.** Type in the `reply` field (or click the reply icon, or start typing right after opening the thread) and press Enter. Your reply is stored with a `[user]` tag.
- **Edit an entry.** Click its text, change it, and press Enter. Shift+Enter adds a line break in a reply or an edit. Escape cancels the edit.
- **Resolve.** Press `[x]`. The comment is removed and, for an attached comment, its words stay as plain text. Everything else in the note stays as you wrote it: the spaces around the comment, and the line it stood alone on, which is left blank. The one space that goes is the one Bismuth puts between a comment and a `%` or `==` right before it, where the marks would otherwise run together.

Adding, replying, editing and resolving are each one undo step.

## What happens when I leave a note and come back?

The thread that was open is open again, and a comment or reply you typed and did not send is still in its field. That holds when you switch tabs or notes, resize the pane, or bring another app to the front. Unsent words also survive a restart, and they follow the note when it is renamed or moved.

Unsent words are kept on this computer, not in the note. In a narrow pane, Escape or a click outside puts an unsent new comment away; click its words, or the `[…]` that marks its spot, to go on with it. If you or the AI removed the words a new comment was on, its field opens at the same spot with nothing attached.

## How does the AI see and answer comments?

Adding a comment sends nothing anywhere. A comment reaches the AI only when you send a chat message or a quick ask: that turn's editor context then lists the comments of the note you have open, and of the note your selection is in. Each comment is numbered, shows the line it is on, its anchor words and its replies, and the context names the `bismuth comment` commands for answering it.

```text
Comments in notes/a.md (reply: bismuth comment reply "notes/a.md" <n> "<text>"; resolve: bismuth comment resolve "notes/a.md" <n>):
1. on "the anchor words" (line 1): why this order?
   ai: because the proof needs lemma 2 first
   user: ok
2. (line 2): check this number
```

The AI replies, resolves or adds comments when you ask it to, through `bismuth comment`. Its entries appear in the thread marked with the daemon's crystal. The [grammar check cron](../daemon/crons-and-processes.md#mark-a-note-for-the-grammar-check) leaves comments of its own in the notes you tag for it.

What the context leaves out, without a warning:

- A note whose visibility is `hidden` never sends its comments, and the CLI refuses an agent that names such a note. A `chat-only` note still sends them ([visibility](../vault/visibility.md)).
- Only `.md` notes are read, and only the open note and the selection's note.
- A slash command carries no context, so it carries no comments.
- If reading the note takes longer than a moment, the turn goes out without comments rather than waiting.

For what else the chat sends with a message, see [chat](../chat/overview.md#what-does-the-agent-know-about-my-open-notes).

## How do I use comments from the command line?

`bismuth comment` lists, adds, replies to and resolves comments in a note, from a shell or an agent. The [CLI reference](../cli/reference.md#comment) owns every flag.

```bash
bismuth comment list talk.md
bismuth comment add proof.md "order of what?" --on "the proof order"
bismuth comment reply talk.md 2 "done"
bismuth comment resolve talk.md 1
```

`--as ai|user` sets who wrote an entry. It defaults to `ai` when an agent runs the command and to `user` from your own shell.

A comment's number is its position in the note, so run `comment list` again after resolving one: the numbers below it shift down. `comment add` without `--on` or `--line` appends an inline comment at the end of the note.

## Where comments are hidden

Rendered note text never shows a comment, and attached words appear as plain text without the `==` marks. That covers:

- rendered note bodies and table cells
- embedded notes
- base card faces and flashcards, where a comment is never read as a card or as part of one, unless it holds a blank line
- a task's words in task lists, where a `[due …]` or another field inside a comment does not count
- HTML, PDF and PNG exports

A Markdown export writes the note source unchanged, so its comments stay in the file. Code and math keep their `%%` text, as they do in the editor.

Reviewing a card, ticking a task, or changing its dates keeps the comments on it. When you reword a task, a comment on words that did not change stays on them, and any other goes to the end of the task.

## What goes wrong?

- **Two `%%` in ordinary prose make a hidden comment.** "50%% and 60%%" reads as a comment holding `and 60`, and the text vanishes from rendered views, as in Obsidian. A single `%%` with no partner is plain text, and so is an empty `%%%%`.
- **`==words==` alone is not a comment.** The `%%` has to follow the closing `==` with nothing between them; otherwise the comment is inline and `==words==` stays a highlight.
- **Typed `[ai]` or `[user]` is not read as a tag when you write through Bismuth.** The thread's fields, `comment add` and `comment reply` store `[ai]` as `[ai ]`, a `%%` as `% %`, a typed `<br>` as `< br>`, and a line break as `<br>`, so your text cannot end the comment or fake a reply. Text you type into the file by hand is read as written.
- **An empty comment is refused.** A field, `comment add` or `comment reply` with only whitespace writes nothing.
- **`comment add --on` takes all of a formula or a code block when the words are only inside one.** It prefers an occurrence in plain text. Words that occur only in frontmatter, a link's address or another comment are not found.
- **A `|` typed by hand inside a comment in a table splits the row.** The note is read without the comment, but the table in the editor shows its text in two cells. Write the `|` as `\|`; Bismuth does so for you.

## How it works

`core/src/noteComments.ts` is the pure module that owns the syntax. `parseComments` scans the note once, skipping the frontmatter and fenced-code ranges from `blockRanges` and inline code and math spans, and returns each comment's number, offsets, anchor, entries and line. The change builders (`addComment`, `replyChange`, `editEntryChange`, `resolveChange`) each return one text change, so every caller applies a comment edit the same way. `core/src/commentPlaces.ts` finds where the marks may stand: `commentPlace` grows a range to whole links, formulas, code, tables and embeds, and says whether each mark stands beside the words or on a line of its own. `commentSpan` gives the editor that range before anything is typed. `addComment` reparses its own result, returns the number the comment has, and throws when the comment would not come back as one more comment, when another comment would change, or when the note would read differently. `parseComments` matches a `%%[%%` with its `%%]` in the same table cell or outside any table, and `isTorn` reads a mark that lost a character as text where the line shows it, so that the words after it are not taken for a comment. Another comment right against such a mark can still mislead it. `resolveChange` takes back only what `addComment` wrote. `stripComments` removes comments and anchor marks for rendering, with the space or the line a comment had to itself; `stripCommentsByLine` also says which lines of the note each line came from, so the card parser (`core/src/srs/parser.ts`) can write a schedule back. `editAroundComments` runs a task line edit (`core/src/tasks.ts`, `core/src/taskEdit.ts`) with the comments out of its reach, and `formatCommentsForAgent` writes the numbered block the AI reads.

`app/src/editor/comments.ts` is the CodeMirror extension: a state field of the parsed comments, the `[n]` marker and accent-fill decorations, a layer that lays the fill over blocks, the click handlers, `addCommentCommand` and `addCommentInLastEditor`, and a layer that hands the threads their snapshot. Every write is one transaction with its own undo step, split by `smallEdits` so the commented words themselves are never rewritten. `commentSpecs.ts` works out what is hidden, filled and numbered for each comment.

A table and a callout are widgets over their lines, so they draw their own comments. `drawnComments.ts` puts private-use characters where a comment's marks stood, turns them into the fill and the number once the markdown is rendered, and has the note's editor number them. It also maps a place in a rendered callout or cell back to the source by its words. `tableWidget/cellComments.ts` is what a table needs for its cells; an open cell's editor hands its comment to the note's editor through `CommentCell`.

 `commentIds.ts` gives each comment an id that lasts through every edit, so its card and what is typed in it stay with it; a comment is recognised by what it says, or by both its ends staying in place, never by its position alone. `commentMemory.ts` keeps, by note path, which thread is open and what is typed and not sent, so an editor built anew starts from it; typed words also go to local storage under the vault's key. `CommentCard.tsx` is one thread (gutter, opening comment, tree of replies, reply field), `CommentWords.tsx` draws one entry's author mark and renders its text through `ui/NoteProse`, and the fields are `ui/MarkdownField` with `oneRow`. The thread's rows run on `--prose-row`, the note's own line, and its stylesheet takes back the note editor's scroller and content padding, which a CodeMirror theme otherwise passes to every editor nested inside it. `CommentMargin.tsx` places margin threads after the prose column and the narrow-pane popover, and `commentStack.ts` stacks overlapping threads and decides whether a pane is wide enough. A key typed in the note reaches no thread it does not change: `keepEntries` gives a comment that still says the same the entries it had, `sameCards` holds back a snapshot that draws the same threads in the same places, and only the threads within half a screen of what is shown, and the open one, are built. The context-menu row is in `contextMenu.ts`; the `add-comment` id is in `KEYBINDING_CATALOG` (`core/src/keybindings.ts`) and `COMMAND_CATALOG` (`core/src/commands.ts`).

`app/src/chat/chatSession.ts` reads the open note and the selection's note just before each send (`loadCommentSources`) and passes them to `buildEditorContextText` in `chatEditorContext.ts`, which drops hidden paths. `cli/src/commands/comment.ts` is the `bismuth comment` group; it checks each path against the visibility entries before it reads or writes. `core/src/commentedLines.ts` keeps which lines a repeating cron commented on (`comment add --job`, `comment seen`). `app/src/bases/markdown.ts` calls `stripComments` in `renderMarkdown`, `renderNoteBody` and `renderInline`, which is why every rendered surface hides comments.

Source: `core/src/noteComments.ts`, `core/src/commentPlaces.ts`, `core/src/commentedLines.ts`, `app/src/editor/comments.ts`, `app/src/editor/commentSpecs.ts`, `app/src/editor/drawnComments.ts`, `app/src/editor/tableWidget/cellComments.ts`, `app/src/editor/CommentCard.tsx`, `app/src/editor/CommentWords.tsx`, `app/src/editor/CommentMargin.tsx`, `app/src/editor/commentStack.ts`, `app/src/editor/commentIds.ts`, `app/src/editor/commentMemory.ts`, `app/src/editor/contextMenu.ts`, `app/src/chat/chatEditorContext.ts`, `app/src/chat/chatSession.ts`, `cli/src/commands/comment.ts`, `app/src/bases/markdown.ts`, `core/src/keybindings.ts`, `core/src/commands.ts`
