# Google Calendar sync

Bismuth syncs a calendar base with a Google calendar in both directions: an event you edit in the app lands in Google, and an event you edit in Google flows back into the vault. Sync is per calendar, so one vault can hold several calendar bases, each linked to a different Google calendar. Sync needs a Google account connection and one switch on each calendar base; the events and recurrence rules being synced are described in [calendar events](../calendar/overview.md).

Two keys in the calendar base's config switch sync on and pick the Google calendar. In a `.base.jsonl` calendar they sit in line 1, above the event rows:

```json
{"type":"base","view":"calendar","googleCalendarSync":true,"googleCalendarId":"primary"}
```

`primary` is your main Google calendar. The account connection is shared by the whole machine; only these two keys are per calendar. A markdown calendar carries the same keys in its frontmatter and syncs the same way; sync writes each calendar back in the format it is in.

## What do I need before I connect?

You need a Google OAuth client of type Desktop app, which you create in Google Cloud Console with the Google Calendar API enabled for its project. Bismuth does not ship a client of its own, so the connect dialog asks for the client ID and client secret. It requests one permission, the `calendar.events` scope: read and write events only, with no access to Gmail, Drive, contacts or calendar sharing.

Sync runs in the installed Bismuth app. A development build, a test run or a headless core refuses to connect, sync or disconnect (HTTP `403`) unless it starts with `BISMUTH_GCAL_AUTOSYNC=1`. The refusal exists because the Google connection belongs to the machine, and a core running on a copy of your vault could otherwise delete real events; see [Why do some cores refuse to sync?](#why-do-some-cores-refuse-to-sync).

## How do I connect and turn on sync?

Connect from the calendar you want to sync.

1. Open the calendar base and open its settings with the gear in the pane's toolbar.
2. In the **google calendar sync** section, choose **connect google calendar**.
3. Paste the client ID and client secret and choose **sign in with google**. Bismuth opens Google's consent page in your system browser.
4. Approve access. The browser shows "Connected as <account>. You can close this tab and return to Bismuth."
5. Return to Bismuth. The connect dialog notices the connection and turns sync on for the calendar you opened it from.

Afterwards the same section shows the connected account and these controls.

| Control | Effect |
|---|---|
| sync this calendar with google | sets `googleCalendarSync` on the base |
| google calendar | sets `googleCalendarId`; empty means `primary` |
| on a conflict | picks the conflict policy (see below) |
| sync now | runs one sync for this calendar and shows a toast like `Synced — 3 in, 1 out, 2 removed, 1 conflict` |

To sync a calendar other than your main one, paste its ID into **google calendar**. Find the ID in Google Calendar under Settings, Integrate calendar, Calendar ID. Changing the ID points the calendar at a different Google calendar: Bismuth drops its stored links to the old one, leaves the old calendar's events untouched, and does a full sync against the new one.

To disconnect, use **disconnect** in the same section or the Disconnect Google Calendar command. Disconnecting revokes the token and erases the stored client credentials and every sync link; reconnecting asks for the client ID and secret again.
A disconnect waits for a sync that is running, and the command shows `Disconnecting from Google Calendar…` until it ends. When another copy of Bismuth is syncing and does not finish within a minute, the disconnect fails with HTTP `409` and nothing changes.
Your events stay in both places, and after a reconnect [the next sync finds them again](#what-happens-when-the-sync-links-are-lost).

## How do I move an existing synced calendar to a `.base.jsonl` file?

Run `bismuth base migrate <basePath>` on the markdown calendar. The new `.base.jsonl` file keeps the Google link: events already synced stay linked, so the next sync does not duplicate them on Google.

- If the `googleCalendar.basePath` setting in `.settings` names the calendar, with or without a leading `./` (`./Calendar.md` and `Calendar.md` match alike), the command copies that mapping into line 1 of the new file as `googleCalendarSync` and `googleCalendarId`, so sync keeps matching after the rename. A value the calendar already has wins. The `.settings` entry itself is left as written.
- The command writes the new file, moves the sync state to its path and trashes the markdown file under one sync lock. If any step fails, the new file is removed and the sync state stays where it was. While a sync runs, the command fails and leaves the markdown file in place.

See [the bases overview](../bases/overview.md#how-do-i-convert-a-markdown-base-to-basejsonl) for the command's flags.

## What happens to the sync links when I rename or move a synced calendar?

Renaming or moving a synced calendar, or a folder that holds one, keeps its sync links. The app's move and `bismuth move` both carry the sync state to the new path, so the next sync matches the existing Google events and does not duplicate them.

- A path such as `./Cal.base.jsonl` and a trailing `/` on a folder name mean the same entry as `Cal.base.jsonl` and the bare folder name.
- A move is refused while a sync is running, and nothing moves. The app's move request fails with HTTP `409`, and `bismuth move` fails with `a Google Calendar sync is already in progress; retry when the sync finishes`. Move again once the sync ends.
- A move onto a path that already has sync state is refused, and nothing moves. Remove or move the calendar at that path first. When no calendar exists at that path and only its sync state is left, run `bismuth gcal forget <path>` and move again.
- Deleting a synced calendar in the app carries its sync links into the trash with it, and restoring it carries them to wherever it lands, so the restored calendar keeps its events. Both requests fail with HTTP `409` while a sync is running. `bismuth delete` leaves the links under the original path, so restoring with `bismuth restore` to that same path keeps them and restoring to a different path does not.

A move that fails after the state was carried puts the state back where it was.

## What happens when the sync links are lost?

A calendar whose sync links are missing or damaged keeps its events single: the next sync finds the Google event of each row again and links it. Links are lost when you disconnect, when the vault folder moves outside Bismuth, when `sync.json` is deleted or does not read, or when the calendar is pointed at another Google calendar and back.

- An event is found by the row ID Bismuth stores on it in Google, however old it is. A copy made on Google carries the same ID; the event made first is the row's, and the copy is an event of its own.
- An event that says something else than its row is a conflict, and the [conflict policy](#what-happens-when-both-sides-changed-the-same-event) picks the version to keep.
- An event without that ID is matched by its content: title, date, times, place, description and repeat all have to be equal. One that changed on either side in the meantime cannot be matched, and shows twice.
- An event you deleted here while the links were lost comes back if it is within 90 days back and 365 days ahead, because nothing says it was yours to delete.
- The first such sync of a large calendar takes longer, because it reads the whole Google calendar once.

## When does a sync run?

A sync runs when you press **sync now** and automatically in the background while the app is open and connected. The background cadence is `googleCalendar.syncIntervalMinutes` (default 15 minutes), and it syncs every calendar base that has `googleCalendarSync: true`. Syncs never overlap: a manual sync waits behind a running one.

## What happens when both sides changed the same event?

Bismuth compares each event with its state at the last sync. If only one side changed, that change wins. If both changed, `googleCalendar.conflictPolicy` decides.

| Policy | Label in the panel | Winner |
|---|---|---|
| `lastWriteWins` (default) | most recent edit wins | the newer of the row's `localUpdated` and Google's `updated`; a row with no `localUpdated` keeps the local version |
| `googleWins` | google wins | Google |
| `bismuthWins` | this calendar wins | the base |

The policy is global to the connection and applies to every synced calendar.

An event deleted here and changed on Google since the last sync is also a conflict: `googleWins` brings it back, and the other two policies delete it.

## What syncs and what is skipped?

An event syncs through these fields.

| Bismuth field | Google field |
|---|---|
| `title` | summary |
| `date`, `startTime`, `endTime` | start and end; no `startTime` means all-day |
| `location`, `description` | location, description |
| `recurrence` | a single `RRULE` |
| `category` | the event colour (nearest of Google's 11 event colours), taken from the category's colour in the base's `categories` config |

The `link` field and a multi-category `categories` list do not sync. A pulled event arrives with no category, because Google carries none, and a later pull never blanks a category you set. Times are wall-clock times with no conversion; `googleCalendar.timeZone` is only the zone sent with a pushed timed event. A timed event with no `endTime` is pushed with its end equal to its start.

A Google event is skipped on pull, silently except for the `skipped` count, when it is:

- cancelled, or a modified single instance of a repeating series;
- a repeating series Bismuth cannot represent (below);
- missing a start date;
- an all-day event that spans several days;
- a timed event that ends on a later day.

An event you cannot find in Bismuth after a sync is usually one of these.

Repeating events map to a subset of iCalendar rules. A series syncs only if it uses `FREQ=DAILY`, `WEEKLY` or `MONTHLY`, an `INTERVAL` of 1 (or 2 with weekly, which is a biweekly series), and optionally `UNTIL` and, for daily or weekly, `BYDAY` with plain weekdays.
`BYMONTHDAY` is accepted only on a monthly series, and only when it names the start's day. A biweekly series counts its weeks from `WKST`, Monday unless given, and is skipped when that puts its weekdays on other dates than counting from its start would. A linked series is not skipped when its rule is the one this calendar writes for the event with only `WKST` missing, and it starts on the same day: it syncs as the event's own, and the next push of the event writes `WKST`. Until then Google shows its fortnights counted from Monday.
Anything else, such as "the second Tuesday", `BYSETPOS`, `COUNT`, `YEARLY`, `RDATE`, `EXDATE` or several rules, is skipped entirely.

## What can go wrong?

- **Deleting a row deletes the event in Google.** A synced event removed from the base file, by you, by the CLI, or by replacing the file with one that lacks it, is deleted from Google on the next sync. Delete in either place on purpose.
- **A deleted event in Google deletes the row.** A cancelled Google event removes the linked row on the next pull.
- **Restoring a deleted row brings its Google event back.**
- **An event duplicated in Google Calendar is a second event here.** The copy gets a row of its own, and editing or deleting one leaves the other as it is.
- **A local edit is never written over a Google version Bismuth cannot represent.** The event counts as skipped.
- **A calendar that does not read in full is not synced.** The sync fails with `PARSE_ERROR`, and nothing is sent to or deleted from Google.
- **The Sync Google Calendar palette command names no calendar.** It only works when `googleCalendar.basePath` names a base; otherwise it fails with "no calendar base to sync". Use **sync now** in the calendar's settings, or `bismuth gcal sync <basePath>`.
- **A revoked or expired Google grant needs a reconnect.** Bismuth reports "Google access was revoked or expired — reconnect Google Calendar", clears the dead token and keeps your client credentials, so reconnecting needs only consent.
- **One bad event does not stop a sync.** An event Google rejects, such as a malformed recurrence, is counted as `failed` and logged, and the rest still sync.
- **An unchanged calendar is not rewritten.** The base file is written only when a pull changed rows, so an idle sync does not touch the file.
- **Another process holds the sync lock.** Two cores never sync at once. A sync that finds a fresh lock fails; a lock older than 15 minutes is taken over.

## Why do some cores refuse to sync?

Connecting, syncing and disconnecting answer `403` outside the installed app. The Google refresh token, the client credentials and the sync links live once per machine under `~/.bismuth/gcal/`, and a sync deletes from Google every linked event missing from the base it reads. A development or agent core pointed at a copy of the vault could therefore delete real events, or revoke the real token on disconnect.

Setting `BISMUTH_GCAL_AUTOSYNC=1` on a core opts it in to connect, sync, disconnect and the background ticker together. Set `BISMUTH_GCAL_DIR` as well to point it at a different state directory, so an opted-in test core does not touch your real connection. `GET /gcal/status` always works.

## How do I use Google sync from the shell?

The `bismuth gcal` commands wrap the same routes; the first four need a running core.

| Command | Does |
|---|---|
| `gcal status` | reports `connected`, `needsCredentials`, `account`, `timeZone`, `connectedAt` |
| `gcal connect [--client-id I --client-secret S]` | stores credentials if given and prints the consent URL; a person must finish sign-in in a browser |
| `gcal sync <basePath>` | syncs one calendar now and prints the counts |
| `gcal disconnect` | revokes the token and wipes local sync state |
| `gcal targets` | lists calendar bases with sync enabled; reads the vault directly |
| `gcal health --vault <dir> [<basePath>]` | reports last sync time, linked-event count and calendar ID per base; read-only |
| `gcal forget <basePath> [--force] --vault <dir>` | deletes the stored sync state for a path; refuses while that path is still a synced calendar unless `--force` is given |

`gcal sync` returns these counts: `total`, `pulledNew`, `pulledUpdate`, `pushedNew`, `pushedUpdate`, `deletedLocal`, `deletedRemote`, `conflicts`, `skipped`, `failed`, `relinked`. `gcal health` omits conflicts because they are not stored, and without a `<basePath>` it lists only the entries for the vault you name. Flags for every command are in the [CLI reference](../cli/reference.md).

Edits made with `bismuth calendar` are safe on a synced calendar: they keep event ids and stamp `localUpdated`, so the next sync sees them as ordinary local edits. See [calendar events](../calendar/overview.md#how-do-i-edit-a-calendar-from-the-shell).

## Which settings control sync?

Per calendar, in the base's config (line 1 of a `.base.jsonl` file, or the frontmatter of a markdown calendar):

| Key | Type | Default | Effect |
|---|---|---|---|
| `googleCalendarSync` | boolean | off | turns two-way sync on for this base |
| `googleCalendarId` | string | `primary` | the Google calendar to sync with |

Connection-wide, under `googleCalendar` in `.settings`:

| Key | Type | Default | Effect |
|---|---|---|---|
| `conflictPolicy` | `lastWriteWins`, `googleWins`, `bismuthWins` | `lastWriteWins` | winner when both sides changed |
| `syncIntervalMinutes` | number, 1 to 1440 | 15 | background sync cadence |
| `timeZone` | IANA zone string | empty | zone sent with pushed timed events; empty uses the zone captured at connect, then the system zone, then UTC |
| `enabled`, `calendarId`, `basePath` | boolean, string, string | `false`, `primary`, empty | a single-calendar fallback: the base named by `basePath` syncs with these values when it has no `googleCalendarSync` key of its own |

The full list of `.settings` keys is in the [settings reference](../settings/reference.md).

## How it works

The sync code is `core/src/gcal/`, a few `/gcal/*` routes, and the connect dialog and sync panel in the app.

### OAuth

`oauth.ts` runs Authorization Code with PKCE over a loopback redirect, as RFC 8252 describes for installed apps. `startAuth` creates a code verifier, a state value and an S256 challenge, remembers them for 10 minutes keyed by the state, and returns Google's consent URL with `access_type=offline` and `prompt=consent` so Google issues a refresh token. The redirect URI is `http://127.0.0.1:<core port>/gcal/callback`.

`GET /gcal/callback` calls `completeAuth`, which exchanges the code, refuses a response with no refresh token, reads the account name and time zone from a one-item event list on the primary calendar (keeping to the `calendar.events` scope), and stores the result. `getAccessToken` caches the access token until 60 seconds before expiry and refreshes it with the refresh token; an `invalid_grant` reply drops the token and asks for a reconnect.

### Where state lives

Everything durable sits outside the vault in `~/.bismuth/gcal/`, or the directory named by `BISMUTH_GCAL_DIR`. The directory is mode `0700`.

| File | Contents |
|---|---|
| `state.json` (mode `0600`) | client ID and secret, refresh token, account, time zone, connect time |
| `sync.json` (mode `0600`) | per calendar: last sync time, Google calendar ID, sync token, and links from a Google event ID to `{bismuthId, etag, updated, sig}`. `sig` is a hash of the event, with its series and whether it has a category; no title, place or description is in the file |
| `sync.lock` | a cross-process advisory lock taken with an exclusive create |

The manifest key is `<realpath of the vault>::<base path>`, so a copy of a vault gets its own empty entry and never shares links with the original. An entry written before keys were namespaced is claimed, by moving it to the namespaced key, only when `BISMUTH_APP_PATH` is set, which the installed app's sidecar does. The links are kept out of the base file so rewriting the file never touches them.

### The sync engine

`syncEvents` in `sync.ts` reconciles one calendar base in three phases over one Google event listing. It reads the base with `parseBaseFile` and writes it back with `reassemble`, both of which work in the file's own format, and it reads category colours from the config line with `readBaseConfigRaw`. With a stored sync token it asks for changes only; if Google answers `410` it drops the token and does a full listing of the window from 90 days back to 365 days ahead, with deleted events included and repeating series left unexpanded. Pages are 250 events. A listing of that window can be followed by a second one of the whole calendar, in pages of 2500 (see [after a full listing](#after-a-full-listing)).

| Phase | Does |
|---|---|
| A, pull | applies Google's changes, deletions and new events to the rows |
| B, push | inserts rows with no link and patches rows whose content signature changed |
| C, delete | deletes the Google event of each link whose row is missing from the base |

In phase A, a cancelled linked event deletes its row, an unmappable event counts as skipped, and a new event becomes a row with a fresh UUID. A linked event applies the remote change, or the conflict policy when both sides changed. An unlinked event carrying the `bismuthId` of a row with no link re-links; when its content differs, that is a conflict. When that row has an event already, the unlinked one is a copy made on Google: it becomes a row with a fresh UUID and is stamped with that. An unlinked event without one links to an unlinked row of equal content, one row each, and is stamped with its ID.

A row has one event. Two links to one row in `sync.json` are its event and a copy: before phase A, `releaseCopies` keeps the link of the event the row holds, which `keptBy` finds by comparing each `sig` with the row and with what its event says, and treats the other as an unlinked event. When nothing tells which one, both become rows and an edit waiting in the row is pushed as an event of its own. When the row is missing from the base, its event is deleted by the next sync, once the copy has a row.

In phase B, inserts use a deterministic Google ID, and a second one when another row holds the event with the first. A `409` on a cancelled event patches it back, and a `409` on a live one links it when the content matches, applies the conflict policy when it differs, and skips it when no row can hold it. A patch carries the stored etag; a `412` re-reads the event and applies the policy. A repeating event that Google holds in a form no row can hold is counted as skipped, not patched. A patch clears by name the time kind, repeat rule or category colour the row has dropped since the last sync.

In phase C, a `404` or `410` counts as success. A `412` takes the new etag, so the next sync deletes the event; under `googleWins` the next listing restores the row instead.

#### After a full listing

A listing without a sync token means the links may be lost, so between phases A and B `syncEvents` looks for the rows that still have no link in a listing of the whole calendar. It links by `bismuthId`, then by equal content for an event that has no `bismuthId`, and pulls nothing else from it. Of several events with one `bismuthId` it links one: the event the row was inserted as, else the one with the earliest `created`, else one of equal content. The others are copies: one inside the listed window becomes a row, one outside it stays out. The listing is skipped when every row is linked, and a failure of it stops the sync before anything is sent.

An event that carries a row's `bismuthId` in a form no row can hold is linked without an etag or time, so the row is not pushed as a second event. An edit of such a row counts as skipped until the event has a form a row can hold.

`readManifest` leaves out what is damaged in `sync.json`: an entry without a `links` object reads as never synced, and an entry that lost a malformed link loses its sync token too, so its next listing is a full one.

#### How changes are detected

Change detection is timestamp-free where possible: a remote change is `updated` differing from the stored value, and a local change is the row's content signature differing from the stored `sig`. A pull keeps the row's local `seriesId`, which ties a series to its split segments. The signature covers title, date, times, location, description, recurrence without its `seriesId`, and category.

Inserts use `googleEventId(bismuthId)`, a base32hex ID derived from the row ID, so a repeated insert hits Google's `409 duplicate` and re-links instead of duplicating. Every event also carries a private `bismuthId` extended property, so a lost manifest self-heals by re-attaching events.

A push error on one event is caught per event, counted in `failed`, and the batch continues. `buildRRule` and `parseRRule` in `recurrence.ts` translate recurrence; a biweekly rule with weekdays is written with `WKST` set to the start date's weekday; an `UNTIL` for a timed series is 23:59:59 local on the end date, expressed in UTC. Reading one back converts that instant to a date in the event's `start.timeZone` (or the offset of its `start.dateTime`), so a series cut short in the app keeps its end date through a round trip. `colors.ts` snaps a category colour (a palette token resolved against the active theme, or a hex) to the nearest of Google's 11 event colours by squared RGB distance.

### Serialization and the ticker

Moves go through `moveEntrySynced` in `moveSynced.ts`: it holds the moved note (`holdNote`), so a write of it already under way lands first, normalises both paths, finds every synced base under the moved entry with `movedSyncPairs`, and re-keys them with `rekeyPairsUnlocked` and the file move under one `withSyncLock`. With nothing synced under the entry it is a plain move that takes no lock. `POST /move` maps `SyncLocked` to a `409`; `bismuth move` prints it as a CLI error. `POST /delete` goes through `deleteEntrySynced` in the same file, which moves the sync state of every synced base under the entry to its `.trash/` path, so the state survives in the trash; `POST /restore` is a `moveEntrySynced` from the trash path, which re-keys that state to wherever the base lands. Both map `SyncLocked` to a `409`, so a deleted and restored base keeps its events instead of duplicating them.

Within a process, `index.ts` queues every `sync` behind the previous one, and each run takes the cross-process lock `withSyncLock`. `disconnect` joins the same queue and takes the lock with `withSyncLockWaiting`, which waits up to a minute for another process and removes at once the lock of a process that has ended; a connection made while it waits is kept; a sync queued behind it fails with "not connected". A sync talks to Google with the base unlocked, then writes its result under the base's note hold (`holdNote`, `core/src/noteWriteLock.ts`): it reads the base again, applies the pulled changes and the new event ids to the rows as they are then, and writes, so an edit made in the app or the CLI while the sync ran is kept. A base deleted meanwhile is not written back. When the base is not written, the links of pulled changes are put back and the sync token stays, so the next sync lists those changes again. The background ticker (`startGcalTicker` in `core/src/server/gcalTicker.ts`) runs every 60 seconds (override with `BISMUTH_GCAL_TICK_MS`), and only when `gcalAutoSyncEnabled()` is true, meaning `BISMUTH_APP_PATH` is set or `BISMUTH_GCAL_AUTOSYNC` is `1`. On each tick, if connected and `syncIntervalMinutes` has passed, it lists targets with `listGcalSyncTargets`, which finds every markdown and `.base.jsonl` calendar with sync on, and syncs each in turn, logging per-calendar failures. The interval handle is cleared by the server's `stop()` and `Symbol.dispose`.

### Routes

| Route | Effect |
|---|---|
| `GET /gcal/status` | `{connected, needsCredentials, account?, timeZone?, connectedAt?}`; always open |
| `POST /gcal/credentials` | stores `{clientId, clientSecret}` outside the vault |
| `POST /gcal/auth/start` | returns the consent URL as `{url}` |
| `GET /gcal/callback` | completes sign-in and renders a small HTML page |
| `POST /gcal/disconnect` | waits for a running sync, then revokes the token and wipes state and manifest; `409` when another process keeps syncing |
| `POST /gcal/sync` | syncs the base named by `basePath` in the body; a vault mutation that invalidates caches for that file |

All but status answer `403` through `onlyWhenGcalEnabled` when the core is not allowed to use Google. `POST /gcal/sync` returns `404` for a missing base and `400` when no base is named or the sync fails. Shapes are in the [HTTP API reference](../api/http-reference.md). In the app, `GcalConnectModal.tsx` polls `GET /gcal/status` every 1.5 seconds for up to 3 minutes while sign-in completes, and `GcalSyncPanel.tsx` writes the per-calendar keys through `POST /set-property`.

Source: `core/src/gcal/index.ts`, `core/src/gcal/oauth.ts`, `core/src/gcal/pkce.ts`, `core/src/gcal/sync.ts`, `core/src/gcal/client.ts`, `core/src/gcal/map.ts`, `core/src/gcal/recurrence.ts`, `core/src/gcal/colors.ts`, `core/src/gcal/config.ts`, `core/src/gcal/discover.ts`, `core/src/gcal/state.ts`, `core/src/gcal/manifest.ts`, `core/src/gcal/moveSynced.ts`, `core/src/gcal/lock.ts`, `core/src/routes/gcal.ts`, `core/src/server/gcalTicker.ts`, `core/src/schema/settingsSchema.ts`, `app/src/GcalConnectModal.tsx`, `app/src/gcalDisconnect.ts`, `app/src/calendar/components/GcalSyncPanel.tsx`, `cli/src/commands/gcal.ts`
