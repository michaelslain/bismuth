# Crons and background processes

A cron is a markdown file that runs its body as a prompt in a fresh Claude session, on a schedule, when a vault file changes, or a while after you change a task or an event. A background process is a markdown file that keeps a long-lived command running and restarts it when it exits. Both live under `<vault>/.daemon/`, and the app calls processes "services". Read this page to write one, to schedule it, or to find out why it did not run.

A cron that summarizes the journal each weekday at 8:00:

```markdown
---
name: morning-digest
schedule: 0 8 * * 1-5
timeout: 600
notify: true
---

Read the notes I changed yesterday and write a five-line digest to the
memory graph with `remember`. Skip anything under `private/`.
```

A background process that serves a folder:

```markdown
---
name: preview-server
command: python3
args: ["-m", "http.server", "8090"]
cwd: /Users/me/site
restart: on-failure
---
```

[Set up the daemon](setup.md) shows how to create these from the CLI. Frontmatter is one `key: value` per line. Inline comments, multi-line values and YAML lists are not supported, and every value is a string.

## Add a ready-made cron

The daemon comes with cron templates, listed on the `crons` tab of the templates page: press `browse templates` in the toolbar of the [crons page](overview.md#the-inbox-crons-services-and-log-pages), or run the **Open templates** command, which opens the tab the page showed last. Search by name or by what you want done. Each template shows a small page with an example of what it leaves you, what it does, when it runs and its button; one you have says `added` beside its name. The prompt the daemon gets is in the cron's file once you add it.

Press `add` to add the cron, switched on. It first runs at its next scheduled time, not at once; the toast's `undo` removes it. `remove` on an added template deletes its cron file, and that toast's `undo` writes the file back with any edits you made. While the daemon is off, an added cron waits until you turn it on. From the CLI:

```bash
bismuth daemon cron templates --pretty
bismuth daemon cron create --template weekly-review --vault ~/vault
```

| Template id | Runs | What it does |
|---|---|---|
| `plan-my-tasks` | Every morning at 07:00, and when a task or event changes | Puts tasks with a due date into the free time of your calendar |
| `overdue-tasks` | Weekdays at 17:00 | Finds tasks past due and proposes new dates |
| `weekly-review` | Sundays at 18:00 | What your week of notes and tasks adds up to |
| `link-notes` | Every night at 21:00 | Links notes you touched to related notes |
| `flashcards` | Every evening at 20:00 | Adds flashcards to notes tagged `flashcards` |
| `exam-prep` | Every day at 16:00 | Writes a study plan when an exam is coming up |
| `sort-notes` | Saturdays at 10:00 | Proposes folders for loose notes |
| `grammar-check` | Every night at 22:00 | Comments on grammar mistakes in notes tagged `grammar-check` |
| `pdf-summary` | When a PDF is added or changed | Writes a short summary of each new PDF |
| `month-review` | The 1st at 18:00 | Sums up the month that just ended in one page |

An added template is an ordinary cron file, `crons/<id>.md`: edit its schedule or prompt like any other. Adding one whose file or name exists is refused. What each run changed can be [read and put back](run-changes.md).

### Plan your tasks into your calendar

The `plan-my-tasks` template gives each open task with a due date a time in your calendar, before it is due. A task is a checkbox line with a `[due …]` date, or a row with a `due` in a [base that keeps tasks](../bases/overview.md#three-choices-layout-mode-and-kind). Adding it changes nothing at first. It runs about 3 minutes after you stop changing a task or an event, and each morning at 07:00.

- Your own events are never moved, changed or covered. Neither is any event in your other calendars.
- A planned time is an ordinary event with the category `planned`. Move it, or change its title, times or description, and it is yours: later runs leave it there and plan around it.
- Delete a planned time and its task stays off the calendar until you change the task's text or due date. Renaming a calendar outside Bismuth after you deleted every planned time in it forgets this too. `bismuth calendar plan --again` lets the deleted ones be planned again.
- One page a day in your inbox says what is planned, what moved, and what did not fit before its due date.
- To take a whole run back, [put it back](run-changes.md) from the log. The times it added count as deleted then, and those it moved count as yours.

The hours, the days, the longest day, the minutes kept free around an event and the calendar are plain lines at the top of the cron's instructions: edit `.daemon/crons/plan-my-tasks.md`. Without a calendar named there, it plans into the one that already holds planned times, or else the one with the most events.

Four limits:

- Tasks past their due date are not planned.
- An event in a calendar you [hide from the daemon](../vault/visibility.md) is not seen, so a planned time can land on it. A calendar that draws notes by their dates is not seen either.
- A task in a note or base hidden from the daemon can still get a time from your chat. It is then named `private task`, and the daemon leaves it where it is. A task planned before you hid its note keeps its name in the calendar.
- In a calendar that [syncs with Google](../gcal/overview.md), planned times go to Google like any event, with the task's text as their title.

Each run uses your ai. Set `settle` higher for fewer runs a day, or delete the `reactTo` line to keep only the morning run.

### Mark a note for the grammar check

The `grammar-check` template reads a note only when it has the tag `grammar-check`, in its `tags` property or as `#grammar-check` in the text:

```markdown
---
tags: [grammar-check]
---

I have went to many workshops.
```

After the next run, clear mistakes have a [comment](../editor/comments.md) from the ai on the wrong words, with the correction in it, up to 20 in a note; the run after that goes on with the rest. The run never changes your words: fix the mistake yourself, or press `x` to settle the comment.

- A mistake you settled is not raised again until you rewrite its line. Moving or renaming the note keeps this. Putting the run back counts as settling its comments.
- A mistake in a heading, a task, a table or a flashcard is named in a comment on the nearest line of plain text, because a comment inside one of those becomes part of it. In a note tagged `flashcards` or `flashcards/<deck>`, every mistake is named that way.
- A tag spelled any other way, such as `grammar`, is not read, and nothing says so.

The [lines under misspelled words](../editor/spell-check.md) are a separate check that runs while you write.

## Cron keys

| Key | Values | Default | Effect |
|---|---|---|---|
| `name` | text | the file name | Display name. It keys the cron's history, so renaming it orphans that history |
| `schedule` | five-field cron expression | none | Required unless `on: file-change`. A missing or malformed value makes the daemon skip the file |
| `on` | `file-change` or `schedule` | `schedule` | `file-change` fires when a watched file changes instead |
| `watch` | path or glob, relative to the vault | none | Required with `on: file-change` |
| `reactTo` | `tasks`, `events`, or both comma-separated | none | Also run after a task or a calendar event changed. Schedule crons only. See [below](#run-a-cron-when-a-task-or-an-event-changes) |
| `settle` | seconds | 180 | With `reactTo`: how long nothing may change before the run starts |
| `enabled` | `false` to disable | on | Only the exact text `false` disables; `False` does not |
| `catchup` | `false` to turn off | on | Whether a missed schedule fires late. Schedule crons only |
| `added` | ISO time | none | Set by a template: a cron that has never run first fires at its next scheduled time after this, not at once |
| `notify` | `true` | off | An OS notification per run, with the result, when the vault's `daemon.notifications` is on |
| `model` | model name | `haiku` | The session's model |
| `effort` | `low`, `high`, any other value | the SDK default | `low` and `high` pass through; any other value becomes `medium` |
| `tier` | `fast`, `balanced`, `deep` | none | Picks the model and effort for the vault's backend. An explicit `model` or `effort` in the same file wins over the tier |
| `timeout` | seconds, `none` or `0` | 300 | Aborts the session when exceeded; counts only time the machine is awake, so a run is not killed on wake from sleep; `none` or `0` means no limit |
| `waitFor` | a `pgrep -f` pattern | none | After the session ends, the cron stays running until matching processes exit, within `timeout` |
| `incremental` | `true` | off | Skip runs when nothing relevant changed; see below |
| `checkpointDirs` | `vault`, `memory`, or both comma-separated | `vault` | Which areas an incremental cron checks. `checkpointDir` takes a single value |

The editor checks a cron file's frontmatter against these keys, and so does `bismuth prop check .daemon/crons/<name>.md`. Each of these is an error: a schedule the daemon skips or never matches (a field count other than five, `*/0`, `7` in day-of-week, a name like `MON`), a missing `schedule` (or `watch` with `on: file-change`), an `effort` other than `low`, `medium` or `high`, a flag other than `true` or `false`, and a `timeout` that is not whole seconds or `none`. A range inside a schedule list is a warning, and any other key is reported as unknown. Note properties such as `tags` and folder-bound [named schemas](../vault/frontmatter.md#hold-notes-to-a-named-schema) do not apply to a cron file.

The body of the file is the prompt. The daemon appends to it: the memory directory and a rule to write memory only through `remember`, an instruction to end with `[CRON_RESULT:SUCCESS]`, or with `[CRON_RESULT:FAILURE]` followed on the same line by one sentence saying what failed, and, with `notify: true`, an instruction to print one `[NOTIFY: …]` line. A session that prints neither marker records the result `unknown`.

### What a cron session cannot change

A cron session cannot rewrite its own file or the process definitions. When the session ends, the daemon reverts a changed cron or process file, restores a deleted one, and takes any process file the session added out of use. The changed file itself is kept beside it as `<name>.replaced-<time>`, which the daemon does not run, because the change may be your own. A [page in your inbox](pages.md#when-a-change-to-a-cron-or-process-file-was-set-aside) says where each copy is. The copy is listed as not the run's, so putting the run back leaves it.

A link that the session left in place of a cron file, a process file or `.daemon/processes` is replaced by what was there, and the place it leads to is not written. When `.daemon/crons` or `.daemon` itself leads to another place at the end, nothing is put back there and the daemon's service log says so. A definition that you keep outside the vault behind a link of your own is put back at its place outside, and stays a link. When the link leads to another file or folder of the vault, the link is put back and the text there is not. A file or folder that stands where a link or `.daemon/processes` was is kept beside it as `<name>.replaced-<time>`.

Nothing is put back or removed in a processes folder that could not be read when the run began, such as one on a drive that was not mounted, or that was a link to an empty folder.

What you save, switch, rename or delete in Bismuth or with your own `bismuth` commands while a cron runs stays as you left it, and so does a change of a process that you [allowed an agent](#when-an-agent-changes-a-background-process). A `bismuth` command that a script of the run starts counts as the run's. An edit you make to a process file, or to the file of the cron that runs, in another editor while a cron runs is undone by the time that cron ends, and your version is the `<name>.replaced-<time>` beside it: copy it back over the file to use it. When a second cron begins while the first runs, such an edit is undone at that moment, and kept in the same way.

A process that you rename while a cron runs keeps its new name, and so does the file of the cron that runs. One that is a link stays that link. What a script changed in it before that is taken out under the new name too, also when you deleted it and restored it from the trash in between. A process or cron that you deleted during a run has your text in the trash once the run ends, with a script's text beside it. A file from the trash that was changed there while a run went on is set aside when you restore it as a process, because a script may have changed it. The same goes for one that you move to another place in the vault while a run goes on and then back: what you save there in Bismuth stays, and a text that anything else wrote there is set aside. When you give it the name of a process that a script deleted in that run, the name is that of yours, and the text of the deleted one is kept beside it.

Before a process starts, the daemon puts the process files back, also while the run goes on, so none starts by what that run has changed. That holds for every cron that runs at that moment, whichever began first.

The daemon deletes a `<name>.replaced-<time>` copy 30 days after it was made, or after the last change to it when that is later. It looks when a vault's brain starts and before each cron. Rename a copy to keep it. A copy whose name ends in `-keep` is never deleted.

When the daemon dies while a cron runs, the definitions that run changed are put back the next time the vault's brain starts, before any process or cron of the vault does. A file you write after the daemon died stays as it is, with the earlier text beside it, and so does one you give a name that no definition had. A definition you deleted comes back, because nothing tells who deleted it, and a file you moved in with an old date is set aside. Every copy made then ends in `-keep`.

A script that the session started and left running is watched for as long as it goes on. What it changes in the cron's own file or in a process file is put back within 5 seconds, and the daemon runs none of it. An edit of your own to one of those files in another editor is set aside in the same way until the script ends.

The daemon tells such a script from a program of yours by where it comes from, on a Mac and on Linux:

- The daemon looks every 2 seconds at what runs under the session, and under the scripts it left behind. What it sees there is known from then on, even when it moves to its own group, clears its variables or changes its folder.
- One that hides before the next look is found only while the daemon runs as a service, which is how Bismuth [sets it up](setup.md).
- One that a script has another part of the system start, such as with `systemd-run` or `launchctl`, is found only when it stands in the vault's folder.
- A program that you start from a terminal or an app is not taken for a script while the daemon runs as a service. With a daemon started by hand, one that starts during the run, goes to the background and loses the shell it came from within 2 seconds still can be.
- A program that a background process of yours starts during the run and leaves on its own within 2 seconds can be taken for a script too.

On Windows no such script is looked for.

### When the crons folder is a link

The daemon starts no cron while a link leads `.daemon/crons` out of the vault or to another folder of it, or all of `.daemon` to a hidden folder, of this vault or of [another](../vault/visibility.md#what-another-vault-hides), because the time of each run is saved there. It says so on a page in your [inbox](pages.md) and in its service log, and `bismuth doctor` lists the folder. Runs you ask for wait, and `bismuth daemon cron run` prints `waiting:` with the command below instead of `ok`. To allow it, run `bismuth link-writes allow .daemon/crons` in the vault; a run you asked for then starts by itself. [`agents.fullAuto`](../settings/reference.md#agents) allows it too, but for a hidden folder. A hidden folder of this vault cannot be allowed: remove the link. Until the yes, the commands and buttons that run, switch, make or delete a cron are refused where `.daemon/crons` leads to another folder of the vault or to a hidden one; after it they work there as the daemon does, for you and not for an agent. A yes to a larger folder around the vault, or around a hidden folder, does not count here: it was given for something else. `.daemon/processes` needs no yes where it leads to another folder of the vault that is not hidden, since no agent's script can make that link. The pages of the inbox and the buttons go through no link to another folder of the vault, and no yes changes that: remove the link. A background process waits in the same way while a link leads `.daemon/processes` or `.daemon/processes/.pids` out. With `.daemon/logs` led out, crons and processes run, but no activity or process output is logged and what a run changes is not recorded, so it cannot be undone; the same holds for what a run changes with `.daemon/state` led out. A `.daemon` that is a link as a whole to any other folder works without this.

## Schedule syntax

A schedule has exactly five space-separated fields, evaluated in the machine's local time: minute, hour, day of month, month, day of week. A cron fires in a minute when all five fields match, so a day-of-month and a day-of-week together require both.

| Syntax | Meaning |
|---|---|
| `*` | Every value |
| `*/N` | Values divisible by N. `*/15` in the minute field is 0, 15, 30, 45; `*/2` in the day-of-month field is the 2nd, 4th, 6th… |
| `A-B` | The range from A to B inclusive. `A-B-C` never matches, and a range inside a list is read as its first number: in `1-3,5` the `1-3` counts as `1` |
| `A,B,C` | Any listed number |
| `N` | That number |

Sunday is 0 and `7` never matches. Names (`MON`, `JAN`), macros (`@hourly`) and `1-10/2` are not supported, and a field the daemon cannot read, such as `*/0`, never matches, with no error. An unsupported field count is the one failure that hides the cron entirely: a schedule with six fields, such as one carrying a trailing comment, is skipped.

## Run a cron when a file changes

A cron with `on: file-change` and a `watch` pattern fires when a matching vault file changes. `watch` is a Bun glob matched against each changed path relative to the vault: `inbox.md` matches one file, `journal/**` matches everything under `journal/`, `*.md` matches notes in the vault root. A change to a note [hidden from the daemon](../vault/visibility.md) starts none, and its name is not in the prompt. That holds for a hidden note you delete or rename too, also when only its own `visibility` hid it, unless you hid it within the last seconds.

```markdown
---
name: inbox-triage
on: file-change
watch: inbox.md
notify: true
---

Read inbox.md (it just changed). File each new item under the right
project note, or ask a question with a `> [!question]` callout below it.
```

The daemon appends `Triggered by change to: <paths>` to the prompt. It waits 2 seconds after the last change before firing, so a burst of autosaves fires once. A change while the cron is already running is dropped, not queued. A change made while the daemon was off does not fire anything: file-change crons have no catch-up.

Changes under `.daemon/` never trigger a cron, so the daemon's own writes cannot loop. A cron whose prompt edits a file that matches its own `watch` fires itself again on its own edit. Watch a different file than the one the cron writes, or make the edit idempotent.

## Run a cron when a task or an event changes

A schedule cron with `reactTo` also runs a while after you change a task or a calendar event:

```markdown
---
name: plan my tasks
schedule: 0 7 * * *
reactTo: tasks, events
settle: 180
---
```

- `tasks` means open tasks with a due, scheduled or start date, as checkbox lines or as rows of a base that keeps tasks: one added, ticked, deleted or given other words or fields. `events` means the title, date, times and repetition of the events in a calendar.
- The run starts `settle` seconds after the last such change. Editing the rest of a note starts nothing and does not put the run off. Neither does renaming or moving a file, nor taking the change back before the run starts.
- What the run itself writes does not start it again. When the daemon cannot tell who wrote something, such as in a vault without snapshots, one more run looks at it, and no third.
- A change you make while it runs starts another run once it has ended. During that one more run in a vault without snapshots it waits for the next change or the schedule.
- A run that fails is not repeated at once. The next change or the schedule looks at the same change again.
- A change made while the daemon was off is found when the daemon starts. The schedule still holds too.
- A task or an event in a note hidden from the daemon starts nothing.

A word in `reactTo` other than `tasks` and `events` is ignored, and with none left the cron runs on its schedule alone. Neither says anything; the editor marks the word.

## Skip runs when nothing changed

An incremental cron (`incremental: true`) asks git whether anything relevant changed since its last successful run, and skips the session when nothing did. A skipped run costs nothing and records the result `skipped` with a reason such as `skipped: no changes since 2026-07-20T10:00:00Z`.

The check compares each area in `checkpointDirs` (the vault root, the memory directory) against a bookmark at `refs/bismuth/cron-<file name>` (`cron-<file name>-vault` for the vault when both areas are listed). Only `.md` files outside `.daemon/` count. The cron skips only when every area is past its first run and has no changed file.

A cron whose prompt contains `{{brainReport}}` also runs with nothing changed while the health report still lists work. Each session records a fingerprint of the report it started from in `.last-fired.json` (`agenda`), and an unchanged vault and memory graph run again only when the report differs from that fingerprint. A run that fixed some items changes the report, so the next hour carries on with the rest; a run that fixed none leaves it equal, and the cron then waits for a real change, recording `skipped: no changes since <time>; the agenda is the one the last run started from`. A run that fails for an environment reason (the machine offline, the API unreachable) did no work, so it keeps the previous fingerprint and its agenda stays pending: the next tick or retry runs it.

If the prompt contains `{{changedSinceLastRun}}`, the daemon replaces it with a block per area that lists the changed files, or a first-run line when an area has no bookmark yet. A prompt without the placeholder runs unchanged.

The daemon moves the bookmarks only when the session ends with `[CRON_RESULT:SUCCESS]`, never after a failure, a kill or an unknown result. The vault bookmark moves to a snapshot taken when the run started, so an edit made during the run is seen next time. The memory bookmark moves to a snapshot taken at the end, so the cron's own memory writes do not retrigger it.

Once an incremental run that checks the vault passes its gate, the daemon also refreshes the vault's note summaries beside the session when the vault has any ([summary layers](../vault/summary-layers.md#keep-summaries-fresh)), and asks the ai for up to 20 link fixes when a base lists [broken and lonely notes](../vault/broken-links.md).

An incremental cron needs a git repository with at least one commit in each area. An area with no repository or no commit reads as "nothing changed", so the cron is skipped without a warning. The vault's repository comes from Bismuth's local snapshots (`vault.backupOnSave`, on by default), and the memory repository comes from the snapshots core takes of that folder.

## Put the memory health report in a prompt

If a cron's prompt contains `{{brainReport}}`, the daemon replaces it with a ranked health report of the vault's memory graph before the session starts: oversized notes, dated or status-suffixed names, near-duplicate clusters, orphans, notes without a source, broken links, and a missing profile or hub. It works on every cron, incremental or not. The report checks links against the names of the vault's markdown notes, and a note hidden from the daemon by [visibility](../vault/visibility.md) contributes no name. When the report cannot be built, the placeholder becomes the single line `brain report unavailable: <reason>` and the run goes on. A prompt without the placeholder runs unchanged.

A cron whose prompt contains `{{nowFacts}}` gets a markdown block of facts for the dream's `now` note: tasks due in the next 7 days, due today or later before overdue and each group in date order, cut at a line boundary (the query `bismuth task list --query 'not done and due before <today + 7 days>'` runs), the vault folders with notes modified in the last 7 days with counts, and the three newest day notes with their descriptions. It is at most 2,500 characters, an empty section reads `(none)`, a single due task longer than its section is cut rather than dropped, and paths hidden from the daemon are left out. If the facts cannot be built, the placeholder becomes `facts unavailable: <reason>`. A prompt without the placeholder runs unchanged.

The report's first line is `notes=<count> size=<KB> items=<total>`, followed by numbered items worst first. It is capped at 3,000 characters; when items do not fit, its last line is `(<n> more not shown; the agenda total is <total>)`, so a session counts against the full total rather than the visible items.

## Run, enable, disable and delete

- Run now. `bismuth daemon cron run <name> --vault <vault>`, or **Run now** in the cron's row menu, drops a trigger file. The owner device's daemon picks it up within 5 seconds and ignores it if the cron is already running. An unknown name fails with `Cron "<name>" not found`. A trigger works only for a file name made of letters, digits, `_`, `-` and `.` (up to 100 characters); the daemon ignores any other name, so give a hand-made cron file a plain name.
- Enable or disable. `bismuth daemon cron toggle <name> [--off] --vault <vault>` edits the cron's `enabled` line. The scheduler re-reads cron files every minute, and a file-change cron picks the change up at its next batch. Disabling does not stop a run in progress.
- Create. `bismuth daemon cron create "<name>" --vault <vault>` writes a disabled template at `crons/<slug>.md`, where the slug is the lowercase name with other characters turned into dashes, up to 100 characters. A name with no letters or digits, or an existing slug, is refused.
- Delete. `bismuth daemon cron delete <name> --vault <vault>` removes the file and refuses a cron that is running. A vault snapshot can restore it.

`<name>` accepts either the file name or the `name:` value. The app adds only [templates](#add-a-ready-made-cron); for any other cron, ask the daemon in its chat, which runs these commands and asks you to approve each one.

## What happens when a cron fails

Each run records one of these results in `crons/.last-fired.json`: `success`, `failed`, `unknown`, `killed` or `skipped`. A timeout is `killed` with cause `timeout`.

```json
{ "dream": { "timestamp": "2026-10-08T03:00:03.123Z", "result": "failed", "cause": "environment", "consecutiveFailures": 2 } }
```

A failed or killed cron with `catchup` on is retried before its next scheduled time, after a cooldown that grows with each consecutive failure:

- The base cooldown is the larger of 5 minutes and a twelfth of the cron's period. An hourly cron waits 5 minutes, a daily one 2 hours.
- The cooldown doubles with each consecutive failure and never exceeds the cron's period.
- A failure with cause `environment` (offline, API unreachable, rate or usage limit, provider overloaded) starts at 20 minutes whatever the cron's period, then doubles: 20, 40, 80 minutes and on. An hourly cron waits 20, 40, then 60 minutes; a weekly one waits 20 minutes after its first such failure.
- Any other failure has cause `job`, and a timeout has cause `timeout`; both start at the base cooldown.

The period is estimated from the schedule's shape: `*/N` minutes or hours, then weekly, monthly, daily and hourly patterns. The cooldown holds back only the extra retry. A scheduled fire is never suppressed, so a failing hourly cron still fires every hour. A success, an unknown result or a skip resets the count.

A schedule cron is overdue, and fires late, when it has never run (a cron with an `added` time counts from that time, so a template waits for its first scheduled time and still catches up if the machine slept through it), or when a minute its schedule matches has passed since its last non-failed run ended without firing it. A laptop that sleeps through a daily 3:00 cron or a Sunday 7:00 cron therefore runs it on wake, even when the last run was itself late. A late fire from the scheduler's minute tick is logged as `catching up on a missed run`, not `on schedule`.

If the daemon dies while a cron runs, the cron stays in `.running.json` and the next boot re-fires it. When its vault is off at that boot, turning the vault on clears the entry instead, and the cron's schedule and catch-up decide when it runs.

A damaged state file stops no cron. A `.running.json` that cannot be read counts as empty. When `.last-fired.json` cannot be read, each cron counts as last run when that file was last saved, so its schedule and catch-up go on from there; the next run writes the file anew.

## Seeded crons and files

A vault's brain starts by writing any default file that is missing, so a new vault gets the full set and an older vault gets only what it lacks. The defaults are `identity.md`, `PAGES.md` and one cron, `dream`. A file that exists is never overwritten, except that a stock `dream.md` is upgraded in place: the daemon hashes the file, and when the hash matches any earlier stock version of `dream`, it replaces the file with the current one. A `dream.md` you edited, even by one character, is left alone for good. The `enabled:` line does not count as an edit: the upgrade compares the file without it and keeps its value. A `dream.md` without that line gets the value of an old `daemon.dream` in `.settings`, and while `.settings` cannot be read the daemon neither upgrades nor writes it.

`dream` ships with `enabled: false`, so it stays off until you turn it on. Its one switch is that line: the **on** / **off** control in its row on the crons page, `bismuth daemon cron toggle dream [--off]`, or the dream switch on the first-run privacy slide. A switch flipped before the daemon has written `dream.md` is kept in `crons/.seed-enabled.json` and applied when the file is written. A deleted `dream.md` is written again, off, at the next brain start.

`dream` runs hourly with a 30-minute timeout at `tier: balanced` and `effort: high`, is incremental over both the vault and the memory directory, and has no `notify`. In one session it:

1. Reads the vault notes and memory notes that changed and, with `daemon.saveSessions` on, what was said in the chats since its last successful run ([learn from chats](memory.md#learn-from-chats)). New chat text runs it even when nothing else changed. It keeps each day's `day-YYYY-MM-DD` note, listing changed vault notes there too ([day notes and `now`](memory.md#day-notes-and-now)), and folds in and forgets any `auto-*` transcript note left in memory.
2. Works the `{{brainReport}}` agenda worst first, item after item until 12 are fixed, the list runs out, or about 25 minutes pass; anything beyond 12 waits for the next hourly run, which runs for it even when nothing else changed. That covers collapsing dated snapshot notes into one note that carries its history inside it, merging duplicates, linking orphans, adding sources and splitting oversized notes. A `rollup` item folds day notes older than 30 days into their week note and forgets them, and has the month note link old week notes.
3. Folds what matters into a small set of canonical memory notes (`user-profile`, `user-beliefs`, `user-reading`, `user-writing`, `user-projects`, `user-routine`, `user-context`, or one note named for a topic) with `remember`.
4. Keeps `user-profile` (a `type: profile` note of at most 1,500 characters: who you are, what you do, how you work) current. Every session starts with it.
5. Writes atomic notes of at most 2,000 characters, gives a topic with four or more notes one `type: hub` note, links each fact to its vault note or ends it with `(session YYYY-MM-DD)`, and moves a replaced fact to a dated line under `## History`.
6. Rewrites the `now` note from the `{{nowFacts}}` block and the chats it read.
7. Files an inbox page only for something that needs you, with `source: "cron:dream"`.

It writes memory and pages only. Its prompt forbids it from editing crons, processes, `identity.md` or your notes, and from writing a memory note about its own runs. It ends by printing one report line, which the activity log stores as the `summary` of its `finished` event. The summary is the session's last line made of three or more `key=value` pairs, so prose printed after the report does not replace it; a session with no such line logs its last line:

```
vault=3 memory=1 chats=2 snapshots-collapsed=0 merged=1 pages=0 notes=48 size=212KB profile=unchanged hubs=1 agenda=5/5 days=2 now=updated
```

Read the last reports with `bismuth daemon logs --vault <vault> --kind cron --name dream --limit 5 --pretty`. [Memory](memory.md) covers the graph `dream` maintains.

## Background process keys

| Key | Values | Default | Effect |
|---|---|---|---|
| `command` | an executable | none | Required. Without it the daemon skips the file |
| `name` | text | the file name | Display name |
| `args` | a JSON array, or words separated by spaces | none | Arguments. A JSON array must be on one line |
| `cwd` | a directory | your home directory | Working directory. It is not the vault |
| `env` | a JSON object on one line | none | Variables added to the daemon's environment |
| `restart` | `always`, `on-failure`, `never` | `on-failure` | When to restart after an exit. Any other value behaves like `never` |
| `restartDelay` | milliseconds | 1000 | The base wait before a restart. Zero or a non-number counts as 1000 |
| `enabled` | `false` to disable | on | Whether the daemon starts it |

The daemon starts each enabled process when a vault's brain starts and appends its output to `logs/<name>.stdout.log` and `.stderr.log`. After an exit that `restart` covers, it restarts the process after a wait that doubles on each quick restart, up to 60 seconds. A process that stays up for 5 minutes resets the wait to `restartDelay`. A signal counts as a failing exit. A command that cannot start, such as a missing binary, is logged as `spawn-failed` and never restarted, because it will not fix itself.

When the daemon starts, it first kills processes left behind by a previous daemon instance, found by their pid files, so restarts do not pile up duplicates. A process is killed only when its pid and start time match the record and the daemon's own note of the processes it started, or, for a record that holds no start time, when its command line is exactly the definition's `command` and `args`; anything else running the same program is left alone. A pid that is another vault's running child is never killed, so a copied vault, whose pid files name its source vault's processes, leaves those processes running and starts its own. Disabling a vault, or shutting the daemon down, stops its processes: `SIGTERM` to the process group, then `SIGKILL` after 3 seconds.

`bismuth daemon process toggle <name> [--off] --vault <vault>` edits `enabled` and tells the running daemon to start or stop the process. `daemon process create` and `daemon process delete` work like the cron commands; a created process is disabled and runs `echo` until you set `command`.

### When an agent changes a background process

A background process runs a command on your computer for as long as it is on, so an agent's `daemon process create`, `toggle` and `delete` ask you first, turning one off included. In a chat, a dialog opens over whatever you have open. It names the process and the chat, and shows the process's settings and the command the agent runs. Closing it with `[x]` or `Escape` answers nothing: the same question stays on a card in the chat, with its own buttons. When nobody is there, as in a cron run, the question waits on a page in your [inbox](pages.md#when-an-agent-asks-to-change-a-background-process). Nothing changes until you say yes. In a vault whose daemon is off there is no inbox, and the agent is told to have you run the command yourself.

A yes is for that one command, once, and for the process as you were shown it: when its file changes before the command runs, you are asked again. What you do yourself, in the app or with `bismuth` in your own terminal, is never asked about.

The settings on the card are what the daemon goes by, after the change. When the process's file is hidden from AI, the card names the file in place of its settings.

The file tools of a Claude chat or a daemon session (`Write`, `Edit`) cannot start, stop or change a process that is on, by any path that leads to its file, in this vault, another one Bismuth lists, or a vault inside one of those. The agent writes the file with `enabled: false` and runs `toggle`, so you are asked once, about the settings that will run. A process that is off, and the text below the settings, it edits freely. In a vault that hides notes the file tools write no process at all, unless you allow the write in a chat that asks before each one. In one that hides nothing no sandbox keeps the agent's shell from such a file, and a script there can still write it.

A chat with any other agent says what a file tool wrote once that is done. The daemon starts nothing from such a write before you answer the same card:

| What the agent wrote | Until you answer | With a yes | With a no, a chat you stop or close, or an app that quits |
|---|---|---|---|
| A process that is on | It is off | It is on | One that was on reads as before; any other stays off |
| `enabled: false`, or nothing, in place of a process that is on | The daemon goes on with it | It stops | It reads as before |

What the agent wrote and you said no to stays beside a process that reads as before, in a file whose name holds `.replaced-` and that the daemon does not run.

To let agents do all of it without asking, turn on [`agents.fullAuto`](../settings/reference.md#agents).

## How it works

### Frontmatter parsing

Crons and processes are read by `parseFrontmatter` in `core/src/definitionHead.ts`, which is not a YAML parser. It matches the `---` fence, splits each line at the first `:`, and keeps every value as a trimmed string. A value wrapped in `"…"` is JSON-decoded and one wrapped in `'…'` is unwrapped. The daemon therefore tests the text: `enabled !== "false"` for opt-out keys, `=== "true"` for opt-in keys. A line with no colon is ignored. Core writes names in quotes whenever a bare value would not survive this parser.

### Cron frontmatter lint

`resolveNoteSchema` gives a file directly under `.daemon/crons/` the schema from `cronSchema()` alone. Its `schedule` and `timeout` use the `cron` and `timeout` property types, which `validateValue` checks with `cronScheduleProblem` and `cronTimeoutProblem`, mirroring `parseCronExpression`, `matchesField` and `parseTimeoutSecs`. The editor lint parses YAML, so `enabled: False` reads as the boolean `false` and passes, although the daemon keeps that cron enabled.

### Firing a job

`fireJob` in `daemon/src/daemon/cron.ts` runs these steps; the scheduler does not wait for the session:

1. When the body contains `{{brainReport}}`, build the report and its agenda fingerprint (`resolveBrainAgenda` in `daemon/src/daemon/brainReport.ts`). For an incremental cron, resolve the checkpoint plan, passing whether the agenda is pending (`agendaPending`) and, for `dream`, whether there is chat text to read (`collectNewChats`, `daemon/src/daemon/newChats.ts`). A skip records the result and returns before any bookkeeping.
2. Add the job to the in-memory running set, write it to `.running.json`, and log `started` with `cronStartDetail`'s line: the caller's `FireReason` and the cron's model.
3. Snapshot the cron's own file and the processes folder, and seed the vault's inbox-page announcer if it has not been seeded.
4. Replace `{{brainReport}}` in the body with the report built in step 1, and `{{nowFacts}}` with the block `nowFacts` (`daemon/src/daemon/nowFacts.ts`) builds, put the new chats in place of `{{newChats}}` (`substituteNewChats`), build the prompt with `buildCronPrompt` (`daemon/src/daemon/cronPrompt.ts`, which appends the memory and result-marker instructions), and call `sendMessage` with `newSession: true`, the cron's `model`, `effort`, `tier` and `timeout`. The session measures `timeout` with `startAwakeTimeout` (`daemon/src/daemon/awakeTimeout.ts`), which polls every 5 seconds and counts a gap longer than the poll plus 30 seconds as a suspend that adds nothing.
5. If `waitFor` is set, poll `pgrep -f` every 5 seconds until it stops matching or `timeout` seconds of awake time, counted from the start of the session by `startAwakeTimeout` (`daemon/src/daemon/awakeTimeout.ts`), run out.
6. Parse the last result marker with `parseCronResult` (a `FAILURE` marker's same-line text is the reason), write `.last-fired.json` with the agenda fingerprint, log `finished` with the report line (`lastReportLine`) and `cronResultDetail`'s reason, advance the incremental bookmarks and the place read in the chats on success, and send the `notify` notification.
7. A timeout or shutdown abort records `killed`; any other error records `failed` with its classified cause.
8. In every case: announce new inbox pages ([pages](pages.md#how-you-are-told-a-page-exists)), run the file guards, remove the job from `.running.json` and the running set.

### Scheduler, triggers and keys

One scheduler tick every 60 seconds visits each enabled vault when this device is the owner. It skips a disabled or running job and a file-change job, and fires any other job whose schedule matches now or that is overdue. `shouldFireOnTick` returns the reason, `schedule` or `catch-up`, that `fireJob` logs; `missedTickSince` finds a matched minute between the last run's end and the previous minute. The same process polls trigger files every 5 seconds: for each enabled vault it runs cron triggers, then page triggers, then button triggers (`processAllTriggers` in `daemon/src/daemon/triggers.ts`). A device that is not the owner heartbeats but fires nothing, and deletes triggers unread.

`fireJob` marks a job running before its first await (the agenda and the incremental diff), so ticks that overlap during a slow wake fire it once; the later fire logs `already running — fire ignored`. A fire that skips or fails before its session starts clears the mark and the `.running.json` entry it made (`releaseJob`); a recovery that fails keeps the entry for the next boot.

In-memory state is keyed `<vault root>::<file slug>`, so two vaults can each have a cron of the same name. `.last-fired.json`, `.running.json` and the activity log are keyed by display name instead. Editing `name:` by hand changes the key and orphans the cron's history, which can make an overdue-looking cron fire again at the next tick.

### Definitions of a run that was cut off

`guardDefinitions` holds the definitions in memory for the length of a run, and `heldDefinitions.ts` keeps the same in `held-definitions/` of the [machine directory](storage.md#machine-directory), touched every 15 seconds. `restoreInterrupted` reads what an earlier daemon left there, puts the definitions back as the end of the run would, and deletes the file. It runs before a vault's crons are read, before a run is guarded and when a brain starts; what could not be put back, such as on a drive that is away, is tried again before the next run and every 10 minutes, but not while a run goes on. A definition counts as the person's when both its times are later than 30 seconds after the last touch, or when it holds the text of a missing one under a later name. A damaged file is kept as `.damaged`, and one with a text that is nowhere else on the disk as `.kept`. `dropOldCopies` in `oldCopies.ts` deletes the copies older than `COPY_RETENTION_DAYS`.

### Whose change it was

Core keeps each definition that the person saved, switched or deleted, and each change of a process they allowed an agent, in `definition-notes/` of the machine directory (`core/src/definitionNotes.ts`). The end of a run leaves what was kept there after the run began. A setting changed on its own, such as the switch, counts for that setting alone, and so does an agent's `toggle` that `agents.fullAuto` let through: nobody saw the rest of the file (`LetThrough` in `core/src/outsideWrite.ts`). A change to a part of the file, such as a ticked task, counts where the rest of the text was the person's too. A move is noted the moment the file has its new name, before the links to it follow, and `takeSaved` goes through the changes of all process files in the order they were made, so a text goes along with its file. A move out of the folder or into it is noted the same way, with the place outside, and so is one of the cron's own file, which `takeCron` follows. `follow` keeps noting what the person does with a definition at its place outside, from place to place, and `awayAfter` in `definitionGuard.ts` works out which text counts there, so that one comes back with the person's text or the one it left with. A move whose note does not say `isFollowed` was made by a version that notes nothing outside the folder, and then a file that comes back changed is taken as it is. `stopFollowing` ends this when no run goes on. `trashBack` puts it in the trash at the end. A whole text stands for the changes before it, but for those up to the last move, which the changes under the other name rest on.

A change made by a `bismuth` command also says what the command was started by (`by`, from `core/src/commandWriter.ts`): the processes above it, and what the system says it goes back to. A command that has the app write sends the same with its request (`x-bismuth-writer`). A command that has a window write (`bismuth app`) is remembered by the server under the number of the request it sent to the window, and the window names that number (`x-bismuth-for`, `app/src/outsideCommand.ts`) on the requests that make a file, archive tasks or save a setting for it. Settings are saved a moment after they change, so `settingWriters` keeps which command changed each one, and a later change by the person takes it back. A mod's command keeps its number for as long as it goes on (`commandOf` in `app/src/mods/modRuntime.ts`): the notes it saves are the command's too, unless the mod is at work on something else at the same time. A calendar sync counts as the person's whoever asks for it, since it brings in what they wrote on Google. A request to a server that a command started (`bismuth serve`) and that names no command counts as made by what started the server, unless a browser page sent it (`forRequest`). While a run is recorded or guarded, the server asks the system which process holds the other end of the connection (`core/src/connectionWriter.ts`: `/proc` on Linux, `lsof` on macOS), and that goes before what the request says of itself, but for the number of a window's command. Requests are answered in the order they came meanwhile (`inOrder`). `isOfSession` in `commandOrigin.ts` reads that at the end of a run and leaves out the changes of a command that a session of the daemon started. One that a [background process](#background-process-keys) or the daemon itself started stays, and so does one where that cannot be told. The background processes of a daemon are kept with what its runs found, for the daemon after it.

A run's guard is registered with `guardProcesses` (`leftovers.ts`), and `putBackProcesses` asks it before the daemon reads a process file and before `guardDefinitions` looks at what a run finds. What gave way then is held as `displaced`, so its text is kept for as long as that run goes on. What was kept beside a file is told by `tellKept` in `keptNotice.ts`.

While a session goes on, and while a script of it does, `watchSession` in `sessionWatch.ts` lists the processes every 2 seconds and notes which are under it and which are something else's. After it ends, `leftovers.ts` looks for processes it left behind: by what was noted, by the variables of the session, and by where the system says a process comes from (`originOf` in `processOrigin.ts`: the responsible process on macOS, the control group of the service or app on Linux). Where none of these tells, one with no terminal counts by a process group whose first process has ended, or by its folder. What a program from before the run starts, or leaves behind, is not counted. macOS does not show the variables of the programs it ships, its shells included, so a script in one is found by the rest. The run's guard goes on as long as one of them does, and for up to 30 seconds while the session is still closing.

An agent's `daemon process` command asks through `askFirst` in `core/src/definitionFiles.ts`, with the [same ask](../vault/visibility-enforcement.md#writes-that-land-outside-the-vault) as a write outside the vault. `core/src/definitionHead.ts` holds the parser that the daemon and the ask share, and `switched` in `core/src/processChange.ts` edits the `enabled` line and nothing else. The file tools of a session in a vault that hides nothing go by `processWriteRefusal` in `core/src/processWriteGuard.ts`. `core/src/chat/chatProcessWrites.ts` holds what the file tools of the other chat backends wrote: `emit` in `core/src/chatProviders/sessionSink.ts` hands it every finished call, and it compares each process with what it read before the call. A call whose end the agent never tells of is judged with the end of the turn. `core/src/chat/heldProcesses.ts` keeps what a held process read in `held-processes/` of the machine directory until the answer, and `putBackLeft` goes through what an app that is over left there when the server starts.

### The file watcher

Each vault has one recursive `fs.watch` (`daemon/src/daemon/fileWatch.ts`), never one per cron. It debounces raw events for 2 seconds, drops any path under `.daemon/`, re-reads the cron files, drops what is hidden from the daemon (`shownTo`, and `goneHidden.ts` for a deleted note, which drops all of it when that cannot be told), and fires each enabled file-change cron whose `watch` matches a path in the batch. It then shows the batch to the `reactTo` crons.

### Task and event changes

`daemon/src/daemon/reactCron.ts` decides when a `reactTo` cron runs, by comparing two sets of prints and never by the watcher's events alone:

- `planFacts` (`core/src/planFacts.ts`) gives each file a print: a hash of its dated open tasks, a base's own task rows among them, and of its events. Files denied to the daemon are not read. A block of `bismuth calendar plan` that stands where the plan put it is left out, and one the calendar lacks is named.
- `.daemon/state/cron-seen.json` holds, per cron file, the prints its last run started from. `factsDiffer` compares the prints without their paths, so a rename is no difference.
- `noteChanges` prints the files of a batch again and starts the `settle` timer over when a print changed. A batch with a folder, or with `.settings`, prints the whole vault. The first look at a cron only saves the prints.
- When the timer ends, `fireReactingCron` prints the vault once more and fires with the reason `change`, unless nothing differs, the cron is running, or `afterRun` called the wait off meanwhile (`takeDue`).
- `beforeRun` saves the prints right before the session. `afterRun` takes over the files that the [run's record](run-changes.md#how-it-works) lists as its own, and starts the timer when anything else differs (`settleAfterRun`). After a failed run it puts the earlier prints back, but for what the run itself wrote, and starts the timer only for what changed during it.
- The same comparison runs when the watcher starts and when a cron file is added or edited. `forgetRemoved` drops the saved prints of a cron that has no file, and `withoutHidden` those of a note that is hidden from the daemon.

### Changing a default cron

The upgrade rule depends on `PRIOR_SEED_HASHES` in `daemon/src/daemon/seeds.ts`, an append-only list of the SHA-256 of every earlier stock body of each default cron. A hash missing from the list does not raise an error: the daemon treats that stock file as customized and never upgrades it. To change `dream`, append the SHA-256 of the outgoing body to `PRIOR_SEED_HASHES.dream`, then edit `defaultCrons.ts`. Never list the current body. The hash is taken without the frontmatter `enabled:` line (`stripEnabled` in `core/src/seededCronSwitch.ts`), so a cron switched on or off still matches its stock version, and core edits that line as text (`withEnabled`) rather than through a YAML round-trip. `bun test daemon` walks the git history of `defaultCrons.ts` and fails, naming the hash to add, if any shipped body is neither current nor listed.

Source: `daemon/src/daemon/{cron,definitionGuard,keptNotice,leftovers,sessionWatch,processOrigin,commandOrigin,heldDefinitions,oldCopies,cronPrompt,triggers,awakeTimeout,fileWatch,goneHidden,reactCron,incrementalCron,brainReport,nowFacts,process,defaultCrons,seeds,pages}.ts`, `daemon/src/lib/{frontmatter,config,drainTriggers,activityLog}.ts`, `core/src/backup.ts`, `core/src/daemon.ts` (`createCronFromTemplate`), `core/src/{commandWriter,connectionWriter,definitionFiles,definitionHead,processChange,processWriteGuard,definitionNotes}.ts`, `core/src/chat/{chatProcessWrites,heldProcesses,toolInputs}.ts`, `app/src/outsideCommand.ts`, `core/src/cronTemplates.ts`, `core/src/planFacts.ts`, `core/src/planFactsText.ts`, `app/src/daemon/CronTemplates.tsx`, `app/src/templates/`, `core/src/seededCronSwitch.ts`, `core/src/schema/cronSchema.ts`
