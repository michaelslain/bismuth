# Daemon memory

The memory is a vault's "3rd brain": a folder of markdown notes at `<vault>/.daemon/memory` that the daemon and your AI agents read and write. Notes link to each other with `[[wikilinks]]`, and the graph view draws them as `mem:` nodes. It exists only while `daemon.enabled` is on. Read this page to learn the note format, the three tools that edit memory, and how to find a note; [communication](communication.md) covers how notes reach agent sessions on their own.

A note, as `bismuth memory remember --name alice --type person --tags friend,climbing --description "Climbing partner; plans trips in the spring" --content "Alice climbs with me on weekends. See [[spring-trip]]." --vault ~/vault` writes it to `.daemon/memory/alice.md`:

```markdown
---
type: person
tags: [friend, climbing]
created: 2026-10-07
updated: 2026-10-07
description: Climbing partner; plans trips in the spring
---

Alice climbs with me on weekends. See [[spring-trip]].
```

## Note format

| Key | Values | Effect |
|---|---|---|
| `type` | `person`, `project`, `workflow`, `fact`, `preference`, `daily`, `auto`, `profile`, `hub`, `now`; other text is accepted | Groups notes; recall ranks `preference` and `workflow` slightly higher and `daily` and `auto` lower. `profile`, `hub` and `now` have their own roles, below. Defaults to `fact` |
| `tags` | a list, inline `[a, b]` or one `- item` per line | Matched by `tag:` queries and ranked as a title field |
| `created`, `updated` | `YYYY-MM-DD`, local date | `updated` drives `after:` and `before:` filters. Missing values default to today |
| `description` | one line | Says when the note matters. The session-start index shows only this line for each note, clipped to 160 characters. Without one, the index uses the note's first prose sentence, which skips headings, lines ending in `:` and short `Label:` prefixes such as `Status:` |
| `visibility` | `chat-only` or `hidden` | Keeps the note away from agents; see below |

Keep frontmatter simple: the parser is not YAML. It splits each line at the first colon, drops one pair of quotes around a value, reads `tags` as an inline `[a, b]` list or as `- item` lines, and ignores a line with no colon or an indented line (except `visibility`). Rewriting a note keeps the keys it does not know.

Notes sit at the top of the memory folder or one folder down (`trips/spring-trip.md`). A file two folders down is invisible to every tool. Note names have `/`, `\` and `..` replaced or stripped so a name cannot leave the folder. A `[[link]]` matches a note by its bare name in any folder, so `[[spring-trip]]` links to `trips/spring-trip`.

## Profile and hub notes

A `profile` note is the always-on summary of who you are. The note named `user-profile`, or any note of type `profile`, is shown in full at the top of every session's memory block and never as an index line. It is cut at 1,500 characters, so keep it to stable facts: who you are, what you do and how you like to work.

A `hub` note lists the members of one topic, one line each, with a `[[link]]` per member. A hub may be longer than the 2,000 characters other notes are held to. A topic with four or more notes is a candidate for a hub.

## The page on how to answer

The note named `how-to-answer` says how you want replies to read and what you want looked up before one is given. Every chat gets it as instructions, not as background, whichever AI runs the chat; terminal tabs and the daemon's own sessions get it at the top of their memory block.

```markdown
---
type: preference
---

