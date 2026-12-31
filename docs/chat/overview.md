# Chat

A chat tab is a conversation with an AI coding agent that runs against your vault and renders as a live transcript inside Bismuth: streamed markdown, collapsible thinking, tool calls with their results, and inline permission prompts.
The agent is your own installed CLI (Claude Code by default) running under your own login, so there is no API key to enter.

A chat needs an agent CLI installed; [connect an agent](connect-an-agent.md) walks through first-time setup, compares chat with a terminal tab, MCP and the daemon's session, and covers restricting what an agent can read.

```text
Mod+Shift+C     open a new chat in its own tab
Enter           send            Shift+Enter    newline
Escape          stop the reply  Up / Down      recall earlier messages
/               commands        @              mention a note
```

## How do I open a chat?

Press `Mod+Shift+C` or run **New chat** from the command palette. The chat opens in its own tab, also from a split tab, whose panes stay as they are; from a new tab, the chat takes that tab over. Each press opens a new conversation.
With the [daemon](../daemon/overview.md) on, a chat goes under its name, follows [the personality you wrote for it](../daemon/overview.md#name-the-daemon-and-set-its-personality) and shows its crystal beside the latest reply.

A reply keeps streaming when you switch tabs or panes: the connection and transcript live in a session that outlasts the view. Closing the tab ends the session. Coming back to a chat returns it to where you left it: scrolled up in it, the same message is at the top; on its last message, it is on its last message, however much arrived while you were away. Each chat pane also reopens at its own spot after the app restarts.

Scrolled up off the newest message, a dashed line with a `latest` button in it sits between the transcript and the message box, and the text stops above it. Pressing it scrolls smoothly down to the newest message, landing on the end of a reply that is still streaming; with reduced motion on (the system setting, or a `motion-scale` of 0) it jumps there at once. While you sit on the newest message, new text keeps it in view without animating.

## What do I need installed?

A chat runs a CLI you have installed. Claude Code is the default; any other backend in the catalog works too ([backends](backends.md)). The CLI uses your own login, so Bismuth stores no API key. Because of that, a turn's cost appears in the footer only when the turn bills something, such as Claude Code on an API key or opencode on a paid model.

If the chat's agent is not installed, the transcript is replaced by a three-line setup screen: a heading (`<agent> isn't installed`, or `no agent installed` for an `auto` chat with nothing installed), a row of one-click switches to every other installed agent plus `free agent`, and a footnote.
`free agent` downloads opencode and runs it on free models with no account (about 45 MB, and prompts may be kept); see [opencode providers](opencode-providers.md).
A vault that restricts notes shows a different screen when the chosen backend cannot enforce the restriction ([visibility](../vault/visibility-enforcement.md#per-backendper-channel-enforcement)).

The default for new chats is the `chat.provider` key in `.settings`: `auto` (the default) uses the first installed backend, Claude first, or you can name one. A named backend is never swapped for another.

## What does the controls row do?

The controls row sits under the composer as one line: the model and mode as words on the left, the commands as icons on the right. Hover an icon for its name. In a narrow pane the update word shortens first, then the model word; everything else stays.

| Control | What it does |
|---------|--------------|
| Model word | A lowercase word for what is answering, such as `opus (1m)`, or `default model`. Click it to open the model dialog |
| Update word | `update claude code`, shown only when the AI tool this chat runs on is outdated. Click it to open the model dialog at its `[update]`. Turn it off with `chat.updateNotice` in `.settings` |
| Permission mode | Default, Plan, Accept edits or Bypass. Shown only for backends with a mode picker |
| Agent word | opencode only: the primary agent the conversation runs under, such as `build`, `plan` or one of your own, in the slot the permission mode takes. Click it to pick one from opencode's list, or press `Shift+Tab` in the composer |
| History icon | Opens past conversations. Shown only for backends that can list sessions |
| Eye-slash icon | Toggles this conversation private: it is erased when it ends. Tinted while on. See [private conversations](#how-do-i-keep-a-conversation-private) |
| Plus icon | Starts a fresh conversation in this tab |

### The model dialog

The model dialog (titled `model // <connector>`) is the one panel for connector, model, effort and presets. Every pick applies at once and keeps the dialog open; close it with `x`, Escape or the backdrop.

- Left column. Your saved presets above the connectors (every backend not hidden from the picker). Clicking a connector switches backend and acts like **new chat**, because a conversation cannot change drivers mid-stream.
- Provider line. Above the models, the connector's installed version, with the newest one beside it when that is newer (`2.1.290 → 2.1.316`), then `update`, `config` and `terminal` ([update, configure or open an AI provider](backends.md#how-do-i-update-configure-or-open-a-provider)).
- Right column. The connector's models, `▸` on the active one, with a `free` or `paid` badge when the backend reports one. opencode models are grouped under their provider's name. With no models reported it shows `no models reported`.
- Effort. A toggle (low, medium, high, extra high, max) listing exactly the levels the selected model offers; it is hidden when the model offers one or none.
- opencode providers. With the opencode connector selected, the right column also hosts provider sign-in ([opencode providers](opencode-providers.md)).

A **preset** saves a connector, model and effort under a name. `+ save` names and saves the current combination (a same-named preset is replaced), and `x` on a row deletes it.
Picking a preset on the same connector switches model and effort in place; on another connector it switches connector and starts a new conversation. Presets live in `.settings` as `chat.presets`, so they belong to the vault.

### Permission modes

Every chat starts in **Bypass**, which lets the agent run tools, including writes to your vault, without asking. The Bypass label is tinted as the only warning that the agent is unconfirmed. Switch to Default to get an inline prompt for each tool not already allowed by your Claude Code config:

- **allow** approves this one call.
- **allow always** approves that tool for the rest of the session.
- **deny** refuses it, and the agent sees "Denied by the user".

Plan and Accept edits follow Claude Code's own meanings. Your last pick carries over to new chats, and to the next session of a chat whose session ended. Closing a chat denies any prompt still open.

The picker shows for the backends marked with permission modes in the [capability table](backends.md). On opencode, Bypass answers every approval itself, Accept edits answers file edits, and Default and Plan show each approval as a card. On Goose, Bypass runs goose's `auto` mode, which never asks, and every other mode runs `approve`, which asks before each tool call. Other backends raise approval cards where they can and show no picker.

## How do I keep a conversation private?

Click the eye-slash icon in the controls row. While it is tinted, the conversation is erased when it ends: when you close the tab, start a new chat, or open another conversation from history. Each click confirms itself with a toast, `Private: this conversation is erased when it ends` or `This conversation will be kept`, and the header shows `private` beside its readouts and an eye-slash glyph.

- Any time. The toggle can be turned on or off at any point in a conversation; what counts is whether it is on when the conversation ends. Earlier turns are erased too.
- What is erased. The agent's own record of the conversation. Once erased it is absent from the history and `bismuth chat list` and cannot be resumed. The daemon does not [learn from](../daemon/memory.md#learn-from-chats) a private conversation; facts it kept before you made the conversation private stay.
- Every agent. Claude Code, opencode, Codex and the ACP agents each keep the conversation on disk while it runs, so it continues normally, and Bismuth deletes that record from the agent's own store once the conversation ends.
- Every conversation starts with the toggle off, including the one the plus icon opens.

Closing the conversation is what erases it. A force-quit while a conversation is private leaves the agent's copy behind. An agent's database can also keep erased text in free space until it reuses those pages, and opencode keeps oversized tool output in its `tool-output` folder for seven days; neither holds a transcript anything can list or reopen. Your own Claude Code hooks in `~/.claude` still run, so a hook that logs prompts logs these too.

## How do I write a message?

The composer is a small markdown editor: live preview, `[[wikilink]]`, `#tag` and `:emoji:` autocomplete, and bold and italic toggles, the same as a note. What you send is the raw markdown source.

- Send and stop: `Enter` (or `Mod+Enter`) sends, `Shift+Enter` adds a newline, or the next item or line in a [list](../editor/markdown.md#continue-a-list-with-enter) or quote, and `Escape` stops a streaming reply. `Up` and `Down` at the draft's first or last line recall earlier messages, like a shell.
  In a list, `Tab` nests the item and `Shift+Tab` moves a nested one back out, and numbers follow as in a [note](../editor/markdown.md#nest-a-list-item-and-keep-its-numbers-right).
  Outside a nested list item, `Shift+Tab` (`chat-cycle-agent`) switches an opencode chat to its next agent, wrapping from the last back to the first; with one agent, or a backend without agents, it does nothing and focus stays in the composer. The last agent you picked is sent to the next chat.
  The keys are rebindable as `chat-send`, `chat-stop`, `chat-history-prev`, `chat-history-next` and `chat-cycle-agent` in [keybindings](../settings/keybindings.md).
- Slash commands. Type `/` at the start of the message, or after a space anywhere in it, for the commands and skills the backend reports. Each row shows the command, its arguments greyed beside it (a skill's `argument-hint`, such as `[deep] [K] <goal>`), and its description, cut off at the edge of the box. Typing filters by name: the command whose whole name you typed comes first, then names that start with what you typed, then names with a later part that does (`/brain` finds `/superpowers:brainstorming`), then names that contain it. Inside each of those groups, the commands you send most often and most lately come first; with nothing typed after the `/`, the list is ordered by that use alone. Use is kept per machine and fades over a few days, and only a sent message that starts with a known command counts. Picking a command mid-message fills in that `/word` and keeps the text around it. `/new`, `/clear`, `/rename` and `/color` act only as the whole message, so the list offers them only at its start.

  A known command in the draft, at its start or after a space, is drawn as a skill, in accent text. A sent message that starts with a command shows that command in accent text and the interface font, inline with the rest of the message, and the moment you send it one accent wave spreads from it across the whole chat page and clears. A conversation reopened from history shows the command as you typed it, arguments included, without the wave. A sent command that names no command the backend reported, such as a mistyped `/copact`, shows in red and sends no wave; until the backend has reported its commands it reads as a known one. A message that starts with a file path, such as `/Users/me/report.pdf`, is never a command and stays plain text.
  `Enter` or `Tab` fills the highlighted one. The highlight stays on its command while the list fills in or changes order, and only the arrow keys or a moving pointer change it, not a row that appears under a resting one. The filled command's arguments stay greyed after the caret until you type the first one; they are never part of the message and never add a row to the box, ending in an ellipsis when the pane is too narrow. The agent runs the command as it would in its own TUI. `/mcp` is answered by Bismuth itself and lists connected, failed and needs-auth MCP servers. It takes no arguments, so the composer shows no hint for it.
  `/new` and `/clear` start a new chat in the same tab, the same as the plus icon in the controls row, on every backend: the transcript empties and the next message opens a fresh conversation. Text typed after either command stays in the composer for the new chat. `/rename <name>` names the chat (empty reverts to the automatic title). The name belongs to the chat, not to the tab holding it: it labels the chat's tab and its header, stays with the chat in a split or on another tab, and survives a reload and `Mod+Shift+T`. A tab name set from the tab's right-click menu names the whole tab and shows in a chat's header only when the chat fills that tab alone. `/color <swatch|hex|clear>` tints the pane (the tab's right-click Color menu does the same): a light wash of that colour over the pane, its cards and its borders, with text left in the theme's colours. These four commands stay in the app and never reach the model.
- Mention a note or folder. Type `@` to search vault files and folders, pick a folder from the `[[` popup, or drag a note from the file tree onto the chat pane. A referenced file or folder is listed in the message's context for that one send, folders on their own `Referenced folders` line.
- Attach images. Drop or paste an image. PNG, JPEG, GIF and WebP up to 10 MB each are sent to the model as images. A dropped or pasted image eases into the message box above the draft. Click an image there or in the conversation to [see it large](../vault/attachments.md#see-an-image-large). Each one is shrunk as it is attached to 2000 px on its long edge (the size the model reads it at) and about 1.5 MB, so several screenshots fit in one message. An image that does not fit beside the ones already attached is refused when you attach it, with the notice under the conversation, or under the greeting in an empty chat. A slash command cannot carry an image; if one is staged, the send is refused with an inline error.
- Hand over a file. Drop or paste any other file from Finder and its absolute path goes into the draft; the agent reads it where it is, and nothing is copied. See [draggables](../overview/draggables.md).
- Send while a reply streams. With Claude Code the message goes to the agent at once and shows `queued` until the agent reads it, at its next step inside the running turn or as the next turn; the reply then accounts for it. Until then the running reply keeps writing above it; once the agent reads it, it moves to that point, so everything under it answers it, and the `working` row sits under it until the answer starts. It cannot be called back, and **Stop** ends the current work but still answers a message already sent.
- A stopped reply's muted footer line leads with `stopped` (`stopped // 2 turns`), so an answer cut off mid-sentence reads as interrupted, and the next message starts a fresh reply under it.
  Other backends hold the message as a `queued` bubble with a cancel `x` and send it when the reply finishes; A held message stays through a reconnect. **Stop** restores held messages and their images into the composer.
- Stop while subagents run. **Stop** ends the reply but leaves every subagent it started running: on Claude Code the reply stops within a second or two, answers a message already sent, and when each subagent finishes the agent reports its result in a reply of its own, with no message from you. On opencode a running `task` subagent also keeps going and its report lands as its own reply. A message sent or queued while a subagent runs never stops it.

### What does the agent know about my open notes?

Every message that is not a slash command is prefixed, invisibly, with an `<editor-context>` block: the active file, the open tabs, any mentioned files, and your current selection. When the focused pane is not a note (the knowledge graph, the daemon's inbox, a terminal, export options) the block names that pane too. When the active file is a flashcards deck under review, the block carries the card on screen: front, back, position, which side is asked, and whether the answer is showing. When the active file is a PDF or an image open in a pane, the block names the page in view, the reading mode and the zoom, for example `Viewing page 12 of 66 of slides/topic 13.pdf (scroll, 150% zoom)`; an image names no page. The transcript shows only what you typed.

The selection can come from anywhere in the app: a note, a PDF preview, rendered markdown, or text in the graph. It is capped at 8,000 characters. A chat split beside a note keeps reporting that note as the active file, and selecting text inside a chat does not replace or clear your selection.
The comments of the active note, and of the note the selection comes from, ride along in the block, each numbered and followed by its replies ([comments](../editor/comments.md)).
Notes whose visibility is `hidden` are left out of this block entirely ([visibility](../vault/visibility.md)); `chat-only` notes stay in.

## How do I copy a reply?

Every fenced code block in a message wears the same header a note's code block does: its ` ```lang ` label on the left and a copy button on the right, which copies that block's code alone. A quote wears the same copy button at the right of its first line, and a callout at the right end of its top edge; each copies its text without the `>` markers (a callout without its title line). Hover a message to show its own copy button, which copies the whole message as markdown source; right-click a message for Reply and Copy, where Copy takes the selected text if there is any. The message's button sits at the top-right, drops to the bottom-right when the message opens with a code block, a quote or a callout, and is left out when that bottom-right corner is taken too (a code block closing the message, or a quote whose first line is the message's last), since each block already copies itself. Every copy confirms with a toast, and says so when the clipboard refuses.

A ` ```mermaid ` block in a message draws as its diagram and a ` ```vega-lite ` block as its plot, as in a note ([diagrams](../editor/markdown.md#draw-a-diagram-with-mermaid), [plots](../editor/markdown.md#plot-data-or-a-function-with-vega-lite)); while a reply is still streaming the fence, its source shows as code.

## How do I fold a message, a heading or a list?

A message is shown the way a [note](../editor/markdown.md) shows markdown, so its headings and bullets fold the way a note's do, with the same triangle in the left margin. Hover a heading to fold everything under it up to the next heading of the same or a higher level; hover a bullet that has sub-items, at any depth, to fold those sub-items. Left-click folds until the chat is closed; right-click locks the fold, so it is still folded when the chat is reopened. A folded triangle stays shown and points right. A heading with nothing under it, and a bullet with no sub-items, has no triangle.

To fold a whole message, hover its `you` or agent-name line and click the triangle beside it: the message folds down to that line plus its first line of text, muted and cut to fit. Click again to open it. A message fold lasts while the chat stays open.

A section folded while a reply streams stays folded as the reply grows. A code block streaming in reads as code from its first line, before its closing fence arrives ([code blocks](../editor/markdown.md#code-blocks)).

## How does math show in a reply?

A chat reply typesets LaTeX math with the same syntax a note uses: `$…$` inline, and a `$$…$$` paragraph for display ([math](../editor/markdown.md#math)).
Every chat backend tells its agent this, so it writes math as LaTeX and escapes a literal dollar as `\$`.
A terminal tab renders no math, and its agent is never told.

```text
$x = \dfrac{-b \pm \sqrt{b^2 - 4ac}}{2a}$ for $ax^2 + bx + c = 0$.
A \$5 coffee doubled costs \$10.
```

## How do I ask a quick question?

Press `Mod+K` (the `quick-ask` keybinding, rebindable in `.settings`) to open the chat in a popover. Over a chat tab `Mod+K` does nothing. Press `Mod+K` again while it is open to focus its composer.

Where the popover opens is the `chat.quickAskPlacement` setting:

| Value | Where it opens |
|---|---|
| `corner` (default) | Attached to the window's bottom-right corner: flush with the right edge, sitting on the status bar. It rises out of the status bar's edge and grows upward as a reply streams in. |
| `center` | Where the command palette opens, at the palette's width. It fades in and grows downward. |
| `caret` | Beside the caret in a note, never covering the caret line; at the top of any other pane. |

Opening, closing and a reply growing the popover all animate, in step with the `motion-scale` [design token](../settings/tokens.md); with it at `0` or the system's reduced-motion preference on, it appears and closes at once.

The popover is the chat itself, in a smaller box. The header shows the daemon's crystal and name (`chat` when the daemon is off), then `apply`, `open in chat` and `esc`. Under it are the chat tab's transcript, composer and controls row:

- **Pick the model** from the controls row under the composer (`model // mode`), exactly as in a chat tab.
- **Watch the agent work.** Tool calls (commands, searches, reads, edits), thinking and permission or question cards appear in the transcript as they happen. A tool call's one-line row reads the agent's own description of the call when it wrote one (`Bash Run the chat tests`), else its argument (a path, a query); expanding the row shows the raw command and its result. An approval card always shows the raw command. When an agent's `bismuth` command would write [outside your vault](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault), a card asks in every permission mode and names the exact place. When it would [change a background process](../daemon/crons-and-processes.md#when-an-agent-changes-a-background-process), the question also opens as a dialog over the app, whichever tab you are on.
- **Drag things in.** A file from the sidebar, a tab or a pane mentions it in the chat; a file, image or link from outside the app attaches it. The popover shows the drop cue, an accent typed box, while a drag is over it. Paste, `@` mentions, `[[` links and `/` commands work in the composer.
- **Pick up where you left off.** Each note keeps its own quick-ask conversation: press `Mod+K` again in the same note (or over the same file in another pane) and the popover reopens on that conversation. A popover you close without sending anything is not kept.
- **Start over** with the plus icon in the controls row; the history icon opens an older conversation in the same popover.

The popover grows up to a fixed height before its transcript scrolls. A click elsewhere in the app closes it; a drag that starts elsewhere does not. `Esc` closes it too, unless the composer is using `Esc` to stop a reply.

- **Asking does not edit your note.** The agent is told to answer briefly and not to edit until you press apply. A backend with a mode picker is put in Default mode, so an attempted edit raises a permission card instead of running. On a backend without one, the instruction is what holds the agent back, along with any approval card the backend raises on its own.
- **`apply`** appears for a quick ask opened in a note once there is a reply, and is pressable when the reply has finished. It saves the note's unsaved text, then asks the daemon to make the change; the daemon edits the file itself and your open editor reloads it. Anything half-typed in the composer stays there. After the apply finishes, the agent goes back to asking before it edits.
- **`open in chat`** moves the conversation into a chat tab and keeps streaming; that note's next `Mod+K` starts a fresh quick ask. **`esc`** closes the popover.
- **Only you can open it.** Opening starts or resumes an agent session, so an agent cannot open the popover through app control.

## What are the buttons in a reply?

An agent's reply can end with a row of buttons such as `open inbox` and `summarize this week`, written as a ` ```button ` fence. Pressing a `send` chip sends its text as your next message in the same conversation; a `prompt` chip runs a background job on the daemon and shows its status under the row; a `command` chip runs an app command. A fence in a message you wrote stays plain text. The syntax and every status are on the [buttons](../editor/buttons.md) page.

## What is the crystal over the message box?

While subagents run in the chat, one line stands over the message box: a working crystal and a count, such as `3 agents`. Click it to unfold the list, and again to fold it:

```
|-- Explore          map the chat transcript pipeline
|-- general-purpose  find every caller of deliver
`-- Plan             draft the migration
```

Each row is one agent: its type, then its task. Past eight rows the list scrolls. While you stay in the chat, a list left open is open again when the next agents start.

The list holds exactly the subagents running now, whichever reply dispatched them. A row appears when its agent is dispatched and leaves the moment that agent finishes or fails, while the others stay; a background subagent stays until it actually finishes. Sending a message, a queued message starting, and Stop leave the list alone. A reload or reconnect keeps every agent still running. Starting a new chat or opening one from `history` clears it. With no subagent running, the line is not there.

Claude Code and opencode report their subagents. Codex and the ACP agents send no subagent events to a chat, so their chats never show the line.

## How do I resume a past conversation?

Click `history` to open a dialog over the chat. It lists the vault's past chats, newest first: Claude Code sessions (terminal and in-app), opencode chats and Codex chats, grouped under `today`, `yesterday`, `past 7 days`, `past 30 days` and `older`. Type to search message text and titles instead.
Enter or a click resumes the row, replaying the earlier turns; the next message continues that conversation. A row from a backend other than Claude Code names it before the time (`opencode // 2h ago`), and opening it from a chat on another backend switches that chat to the row's backend.

A **you / daemon / all** toggle chooses whose chats to list; it resets to `you` each time the dialog opens. Chats the vault's daemon started carry a bot icon, and the same icon marks the tab once you resume one. `Mod+Shift+T` (reopen closed tab) on a closed chat, a whole tab or a pane closed out of a split, resumes its same conversation. A chat closed before its first message reopens empty.

`history` appears only for backends that can list sessions. From a shell, `bismuth chat list`, `bismuth chat read <id>` and `bismuth chat search <query>` read the same history ([CLI reference](../cli/reference.md)).

## How do I hide or delete past chats?

Hover a chat in the `history` dialog and press its `x` to delete it; an undo toast (`deleted chat: <title>`, with `undo`) puts it back.
Right-click a chat for its menu: **Visibility** keeps it away from the daemon or from both AI channels ([visibility](../vault/visibility.md#how-do-i-hide-a-past-chat)), and **Delete chat** deletes it the same way.
**Manage chats** in the dialog's header sets **Default for all chats** and holds **Delete all your chats**, **Delete all daemon chats** or **Delete every chat**, following the you / daemon / all toggle.

- A delete is immediate, with no confirmation; the undo toast is the way back. A deleted chat waits in a trash beside the agent CLI's session files for 10 minutes, so the undo (or `bismuth chat restore`) works until then; after that the chat is deleted for good. Its transcript note, if the daemon has not processed it yet, goes at once. A deleted opencode chat is hidden for those 10 minutes and then deleted from opencode; if Bismuth quits before then, the chat stays.
- `Delete` or `Backspace` on the arrow-key row deletes that chat; the keys are rebindable as `chat-history-delete` in [keybindings](../settings/keybindings.md). Typing in the search box never deletes.
- A restricted chat shows the sidebar's visibility badge. Hiding never restricts you: you still resume and search it.

From a shell: `bismuth chat visibility`, `bismuth chat delete` and `bismuth chat restore` ([CLI reference](../cli/reference.md#chat)).

## What does the header show?

The chat header and the chat's tab name the chat (a `/rename` title, else the conversation's summary), and the name is the same after the app is closed and opened again. The glyph before it marks daemon chats.
While the conversation is [private](#how-do-i-keep-a-conversation-private), the right side leads with `private` and the glyph is an eye-slash. Two readouts appear on the right once data arrives: a `context [####......] 42%` meter, which turns danger-toned from 80%, and `[N mcp servers down]` when a configured MCP server is not connected. A server still connecting is not counted; the readout follows by itself once it connects or fails. When all servers are connected the corner stays quiet.

Press the MCP warning to see which servers are down and what each reported (`failed`, `needs auth`). The panel has two actions:

- `hide` closes the warning in every chat until the app reloads. It comes back as soon as a different server goes down.
- `never show again` adds the down servers to `chat.mutedMcpServers` in `.settings` ([settings reference](../settings/reference.md#chat)). Those servers never raise the warning again; a server not in that list still does.

## How does a reply point at lines of a note?

A chat reply links to lines of a note when the editor shows line numbers (`editor.lineNumbers: true` in `.settings`, [settings reference](../settings/reference.md)). The agent writes `[[Proposal#L12]]` for one line or `[[Proposal#L12-L18]]` for a range, the reply shows `Proposal:12` or `Proposal:12–18`, and a click opens the note with those lines selected beside their gutter numbers ([line anchors](../vault/wikilinks-tags.md#which-wikilink-forms-are-supported)).
With line numbers off the agent is not told about line links, so replies do not cite numbers you cannot see. Claude and ACP agents read the setting when a chat starts, so a toggle reaches the next chat; Codex and opencode read it on every message.

```text
The claim to tighten is [[Proposal#L12]]; the evidence sits in [[Proposal#L3-L8]].
```

## How do I edit a table in a message?

A table you type or paste in the message box renders as the same editable grid a note shows: click a cell to edit it, and the change lands in the message text that Enter sends. A table in a reply is read-only: drag over its words to select them, click a link in it to open it, and drag a column's `|` or press `∞` to change its width.

## What goes wrong?

- `<agent> isn't installed`: Install the CLI, then reopen the chat, or switch with the row on the setup screen.
- A refusal screen about hidden notes. Bismuth cannot hold the chosen backend to the vault's hidden files. Pick [a backend it can hold](../vault/visibility.md#which-ai-backends-can-honour-hidden-notes), or lift the restriction.
- `No local model server answered at <url>`: `localModel` is on and the server is down or lists no models. Start it, or turn the setting off ([local models](local-models.md)).
- A muted `retrying // attempt 2 of 3` line under the working row. The model server failed a call and the backend is trying again. The line clears when output arrives; when the attempts run out the turn ends with the server's error.
- Every tool call prompts, or none do. The permission mode decides: chats start in Bypass. Pick Default for prompts.
- A reply is cut off after the laptop slept, the window reloaded or the connection dropped. A reply survives all three: the turn keeps running on the machine while the app is away, and when the tab reconnects it shows the conversation so far and the rest of the reply streams in. A permission or question the agent was waiting on appears again. A chat that finished while the app was away shows the full reply on return. A private chat does not survive being disconnected past the grace period: it shows `This private chat ended while the app was disconnected, and was erased.`
- A reply stops when you quit the app or restart core. Both stop the turn in flight, so the reply ends where it was. The conversation itself stays on disk: open it from `history`, or reopen the tab, and send a message to continue.

## How it works

### One session per chat

The Claude driver in `core/src/chat.ts` keeps a registry of sessions (`core/src/chat/registry.ts`) keyed by a client chat id, mirroring `core/src/terminal.ts`.
Each session holds one long-lived Agent SDK `query()`, an input mailbox that feeds it turns, the current output sink, the in-flight permission map and the always-allow set. A user turn pushes one `SDKUserMessage` onto the mailbox; `close()` ends the stream.
`query()` runs `claude` from `whichClaude()` as `pathToClaudeCodeExecutable`, with `cwd` set to the vault and the `claude_code` system-prompt preset, so relative paths and `CLAUDE.md` behave as in the TUI. The preset's `append` is `chatInstructions` (`core/src/chatInstructions.ts`): `CHAT_RENDERING_NOTE`, which tells the agent the transcript typesets `$…$` and `$$…$$` math, the line-citation note when line numbers are on, and in a vault the daemon's name and personality (`chatPersonaNote.ts`), the `bismuth` CLI note and your page on [how to answer](../daemon/memory.md#the-page-on-how-to-answer) (`chatAnswersNote.ts`). Every other backend carries the same text through its own channel ([providers](providers.md)).
With `editor.lineNumbers` on, `CHAT_LINE_REF_NOTE` (`core/src/chatLineRefNote.ts`) follows the rendering note: it tells the agent to cite lines as `[[Note#L12]]` links, counted from 1 over the whole stored file. `createSession` reads the setting once per session (`chatLineRefNoteFor`); with it off the note is an empty string and is left out.
When the chat's `cwd` sits in a vault, the `append` continues with `AGENT_CLI_NOTE` (`core/src/agentCliNote.ts`). The note says the `bismuth` CLI does everything Bismuth does, that no `--vault` is needed inside the vault, that the shell already starts in the vault folder so commands run there without a `cd`, where `bismuth --help` and `bismuth docs search` lead, that the `bismuth calendar` commands and `calendar/overview.md` read and change a calendar's events instead of grepping its file, never to run anything inside Bismuth.app, and that a note the agent writes or edits does not open with a `#` heading repeating its title, because the editor already shows the file name as the note's title.

- The agent's shell. The spawn env carries `CLAUDE_ENV_FILE`, `BISMUTH_VAULT` and `BISMUTH_CLI` (`agentShellEnv` in `core/src/agentEnvFile.ts`). Claude Code replaces `PATH` in its Bash tool with its login-shell snapshot, so `PATH` in the spawn env never reaches the agent; instead Claude Code sources `CLAUDE_ENV_FILE` before every Bash command. That file is `~/.bismuth/agent-env.sh`: it prepends `~/.bismuth/bin` to `PATH`, then sources the `CLAUDE_ENV_FILE` you had set before, which Bismuth carries as `BISMUTH_PREV_CLAUDE_ENV_FILE`. `BISMUTH_VAULT` is the vault the chat's `cwd` sits in, so a flagless `bismuth` command and the visibility gate both resolve it. `BISMUTH_CLI` names the installed binary when one exists.
- Searches. `Grep` and `Glob` stay on in a vault that restricts notes, and the `bismuth_cli` MCP tool runs through the same visibility gate as `bismuth` typed in the session's own shell ([searching such a vault](../vault/visibility.md#can-an-ai-session-still-search-a-vault-with-hidden-notes)).
- No API. A missing `claude` sends `{type: "error", code: "no-claude"}` and returns. The driver never falls back to an API.
- Cost. With machine-login auth the SDK reports `apiKeySource: "none"` and a notional cost, so the `result` frame sets `costUsd` to `null` unless the source is something else.
- Permission mode. The client sends the picked mode (the app default, Bypass, or your last pick) on `open`, `user` and `resume`, and with `set_permission_mode`. The session is created in it; an unknown value on those three frames is read as `default`, and a session with none starts in `default` whatever your Claude Code settings name (the SDK passes `--permission-mode default`). A visibility respawn starts in the mode the chat is on.
  `allowDangerouslySkipPermissions: true` is required for that: without it the CLI silently refuses to enter bypass and every tool call still prompts. The visibility deny rules are policy-tier, so they hold under Bypass.
- Effort is applied live with `Query.applyFlagSettings({ effortLevel })` and kept on the session so a visibility respawn re-applies it.
- Retries. The spawn env sets `CLAUDE_CODE_MAX_RETRIES` to 2 for a chat on a local model and 3 otherwise (`claudeRetryEnv`), since the CLI's own default of 10 with exponential backoff takes minutes to give up on a failing server. A value you set yourself wins. The CLI's `api_retry` status message becomes a `retry` frame (`retryFrameOf`).
- Small windows. A chat on a local model whose loaded window is small opens with less (`claudeTier` in `claudeBudget.ts`, the window from `session.local.windows`). `full` is the CLI's own profile; `brain` is the lean profile with the session-start brain block; `lean` is the lean profile without the brain block and without Claude Code's preset prompt, whose 8.4k characters do not fit a small window, so the system prompt is `chatInstructions` plus the working directory (`claudeSmallWindowSystemPrompt`). The lean profile sets `settingSources: ['project']`, which keeps the vault's own `CLAUDE.md` and `.claude/skills` and drops your user-level CLAUDE.md, rules, plugins and MCP servers; it passes Bismuth's MCP server alone with `strictMcpConfig`, and allows `Bash`, `Read`, `Edit`, `Write` and `Skill`. The lean profile also sets `CLAUDE_CODE_MAX_OUTPUT_TOKENS` (`claudeOutputEnv`) to the room the window leaves past the opening and a chat's growth, at most a quarter of the window and at least 512 tokens, because the CLI refuses a prompt locally when it plus its reserved reply exceeds the window; a value you set wins. The brain and lean tiers set `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1` (`claudeSkillsEnv`) unless you set it yourself, so the CLI's bundled skills stay out of the opening. The thresholds and the measurements behind them are in the header of `claudeBudget.ts`; [local-models.md](local-models.md#how-does-a-claude-chat-fit-a-small-context-window) says what you see.
- Browser use: `--chrome` is passed (as `extraArgs: { chrome: null }`) whenever the catalog says the backend supports computer use, which today means Claude Code. There is no setting or toggle for it, and it needs a Chromium-based browser on the machine.
- Subagents: `chatSubagentRoster.ts` turns an `Agent` or `Task` tool call into a `running` `subagent` frame, its tool result into `done` or `failed`, and keeps a backgrounded call `running` until the SDK's `task_notification` for its `tool_use_id`. The opencode translators feed the same roster from opencode's `task` tool. Only live turns feed it, never history replay.
- The drain loop: `drain(session)` iterates the `query()` generator and translates each SDK message into frames. An error, including "Reached maximum number of turns", becomes an `error` frame rather than a crash, and a session that ended on its own is evicted so the next send respawns it.
- `sendMessage` and `resumeSession`: The first `sendMessage` for a chat id creates the session and starts the drain loop; later calls push a turn, cancel any pending teardown, refresh the sink and update `cwd`.
  `resumeSession` binds a chat id to an existing session with `options.resume`, pushing no turn, so the `init` manifest streams in; an existing session is closed first.

On the frontend, `app/src/chat/chatSessions.ts` retains one `ChatSession` (`chatSession.ts`) per open chat id, in its own reactive root, holding the WebSocket, transcript, draft, queue and picker state. `ChatView` is a disposable view over it. Only the active tab's panes are mounted, so a tab switch unmounts `ChatTranscript`; it saves its scroll spot per chat id as it scrolls (`chatScrollMemory.ts`): either the bottom, or a row and an offset into it, since the rows change height after a remount as their note views mount. It saves the same spot per pane in `paneScrollMemory.ts`, which a restart reads first. On mount it re-applies the spot every frame until the content height has been still for a moment or the person scrolls. A resumed conversation, a sent message and a new turn at the end hold the bottom the same way, and once it is still a row that grows later (a diagram, a picture) keeps it there until the first wheel, touch, press or key in the list. The `latest` button glides the list to the bottom frame by frame (`chatJump.ts`), timed by `--dur-pop` on `--ease` (read through `tokenMs`, as `QuickAsk` reads its tokens); each frame re-reads the bottom, so a streaming reply cannot leave it short, and a wheel, touch, pointer or key in the list stops it where it is.
Each transcript frame is folded into the store by `applyChatFrame` (`chatTranscriptLogic.ts`), and the store write returns the store proxy rather than going through `setTranscript(produce(…))`, so a streamed token costs the same in a long chat as in a short one: Solid deep-unwraps a raw array on every write. `ChatTranscript` lays its rows out in block flow for the same reason, since a flex column re-lays out every turn when the streaming one grows. `bench/chatStreamPerf.ts` measures both.
`ChatTranscript` draws only the end of a long conversation, `WINDOW_PIECES` transcript items at a time (`chatTranscriptWindow.ts`), and draws the piece before it when the person scrolls near the first drawn turn. A saved scroll spot counts rows from the start of the whole conversation, so it holds however much is drawn.
The chat list opens on the rows it last read (`chatList.ts`) and refreshes them in the background; a delete, a restore or a visibility change drops every kept list. With none held, it first asks with `quick=1`, so the rows that need no server start show before the rest.
Only a tab or pane close disposes a session, and its clean `ws.close(1000)` tears the backend session down. A chat tab is a pane content id `::chat:<chat id>` (`CHAT_PREFIX` in `tabIds.ts`) routed by `PaneContent.tsx`.

### The /chat WebSocket

`GET /chat?chatId=<id>[&rebind=1]` upgrades to a text-JSON protocol, behind the same origin allow-list as `/terminal`. The client sends commands discriminated by `type`.
The `open`, `user` and `resume` messages also carry an optional `provider`, which the server resolves with `resolveBackendId` before routing.

| Client message | Effect |
|----------------|--------|
| `{type: "open", permissionMode?}` | Spawn the session now, so the manifest, model list and permission mode stream before the first message. No-op when a session exists |
| `{type: "user", text, images?, id?, permissionMode?}` | Run a turn. `images` is `{media_type, data}[]`; entries with an unsupported MIME type or empty data are dropped. `id` is the client's own name for the message, which `received` and `delivered` answer with |
| `{type: "resume", sessionId, permissionMode?}` | Bind to an existing session; the server answers with exactly one `history` frame |
| `{type: "permission_response", id, behavior, always?}` | Answer a `permission` frame |
| `{type: "question_response", id, answers?, cancelled?}` | Answer a `question` frame; `answers` maps each question's text to the chosen string, multi-select comma-joined |
| `{type: "set_permission_mode", mode}` | Switch permission mode live |
| `{type: "set_model", model}` | Switch model live |
| `{type: "set_agent", agent}` | Switch the primary agent (opencode) |
| `{type: "set_effort", effort}` | Switch effort live |
| `{type: "set_private", private}` | Toggle the conversation private; the backend erases it when it ends |
| `{type: "stop"}` | Interrupt the in-flight turn, leaving the session resumable; with a Claude subagent running, end the reply and leave the subagents running instead |

The server answers with `ChatFrame` messages, defined in `core/src/chat/frames.ts` and re-exported from `core/src/chat.ts`:

| Frame | Meaning |
|-------|---------|
| `manifest` | Per-turn `{model, permissionMode, slashCommands, tools, mcpServers, commandDetails?, commandHints?}` from each SDK `init`, and again after a typed `/model` that switched; drives `/` autocomplete and the MCP-down readout. `commandDetails` and `commandHints` map a command name to its description and argument hint |
| `mcp-status` | `{mcpServers}`: the statuses alone, sent as a server the manifest named `pending` settles. Core reads them until none is pending |
| `assistant-text`, `thinking` | Streamed deltas; an `assistant-text` with `start: true` opens a new text block, which the transcript renders as its own bubble |
| `user-message` | A past user turn, sent only inside a `history` frame or a session replay; carries persisted images as `data:` URLs, and in a Claude chat the `id` the message was sent under |
| `tool-use` | `{id, name, kind?, input}`; `name` labels the chip and the optional `kind` (`read`, `edit`, `search`, `execute`, from ACP) picks its icon |
| `tool-result` | `{id, content, isError}` |
| `permission` | `{id, toolName, input, outside?}`: asks the user to approve or deny. `outside` is `{places, always?}`, with one `{landing, link?, folder?}` per place and the label of the always button, when the agent's `bismuth` command would [write outside the vault](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault) |
| `question` | `{id, questions}`: 1 to 4 multiple-choice questions |
| `result`, `done` | A turn ended (`isError`, `numTurns`, `costUsd`), then fully drained; `done` carries `idle: true` when a reconnect finds no turn running |
| `subagent` | `{id, agentType, description, status}` with `status` `running`, `done` or `failed`: an upsert keyed by `id`, sent live and inside a `history` frame from the session's log, never in a disk history replay; feeds the subagent list |
| `background` | `{running}`, how many background shells and workflows a Claude chat has going (`core/src/chatBackgroundWork.ts`): sent when the count changes and to a window that reconnects. A tab whose count is above 0 is not [closed for being old](../settings/layout.md#close-old-tabs-by-themselves) |
| `delivered` | `{ids}`: the backend took up these user-frame ids; empty `ids` means the backend started a turn by itself, such as a subagent's report |
| `models` | The models this login can run, each with `effortLevels` and an optional `free` flag; sent once per session |
| `title` | The conversation summary, which names the tab. `resumed: true` marks one from a resumed session; the client takes that only when the chat has no name yet |
| `session` | `{sessionId, origin}`; the client stores it by tab id so reopening resumes the conversation |
| `context` | `{percentage, totalTokens, maxTokens}` after each turn |
| `retry` | `{attempt, maxAttempts?, delayMs?, error?}`: the backend is trying a failed model call again. The transcript shows one muted `retrying // attempt N of M` line (`retrying // attempt N` when no cap is named) until the next output or the result clears it |
| `auth` | opencode credential state; stored, not rendered |
| `agents` | `{agents, current}`: the backend's primary agents and the one the session runs; an empty list hides the control |
| `model-refused` | `{model, current}`: a `set_model` the backend refused; `current` is the model the session keeps |
| `received` | `{ids}`: the first frame on a `rebind=1` socket, naming the latest `user` frames the server took from this chat, by id |
| `history` | `{frames, turnActive}`: the whole conversation so far, sent once in answer to every `resume`. The client replaces its transcript with `frames` and shows a working state when `turnActive` is true. An empty `frames` leaves a transcript the app already holds in place. The subagent list is rebuilt from the `subagent` frames inside it, and an error that arrived while the resume was pending stays shown. A tool result longer than `TOOL_RESULT_SHOWN` characters is cut to what a tool row shows (`core/src/chat/historyFrames.ts`), since one long chat can hold many megabytes of them |
| `error` | `{code, message, ended?, binary?, restrictedCount?}` with `code` one of `no-claude`, `no-opencode`, `no-binary`, `visibility-refused`, `local-model-unreachable`, `spawn`, `exit`, `stopped`, `error` or `session-gone`. `ended: true` means the conversation is over and the next message starts another one |

`visibility-refused` carries a count of restricted notes and never their names. `no-binary` names a missing Codex or ACP CLI; the chat session maps all three missing-binary codes to the setup screen. `session-gone` answers a `rebind=1` connection whose session was already torn down; see [Connection lifecycle](#connection-lifecycle).

Assistant prose and thinking stream from `content_block_delta` events (`includePartialMessages: true`). When the final `assistant` message arrives, the loop skips blocks already streamed and emits only its `tool_use` blocks.
`streamEventFrame` turns each stream event into a frame, and a text block's `content_block_start` marks that block's first delta with `start: true`; history replay marks every text block the same way.
The transcript joins deltas into the trailing text part only until a `start` arrives, so two text blocks with nothing visible between them (an empty thinking block streams no delta) never merge, and a block ending in a code fence still closes it.
The single `translateSdkMessage(msg, { live })` function serves both the live loop (`live: true`) and history replay (`live: false`), so a replayed conversation renders like a live one.

### Private conversations

The eye-slash toggle sends `set_private`, which the router hands to the owning backend's `setPrivate` (`core/src/chatProviders/index.ts`). The router also keeps the chat id in `privateChats` (`privateErase.ts`), which every driver reads when it creates a session, so a session that follows an ended one is private too. A driver keeps the flag on its session and acts on it when the session closes, so the conversation keeps its native continuity while it runs.

- Claude (`core/src/chat.ts`). When the drain loop ends (the `claude` child is done writing) with the flag on, `erasePrivateTranscript` drops the conversation's `chatModelStore.ts` entry and deletes `~/.claude/projects/*/<session id>.jsonl` and its `<session id>/` directory. While the flag is on, the session id has a mark in `~/.bismuth/private-chats/` (`core/src/privateChatMarks.ts`), which is how the daemon knows to leave the log alone. The ACP adapter that runs Claude Code marks its sessions the same way, and a mark goes once the erase has deleted the log.
- opencode. `closeChat` calls `erasePrivateSession`: `DELETE /session/{id}` through the shared server, or `opencode session delete <id>`, after a run-mode child has exited.
- codex and the ACP agents. The codex driver and the ACP driver's `closePrivate` stop the agent, wait for it to exit, and run its eraser from `core/src/chatProviders/privateErase.ts`, named per agent by `privateErase` in `acp/agents.ts`. goose also sends ACP `session/delete` first (`privateDeleteRpc`). SQLite deletes there run with `secure_delete` on and truncate the write-ahead log.

The app side (`chatSession.ts`) forgets the tab's remembered session id while the toggle is on, so a reopened tab never tries to resume an erased conversation, and resets the toggle whenever the tab starts another conversation.

The erase per backend, from each CLI's own source or docs:

| Backend | Erased when the conversation ends |
|---|---|
| `claude`, `claude-code-acp` | `~/.claude/projects/*/<id>.jsonl` and `<id>/` |
| `opencode` | server `DELETE /session/{id}`, else `opencode session delete <id>` |
| `codex`, `codex-acp` | the thread's rollout files, shell snapshots and `session_index.jsonl` line, and its rows in `state_5.sqlite` and `thread_history_1.sqlite` |
| `goose` | ACP `session/delete`, then `llm_request.*.jsonl` logs written since the chat opened |
| `cline` | `cline history delete --session-id <id>` and `<data dir>/sessions/<id>/` |
| `gemini` | the session's chat, log, tool-output and session files under `~/.gemini/tmp/*/` |
| `openclaw` | `openclaw sessions delete <key> --yes`, then the `.jsonl.deleted.*` archive it leaves |
| `hermes` | `hermes sessions delete <id> --yes` |

### Messages, permissions and questions

`makeUserMessage` shapes the SDK message. With no images, the content is a plain string, which the CLI needs to run its own slash-command expansion; an array of blocks would reach the model as literal text and `/compact` would never run.
With images, content is an array: an optional text block, then one base64 image block per attachment. Bun silently drops a `/chat` frame over about 16 MB, which would leave a turn waiting forever, so the client caps one message's images at about 12 MB of base64. `shrinkImageFile` re-encodes an image through a canvas before it is staged: scaled to `MAX_IMAGE_EDGE`, then its own lossless type, then JPEG at falling quality until it fits `TARGET_IMAGE_BYTES`. `attachmentWouldOverflow` checks the message's total at attach time, so a staged image is always one the send accepts.

`canUseTool` fires only for tools your Claude Code settings do not already allow. A tool in the session's `alwaysAllow` set returns allow at once. Otherwise the driver emits a `permission` frame and parks the promise until `permission_response` arrives; teardown denies every parked prompt.

AskUserQuestion arrives through the same `canUseTool` channel, not `onUserDialog`, which does not fire for a programmatic `query()`. The driver intercepts the tool, normalizes its questions (`extractAskUserQuestions`), emits a `question` frame and parks the promise.
`buildAskUserQuestionAnswer` then returns `{behavior: "allow", updatedInput: {...input, answers}}`; a skip returns the input unchanged so the tool reports "no answer selected" and the turn continues.
A pending question blocks the turn from ending; a follow-up sent meanwhile is read once the turn moves on. Stop cancels every parked question.

Stop with a subagent running never calls `interrupt()`, which stops every running subagent and background task, foreground or not. `planStop` in `chatSoftStop.ts` picks the path from the session's subagent roster. With a row running, `abortTurn` calls `backgroundTasks(<tool_use id>)` for each running subagent call, so the turn stops waiting on it while its own tools keep running, then pushes `STOP_NOTICE` with `priority: 'now'`, which ends the reply at its next step.
The notice turn's `system/init` delivers nothing (`softStopInit`), so a message sent before the Stop is delivered by its own echo. A finished subagent's `task-notification` starts a turn the client did not send; its `system/init` finds no active turn and emits `delivered` with empty `ids`, which shows the turn as busy. History replay drops the notice and turns a `task-notification` input into a turn boundary instead of a user bubble.

A user frame carries an `id`. `pushTurn` passes it to the SDK as the message `uuid` and records it as pending; the session spawns with `replay-user-messages`, so the SDK echoes each message as it takes it up, and the drain turns that echo, or the next turn's `system/init` (a slash command never echoes), into a `delivered` frame.
The client keeps the ids it sent and treats a `done` as the end of the busy state only when every one has been delivered: a `done` that arrives while a sent message is still waiting belongs to an earlier turn, such as the one Stop just ended.
The client places a message still waiting below the reply that is running (`waitingTail` in `chatTranscriptLogic.ts`), so the running reply's output keeps landing above it, and the `delivered` frame moves the message to the read point. Stop marks the running reply `stopped` (`markStopped`), and output the backend had already sent lands in that same reply. Output after a reply's `result` opens a new reply, so a turn the backend starts by itself lands below the one that ended.
Two messages read into one turn produce one `result` and one `done`, so the client never counts turns. `chatTurnGate.ts` holds both rules: `deliveryDone` and `settleDelivered` for this backend, and the stale-`done` count after a Stop for backends without `midTurnMessages`.

The per-turn `system/init` message lists command names only, so descriptions and argument hints come from the SDK's full command list: `Query.initializationResult().commands`, read at spawn, and the `system/commands_changed` message, which replaces the list when skills appear mid-session.
`commandMetaFrom` keys both by name, keeps the first entry when a name repeats (a user skill shadowing a built-in), and decodes the HTML entities the SDK escapes descriptions with. The session keeps the result, and `emitManifest` attaches it to every manifest; a command list that arrives after a manifest re-sends that manifest.
In the app, `slashTokenAt` (`chatSlashCommands.ts`) finds the `/command` token under the caret, which `ChatComposer` reports on every edit and caret move; `matchSlashCommands` ranks the popover's rows by relevance group and then by `ChatSession.slashCommandUse()`, a scorer over the `slash:<name>` keys of the frecency store (`app/src/frecency.ts`), which `send()` feeds through `recordUse` for each sent message that leads with a known command. `PopoverList`'s `columns` layout aligns name and description, and `slashArgHint` decides when `ChatComposer` draws the hint as a CodeMirror widget at the caret. `ChatComposer` marks each known command in the draft with a `cm-skill` decoration from the session's command list (`skillMarks`, `app/src/editor/skillMarks.ts`). `parseChatSlashCommand` turns `/new` and `/clear` into one client command that `applyLocalCommand` answers with `startNewChat()`, so a backend's own `/clear` never runs. `ChatUserTurn` finds a sent message's leading command with `splitLeadingSkill` and hands it to `ChatTextBubble`'s `skills`, which `NoteProse` marks with the same `skillMarks` decoration, in the interface face (`skillFace: 'ui'`). A turn whose `sentAt` is younger than `FRESH_MS` when it mounts waits for that mark and mounts `ChatSkillEmanate` on it, which sets `data-skill-kick` on the mark for its swell and portals a `ChatSkillWave` into its pane (`[data-pane-leaf]`, else the nearest `[data-chat-surface]`), centred on the mark by `skillWaveGeometry` (`skillWaveGeometry.ts`) and timed by `--dur-emanate`.

`/mcp` is the one slash command answered locally. `isMcpCommand` matches a bare `/mcp`, and `answerMcpCommand` calls `Query.mcpServerStatus()`, formats it with `formatMcpStatus`, and emits an `assistant-text` reply and, when no turn is running, a synthetic `result` and `done`.
It never touches the input queue, so the agent's own disk history does not hold it. The command and its reply are in the session's transcript log, so a reload shows both.

### Editor context and memory recall

`app/src/chat/chatContext.ts` holds the freshest list of open files, the active file and per-chat `@` references; `App.tsx` publishes it on every tab change, filtering out non-note tabs.
`buildEditorContextText` (pure, in `chatEditorContext.ts`) renders the block and drops any path whose resolved visibility is `hidden`. Its input is `{ activeFile, activePane?, openFiles, selection, selectionPath?, hiddenPaths, referencedFiles?, instruction?, flashcard?, previewPage?, commentSources? }`. `commentSources` holds the current text of the active note and the selection's note (`.md` only, flushed from their open editors; a read slower than 800 ms yields none), which `formatCommentsForAgent` (`core/src/noteComments.ts`) turns into the numbered comment lines. `Current flashcard (card n of total, …):` and its fenced `Front:`/`Back:` follow the tabs and references, only while `flashcard.deck` is the visible active file and the card's source note is not hidden; `FlashcardsView` publishes the snapshot through `publishFlashcard`, and `buildEditorContext()` reads it with `getFlashcard(activeFile)`. `Active pane:` names a pane that is not a file, labelled by `paneContextLabel.ts` (`knowledge graph (<mode>)`, `daemon inbox`, `daemon crons`, `daemon services`, `daemon log`, `terminal`, `export options for <path>`); only the export form names a path, which `extractEditorContextPaths` in `core/src/chat/editorContextPaths.ts` reads for recall. `Viewing page <n> of <count> of <path> (<mode>, <pct>% zoom)` follows the tabs and references while the active file is a PDF or image shown in a registered preview pane (`previewPanesFor` in `app/src/preview/previewPanes.ts`; the chat's context pane, with the first registered pane as the fallback) and is not hidden; an image reads `Viewing <path> (<mode>, <pct>% zoom)`. `Instruction:` is always the first line of the block, newlines collapsed: one line of guidance set per chat with `setChatInstruction(chatId, text)` in `chatContext.ts` and read back with `getChatInstruction`. The result is `""` when there is no visible active file, pane, selection, reference or instruction.

`App` publishes `activeFile`/`activePane` for the focused pane, or, when the focused pane is a chat, for the most recently focused non-chat pane of that tab. The selection comes from `app/src/chat/appSelection.ts`, which tracks document `selectionchange`: a CodeMirror selection (through `selectionInView`) carries its note path, and any other DOM selection carries the nearest `data-pane-content` path (null for sentinels). A collapsed selection outside a chat clears it; selections inside a chat surface (`[data-chat-surface]` or a `::chat:` pane) never replace or clear it, and selections in the export preview or outside any pane are never sent. `buildEditorContext()` in `chatSession.ts` gathers `getEditorTabs()`, `getAppSelection()` and `getChatReferences()` and delegates the string-building to `chatEditorContext.ts`. `send()` prepends it to the wire text only, and skips it for a slash command, since Claude Code recognizes a command only at the start of a message.
`stripEditorContext` removes the block again when a session is replayed, so a past bubble shows only what you typed. The CLI stores a slash command as `<command-message>`/`<command-name>`/`<command-args>` markup, and `commandRecordText` (`translate.ts`) turns it back into `/name args` on replay.

When the vault's daemon is enabled, the driver passes SDK hooks to `query()` that call the core recall service (`recallServiceFor`, `core/src/memoryRecall.ts`): `UserPromptSubmit` (mode `prompt`, and on the first prompt mode `session-start` for [the brain](../daemon/communication.md#the-session-start-brain)), `SessionStart` (the brain again after a compaction or `/clear`) and `PostToolBatch` (mode `tool`, once per batch of parallel tool calls).
The service dedups per session, so a note shown at the prompt is not injected again unless its content changed. The `daemon.recall.{enabled,midTurn}` and `embeddings.enabled` settings are read live on every call. opencode's per-turn `system` recall uses the same service in mode `prompt`.

### Quick ask

`app/src/quickAsk/` holds the popover: `QuickAskHost` is mounted by `App.tsx`, which passes it `settings.chat.quickAskPlacement`, `QuickAsk.tsx` renders it, `quickAskState.ts` owns its state and `quickAskLogic.ts` its pure placement, motion and resume-list logic. The popover's anchor (which keys its chat, and owns outside clicks) is the caret when focus is inside a CodeMirror note editor (the key fires while typing; CodeMirror binds no `Mod+K`), otherwise at the top of the focused pane. The `quick-ask` command (interactive, and in `UI_CONTROL_BLOCKLIST`) opens it the same way.

- **The body is `ChatSessionBody`.** `QuickAsk` hosts `chat/ChatSessionBody` in its `column` variant, the same body the feedback interview uses, so the transcript, composer, attachments and `ChatControls` row are the chat tab's own components. The header row and placement are the popover's.
- **One chat per anchor key.** An anchor carries a `key`: the note path for a caret anchor, the focused leaf's content for a pane anchor. `openQuickAsk` looks the key up in the remembered list (`QuickChatEntry`, persisted under `bismuth-quick-ask-chats-v1`, capped at `QUICK_CHAT_CAP`; each window keeps its own copy as the source of truth and writes it through) and reuses that chat id, or mints `quick-<uuid>`. `App`'s retained-chat set (`chatContents`) includes `quickAskChatId()` while the popover is open, so the registry creates the `ChatSession`, which resumes the conversation from `chatSessionStore` like a reopened chat tab. `closeQuickAsk()` releases the session; `closeQuickAsk({ forget: true })`, used when no user turn was sent, also drops the list entry, the session-store entry and the provider key. An id that falls off the list is forgotten the same way.
- **Opening is a person's act.** The session starts or resumes when the popover opens, which is safe because `quick-ask` is refused to app control; the keybinding, the command palette and the toolbar are the only ways in. `apply` also requires a trusted click.
- **Asking is read-only on a backend with modes.** Whenever the popover's session appears, the host sets the chat's instruction line (`setChatInstruction`: answer briefly, do not edit until the user presses apply) and puts the session in `default` permission mode with `ChatSession.setPermissionModeLocal(mode)`, so an edit attempt raises the permission card even though the app default is `bypassPermissions`. `setPermissionModeLocal` sets this session's mode, which the first-manifest push and every later manifest reconcile read, and sends `set_permission_mode`, but never writes the persisted last mode that `setPermissionMode` writes and every new chat reads. Backends with `permissionModes: false` in `core/src/agentBackends/catalog.ts` have no modes, so only the `Instruction:` line applies to them.
- **Apply.** `apply` flushes the note's unsaved buffer (`flushEditorByPath`; when it cannot be saved, a toast says nothing was applied and nothing is sent), switches the session to `acceptEdits` locally and sends the apply message through the session's draft, restoring whatever was typed; the daemon edits the file and the open editor picks the change up through its normal external-change reload. When that turn's streaming ends, the host switches the session back to `default`.
- **Placement and dismissal.** For `caret`, `popoverPlacement` picks the side of the caret from the room alone (below when `PREFERRED_ROOM` fits or below is roomier), so growth never flips it, and returns a `maxHeight` of that room capped at `MAX_HEIGHT`. For `center` and `corner`, `windowPlacement` places it against the window: `center` at the palette's width (`CENTER_MAX_WIDTH`) with its top where `ui.paletteTopOffset` puts the palette's, or on the line a centred palette's tallest top sits on; `corner` flush right with its `bottom` on the status bar (`[data-status-bar]`), so it grows upward with no position to recompute, and with no hairline on the two edges it touches. The panel is a portaled fixed layer with no backdrop. An outside press is a dismiss only when it lands in the app's own top-level layer and moves no more than `CLICK_SLOP` before release (`isClick`); presses in another portaled layer (the model menu, the history dialog) belong to that layer. `Esc` dismisses unless already `defaultPrevented` or focus sits in another layer.
- **Drops.** The panel uses `createChatDropTarget` with `capture: true`, so its native-drop listener claims a drop on the popover before the note editor underneath. It carries `data-chat-drop="<chatId>"`; `dnd/viewDrag.ts` resolves that to a `{ kind: 'chat' }` target ahead of panes, and `App` delivers a `mention` to that chat, lighting the popover's `DropCue` while the drag is over it.
- **Motion.** `QuickAsk` animates with the Web Animations API from the theme's motion tokens (`--dur-pop` to open, `--dur` to close, `--dur-grow` per growth step, all on `--ease`), read through `tokenMs`, which evaluates the `calc(… * var(--motion-scale))` form a custom property computes to. `enterKeyframes`/`exitKeyframes` are per placement; `growKeyframes` clips the new part away on the growing edge and reveals it each time the panel's `ResizeObserver` sees it lengthen. Closing unmounts the panel first, so an inert clone, given the last measured height and the remembered scroll positions, plays the exit and removes itself. `prefers-reduced-motion: reduce` or a zero `--motion-scale` skips every animation.
- **Hand-off.** `open in chat` clears the instruction and adds a `::chat:<id>` tab to the active window, then `handOffQuickAsk()` clears the popover's hold on the id and drops its list entry; the session keeps its mode. The same `ChatSession` stays retained throughout, so the stream never reconnects.

### Connection lifecycle

A chat's session outlives its socket: a turn in flight keeps running while the app is disconnected, and the app rebuilds the reply when it reconnects.

**Close.** Socket close code `1000` (an intentional tab close) tears the session down at once (`closeChat`). An abnormal close (reload `1001`, drop `1006`) detaches the sink and arms a teardown after a grace period (`BISMUTH_CHAT_GRACE_MS`, default 30 s). While `turnActive` is true the timer re-arms instead of closing, and a timer that fired mid-turn re-arms once more after the turn ends, so the session closes only after a full grace with no turn running. The detach is identity-guarded: on a half-open drop the client's new socket may already have rebound the session, and the stale close must not kill it.

**Transcript log.** Every live session keeps a log of the conversation: the user's messages plus the transcript frames (`assistant-text`, `thinking`, `tool-use`, `tool-result`, `subagent`, `result` and `error`), with consecutive text and thinking deltas coalesced into one frame. Manifest, models, context and `done` stay out of the log. While the sink is detached, frames buffer with deltas coalesced, keeping the most recent tail. Permission and question frames the user has not answered are held apart from the log until answered, denied or the turn ends.

**Header frames.** A session sends its model list once, so it keeps the latest `models`, `agents`, `auth`, `context` and `manifest` frame for a window that opens onto it later (a reload, a reopened tab). That window's first socket gets them in answer to `open`, or ahead of the `history` frame in answer to `resume`, with the model and agent the session runs now. They fill the model dialog, the slash command list and the agent picker without waiting for a turn. A reconnect (`rebind=1`) gets none, because the window still holds its own.

**Resume.** Every `{type: "resume", sessionId}` gets exactly one `history` frame:

- When the chat id's live session already is that conversation, the history comes from its log. The session is not torn down and keeps running, and the sink rebinds without flushing the frames buffered while the app was away, since the history already holds them. Any unanswered permission or question frames are sent again after the history.
- Otherwise the history comes from the backend's disk history, merged with whatever the resumed session has logged so far. An ACP agent that replays the conversation while loading supplies it through that replay.
- An ACP agent with no disk history answers from a small cache holding the log of a session the grace closed. The cache is bounded and an entry is deleted once read. A private chat is never cached.

**Reconnect.** On every reconnect while a non-private conversation has had a turn, the app sends `resume` for it. A sleep leaves the old socket half-open, so frames sent into it are lost; the `history` frame rebuilds the reply. A reconnect before the first turn sends no `resume`, since nothing is stored to resume.
A message no frame has confirmed is checked against that history (`lostMessages` in `chatReconnect.ts`): by its `id` where the history has one, else by its words.
A missing one is sent once more, and one already sent twice, or stopped since, returns to the composer. With no history to check against (a private chat, or a first turn with no session id), the `received` frame and `session-gone` decide: a message a live session took keeps its bubble and its answer lands under it, and one the server never took, or that went with its session, returns to the composer.

**`session-gone`.** A reconnect with `rebind=1` to a session already torn down gets `{type: "error", code: "session-gone"}`. The app then resumes its remembered conversation without a visible error, or opens a fresh session when it holds none. A private chat shows `This private chat ended while the app was disconnected, and was erased.` instead, because it was erased with its session.

**Not survived.** Quitting the app or restarting core stops the turn in flight; the conversation resumes from disk on reopen. Every session is closed on process exit, so headless `claude` children do not outlive a backend restart.

The client reconnects with exponential backoff capped at 8 s, and holds a `pendingResume` for a session picked before the socket opens.
Between turns a rebind also sends a `done` with `idle: true`, which ends the client's busy state whatever it was waiting for.

### Models and effort

Two namespaces matter. `Query.supportedModels()` returns short aliases (`default`, `sonnet`, `haiku`, `opus[1m]`), while each `init` manifest reports the fully resolved id the session runs.
`chatModelResolution.ts` (`modelsCorrespond`, `modelOptionFor`, `modelLabelFor`) maps between them, so the resolved id is never mistaken for drift and never replaces your saved alias.

A conversation owns its model. `chatSetModel()` stores the choice under the SDK `session_id` in `core/src/chatModelStore.ts` (`~/.bismuth/chat/models.json`, `BISMUTH_CHAT_DIR` overrides the directory, written atomically and capped), so it survives the packaged app's webview storage.
On resume, `createSession` preloads that model and the spawn-time manifest reports it, so the header is right before any turn.
A typed `/model` runs inside the CLI after that turn's `init`, so when the command ends core reads the CLI's answer. A model it accepted is stored the same way, under the name typed (`keepTypedModel` in `core/src/chat.ts`), and core asks the CLI which model that is (`getContextUsage`) and sends it in a fresh manifest. A refused one changes nothing.
On the client, a resumed session adopts its manifest's model; a fresh one enforces your last choice over the spawn default; a later genuine change, such as `/model`, is adopted per tab.
The `bismuth.chat.model.<id>` and `bismuth.chat.lastModel` localStorage keys are the instant warm-up and the default for new chats.

Effort works the same way: the toggle options are the selected model's `effortLevels` from the `models` frame (`chatEffort.ts`), and a pick sends `set_effort`. The last choice persists and is re-pushed to each new or resumed session on its first manifest.

### Unification with terminal sessions

The Agent SDK keeps one session store per `cwd`. The driver runs `claude` with `cwd` set to the vault, so terminal Claude Code sessions run from the vault and in-app chats share a store.
Three routes, defined in `core/src/routes/agents.ts`, expose it, and all three are owner-only: any caller whose `requestChannel(req)` is not `owner` gets 403. A past transcript can quote any number of notes, hidden or not, so there is no filtered subset to return.

- `GET /chat/sessions?scope=<user|daemon|all>` returns `{ sessionId, summary, lastModified, origin }[]`, newest first. `scope` defaults to `user`; `parseChatScope` coerces anything absent or unknown to it. `quick=1` leaves out the backends whose list needs a server started (`startsServer` in `chatHistorySources.ts`).
- `GET /chat/session-messages?id=<sessionId>&provider=<p>` replays a session as ordered `ChatFrame[]`. `sessionHistoryFrames` dispatches by provider to that backend's own store; the Claude path uses `translateSdkMessage` with `live: false`, and opencode replays from its store.
  An empty `id` returns an empty replay.
- `POST /chat/search {query, scope}` returns `{ hits }`, matching title and message text over the same store the list shows. It is a read despite the verb. An empty query returns no hits. Core holds the text of the chats it searched in memory (`core/src/chat/searchTexts.ts`) and reads a chat again only when it changes: its file for Claude Code and Codex, its newest message and the end of its last run for opencode, whose server is asked for that one message per chat on each search. An opencode chat whose reply is still being written is read on every search. `GET /chat/sessions` starts reading the chats it lists, so the first search finds them ready. The text is never written to disk, and is let go after ten minutes in which the history is neither listed nor searched.

The daemon runs Claude sessions with the vault as `cwd`, so its sessions land in this store too. `scope=user` subtracts them and `scope=daemon` returns only them.
The daemon's ids come from the union of two files: `<vault>/.daemon/session-ids`, written by the daemon as it mints each session, and `<vault>/.daemon/session-ids-legacy`, written once by core (`core/src/chatDaemonLegacy.ts`) from a scan that recognizes sessions by the exact prompts the daemon composed.
A wrong match would hide your own conversation, so anything undecidable, such as an assistant-first transcript or a user merely discussing crons, counts as yours. The list paginates until it has `limit` sessions of the requested scope.

The CLI's `chat list`, `chat read` and `chat search` (`cli/src/commands/chat.ts`) wrap these routes. `cli/src/http.ts` attaches the per-boot owner token from `~/.bismuth/run/<vault>.json` when it can read it, which is what makes the CLI count as the owner; without it core refuses the request with `401`.
The separation between your shell and an agent is `BISMUTH_AGENT_CHANNEL`, an environment variable Bismuth sets when it spawns an agent, not a cryptographic boundary. Under an agent channel, `chat` leaves out [the chats hidden from it](../vault/visibility-for-agents.md#which-past-chats-can-an-agent-search).
For a Bismuth-spawned agent, the real stop is the OS-sandbox deny-read on the run-record file.

### Frontend modules

The chat's rules sit in pure modules under `app/src/chat/`, each unit-tested, with the stateful half in `chatSession.ts` and the markup in components covered by stories.

| Module | Rule it owns |
|--------|--------------|
| `providerNotice.ts` | which AI tools are known to be outdated, one store for every chat: `ProviderUpdateNotice.tsx` asks and draws the update word, `ProviderBar.tsx` passes on what the model dialog learns |
| `chatProvider.ts` | `CHAT_PROVIDER_OPTIONS`, `resolveChatProvider`, `providerCan`, per-backend model-key namespacing (a Claude model id must never seed an opencode `-m` flag) |
| `chatComposerKeys.ts` | `classifyComposerKey`: slash popover first (`ui-dismiss` closes it, `ui-confirm` or Tab picks), then `chat-stop`, then un-nesting a list item, agent cycling, send and history recall, else pass to CodeMirror |
| `chatHistory.ts` | Prompt-history cursor that stashes the draft on the first Up |
| `chatVisibility.ts` | Which level the history row menu writes and checks (picking visible under a restricting default writes `all`), and the undo toast's wording |
| `chatSubagents.ts` | `applySubagentFrame` folds a `subagent` frame into the session's list of running subagents: a `running` frame adds or updates its row in dispatch order, a `done` or `failed` frame removes it |
| `chatQueueRestore.ts` | Stop restores held messages into the composer |
| `chatTurnGate.ts` | When a `done` ends the busy state: delivery tracking for mid-turn backends, the stale-`done` count after a Stop for the rest |
| `chatPermissionMode.ts` | Mode values, the Bypass default, `reconcilePermissionMode` so a re-reported spawn default does not revert your pick |
| `chatSessionStore.ts` | Chat id to SDK session id and the conversation's title, so Reopen closed tab resumes and a reopened app names its tabs before any backend answers. Forgetting the session (a private chat, a provider switch) forgets the title with it, and so does deleting the conversation from history. `chatSession.ts` writes it only once the conversation has a turn: a backend names its session before the first turn, and nothing is on disk to resume until one runs |
| `chatNames.ts` | The `/rename` name per chat id, persisted, read by the tab label and the chat header ahead of the conversation title |
| `chatColors.ts`, `chatTitles.ts` | Per-tab tint and title precedence (rename, then summary, then fallback). The tint recipe is `ChatView.module.css`'s `.chatTab[data-chat-tint]`: the pane and every `--chat-*` surface and border mix a small share of `--chat-tint` into their own theme token |
| `chatImageIntake.ts` | The image MIME whitelist, size limits and the shrink before attach |
| `chatPresets.ts` | Preset list rules |
| `providerVersion.ts` | The provider line's version text and tooltip, and a config path with the home folder as `~` |
| `chatTurnPreview.ts` | The line a folded turn keeps: its first prose line without markdown marks |

Messages render through `ui/NoteProse.tsx`: a read-only CodeMirror view running the note editor's own reading stack (`markdownEditingExtensions` with live preview and math, `foldBlocks`, `taskFold`, `buttonBlock`, `embedBlock`, `imageClicks`, and the link clicks of `editor/linkClicks.ts`), fed the message text, so a message's spacing, code blocks, tables ([tables](../editor/tables.md)), math, links and folds are a note's. The face, size, ink and row come from `editor/noteProseTheme.ts`, which the note editor uses too. A message mounts its view only once it is within about a screen of the transcript's visible part, and shows its plain text in the same face until then, because every CodeMirror view reads the page selection as it starts, which forces a layout of the whole page; once mounted it stays mounted, so its folds survive scrolling. A streamed token is an insert at the end of the view's document. The transcript has no sideways scroll: `ChatTranscript` sets `overflow-x: hidden`, the `gutter` `ui/Collapsible.tsx` holds its body to the column, and a table or display math wider than the column scrolls inside its own block (`.cm-table-scroll`, and `.cm-math-block` in `fitContentTheme`). `ChatTranscript` hands the vault's note and memory names to every message through `chatVaultNames.ts`, so a `[[wikilink]]` or `~slug` in a message resolves as in a note. A `button` fence runs for the chat through `buttonHostFacet`: a `send` button in an assistant message becomes your next message, and a fence in a message you wrote stays an inert `[label]` row. A right-click fold lock is saved under the chat, the speaker and the message's first line. A whole turn folds through `ChatTurnLabel`'s `fold` prop, `ui/FoldButton.tsx` (the shared `ui/FoldArrow.tsx` triangle in the note fold's hit-box) and a `ui/Collapsible.tsx` with `gutter` set, which clips only vertically so the triangles inside stay visible; `chatTurnPreview.ts` picks the folded turn's line. Every copy control in the app writes through `ui/copyText.ts`. The daemon's crystal is the bot's avatar on the lowest assistant row, with a mood from `chatActivity.ts`.

Source: `core/src/chat.ts`, `core/src/chatSoftStop.ts`, `core/src/chat/frames.ts`, `core/src/chat/history.ts`, `core/src/chat/historyFrames.ts`, `core/src/chat/searchTexts.ts`, `core/src/chatProviders/chatHistorySources.ts`, `core/src/chat/translate.ts`, `core/src/chat/registry.ts`, `core/src/chat/spawn.ts`, `core/src/chat/editorContextPaths.ts`, `core/src/privateChatMarks.ts`, `core/src/chatSubagentRoster.ts`, `core/src/chatSubagentTypes.ts`, `core/src/chatRenderingNote.ts`, `core/src/chatLineRefNote.ts`, `core/src/agentCliNote.ts`, `core/src/agentEnvFile.ts`, `core/src/chatModelStore.ts`, `core/src/chatDaemonLegacy.ts`, `core/src/memoryRecall.ts`, `core/src/routes/agents.ts`, `core/src/chatLogs.ts`, `core/src/server/websocket.ts` (the `/chat` WebSocket), `core/src/chatProviders/index.ts`, `core/src/chatProviders/sessionSink.ts`, `core/src/chatProviders/privateErase.ts`, `core/src/agentBackends/catalog.ts`, `core/src/commands.ts`, `core/src/keybindings.ts`, `cli/src/commands/chat.ts`, `cli/src/http.ts`, `app/src/quickAsk/`, `app/src/chat/` (`chatEditorContext.ts`, `appSelection.ts`, `paneContextLabel.ts`, `ChatView.tsx`, `ChatControls.tsx`, `ChatModelPicker.tsx`, `ChatSetupGate.tsx`, `ChatComposer.tsx`, `ChatComposerBar.tsx`, `chatSlashCommands.ts`, `ChatHistoryModal.tsx`, `chatSession.ts`, `chatReconnect.ts`, `chatSessions.ts`, `chatNames.ts`, `chatSubagents.ts`, `ChatAgentList.tsx`, `ChatReadouts.tsx`, `McpDownPanel.tsx`, `mcpWarning.ts`), `app/src/ui/popover/PopoverList.tsx`, `app/src/ui/popover/hoverGuard.ts`, `app/src/ui/NoteProse.tsx`, `app/src/editor/noteProseTheme.ts`, `app/src/editor/linkClicks.ts`, `app/src/editor/buttonBlock.ts`, `app/src/ui/FoldButton.tsx`, `app/src/ui/FoldArrow.tsx`, `app/src/ui/Collapsible.tsx`, `app/src/ui/copyText.ts`, `app/src/chat/chatScrollMemory.ts`, `app/src/chat/chatTranscriptWindow.ts`, `app/src/chat/chatList.ts`, `app/src/chat/chatJump.ts`, `app/src/chat/chatTurnPreview.ts`, `app/src/chat/chatVaultNames.ts`, `app/src/tabIds.ts`, `app/src/PaneContent.tsx`, `app/src/api.ts`, `app/src/chat/ProviderBar.tsx`, `app/src/chat/ProviderConfigEditor.tsx`, `app/src/chat/providerVersion.ts`, `app/src/chat/ChatSkillEmanate.tsx`, `app/src/editor/skillMarks.ts`, `app/src/chat/ChatSkillWave.tsx`, `app/src/chat/skillWaveGeometry.ts`, `app/src/frecency.ts`
