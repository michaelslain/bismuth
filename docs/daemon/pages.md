# Daemon pages

A daemon page is how the daemon asks you to approve or dismiss something it prepared: drafted replies, a proposed change, anything worth a look before it becomes real. A page is an ordinary markdown note under `<vault>/.daemon/pages/`, and the app lists them in the [inbox](overview.md#the-inbox-crons-services-and-log-pages). Read this page to write pages from a cron or the CLI, or to learn what happens when you press a button. [Set up the daemon](setup.md) walks through approving your first page.

A page the daemon wrote, as `bismuth page create` produces it:

```markdown
---
type: daemon-page
title: Reply drafts ready
createdAt: 2026-10-08T03:24:10.943Z
source: cron:answer-emails
actions:
  - id: send
    label: Send replies
    kind: primary
    prompt: Send each reply exactly as written.
  - id: discard
    label: Discard
    kind: danger
---

Reply to Jane: Q3 budget looks fine.
```

Pressing **send** makes the daemon run the action's `prompt` followed by the page body, in a fresh session. Pressing **discard** has no `prompt`, so it closes the page without involving the daemon.

## Page frontmatter

| Key | Type | Effect |
|---|---|---|
| `type` | `daemon-page` | Marks the note as a page, so it opens as a message with a reply box |
| `title` | text | The inbox row and the page heading; defaults to the file name |
| `createdAt` | ISO instant | When the page was written |
| `deliverAt` | ISO instant | Hold the page until then; omit it to show the page at once |
| `source` | text | Where it came from, shown as `from <name>`. A `cron:` prefix is dropped |
| `actions` | list | The buttons, below |

Each entry in `actions` has these keys.

| Key | Type | Default | Effect |
|---|---|---|---|
| `id` | text | none | Required. Identifies the button |
| `label` | text | none | Required. Shown lowercase on the button |
| `kind` | `primary`, `default`, `danger` | `default` | Styling only. The primary button sits last |
| `prompt` | text | none | Present: an approve button that makes the daemon act. Absent: a dismiss button |
| `model` | model name | `haiku` | Model for the approved session. Set a stronger one for consequential actions |
| `timeout` | seconds | 300 | Session limit for the approved action |

An action missing `id` or `label` is skipped, and the page keeps its other buttons. The body is the draft and the source of truth: you change it by replying, the daemon rewrites it before acting, so write `prompt` so it says to act on the body as it stands. The daemon seeds `.daemon/PAGES.md`, a short authoring guide that any session can read to learn this format.

## Create a page from the CLI

`bismuth page create` validates the slug, stamps `type` and `createdAt`, serializes `actions` correctly, and refuses to overwrite an existing page or to write where `.daemon/pages` is a link to [notes of yours](../vault/visibility-for-agents.md#gate-rules-for-agents). Use it instead of hand-writing the nested YAML.

```bash
bismuth page create reply-drafts --vault ~/vault \
  --title "Reply drafts ready" --source "cron:answer-emails" \
  --body "Reply to Jane: Q3 budget looks fine." \
  --actions '[{"id":"send","label":"Send replies","kind":"primary","prompt":"Send each reply exactly as written."},{"id":"discard","label":"Discard","kind":"danger"}]'
```

It prints `{"path":".daemon/pages/reply-drafts.md","slug":"reply-drafts"}`. The slug becomes the file name, so it cannot start with a dot or contain a slash. `--deliver-at <iso>` sets `deliverAt`. The rest of the inbox is headless too:

| Command | Effect |
|---|---|
| `bismuth page list --vault <vault>` | Every page with its status |
| `bismuth page resolve <path> <actionId> --vault <vault>` | Press a button |
| `bismuth page reply <path> <text...> --vault <vault>` | Answer in plain words, as the reply box does |
| `bismuth page mark-failed <path> --vault <vault>` | Force a stuck page to `failed` |

An agent with only the MCP server runs these through `bismuth_cli`, for example with the arguments `["page","list"]`; the [CLI reference](../cli/reference.md#page) lists every flag.

## When a page is due

A page is due when its status is `pending` and the current time is at or after `deliverAt`, or at or after `createdAt` when `deliverAt` is absent. The app works this out each time it reads the inbox; there is no delivery step. A page with a future `deliverAt` is listed as scheduled, with no urgency, until its time comes, even if the app never closed.

While `daemon.enabled` is on, the app reads the inbox at launch, every 30 seconds (every 5 seconds while a page or a cron is running), and whenever the vault's file tree changes.

## How you are told a page exists

- In the app. Due pages are the first branches of the file tree in the sidebar, above your files, newest first: each one's title and age, and a click opens it. Three show, and a line under them opens the inbox for the rest. A bare `|` separates them from the files. A page stays there until you answer or archive it, or close it: **[x]** on a page takes that one off the sidebar and the **x** on the sidebar's border, beside the list while you point at it, takes every one. A closed page still waits in the inbox and still counts. The status bar shows how many wait, and so does the inbox toolbar button whenever the sidebar does not list them all. The [inbox](overview.md#the-inbox-crons-services-and-log-pages) shows each one with the first line of what it says. Nothing opens by itself unless you [ask for it](#open-new-pages-right-away).
- From the OS, once you turn desktop notifications on. Every new page gets one notification titled `<daemon name>: <page title>` with the text `New in your inbox`, however it was filed: by a cron, by `bismuth page create`, by an email reply, or by an agent writing the file. The daemon posts it within a few seconds of the file appearing, with the app open or closed. A page whose `source` is `cron:<file>` for a cron with `notify: true` gets no per-page notification, since that cron sends its own.

- By email, when the vault has `daemon.email.enabled` on. You answer by replying in your own words; see [inbox by email](email.md).

The notification comes from the daemon, not from the model, so no cron or agent needs an instruction to send it. Pages already in the inbox when the daemon starts, and pages filed while notifications are off, are never announced. A page filed while the daemon is not running gets no notification.

On macOS the notification shows Bismuth's name and icon, and Bismuth gets its own entry in System Settings → Notifications. The first one asks you to allow Bismuth. Two cases show it under Script Editor instead: the installed app has never been launched, so the daemon does not know where the app is, or the permission prompt went unanswered for six hours. If you deny Bismuth, the daemon posts nothing for that notice.

### Turn desktop notifications on

Desktop notifications are off by default. Set `daemon.notifications` to `true` in the vault's `.settings`:

```yaml
# .settings
daemon:
  notifications: true
```

The daemon reads the key each time it would post, so the change applies to the next page. On covers both the per-page notification and the per-run one from a cron with `notify: true`; with the key absent or `false`, the daemon posts neither. The inbox in the app shows the page either way. Set the key back to `false` to turn them off.

### Open new pages right away

Set `daemon.openNewPages` in the vault's `.settings` to have a new page open in its own tab as soon as it arrives:

```yaml
daemon:
  openNewPages: true
```

Off is the default. Each page opens itself once, in one window, so restarting the app or turning the setting on opens nothing you had already been shown. A page filed while the app was closed opens the next time you start it. When several arrive together, or while you are busy, only the newest opens. While you are typing, drawing or dragging, the page waits until you pause for two seconds. It also waits for a window you can see. A page the daemon hands back with a question counts as new and opens again.

## Approve, dismiss or retry

Open a page from the inbox. It reads like an email in one scrolling column: the title as the subject with the time beside it (hover the time for the job that sent it), then the body, then each reply and question under the mark of who wrote it (the daemon's crystal, `>` for you, as in [comments](../editor/comments.md)) and when. Under the last message come the page's buttons and a reply box. The draft is read-only like every message; to change it, say so in a reply. Then press a button, or let the daemon press the one your reply means.

1. A dismiss button marks the page `dismissed`. Nothing else happens.
2. An approve button marks it `working`, and the daemon runs the action within 5 seconds in a fresh session with the model and timeout from the action. The prompt is the action's `prompt`, a blank line, `---`, then the page body.
3. When the session ends, the daemon writes `done` or `failed` with a note of up to 500 characters. A page that takes no reply ends with one status line instead of the buttons and reply box: `working…`, `done // <note>` or `dismissed // 5m ago`. Why a page failed sits on a line above the buttons.

Pressing a button on a page that is `working`, `done` or `dismissed` does nothing and shows "Already resolved". The daemon, never the model, writes the final status.

## When an agent asks to write outside the vault

A page titled `Allow a write outside your vault?`, or `Allow writes to 4 places outside your vault?`, comes from Bismuth itself. An agent's command would have written outside the vault, through a link or to a place it names, and nobody was there to answer a card. The page shows every exact place, the links or the folders, and the command.

- **allow once** runs that command again.
- **always allow in this folder** also lets later commands write there without asking.
- **don't allow** does not run the command, and takes back what you allowed on this page before, and a yes you gave the same command for another place. An always you gave elsewhere, such as in the chat, stays.

Only the buttons count, for a no as much as a yes: a reply in your own words, here or by email, changes nothing and is answered with that. The page shows nothing else of its conversation while it waits, nor why a run failed, because an agent could write there too. A page somebody changed has no allow button. [Agent visibility](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault) has the rest.

## When an agent asks to change a background process

A page titled `Allow an agent to turn on a background process?`, or to add, turn off or delete one, comes from Bismuth itself too. It shows the process, its settings with the command it runs, and the command of the agent. **allow once** runs that command again, and **don't allow** does not. A yes counts only while the process reads as the page shows it. Only the buttons count here too. [Background processes](crons-and-processes.md#when-an-agent-changes-a-background-process) has the rest. [`agents.fullAuto`](../settings/reference.md#agents) stops both kinds of question.

## When a change to a cron or process file was set aside

A page titled `A change to a cron or process file was set aside` comes from Bismuth itself. While a cron ran, a cron or process file changed outside Bismuth, and the daemon [took the change out](crons-and-processes.md#what-a-cron-session-cannot-change). The page names each file and the copy beside it that keeps the other text. A file whose own `visibility` hides it is not named. If the text you want is the kept one, copy it to the name of the file. If all is as it should be, there is nothing to do. While the page waits, a change later that day is kept in the same way and gets no page of its own.

## Answer a page in your own words

A pending page's reply box takes your answer in your own words. Type what you want, as you would say it: "yes, but tell Jane Q3 is fine", "no", "make it shorter first". Enter (the `ui-confirm` binding) or the send button sends it, and Shift+Enter starts a new line. Your reply joins the thread as the newest message, the conversation so far with each reply marked `by email` when it came by mail, and the status line shows `reading your reply…` while the daemon reads it. Then one of these happens:

- The button you meant is pressed, exactly as if you clicked it.
- The draft is rewritten with the changes you asked for, then the button is pressed.
- A question from the daemon joins the thread as the newest message, and the page waits on you again. Answer it in the same box.

The box keeps its caret and text while the page updates around it, and has the caret again when the page waits on you after a question. A reply that could not be sent stays in the box, and unsent text is kept per page while the app is open.

A reply that is exactly a button's id or label is pressed at once, with no model call. Otherwise one short model call decides which button you mean; it acts on nothing itself, and a decision naming a button the page does not have becomes a question. A failed page takes a reply too, which retries it. The same reply arrives from `bismuth page reply` and from [email](email.md).

### Retry a failed page

A `failed` page keeps its buttons. Pressing one again runs the approval again from the start, with the page body as it is now.

### When a page is stuck on working

When the daemon boots on the owner device, a page or button whose run died with the previous daemon is marked failed, and a reply that was still being read is read again.

A page that has read `working` for more than 10 minutes means the daemon probably died mid-run. When the daemon is not running at all, 20 seconds are enough. The status line then reads `no response — daemon may be offline` and offers **mark failed**, which sets `failed` without the daemon, and a stuck page's buttons stay hidden until you use it. If this device is not the owner, a line above the buttons warns that approving here will not fire, and the reply box is hidden: only the owner device's daemon acts. See [communication](communication.md#which-device-runs-the-daemon).

If the daemon had already written `done` or `failed` by the time you mark it, the daemon's result stands.

## Archive and clean up

The `archive` control on an inbox row deletes the page and its status file, whatever its state, except while it is `working`. A page archived while pending is never answered; the vault's snapshots can restore it. Pages are also removed on their own: a page that is `done`, `failed` or `dismissed` is deleted when it is older than `daemon.inboxRetentionDays` (default 7, range 1 to 90), checked whenever the inbox is read. Where `.daemon/pages` is a link to a folder outside the vault, only a page with `type: daemon-page` is.

## How it works

### Two files per page

A page's status lives in a JSON sidecar, `pages/.state/<slug>.json`, never in the page's own frontmatter. The editor's autosave writes the whole page, so a daemon write into the same file while you edit the body would be overwritten. The sidecar holds `status` (`pending`, `working`, `done`, `failed` or `dismissed`), `pressedAction`, `pressedAt`, the resolved `prompt`, `model`, `timeoutSecs`, `daemonNote` and `completedAt`, plus `reply` (a plain-language reply waiting to be read) and `thread` (every reply and question, each with `from`, `text`, `at` and, for a reply, `via`). A page with no sidecar reads as `pending`. Both the `.state/` and `.triggers/` folders start with a dot, so they stay out of the file tree and their churn never marks the tree dirty. Only the page `.md` is visible to the watcher.

### The press protocol

1. The app calls `POST /daemon/pages/resolve` with the page path and action id.
2. `resolvePage` in `core/src/daemonPages.ts` re-reads the page and looks up the action. Core resolves the action here because the daemon's own frontmatter reader is single-line and cannot parse nested `actions`. A page already `done`, `dismissed` or `working` returns `alreadyResolved`.
3. An action that `allows` a write outside the vault is matched against the question Bismuth keeps, and the yes is saved first. An action with no `prompt` writes `dismissed` and stops. With a `prompt`, it writes `working` with the prompt, model and timeout (300 seconds if unset) and drops `pages/.triggers/<slug>`.
4. `processPageTriggers` in `daemon/src/daemon/pages.ts` runs in the same 5-second poll as cron triggers (`processAllTriggers` in `daemon/src/daemon/triggers.ts`). It deletes the trigger, skips the page unless its sidecar says `working` with a prompt, and calls `sendMessage` with `newSession: true`. If the page file is missing, it writes `failed`.
5. On completion it writes `done` with the first 500 characters of the result, or `failed` with the error. When the backend was downgraded to Claude for this run, the note starts with the reason.

A non-owner device deletes the trigger without acting. Execution is runtime code, not a cron, so deleting a cron cannot break the inbox.

### Desktop notifications

`announceNewPages` in `daemon/src/daemon/pageNotices.ts` lists the pages folder through `readPageFiles` (`core/src/daemonPages.ts`), which takes no link for a page, and sends one notice per slug it has not seen. Each vault's seen set is seeded when its brain starts (`seedPageNotices` in `startVault`), and a slug joins it before any await, so two checks racing on one page announce it once. A slug that appears while `daemon.notifications` is off joins the set unannounced. Two callers run the check through `announceVaultPages` in `cron.ts`, which skips a page whose `source` names a `notify: true` cron (`cronNotifiesItself`): the vault's file watcher (`startFileWatch` in `fileWatch.ts`) after any debounced burst that touches `.daemon/pages/`, and every cron run as it ends. The `notify: true` per-run notice goes through `notifyVault` in `cron.ts`. Both check `daemon.notifications` (`notificationsEnabled`) at send time before calling `notify` in `daemon/src/lib/platform.ts`.

On macOS, `notify` runs `bismuth-notify`, a Swift helper (`app/src-tauri/notifier/main.swift`) that ships as a Tauri `externalBin` and so sits in `Bismuth.app/Contents/MacOS`. A process there resolves to the app's bundle, which is what gives the notification Bismuth's identity and icon. macOS also requires the helper's code-signing identifier to equal the bundle id, so `app/scripts/build-notifier.ts` embeds `app/src-tauri/notifier/Info.plist` (`CFBundleIdentifier` `com.bismuth.app`) in the binary, and `codesign` takes the identifier from it. With any other identifier every request is refused as not allowed, with no prompt. A copied daemon runs outside the bundle and cannot find it, so core writes the helper's absolute path to `~/.bismuth/notifier` on every launch (`recordNotifierPath`, `core/src/notifierPointer.ts`).

The helper exits `0` once posted, `2` when the user denied Bismuth, and `1` on any other failure, including a permission prompt left unanswered for six hours. The helper waits that long because exiting while the prompt is up gets Bismuth recorded as not allowed, which silences every later notification. `notify` falls back to `osascript` on `1` or a missing pointer, and on `2` posts nothing. On Linux it runs `notify-send`.

### Read a reply in plain words

1. The app calls `POST /daemon/pages/reply` with the page path and text. `replyToPage` in `core/src/daemonPages.ts` refuses a page that is `working`, `done` or `dismissed` with `alreadyResolved`; otherwise it writes `working` with the `reply`, appends it to the `thread` and drops the trigger.
2. `processPageTriggers` sees a `working` sidecar with a `reply` and no `prompt`, and calls `readReply` in `daemon/src/daemon/pages.ts`.
3. `exactAction` in `daemon/src/daemon/pageReply.ts` matches a reply that is a button's id or label. Anything else goes to `buildReplyPrompt`, sent to `sonnet` in a fresh session with a 120-second limit, and `parseDecision` validates the JSON answer against the page's buttons.
4. A question is appended to the thread and the page returns to `pending`. A press writes the rewritten draft first with `replaceBody`, which keeps the frontmatter byte for byte, sets the page to `pending` and calls `resolvePage`, so it then runs the press protocol.

### Where the inbox shows

`useInboxArrivals` (`app/src/app/useInboxArrivals.ts`) opens new pages. It compares the due pages with the ones that were due at the last look, kept per vault in localStorage, shared by the vault's windows and kept whether the setting is on or off. It waits for the vault's own settings, and reads the inbox again just before it opens a page, so one answered in another window stays closed. `useSidebarPages` (`app/src/app/useSidebarPages.ts`) keeps the pages closed in the sidebar the same way, and `WaitingPages` (`app/src/daemon/WaitingPages.tsx`) draws the list, ordered by when each page came due (`arrivedAt` in `daemonInboxLogic.ts`).

A `type: daemon-page` note opens in `InboxPageView` (`app/src/InboxPageView.tsx`), one scrolling column holding `InboxMessageHeader` (the subject and its time), the standard editor with `fitContent`, `hideTitle` and `readOnly` so it grows to its text and scrolls with the replies (a read-only `fitContent` editor also hides an empty last line, `hideTrailingBlankLineTheme` in `noteProseTheme.ts`, so what follows the draft sits the same gap below its last line of text whether or not the file ends in a newline), `InboxThread` (each message under its `InboxMessageHead`, whose mark is the `SpeakerMark` that comments use), and `InboxActionBar` (the buttons, then `InboxReplyField`, built on `ui/MessageBox` like the chat's composer). The inbox list on `::inbox` is `DaemonInbox` (in `DaemonInboxPage`), a flat list of due pages, then failed, then scheduled, with resolved pages under `resolved`. The sidebar toolbar button `open-inbox` is hidden while the daemon is off.

Source: `core/src/daemonPages.ts`, `core/src/routes/daemon.ts`, `core/src/notifierPointer.ts`, `daemon/src/daemon/{pages,pageNotices,pageReply,pagesGuide,cron,fileWatch,triggers}.ts`, `daemon/src/lib/platform.ts`, `app/src-tauri/notifier/main.swift`, `cli/src/commands/page.ts`, `app/src/editor/noteProseTheme.ts`, `app/src/{InboxPageView,InboxMessageHeader,InboxMessageHead,InboxActionBar,InboxThread,InboxReplyField,inboxPageMeta}.ts*`, `app/src/daemon/{DaemonInbox,InboxRow,daemonInboxApi,daemonInboxLogic}.ts*`