- Put the answer first, in one to three sentences, until I ask for more.
- Never ask me when a class or exam is. Check my calendar first.
```

The [dream](#how-dream-maintains-the-graph) writes the page from your preference notes and from the replies you correct, and adds to it as you correct more. Edit it like any note: the dream keeps the lines it finds there, and the next chat follows your edit. Up to 1,500 characters are given, and a longer page says where it was cut. Delete the note, or turn off `daemon.recall.enabled`, and chats open without it; the dream writes it again unless the cron is off. A page with `visibility: hidden` in its frontmatter is given to no agent, and one with `visibility: chat-only` to the app's own chats alone.

The page decides how an agent answers and what it looks up in the vault first. Keep it a plain file in the vault's own memory folder: a page that is a link reaches no agent, and one in a linked memory folder reaches only sessions that get a memory block, and none when it is `chat-only`. Agents are told to leave out a line that would have them do anything else, since an agent can write memory notes too.

## Check the health of the graph

The memory health report lists structural problems in the graph, worst first, as a numbered agenda. `dream` reads it at the start of every run ([crons and processes](crons-and-processes.md#seeded-crons-and-files)). Each item has a kind, the notes it concerns (up to ten) and a one-line fix.

| Kind | Reported when |
|---|---|
| `no-profile` | No `profile` note exists |
| `status-lines` | A note has three or more lines with an explicit date older than 14 days, outside a `## History` section |
| `oversized` | A non-hub note body is over 2,000 characters; a week note's `## Notes changed` and `## Facts touched` sections do not count |
| `dated-tags` | A tag is `latest`, `status` or `current`, or contains a month name or a four-digit year |
| `duplicate` | Two notes' names and descriptions share at least 60% of their words |
| `cluster` | Two or more notes share a name once dates, months and status words are removed |
| `broken-link` | A `[[link]]` resolves to no memory note and no vault note |
| `no-hub` | Four or more notes share a tag or a name stem and no hub links at least half of them |
| `dated-name` | A name carries a date, a month or a status word such as `-final` or `-update` |
| `no-source` | A note links to no vault note and carries no `(session YYYY-MM-DD)` marker; profile, hub and `how-to-answer` notes are exempt |
| `orphan` | A note other than a digest, `now` or `how-to-answer` note has no wikilink in or out |
| `no-description` | A note other than the profile has no `description` |
| `rollup` | Day notes more than 30 days old, to fold into their week note, or week notes more than 182 days old that their month note does not link |

Transcript notes (`auto-*`) are skipped, and a restricted note never appears. `broken-link` and `no-source` need the vault's note names, so they appear only when the daemon supplies them. A `(session YYYY-MM-DD)` marker counts as a source.

## Write, find and remove notes

These tools edit memory. Agents get them as MCP tools named `remember`, `recall` and `forget` whenever the daemon is on for the vault ([the MCP server](../mcp/overview.md)). You and any agent with a shell get the same operations as `bismuth memory …` commands, which work headlessly against `--vault` ([CLI reference](../cli/reference.md#memory)).

| Tool | CLI | Effect |
|---|---|---|
| `remember` | `memory remember --name <n> --content <md> [--type] [--tags a,b] [--folder] [--description] [--mode append\|replace]` | Create a note, add to one or replace its text |
| `recall` | `memory recall <query…> [--folder]` | Return notes matching a query |
| `forget` | `memory forget <name>` | Delete a note; the name may be `folder/name` |

On a name that already holds a note, `remember` needs a `mode`: `append` keeps the body as it is and adds the content under it (a list item goes on as the list's next line), and its tags join the ones there; `replace` puts the content in place of the whole body. Without a `mode` the call is refused and nothing is written. When you leave out `type`, `tags` or `description`, an existing note keeps its values, and it always keeps the note's `created` date and any `visibility`. It sets `updated` to today. `remember` is the only supported way to write a note: it stamps the frontmatter and files the note where every reader looks. A note written with a plain file tool at another path is not part of the graph.

The tools print JSON. This is `bismuth memory recall "type:person tag:climbing" --vault ~/vault --pretty`:

```json
{
  "ok": true,
  "count": 1,
  "notes": [
    {
      "name": "alice",
      "frontmatter": {
        "type": "person",
        "tags": ["friend", "climbing"],
        "created": "2026-10-07",
        "updated": "2026-10-07",
        "description": "Climbing partner; plans trips in the spring"
      },
      "content": "Alice climbs with me on weekends. See [[spring-trip]].",
      "backlinks": ["spring-trip"]
    }
  ],
  "more": []
}
```

A `recall` result fits one tool result: `notes` holds the best matches whole, up to about 9,000 characters, and `more` lists the next matches as `{name, type, description, path}`, up to about 6,000 characters or 40 pointers. Read a pointer's `path` for the full note. `count` is the number of matches; `omitted` is how many of them are neither whole nor pointed to. When `omitted` is above zero, a `hint` says to narrow the query: fewer words, a `tag:` or `type:` filter, or the note's exact name. Matches are ordered by how well they fit the query's words, or by most recently updated for a query of filters only.

## Query syntax

A `recall` query is a list of space-separated filters, all lowercased. A note must satisfy every filter.

| Token | Matches |
|---|---|
| `tag:x` | Notes with tag `x`. Repeat for several; the note needs all of them |
| `type:x` | Notes of type `x`. Repeat for several; the note may have any one |
| `link:x` | Notes that contain `[[x]]`. Repeat to require several |
| `after:2026-04-01` | Notes updated on or after that date |
| `before:2026-04-08` | Notes updated before that date |
| `keyword:x`, or a bare word | Text anywhere in the body, type, tags, dates or name. Several keywords must all appear |

When several keywords match no note together, recall runs the query again matching any one of them, skipping words shorter than three letters and common words such as `the` or `how`; the other filters still apply. A result found that way carries `"matched": "any word"`. A query that still matches nothing returns `count: 0` with a `hint` naming `bismuth search`, which searches the vault's notes rather than the memory graph.

An unknown prefix such as `owner:alice` is treated as a keyword. An empty query returns every visible note, which is slow on a large graph; give it a filter. This query filters exactly. The ranked search that picks notes to inject into a prompt is a different path; see [communication](communication.md#what-gets-injected).

## Keep a note away from agents

Add `visibility: hidden` or `visibility: chat-only` to a note's frontmatter. A restricted note never appears in `recall` results, in the session-start index or in injected context; a `chat-only` [`how-to-answer`](#the-page-on-how-to-answer) page is the exception, which the app's own chats get. An agent that tries to overwrite or delete it is refused: a `hidden` note is off limits to every agent, and a `chat-only` note is off limits to the daemon.

The check fails closed. The strictest `visibility` line in the frontmatter wins, a value the parser cannot read counts as `hidden`, and a file that opens a `---` fence and never closes it counts as `hidden`. A restricted memory note is a per-note setting; there is no folder cascade inside the memory folder. [Visibility](../vault/visibility.md) covers the vault-wide controls.

## Learn from chats

With `daemon.saveSessions` on, each hourly run of the `dream` cron reads what is new in this vault's chats and keeps the facts in memory: what you like, what you decide, what you are working on. A chat does not have to end first. It is off by default, and it needs the daemon and `dream` on.

```yaml
daemon:
  enabled: true
  saveSessions: true
```

```bash
bismuth daemon cron toggle dream --vault <vault>   # the cron that reads the chats
```

The app asks once, `learn from your chats?`, when the daemon is on and `.settings` has no `daemon.saveSessions`. **yes, learn from chats** sets the key and turns `dream` on. **no**, `Escape` and `[x]` save `false`. The first-run privacy slide has the same switch, `learn from chats`. Setting the key yourself leaves `dream` as it is.

The text of your chats is sent to the AI the daemon runs on, which the question names, and counts toward its usage limit.

### Which chats are read?

The dream reads Claude Code chats held in the vault's folder: the app's own chats on Claude Code, its `Claude Code (ACP)` adapter included, and `claude` run in a terminal in that folder. Chats with other agents, such as Codex or opencode, are not read, and neither is a session started in a subfolder of the vault.

It gets what you wrote and the text of the replies, whole. Tool calls, their results and subagent text are left out. Your last message an earlier run read and the last answer to it come along, shortened, so that a short answer such as "yes" can be understood.

These chats are left out:

- [private chats](../chat/overview.md#how-do-i-keep-a-conversation-private);
- chats [hidden from the daemon](../vault/visibility.md#how-do-i-hide-a-past-chat), at `chat-only` or `hidden`;
- chats that hold the text or the name of a note hidden from the daemon, in this vault or another one on this computer. When the other vault cannot be read, because its disk is not connected or its `.settings` is broken, every chat that names its folder;
- chats in which a model that is not Claude answered, such as one of your own on this computer;
- the daemon's own sessions.

A chat that cannot be checked is left out and looked at again at the next run. When Bismuth cannot tell what is hidden, because a hidden note, a hidden folder or `.settings` cannot be read, no chat is read and `bismuth doctor` says so. Marking a chat private or hidden does not take back facts the dream already kept from it.

### When is a chat read?

Reading starts from the moment the daemon first sees the switch on. What was said while the switch or the daemon was off is not read, unless the daemon was not running to see it.

- A run takes at most 120,000 characters, oldest first. The rest waits for the next hour. Of a single message longer than that, only the first 120,000 are read.
- Under 50 characters of new text starts no run by itself; a run that happens anyway takes them.
- A chat is left alone until its first message is a minute old, and a message until it was answered.
- The place read up to moves only when the run succeeds, so a failed run's text is read again.

The daemon writes no copy of a chat. It keeps how far each chat was read in [`~/.bismuth/daemon/chats-read/`](storage.md). The text is part of the dream run's prompt, so the agent's own record of that run holds it, as does [a kept daemon log](storage.md#keep-every-log-with-daemonkeeplogs).

Only `dream` learns from chats. A `dream.md` you edited that has no `{{newChats}}` placeholder gets the chats at the end of its prompt.

## How `dream` maintains the graph

The seeded `dream` cron works the memory health report worst first, up to 12 items per run and again each hour while items remain, then folds your changed notes and, with [learn from chats](#learn-from-chats) on, what was said in your chats into a small set of canonical notes. It writes memory only through `remember` and `forget`, and files an inbox page only when something needs you. [Crons and processes](crons-and-processes.md#seeded-crons-and-files) describes the full run.

Memory keeps facts, not conversations. The dream folds any `auto-*` note (a saved transcript) in the memory folder into those facts and forgets it. To find what was said in a past conversation, run `bismuth history` ([CLI reference](../cli/reference.md#history)).

### Day notes and `now`

The dream keeps a dated trail of what happened, in notes of `type: daily` with exactly these names: `day-YYYY-MM-DD`, `week-YYYY-Www` (ISO week) and `month-YYYY-MM`. They are the one exception to the no-dates-in-names rule. The `now` note, below, is the other note the health report treats as exempt: the `dated-name`, `status-lines`, `dated-tags`, `cluster`, `duplicate` and `no-source` checks skip digest notes and `now`, because a digest is a dated log and `now` states what is true when it is written. The size, link and description checks still apply to them. The dream never merges either kind, and forgets a day note only by folding it into its week. A name such as `day-notes` is not a digest note and is still reported.

- **Day note.** For each chat it keeps something from, the dream brings up to date the day note of the day the chat was held on. A day note is at most 2,000 characters with three sections in order: `## Sessions` (one line per chat, ending `(session <first 8 characters of the id>)`), `## Notes changed` (links to the vault notes that changed that day) and `## Facts touched` (links to the memory notes it wrote from chats). Its `description` says what the day was about.
- **Roll-up.** Memory keeps day notes for the last 30 days. The health report lists a `rollup` item, detail `fold into week-YYYY-Www`, for each week with day notes more than 30 days old, and one with detail `link from month-YYYY-MM` for each month with week notes more than 182 days old that its month note does not link. For a week, the dream writes or updates the week note with a `description` that summarises the week, a `## Days` section of one `- YYYY-MM-DD — <description>` line per day, and every distinct link from the days' `## Notes changed` and `## Facts touched` merged under the same headings. Those two link sections sit outside the 2,000-character limit, which the rest of the week note keeps; then it forgets those day notes. The week keeps what it already says, and a day's date stays as plain text, so the week still reaches the notes and facts of its days. For a month, the dream writes or updates the month note with a `## Weeks` section of one `- [[week-YYYY-Www]] — <description>` line per week; the week notes stay, and a `[[name]]`, `[[name|alias]]` or `[[name#heading]]` link counts. The item clears once no day note is older than 30 days and every old week is linked.
- **`now`.** One note named `now`, `type: now`, is rewritten in full on every run, at most 1,500 characters, with `## Active` (projects with activity in the last 7 days), `## Due` (tasks due in the next 7 days as `- <task text> [due YYYY-MM-DD] — [[note]]`), `## Open threads` (started and not finished, from the chats the run read) and `## Recent days` (one line for each of the last 3 days that have a day note). An empty section reads `(none)`. It is the one note allowed to state what is true at the moment it is written. Recall treats it like a digest: it is left out of the session-start index and is never injected as a note about the open note (the link boost); the session-start brain shows it under `# Now`.

The daemon computes the facts for `## Due` and `## Recent days` before the session starts, so the model copies them: the tasks come from the query `bismuth task list --query 'not done and due before <today + 7 days>'` runs, the vault folders with notes modified in the last 7 days come with counts, and the three newest day notes come with their descriptions. Paths hidden from the daemon by [visibility](../vault/visibility.md) are left out.

The rules it follows when it writes a note:

- It keeps one `user-profile` note of at most 1,500 characters, and one [`how-to-answer`](#the-page-on-how-to-answer) page of the same size.
- It writes atomic notes of at most 2,000 characters, and gives a topic with four or more notes one `hub` note.
- It links each fact it adds to the vault note it came from, or ends it with `(session YYYY-MM-DD)`.
- It moves a replaced fact to a dated line under `## History` instead of erasing it, and carries every fact over when it splits a note.
- It never stores what the vault answers live, such as task counts or "this week" status, and links the source note instead.
- It words facts about you neutrally, with no alarm words or psychological verdicts.
- It gives every note it touches a one-line `description`, and uses `bismuth map --around <note>` ([vault map](../vault/map.md)) to see where a vault note sits before linking it.

## How it works

### Storage

`@bismuth/memory` (`memory/src/`) is a pure package: no server, no index, no database. Every read lists the markdown files and parses them (`loadAllNotes` in `graph.ts`); `noteCache.ts` keeps parsed notes between recalls and re-reads only files whose modification time or size changed. The link graph, the query results and the rankings are all derived from the files at read time.

The package never picks a directory. Each caller passes one, or reads `BISMUTH_MEMORY_DIR`, and `getMemoryDir()` throws when that is unset, so a missing directory fails loudly instead of reading the wrong place. The daemon passes `<vault>/.daemon/memory` for each vault. Bismuth's terminal tabs set `BISMUTH_MEMORY_DIR` only when the vault's daemon is on, which is why memory is never active in a vault that has not enabled it.

Every vault has a memory of its own. A folder opened with **Open folder…** gets a backend that runs on `<folder>/.daemon/memory`, never on the memory of the vault it was opened from.

The memory folder is its own git repository, separate from the vault's. While the app runs, core commits it as notes change, starting with the first note in a vault that had no memory, which gives you revert and gives incremental crons a history to diff. A folder that is deleted and made again while the app runs is committed again from its first note, with a new history, because the history sits inside the folder. A memory folder that links to somewhere outside the vault is read and watched but [not snapshotted](../overview/storage.md#how-do-vault-snapshots-work), and one that links to a folder of notes in the vault is in the vault's snapshots instead; with no history to diff, an incremental cron does a full pass of either on every run. The vault's own snapshots skip the memory folder.

### Parsing

`parseNoteFile` splits a file at `---` lines and parses the head with a hand-written parser rather than a YAML library: the first colon splits key from value, an `[a, b]` value becomes a list, and a bare `tags` value becomes a one-item list. Body text that itself contains a `---` line survives. `extractBacklinks` reads `[[…]]` with a regular expression, trims, and removes duplicates. Writing uses a fixed key order: `type`, `tags`, `created`, `updated`, then `description` (double-quoted when a plain value would misparse) and `visibility` when set.

### Reading the chats

`collectNewChats` (`daemon/src/daemon/newChats.ts`) reads the session logs under the agent CLI's `projects/<encoded vault>` folder and renders one `<chat>` block for each chat with unread messages, under rules on how to read them. `cron.ts` calls it for the `dream` job alone, puts the result where the prompt says `{{newChats}}` after every other placeholder, and calls `advance` when the run succeeds. `noteLearning` runs at each look at the crons: it starts the vault's file in `chats-read/` (`core/src/chatsRead.ts`) when the switch is on and removes it when the switch or the daemon is off. The chats are collected again right before the prompt is sent, so one made private or hidden meanwhile is not in it.

A private chat is known by an empty file named after its session id in `~/.bismuth/private-chats/` (`core/src/privateChatMarks.ts`). Hidden notes are looked for with `chatsHoldingHidden` (`core/src/hiddenInChats.ts`).

`bench/chatLearning.ts` replays days of real chats through the dream on a throwaway vault ([measurement tools](../contributing/visual-checks.md#performance-and-measurement-tools)).

### Retrieval modules

| Module | Role |
|---|---|
| `graph.ts` | Note create, read, delete, list; backlinks; the visibility check; `noteDescription`, the index line's description |
| `query.ts` | The filter syntax above, behind the `recall` tool |
| `rank.ts` | BM25 ranking for injection |
| `pack.ts`, `recall.ts` | Cut ranked notes into the bounded `<bismuth-memory>` block; `pack.ts` also holds `formatProfile` (the profile, cut at 1,500 characters on a line boundary) and the session-start index, in the order the caller ranks the notes or, without one, hubs first, then in-links, recency and type; the index leaves out digest, `now` and `how-to-answer` notes |
| `answers.ts` | The `how-to-answer` note: its name, its size limit and its text for the brain |
| `digests.ts` | Digest note names (`day-…`, `week-…`, `month-…`), `isDigestNote` and `isNowNote`, `digestsCovering` for time routing and `rollupPlan` for the `rollup` health item |
| `health.ts` | `brainHealth` computes the health report items and `formatBrainHealth` renders them as a numbered list capped at 3,000 characters under a header carrying the item total; the daemon fills `{{brainReport}}` in a cron prompt with it (`daemon/src/daemon/brainReport.ts`) |
| `transcript.ts` | Turn a session log's entries into paired turns of text, for `bismuth history` and chat search |
| `resultBudget.ts` | Order `recall` matches and split them into whole notes, pointers and an omitted count at the result and pointer budgets |
| `sessionHistory.ts` | Parse a Claude Code session log for `bismuth history`, and apply the same budget to its sessions |
| `search.ts` | `searchMemory`, a ranked search that returns whole notes (up to 10) above the prompt-mode score floor |

Source: `memory/src/{graph,query,rank,pack,recall,search,health,digests,noteCache,transcript,resultBudget,sessionHistory}.ts`, `daemon/src/daemon/{brainReport,defaultCrons,nowFacts,newChats,cron}.ts`, `mcp/src/memory.ts`, `cli/src/commands/memory.ts`, `core/src/{memoryRecall,memoryLinkBoost,backup,openFolder,privateChatMarks,hiddenInChats}.ts`, `app/src/app/useLearnFromChats.ts`, `app/src/daemon/LearnFromChatsDialog.tsx`
