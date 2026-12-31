# Core HTTP API reference

The core server is the HTTP API behind the app, the `bismuth` CLI and the MCP server.
It serves a vault's files, graph, bases, tasks, settings, daemon state and chat history on one port (default `4321`).
Use this page when you call it from a script, an integration or a debugging session and need a route's request, response, access rule or side effect.

```bash
TOKEN=$(jq -r .token "$BISMUTH_RUN_RECORD")

curl -s -H "X-Bismuth-Token: $TOKEN" "$BISMUTH_API/version"
# {"version":42}

curl -s -X POST "$BISMUTH_API/search" \
    -H 'content-type: application/json' \
    -H "X-Bismuth-Token: $TOKEN" \
    -d '{"query":"neural net","opts":{"caseSensitive":false,"wholeWord":false,"regex":false}}'
```

Every request carries the running core's owner token in `X-Bismuth-Token`; a request without it is refused `401`. An app terminal tab sets `$BISMUTH_API` (the app's core listens on a port chosen at launch) and `$BISMUTH_RUN_RECORD`, which names the core's run record; elsewhere read the file for your vault in `~/.bismuth/run`. See [Who is calling](#who-is-calling-channels-and-visibility-gating). The CLI wraps many of these routes and finds the token itself; see the [CLI reference](../cli/reference.md).

This page covers server basics, who is calling, then the routes by area:

- [Server basics](#server-basics): dispatch, access, errors, CORS, change events
- [Who is calling](#who-is-calling-channels-and-visibility-gating): the credential, and the owner, chat and daemon channels
- Routes by area:
  [files and notes](#files-and-notes), [attachments](#attachments-and-uploads), [dictation](#dictation), [search](#search), [graph](#graph), [bases and rows](#bases-and-rows), [links](#links), [tasks](#tasks), [flashcards](#flashcards),
  [settings and themes](#settings-and-themes), [daemon](#daemon), [memory recall](#memory-recall), [chat history and agents](#chat-history-and-agents), [Google Calendar](#google-calendar),
  [relay and app control](#relay-and-app-control), [install, doctor and update](#install-doctor-and-update), [server state and change events](#server-state-and-change-events)
- [WebSockets](#websockets): `/chat`, `/ui`, `/terminal`

## Server basics

A request is routed by the exact key `<METHOD> <pathname>`.
A key with no handler returns `404` with the body `not found`.
The WebSocket upgrades `GET /chat`, `GET /ui` and `GET /terminal` are matched before the route tables.
An `OPTIONS` request to any path returns an empty response with the CORS headers.
One access gate runs before all of this; see [Access](#access).

Startup takes `--vault` (required), `--memory` (optional) and `--port` (default `4321`).
The server listens on `127.0.0.1` only, so no other device on the network can reach it; `http://localhost:<port>` still answers. A route handler runs under a 255-second idle timeout, the longest Bun allows, so slow routes such as `POST /daemon/setup` are not cut off.

### Access

One gate decides every HTTP request and every WebSocket upgrade, and it refuses by default. A request is served only when it carries a credential derived from the running core's [owner token](#who-is-calling-channels-and-visibility-gating):

| Credential | Where it goes | Accepted on |
|---|---|---|
| The token | The `X-Bismuth-Token` header | Every route and upgrade |
| A signature | The `sig` query parameter | `GET /asset`, `GET /epub/resource`, `GET /events`, and the `/terminal`, `/chat` and `/ui` upgrades |
| The chat key | The `X-Bismuth-Agent-Key` header | `GET /ui/windows`, `POST /ui/command`, `POST /render/pdf`, `POST /search/hybrid`, `POST /ask`, `POST /find-ai` and `POST /agent/settings`, answered on the chat channel |
| The shell key | The `X-Bismuth-Token` header | Every route and upgrade, answered on the chat or the daemon channel, but for the routes named below |
| The ask key | The `X-Bismuth-Agent-Key` header | `POST /ask`, `POST /find-ai` and `POST /agent/settings`, answered on the chat channel |

A signature is the hex HMAC-SHA256 of the request's path and query, keyed by the token, so it opens exactly one address. It exists for what a browser requests without headers: an image, a PDF, an event stream and a WebSocket.
The chat key is the hex HMAC-SHA256 of `agent-app`, keyed by the token. The app hands it to a chat's sandboxed shell, which cannot read the token, so the shell can drive the windows, render PDFs, search and ask, as the chat and with its deny list.
The ask key is the hex HMAC-SHA256 of `agent-ask`, keyed by the token. An agent that runs whole inside Bismuth's sandbox (opencode, Goose) gets it, so its `bismuth ask` and `bismuth find` reach an AI turn.
The shell key goes in `X-Bismuth-Token` and starts with `shell-`. The shell of an agent in a vault that hides nothing gets it while [another vault hides something](../vault/visibility.md#the-shell-of-a-vault-that-hides-nothing). It is the owner on the routes that a `bismuth` command asks as the owner (`SHELL_ROUTES` in `core/src/shellKey.ts`), and an agent on every other route. Where the served vault itself hides anything, it is the `daemon` channel on all of them.
The chat key and the ask key are `401` on any route their row does not name.

Two requests need no credential: `OPTIONS`, and `GET /gcal/callback`, where Google redirects the browser.

| Request | Status and body |
|---|---|
| No credential, or a wrong one | `401` `owner token required` |
| An `Origin` outside the allow-list | `403` `forbidden origin` |
| A `Host` that is not `localhost`, `127.0.0.1` or `[::1]` | `403` `forbidden host` |

The allowed origins are `http://` or `https://` with the host `localhost`, `127.0.0.1` or `[::1]` on any port, `tauri://localhost`, and `http://tauri.localhost` or `https://tauri.localhost`. A request with no `Origin` header passes the origin check. The two `403` refusals apply with or without a credential.

```bash
curl -s -w ' %{http_code}\n' http://localhost:4321/version
# owner token required 401
```

### Numbers with many digits

A number read from a note or a base is sent with every digit it is written with, such as `9007199254740993`. `JSON.parse` in JavaScript rounds a number that large, so a caller that needs its digits reads the text of the answer.

### How errors look

Most errors are a plain-text body with an HTTP status, such as `forbidden` or `note not found`. A few routes answer with JSON instead and say so in their table row.

A thrown `AppError` carries its own status. The common codes:

| Code | Status |
|---|---|
| `ENOENT`, `*_NOT_FOUND` | 404 |
| `EACCES` | 403 |
| `EEXIST`, `*_CONTENT_CHANGED` | 409 |
| `ENOTDIR`: a file is where a folder has to be made | 409 |
| `EBUSY` | 409 |
| `EINVAL`, `PARSE_ERROR`, `SCHEMA_ERROR`, `*_FORMAT_ERROR`, `BASE_CYCLE` | 400 |
| `HOLD_LOST` | 503 |
| Any other thrown error | 500 |

A missing required query parameter is `400` with the body `missing ?<param>=`.

### CORS

A request from an allowed origin gets `Access-Control-Allow-Origin` set to that origin, never `*`, plus `Access-Control-Allow-Methods: GET,PUT,POST,OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Bismuth-Token, X-Bismuth-For, If-None-Match, Range` and `Access-Control-Max-Age: 600`.
A request from any other origin is refused and gets no CORS header. Every response carries `Vary: Origin`.
A web page can read a response only from an allowed origin, and only when its request carries the credential.

### Cache invalidation and change events

Routes fall into three groups by what they do to caches and the event stream.

| Effect | Meaning |
|---|---|
| none | Reads, and writes outside the vault (daemon state, credentials, relay registry). No cache change, no event. |
| invalidates `<path>` | The route names the paths it wrote. The server re-fingerprints those notes, drops the caches they affect, bumps `version` and publishes an event on `GET /events`. |
| full | The route cannot name its paths up front. Graph and tree are both marked dirty, then `version` bumps and an event publishes. |

A content-only edit that changes no link, tag or icon marks neither graph nor tree dirty. The event still carries the path, so editors reconcile and graph and tree consumers skip their refetch. Search, rows and tasks caches are patched in place for named paths and rebuilt after a full invalidation.

Routes that write a note mark the path as self-written first, so the file watcher does not publish a second event for the server's own write.

## Who is calling: channels and visibility gating

Every served request resolves to one of three channels, and the channel decides how much of the vault a route returns.

| Channel | How a request gets it | Sees |
|---|---|---|
| `owner` | A valid credential and no `X-Bismuth-Channel` header | Everything. Never filtered. |
| `chat` | A valid credential and the header `X-Bismuth-Channel: chat` | Everything except notes marked `hidden`. |
| `daemon` | A valid credential and the header `X-Bismuth-Channel: daemon` | Only notes with no restriction. |

A valid credential is the owner; the header only lowers a caller to a stricter channel, and never raises one. A caller with no credential is refused, not filtered.
The app and the CLI attach the token automatically.
A core started by a spawner can be handed a fixed token through `BISMUTH_OWNER_TOKEN`, which the standalone core and `bismuth serve` read and then remove from their environment, so nothing they spawn inherits it; otherwise it mints a random one on each boot.
The core writes the token to the vault's run record, `~/.bismuth/run/<vault>.json`, with mode `0600`. When a second core serves the same vault, the record also lists the other live cores under `others`, each with its port and token.
A second core, or a script that calls core by hand, takes the token from that record.
An app terminal tab gets `BISMUTH_RUN_RECORD`, the path of its core's record, and never the token itself.
Notes are restricted by a `visibility` frontmatter value or a folder rule in `.settings`; see [visibility](../vault/visibility.md).

The tables below name a route's access rule in the access column.

| Access | Behaviour for a request on the `chat` or `daemon` channel |
|---|---|
| open | Not gated by visibility. |
| filtered | `200`, with restricted notes dropped from the result. Nothing in the response says a note was left out. |
| path-gated | `403` with the body `forbidden` when the requested path (or its resolved path) is restricted. |
| owner only | `403` for every request lowered to `chat` or `daemon`, because the route runs commands, changes credentials, deletes data or returns content with no single path to check. |
| write-gated | `403` with the body `forbidden`, and nothing written, when the path (as given or as it resolves through symlinks) is restricted for the channel, sits in `.settings`, `.daemon/` or `.mods/`, or would be a new file or folder inside a folder hidden from the channel. |

Every `GET` route has a class in `AGENT_GET_ROUTES`: open, filtered or owner only. A route with none is refused `403` on a lowered channel while the vault hides anything from it. Every `GET` answered on a lowered channel carries the header `x-bismuth-filtered`, naming the channel.
The `/terminal`, `/chat` and `/ui` sockets are owner only.

`GET /relay/snapshot` also redacts a field: it drops each subagent's `lastMessage` for a lowered channel.
Where an answer has no note path to judge by (daemon logs, pages, crons, relay sessions, window tabs), an item that names or quotes a hidden note is left out. `GET /events` tells a lowered channel of no hidden path.

An owner-only refusal is the plain body `forbidden`, except for the opencode routes, which answer `{"error":"forbidden"}`. `GET /tree` leaves hidden files out of a lowered channel's answer and annotates each entry with its resolved visibility. The write-gated routes are `PUT /file`, `POST /links/accept`, `POST /links/ignore` and `POST /links/undo`.

Every other route that changes a file named in its body, whatever its row says, is write-gated on that file: a lowered channel gets `403 forbidden` and nothing is written. `POST /restore` and `POST /move` are checked at both ends, so nothing leaves `.trash/` while the vault hides something from the channel.

If the server cannot determine what is restricted (an unreadable folder, a `.settings` that fails to parse), a gated route returns `500` instead of an unfiltered result.

## Files and notes

These routes read, write and organise notes. Paths are vault-relative.

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /file` | `?path=` required, `fresh=<window id>` | The file's raw text. A missing file is an empty body with `200`. | path-gated, and `403` for a settings file on a lowered channel; none |
| `PUT /file` | `{path, contents, baseText?, window?, fresh?}` | `ok`. | write-gated; invalidates `path` |
| `GET /meta` | `?path=` required | The note's parsed frontmatter object. `{}` when the file is missing. | path-gated; none |
| `GET /tree` | none | `TreeEntry[]`: `{path, kind, icon?, theme?, visibility?, ownVisibility?, isSystemFolder?, label?}`. | filtered; none |
| `GET /vault-data` | none | `Row[]`, one `{file, note}` row per note. | filtered; none |
| `GET /templates` | none | `[{name, path}]` for the templates folder (setting `templates.folder`, default `Templates`). `[]` when absent. | filtered; none |
| `GET /terminal/info` | none | `{vault}`, the absolute vault path used as the terminal's working directory. | open; none |
| `GET /abs-path` | `?path=` required, resolved filename-first | `{path}` as an absolute machine path. `404 not found` when unresolvable. | path-gated on the resolved path; none |
| `POST /create` | `{path, kind: "file"\|"dir"}` | `ok`. `409` when the path exists. | invalidates `path` |
| `POST /move` | `{from, to}` | `{links: {notes, left}}`: the files whose links to the entry changed, and those with a link that could not. | invalidates both paths and `notes` |
| `POST /delete` | `{path}` | `{trashPath}` under `.trash/`. `409` while a Google Calendar sync holds the lock and a synced base is under `path`. | invalidates `path` |
| `POST /restore` | `{trashPath, to}` | `ok`. `409` while a Google Calendar sync holds the lock and a synced base is under `trashPath`. | invalidates `to` |
| `POST /replace` | `{query, replacement, opts, scope}` | `{replaced, files}`. `400` with the message for an invalid regex or a [snapshot that fails or misses a note](#frontmatter-and-rename-side-effects). | invalidates `scope` for one note, full for the vault |
| `POST /daily-note` | `{id}` | `{path, created}`. `400 unknown daily note: <id>`. | write-gated on the note, and `403` on a lowered channel when the template is hidden from it; invalidates the new path only when `created` is true |
| `POST /clip` | `{url}` | `{path, title, words}` of the new note for that web page. `400` for a missing or unusable address; other failures answer with the message. See [Save web pages](../vault/web-clips.md). | owner only; invalidates the new path |
| `GET /ai-lines` | `?path=` required | `{ledger}`: which parts of the note [ai wrote](../editor/ai-lines.md#how-it-works), or `null` when none. | owner only; none |
| `POST /ai-lines/clear` | `{path, text, lines?}` | `{ok: true}`. Takes the marks away: of the line numbers `lines` in `text`, the note as the caller has it, or of the whole note. `400` when `lines` is not a list of numbers from 1. | owner only; none |
| `POST /set-property` | `{path, key, value}` | `ok`. `404 note not found` when the note is missing. An image, PDF or epub keeps its properties in its companion note, made on the first write; `400` for a file that has none, such as a drawing. | invalidates the note written |
| `POST /delete-property` | `{path, key}` | `ok`. `404 note not found`, `400` as above. | invalidates the note written |
| `POST /set-properties` | `{writes: [{path, key, value}]}` | `{skipped: string[]}`: paths that did not exist or hold no properties. A write that fails leaves the others applied, and the route answers its error. | invalidates every written path |
| `POST /backup` | none | `{scheduled: true}`. | none |
| `POST /open-folder` | `{folder}` | `{url, vault}` of a new core for that folder, which answers to the same owner token and runs on the folder's own `.daemon/memory`. | owner only; none |
| `POST /list-dir` | `{path?, only?: "dir"\|"file"}` | `{entries: [{path, kind}]}` for a partial filesystem path, used for path-valued settings. | owner only; none |

### PUT /file and the `baseText` guard

`PUT /file` writes `contents` to `path`.
When the body also carries `baseText`, the write proceeds only if the file still holds exactly that text.
On a mismatch nothing is written and the response is `409` with the JSON body `{current}`, the file's text on disk, so the caller can merge.
When the note was renamed outside the app since the server last read or saved it, the same `409` also carries `movedTo`, its path now: write there instead. `current` is the text at the old path, empty unless another file has taken the name. A caller is not told of a path hidden from its channel.
`GET /file` and `PUT /file` answer with an `X-Bismuth-File` header naming the file behind the text, whatever its path; on a `409` it is `current`'s, and a missing file has none. Send it back as `from` in the body of the save made from that text. Without `from`, the note is the file the server last read or saved at `path`, so a note whose old name another file has taken and been read at is not followed. A save through the server keeps the note's identity, so an older `from` stays valid.
After a move made through the server, or announced by a `path-moved` app command, a save under the old name is answered the same way, because another window may still hold the note under it. A new note at that name says so: a view that opens on a name sends `GET /file?fresh=<window id>` and repeats the id as `window` in its save, and a caller making a note sends `fresh: true`. With an empty `baseText`, neither is sent on to the older note. A file made at the name through the server, or read there, also ends the redirect. The ink file or companion note of an image or PDF is also not followed when another file has taken the image's or PDF's name and `baseText` is empty.
Without `baseText` the write is unconditional.

A request on a lowered channel is refused `403` before anything is read or written when its path is restricted for its channel, or when it sits in `.settings`, `.daemon/` or `.mods/`, the areas the owner-only settings, daemon and mods routes guard.
The check runs on the path as given and on where it resolves through symlinks, and it ignores case, so `.SETTINGS` and a link into `.daemon/` are refused too.
An ordinary note stays writable on a lowered channel.

A `GET /file` for `.settings` first fills in any missing defaults, so a vault that never had settings returns a seeded file instead of an empty editor.

### Frontmatter and rename side effects

`POST /set-property`, `/delete-property` and `/set-properties` preserve other keys and comments. A file that is hidden from the agent by the time the write has its turn answers `403` and stays as it is.
Deleting a note's last key removes the whole frontmatter block.
A property write to a base that lists more than one layout in `views:` fails with `BASE_VIEWS_FORMAT_ERROR` (`400`) and writes nothing.
A write to the `visibility` key also re-gates open chat sessions.

`POST /move` of a folder also moves the `folderVisibility`, `folderIcons` and `folderSchemas` entries of it and of the folders under it to the new path, as does `POST /restore`; when a visibility rule cannot be written it answers `409` and the folder stays. `POST /move` remaps the cached graph layout positions of the moved note or folder, so a rename does not cold-start the layout. It also rewrites the [links to what moved](../vault/wikilinks-tags.md#what-happens-to-links-when-a-note-moves-or-is-renamed); a file the channel may not write is left as it is and not named in the answer.

`POST /move`, `/delete` and `/restore` carry the `fileThemes` entry of the file, or of every file in the folder that has one, to the path it is at afterwards. One that cannot be written is logged, and the move stands.

`POST /replace` commits a git snapshot of the vault before it rewrites any file, so the change can be undone.
With `vault.backupOnSave` on (the default), it changes nothing and answers `400`, naming the files, when a note it would rewrite is not in that snapshot.

`POST /backup` schedules a debounced snapshot commit: it runs after 30 seconds without another call, or after 5 minutes of continuous calls (tunable with `BISMUTH_BACKUP_DEBOUNCE_MS` and `BISMUTH_BACKUP_MAX_WAIT_MS`).

## Attachments and uploads

These routes move binary data. None of them invalidates caches, because attachments are not part of the graph, tree or search index.

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /asset` | `?path=` required, resolved filename-first; a browser element carries `sig` | The file's bytes with a `Content-Type` from its extension, `Accept-Ranges: bytes`, an `ETag` and `Last-Modified` from the file's size and modification time, and `Cache-Control: private, max-age=60` (`private, no-cache` for a PDF). A `Range` request gets `206` with `Cache-Control: no-store`, whatever its `If-None-Match`; any other request with a matching `If-None-Match` gets `304`. `404 asset not found`. | path-gated on both the resolved and raw path; none |
| `GET /epub/info` | `?path=` required, an `.epub` | The book's table of contents: `{title, chapters: [{index, title}]}` with `index` 1-based in reading order and `title` empty for a chapter with none. `400` for a path that is not an epub or not a readable one (`EPUB_INVALID`), `404 epub not found`. | path-gated; none |
| `GET /epub/resource` | `?path=` and `?entry=` required, `entry` a path inside the epub's zip; a browser element carries `sig` | One image entry's bytes with a `Content-Type` from its extension, `Cache-Control: private, max-age=60`, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`; an entry that is not an image answers `404`; a chapter's `![alt](epub:<entry>)` image reads from here. `404 entry not found`, otherwise errors as `GET /epub/info`. | path-gated; none |
| `GET /pdf/highlights` | `?path=` the PDF | `{writable, pages}`, the highlights the PDF file holds per page, read without pdf.js; `writable: false` carries a `reason`. `404 pdf not found`. | path-gated on both the resolved and raw path; none |
| `POST /pdf/highlights` | `{path, edits, arranged?, pages?}`: the PDF, `{add, remove}` highlight edits by page, the sidecar's `arranged` mark the edits were made beside, and the `of` of `GET /pdf/pages` for the PDF they were drawn on | Applies the edits to the PDF as it is on disk: `{ok, rewrote}`, `rewrote: true` when the whole file was saved again rather than appended to. `409 PDF_CHANGED` when the pages were rearranged since (`arranged` differs, or the pages on disk are not the ones `pages` names), `409 PDF_NOT_WRITABLE` for an encrypted or signed PDF. | open; writes the PDF |
| `POST /pdf/highlights/migrate` | `{path}`, the PDF | Moves the highlights in the PDF's `.draw` sidecar into the PDF: `{moved, writable, rewrote?}`. An encrypted or signed PDF answers `writable: false` and keeps them in the sidecar. `404` for a missing file. | open; writes the PDF and `<file>.draw` |
| `POST /asset` | `?path=` target, raw bytes as the body | `{path}` actually used; a name clash gets a unique suffix. | write-gated; none |
| `POST /asset/fetch` | `{url, path}` | `{path}` actually used. | owner only; none |
| `POST /convert/heic` | raw HEIC or HEIF bytes | JPEG bytes, `Content-Type: image/jpeg`. `400` when undecodable. | open; none |
| `GET /transcribe/setup` | none | `{installed, missing, job}`: whether Marker (the local math reader) is installed, the programs it lacks, and the install job, `{state: 'idle' \| 'running' \| 'done' \| 'failed', step?, error?}`. See [Install Marker](../vault/transcription.md#install-marker) | owner only (`403 forbidden`) |
| `POST /transcribe/setup` | none | Starts installing Marker in the background and answers the job's state at once; poll `GET /transcribe/setup`. An installed Marker answers `{state: 'done'}` | owner only (`403 forbidden`); writes `~/.bismuth/tools`, never the vault |
| `POST /transcribe/job` | `{file, engine?, pages?, book?, onlyMissing?, math?}` as `POST /transcribe`, with `math` also `ask` | Starts the transcription in the background and answers the job at once: `{file, state: 'running' \| 'done' \| 'failed' \| 'cancelled', pages: [{page, status: 'queued' \| 'reading' \| 'done' \| 'failed', engine?, error?, ms?}], startedAt, etaMs?, mathPending, markerMissing?, error?}`. A start while the file's job runs answers that job. With `onlyMissing` the job reads only the pages that hold no text yet, so it fills the gaps after a cancel. Errors as `POST /transcribe` for a bad file. See [Transcribe in the background](../vault/transcription.md#transcribe-in-the-background) | path-gated on the file and its companion, write-gated on the companion (`403 forbidden`); writes `<file>.md` as pages finish |
| `GET /transcribe/job?file=` | none | The file's current or last job, `null` when this server run has none; for an agent also `null` when the job is of another file that stood at the path | path-gated on the file and its companion (`403 forbidden`) |
| `GET /transcribe/jobs` | none | Every job running or waiting its turn and every `bismuth transcribe` in a terminal, oldest first, each shaped as `GET /transcribe/job` answers it; `[]` when nothing runs | a job whose file or companion the caller may not see, or whose path holds another file by then, is left out |
| `POST /transcribe/running` | `{run, pid, file, fileId, pages: [{page, status}], startedAt}` or `{run, ended: true}` | What a `bismuth transcribe` in a terminal says about itself: the first report of a `run` puts it in `GET /transcribe/jobs` and publishes `{running: true}` on `GET /events`, a later one replaces it, `ended` takes it off. Answers `{ok: true}`; `400` for a malformed report | owner only (`403 forbidden`) |
| `POST /transcribe/job/cancel` | `{file}` | Stops the job and answers it with `state: 'cancelled'`; finished pages keep their text. `404` when the file has no job | path-gated on the file and its companion (`403 forbidden`) |
| `POST /transcribe/job/math` | `{file, choice: 'careful' \| 'fast' \| 'ai'}` | Answers the math question: `careful` re-reads every page in `mathPending` and every later math page with the math reader, `ai` re-reads them with the ai backend, `fast` keeps them and clears `mathPending`. Answers the job; `404` when the file has no job | path-gated on the file and its companion (`403 forbidden`); writes `<file>.md` |
| `POST /transcribe` | `{file, engine?, pages?, book?, onlyMissing?, math?}`, a vault image, PDF or epub; `engine` is `auto`, `on-device`, `marker` or `ai` and defaults to the `transcription.engine` setting, `pages` are 1-based PDF pages or epub chapters, and an epub ignores `engine` and `math` (its text is read from the chapters, engine `epub`), `book` is a base name or path, filed under the companion's `books`, `math` is `careful`, `fast` or `ai` and decides what `auto` does with a page that looks like math | Reads the page file and writes the transcript into its companion note: `{ok, companion, engine, pages: [{page, chars}], escalated?, math?, markerSkipped?, aiSkipped?}`; `engine` is the transcriber whose text was written, `escalated` the pages `auto` re-read, `math` the math pages that kept their on-device text, and `markerSkipped` and `aiSkipped` why marker or ai could not run. With `onlyMissing`, a PDF or epub run reads only the pages that hold no text yet; an image whose companion already has `transcribed:`, or a file with no page left to read, answers `{ok, companion, skipped: true, pages: []}`. `400` for a path outside the vault, an unknown engine or an unknown `math`, `404 no such file`, `422` for a file that is not an image, PDF or epub, `503 VISION_UNAVAILABLE`, `503 MARKER_UNAVAILABLE` or `503 AI_UNAVAILABLE` when the engine is absent. See [Transcribe pages and handwritten scans](../vault/transcription.md) | path-gated on the file and its companion (`403 forbidden`); writes `<file>.md` |
| `GET /transcript` | `?file=` the page file | The stored transcript: `{engine?, at?, pages: [{page, text}]}`, or `{pages: []}` when the companion has none. For a PDF also `arranged`, the mark of its page order (null when its pages were never rearranged): send it back with an edit of one page. | path-gated on the file and its companion; none |
| `POST /transcript/mark` | `{file, page?, add?, remove?, arranged?}`; `page` is 1-based and defaults to 1, `add` and `remove` are lists of quotes | Wraps the first unmarked occurrence of each `add` quote in `==…==` on that page of the transcript and unwraps each `remove` quote. A quote not found is skipped. Answers `{ok, companion, marks}` with the page's marked spans in order. `404` when the file has no transcript, `409` as in `POST /transcript/page`. See [Transcribe pages and handwritten scans](../vault/transcription.md) | path-gated on the file and its companion (`403 forbidden`); writes `<file>.md` |
| `POST /transcript/lines` | `{file, pages?}`, a vault image or PDF | Recognises the page again on this machine and answers `{pages: [{page, lines: [{text, x, y, w, h}]}]}`, boxes as fractions of the page with the origin at the top left. Nothing is stored. `404 no such file`, `422` for an epub (it has no page pictures to find lines on), `503 VISION_UNAVAILABLE` where on-device recognition is absent, including on the in-process (mobile) backend | path-gated on the file and its companion; none |
| `POST /transcript/check` | `{file, page?, line?, arranged?}`; `page` is 1-based and defaults to 1, `line` is the flagged line's text and an empty or missing one names the whole-page check | Clears one review check on that page and keeps the text. Answers `{ok, companion, checks}` with the page's checks left; a line that matches no check changes nothing. `404` for a missing file, `409` as in `POST /transcript/page`. See [Review flagged lines](../vault/transcription.md#review-flagged-lines) | path-gated on the file and its companion (`403 forbidden`); writes `<file>.md` |
| `POST /transcript/page` | `{file, page, text, arranged?}`; `page` is 1-based, `text` is the page's whole new text, `arranged` is the one `GET /transcript` gave with the text being edited | Sets one page's transcript text as written, `==marks==` included, keeping the other pages and the frontmatter. Empty text removes that page's text. Answers `{ok: true}`. `400` for a bad page or a non-string text, `409` when a PDF's pages were rearranged since `arranged` was read (left out, it is not checked), `422` for a file that is not an image, PDF or epub (an epub's page is a chapter). See [Edit a page's transcript by hand](../vault/transcription.md#edit-a-pages-transcript-by-hand) | path-gated on the file and its companion (`403 forbidden`); writes `<file>.md` |
| `GET /pdf/pages` | `?path=` the PDF | `{pages, of}`, the page count and the fingerprint of the pages, which `POST /pdf/pages` takes as `expect`. `400` for a path that is not a PDF, `404` for a missing file. | path-gated on the PDF and its companion; none |
| `POST /pdf/pages` | `{file, order, with?, expect?}`, a vault PDF and a list of `{page}` (1-based page of this PDF), `{file, page?}` (a vault image, or a PDF with one page or all), `{data, name}` (base64 bytes of a dropped image or PDF), `{blank: true}` and `{with, marksOf?}` (page of the `with` PDF, `{file}` or `{data, name}`, taking old page `marksOf`'s highlights, ink and bookmarks but not its text); `expect` is the `of` of `GET /pdf/pages` or of a merge plan | Rewrites the PDF to hold exactly those pages in that order; highlights, ink, bookmarks and transcript follow their page. Answers `{pages, of}` of the rewritten PDF. `400` for an empty order or a page out of range, `404` for a missing file, `409 PDF_NOT_WRITABLE` for an encrypted or signed PDF, `409 PDF_CHANGED` when `expect` is given and the pages on disk are not the ones it names, `409 PAGES_BUSY` while another program saves them, `415` for an image that is not JPEG or PNG, `500 PAGES_HALF_SAVED` when the PDF was written but not yet its ink and transcript. See [Rewrite a PDF's pages](../vault/pdf-pages.md) | path-gated on the PDF, its companion and every `file` in the order (`403 forbidden`); writes the PDF, `<file>.draw` and `<file>.md` |
| `POST /pdf/merge/plan` | `{file, with, id?, method?}`, a vault PDF and its newer version as `{file}` or `{data, name}`; `method` is `algorithm` or `ai` (default: the PDF's own, else the `pdfMerge.method` setting); `id` is any string the caller picks, to follow and stop the run | Writes nothing. Answers `{method, of, steps, pages, kept, updated, added, only}`: what matched the pages, the fingerprint of the old pages to save with, and each merged page as `keep`, `update`, `add` or `only`. With no page in common the newer pages are added after the old ones. `ai` answers `403` for a PDF hidden from ai, `400 MERGE_TOO_LONG`, `502 AI_FAILED` or `AI_UNREADABLE`, and `503 AI_UNAVAILABLE` without its backend. A run stopped through `POST /pdf/merge/stop` answers `409 MERGE_STOPPED`; the in-process (mobile) backend answers `503 MERGE_UNAVAILABLE`. See [Merge a newer version of a PDF](../vault/pdf-merge.md) | path-gated on both PDFs (`403 forbidden`); read-only |
| `POST /pdf/merge/progress` | `{id}`, the `id` of a running plan | `{done, total}`: steps done and steps in all (each page of both PDFs drawn, then each page of the vault's PDF matched). `total` is 0 until both PDFs are open, and for the whole of an `ai` plan; an unknown or finished `id` answers `{done: 0, total: 0}`. `400` without a string `id` | open; read-only |
| `POST /pdf/merge/stop` | `{id}`, the `id` of a running plan | Stops the plan at its next step, or ends the ai turn it waits on, so it answers `409 MERGE_STOPPED`. Answers `{ok: true}`, also for an unknown `id`. `400` without a string `id` | open; none |
| `POST /import/anki` | `{file, into?, dryRun?}`; `file` is the absolute or `~/` path of an `.apkg` or `.colpkg` | What was imported, the same object [`bismuth import anki`](../cli/reference.md#import-anki) prints. `dryRun: true` answers it and writes nothing. A refused import is `400` with the reason, and writes nothing; one that fails while writing is `500` | owner only (`403 forbidden`); writes the decks and their media into the vault |
| `POST /tmp-file` | `?name=` required, raw bytes | `{path}`, an absolute path outside the vault. | open; none |

Uploads cap at 100 MB and return `413` above it. `POST /asset` and `POST /asset/fetch` reject a target with an empty, `.`, `..` or dot-prefixed segment (`400 invalid attachment path`), which keeps writes out of `.git/`.

`GET /asset` serves `.html` files with a Content Security Policy that blocks network access (`connect-src 'none'`), so an embedded page cannot read the vault through this API. A 403 or 404 from this route carries `Cache-Control: no-store`.

`POST /asset/fetch` downloads a remote image into the vault.
It accepts `http:` and `https:` URLs, follows up to 5 redirects, checks every hop's resolved address and refuses private, loopback and link-local ranges (`400 blocked address`), and requires an `image/*` content type (`415 not an image`).
A URL that is not `http:` or `https:` is `400 invalid url`, and an image over 100 MB is `413 remote asset too large`.
An error status from the site, too many redirects, a download over 20 seconds or any other fetch failure is `502`.
For a known image type, an extension in `path` that disagrees with it is replaced, and a missing one is added.

`POST /tmp-file` stages bytes in `~/.bismuth/tmp` (override `BISMUTH_TMP_DIR`) under a sanitised name, so a pasted file gets a path without becoming a vault file. Files older than 24 hours are removed at boot.

## Dictation

[Dictation](../editor/dictation.md) sends each phrase a person says and gets its words back. Both routes are owner only (`403 forbidden`), and neither keeps anything.

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `POST /voice/hear` | Raw 16 kHz mono 16-bit PCM as the body, at most 30 seconds | `{text}`, empty when there are no words in it. `400` for an odd number of bytes, an unknown `voice.language` or a machine that cannot run the model; `413` for a longer phrase | owner only; an empty body gets the model ready, which downloads it the first time |
| `GET /voice/speech` | none | `{ok, reason?, downloading?}`: whether speech can run here, and 0..1 while the model downloads | owner only; none |

## Search

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `POST /search` | `{query, opts: {caseSensitive, wholeWord, regex}, snippetLimit?, path?}` | `[{path, matchCount, snippets}]`, every matching file, or only `path` when given. `400` on an invalid regex. | filtered; none |
| `POST /search-prompt` | `{query}`, a natural-language question | The `/search` shape plus a `reason` per hit. | filtered; none |
| `POST /ask` | `{question, limit?, model?, vault?}` | `{answer, sources: [{path, line, text}], backend, read, summariesBuilt}`, as `bismuth ask --json` prints it. `limit` is capped at 50. `400` on a missing question, `409` when `vault` names a folder other than the one this app serves, `503` when the backend is not installed. | filtered; none |
| `POST /find-ai` | `{path, query, text, ask?, vault?}`; `text` is the note's text as the editor holds it, `ask: true` asks `query` as a question | `{matches: [{from, to, text}], backend, answer?}`, ranges into `text`; `answer` only with `ask`. `400` on a missing field, `403` when `path` is hidden from ai, `404` for an agent when `path` is hidden from it or missing, `409` when `vault` names a folder other than the one this app serves, `413` on a text over the limit; a refusal's text calls a `.md` path a note and any other path a file (`this file is hidden from ai`), `503` when the backend is not installed. | path-gated; none |
| `POST /search/semantic` | `{query?, around?, k?, chats?, channel?}`; `query` is a text, `around` a note path | `{hits: [{path, score, excerpt}]}` or `{unavailable, message}`, always `200`. `400` when neither `query` nor `around` is a string. | filtered; none |
| `POST /search/hybrid` | `{query, limit?, channel?, rerank?, agent?, vault?}` | `{hits: [{path, kind, score, excerpt}], mode, reason?}`. `400` when `query` is missing or blank; `409` when `vault` names a folder other than the one this app serves. | filtered; none |
| `POST /docs/search` | `{query, limit?}` | `{hits: [{path, heading, snippet, score}], mode, reason?}`. `400` when `query` is missing or blank. | open; none |

`snippetLimit` caps the snippets per file (default 20) and does not change `matchCount`. A snippet found in [handwriting](../vault/ink-text.md) has `ink: true`, and `page` when it is on a page of a drawing, PDF or image.
Without `regex`, results are ranked in three tiers: full-text matches, then literal matches the index missed, then typo matches when `caseSensitive` is false.
With `regex`, every note is scanned and results sort by match count.

`POST /search/semantic` ranks notes by meaning rather than by words. With `query` it returns the notes closest to that text; with `around` it returns the notes closest to that note, the note itself excluded, and `around` wins when both are sent. `k` is the number of hits (default `10`; a value that is not a positive number falls back to the default). `chats: false` leaves past chats out of the hits. On an `owner` request, `channel: "daemon"` narrows the chat hits to what the daemon sees; on any other channel the field is ignored. For an agent, a chat [that holds something hidden from it](../vault/visibility-for-agents.md#which-past-chats-can-an-agent-search) is left out as well. `excerpt` is the best-matching passage of the note, up to 300 characters, and `score` is higher for a closer match.
The route reads `embeddings.enabled` from the vault's `.settings` on every call. When the answer is not a hit list, the body is `{unavailable, message}` with HTTP `200`:

| `unavailable` | Meaning |
|---|---|
| `off` | `embeddings.enabled` is not `true`. |
| `no-worker` | This build cannot run the embedding model. |
| `warming` | The model is still loading (a query waits up to 20 seconds for it) or the notes are not embedded yet. Retry shortly. |
| `failed` | The embedding model raised an error; `message` carries it. |

Notes on the deny list are dropped before `k` is applied, so a hidden best match never takes a slot. An `around` note the deny list hides, or one that does not exist, returns `{hits: []}`. [Semantic search](../vault/semantic-search.md) covers what the feature does for a user.

`POST /search/hybrid` is the route behind `bismuth search`. It blends the keyword ranking of the vault's notes with the meaning ranking of its notes, PDF pages, images and past chats into one list, and answers `200` for any query it serves, with keyword hits alone when the meaning side is missing. `limit` is the number of hits (default `10`; a value that is not a positive number falls back to it). `score` runs from 0 to 1 and the best hit is `1`. A hit carries `kind` (`note`, `pdf`, `image`, `drawing` or `chat`), an `excerpt` of at most 300 characters, and `page` for a page of a PDF or drawing; a chat hit has `path` `chat <session-id>` and also `session` and `date`.

`mode` is `hybrid` when both rankings were fused and `keyword` when only the keyword ranking answered. A `keyword` answer carries a `reason`: `off` (`embeddings.enabled` is not `true`), `blend model missing`, or one of the `unavailable` values in the table above. `rerank: false` skips the reordering of the top hits by the reranking model; any other value follows the fitted blend, so the field cannot turn reranking on. Denied files are dropped before the two rankings are fused and before `limit` is applied. When the deny list hides notes, a chat [that holds something hidden](../vault/visibility-for-agents.md#which-past-chats-can-an-agent-search) is left out of the hits, and where the hidden notes cannot be opened no chat is returned. [Semantic search](../vault/semantic-search.md) explains the blend.

Two optional body fields apply only to an `owner` request, which sees everything by default. `channel` (`daemon` or anything else, read as `chat`) picks whose chat view the hits follow. `agent` (`chat` or `daemon`) picks whose deny list is applied before fusion, so a caller acting for an agent gets that agent's view. On any other channel both fields are ignored and the request's own channel decides.

`vault`, an absolute folder path, is sent by a chat's sandboxed shell, which cannot tell which vault the app serves: a different folder answers `409`, and the shell searches without the app.

With `$TOKEN` set as in the opening example, this call asks as the chat channel:

```bash
curl -s -X POST http://localhost:4321/search/hybrid \
    -H 'content-type: application/json' \
    -H "X-Bismuth-Token: $TOKEN" \
    -H 'X-Bismuth-Channel: chat' \
    -d '{"query":"how do I plan a launch","limit":3}'
```

`POST /docs/search` is the route behind `bismuth docs search`. It searches Bismuth's own documentation sections by keyword and, when the vault has `embeddings.enabled` on, by meaning, and fuses the two with the docs blend fit on docs questions ([Semantic search](../vault/semantic-search.md#how-does-bismuth-docs-search-blend)). `limit` defaults to `8`. A hit's `path` is the docs page, with `#anchor` when the hit is one section. The response has the same `mode` and `reason` as `/search/hybrid`, plus the reason `no-docs` with no hits when the docs tree is not found. A `keyword` answer keeps the keyword scores; a `hybrid` answer scales them so the best hit is `1`. Docs are not vault data, so no visibility filter applies.

`POST /find-ai` returns the passages of a note, or of a code or text file, that a search is about, or, with `ask`, an answer drawn from the note plus the passages it rests on (the find bar's `no results ↵ ask`). It runs one headless turn on the backend `chat.provider` picks, with no tools, in an empty temp dir, and returns only passages it locates in `text`, at most five.

`POST /search-prompt` re-ranks candidates with one Haiku turn through the user's own `claude` binary, or one turn on the vault's local model when `localModel` is on. It returns `400` when `claude` is needed and not on the path, `500` when the model call fails, `503` when the local model cannot run, and `502` when its answer is unusable. A note hidden from ai chat is left out before the model sees the candidates, the answer is filtered again for the caller's channel, and rules that cannot be read answer `403`.

## Graph

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /graph` | none | `{nodes, edges, views?}` from the graph cache. | filtered; none |
| `GET /graph/views` | none | `{second?, third?}`, each `{pos3d, pos2d}` keyed by node id. | filtered; attaches `views` to the cached graph |

A node is `{id, label, kind, state?, folder?, parent?, position?, position2d?, community?, communityLabel?, daemon?}`, where `kind` is `note`, `memory`, `agent`, `tag`, `self`, `daemon`, `cron` or `process`.
`position` is `[x, y, z]` and `position2d` is `[x, y]`.
An edge is `{from, to, kind}` with `kind` one of `link`, `message`, `about`, `tag`, `open`, `supervises`.
A restricted node and every edge touching it are dropped on a lowered channel.

`GET /graph/views` computes the per-brain layouts when the user switches graph mode, and caches them on the live graph object, so a later `GET /graph` includes `views`.

## Bases and rows

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /base` | `?file=` required | `{config, rows}` from parsing the base. `404 not found`. | path-gated; none |
| `POST /rows` | `{spec}` | `Row[]` | filtered; none |
| `POST /row/update` | `{file, index, note, was?, at?}` | `ok` | invalidates `file` |
| `POST /rows/update` | `{file, updates: [{index, note, was?}]}` | `ok` | invalidates `file` |
| `POST /row/delete` | `{file, index, was?}` | `{place}` where the row stood | invalidates `file` |
| `POST /row/reorder` | `{file, from, to, was?}` | `ok` | invalidates `file` |

`spec` in `POST /rows` is a source, one of:

| Shape | Resolves to |
|---|---|
| `{kind: "base", ref}` | Another base's rows, recursively. |
| `{kind: "notes", where?, from?}` | Vault notes filtered by a Bases expression. `from: "[[Base]]"` scopes to that base's notes. |
| `{kind: "links", where?, from?}` | One row per broken link or lonely note, with the fix on offer. |
| `{kind: "tasks", where?, from?}` | Checkbox tasks. `from` scopes extraction to a base's notes; without it the whole vault. |

`index: null` in `POST /row/update` appends a row; an integer replaces that row.
A base or note that is hidden from the agent by the time a row write, or a `POST /cards/review`, has its turn answers `403` and stays as it is.
`POST /rows/update` applies a batch to one file in a single parse and write: replacements apply in order, then appends in order, and any non-integer or out-of-range index fails the whole batch with `400` before anything is written.

`was` names the row by what it read when the caller saw it, because an index is a place in a list that can be older than the file.
The row at the index is written when it still reads so, otherwise the one row that does. When no row or several rows do, the answer is `409` and nothing is written, the rest of a batch included. A batch skips a row whose `note` equals its `was`. A reorder moves `to` as far as the row itself had moved.
Without `was`, the write goes to whatever row is at the index. A `was` that is not an object is a `400`.

`place` in the answer of `POST /row/delete` is `{index, above?, below?, row?}`:

- `index` is the row's place in the list.
- `above` and `below` are lists of what the rows on each side read, the nearest first, as text only this API reads. `null` in a list is the end of the base.
- `row` is the row's text, given only when it holds a number JavaScript would round.

To put the row back, send it to `POST /row/update` with `index: null` and that `place` as `at`. It goes next to the nearest row named in `above` or `below` that is still there, wherever that row is, or to its `index` when none is. With `row`, its numbers are written with the digits they had. A malformed `at` is a `400`, and a missing base is a `404`. An agent the file is hidden from by the time the row is deleted gets no `place`.

To put back several rows deleted from one spot, put back the last one deleted first. In any other order, add to a row's lists the rows from the same spot that are back already, as the app does.

`POST /row/delete` and `POST /row/reorder` read the file first, so a missing file is `404`.
A row write whose hold on the file was taken over while core stood still is made again on what the file reads by then. When that keeps happening, the answer is `503` and nothing is written.
Base format and sources are in the [bases overview](../bases/overview.md).

## Links

These routes act on the broken links and lonely notes of the [`links` source](../vault/broken-links.md).

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `POST /links/accept` | `{id, path, fix}` | `{undo}` | write-gated, and a fix that names a hidden note is `404`; `409` when the note does not have that problem, or when the fix cannot be checked; writes `path` |
| `POST /links/ignore` | `{id, path, ignored}` | `{}` | write-gated on `path`; writes `.daemon/link-fixes.jsonl` |
| `POST /links/undo` | `{undo}` | `{}` | write-gated; `409` when the file changed since the fix |
| `POST /links/suggest` | `{ids}` (1 to 20) | `{suggested, failed}` | owner only; writes `.daemon/link-fixes.jsonl` |
| `POST /links/base` | `{}` | `{path, created}` | owner only; may create `broken and lonely notes.base.jsonl` |

## Tasks

`line` is a 0-indexed line number in every task route, matching the `line` field of `GET /tasks`. Task syntax is in [task syntax](../tasks/syntax.md).

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /tasks` | none | Every checkbox task in the vault. | filtered; none |
| `GET /tasks/migration` | none | `{ran: null}` while the boot-time pass runs; then the migration report. | filtered; none |
| `POST /tasks/toggle` | `{path, line, status?, raw?}` | `ok` | invalidates `path` |
| `POST /tasks/reschedule` | `{path, line, field: "due"\|"scheduled"\|"start", date, raw?}` | `ok` | invalidates `path` |
| `POST /tasks/update` | `{path, line, patch, raw?}` | `ok` | invalidates `path` |
| `POST /tasks/delete` | `{path, line, raw?}` | `ok` | invalidates `path` |
| `POST /tasks/move` | `{path, line, to, raw?}` | `{path}` where the task now lives | full |
| `POST /tasks/archive` | `{path?}` | `{removed, files}` | invalidates `path`, or full without it |
| `POST /tasks/create` | `{file, body}` | `{path}` written | full |

A task line outside the file is `400 line out of range`; a line that is not a checkbox task is `400 not a task line`.

`raw` is the text of the line as the caller read it, without its line ending. A line number is a place in a note that can change, so every route that takes a `line` takes `raw` too: a line that reads something else gets `409` `ECONFLICT` and nothing is written. Without `raw`, the write goes to whatever task is on the line.

`status` in `/tasks/toggle` sets the checkbox character exactly; without it the route flips done and not done. An open recurring task that is completed or cancelled inserts its next occurrence above its line, and resolved tasks sink below open ones in their list. CRLF files keep CRLF.

`patch` in `/tasks/update` is `{description?, due?, scheduled?, start?, priority?}`. A key set to `null` clears that field and an absent key is untouched. `priority` is `highest`, `high`, `medium`, `low` or `lowest`. Edited lines re-emit their fields in canonical order.

`/tasks/delete` removes the task line and its deeper-indented continuation lines. A code block that a child line opens goes whole, through its closing fence at any indent. `/tasks/move` appends that block to the destination note first, creating it if needed, then removes it from the source; `to` is a note reference (a wikilink, a bare name or a path). Moving a task into its own note is a no-op that succeeds.

`/tasks/move` and `/tasks/create` check whether an agent may write the destination twice: when the request arrives, and again once no other write of that note is running. A note hidden in between answers `403` and nothing is written.

`/tasks/create` takes `file` as a note reference, never a literal path, and appends `- [ ] <body>`; `body` is the text after the checkbox. `/tasks/archive` takes a git snapshot first, then permanently removes done and cancelled tasks, from one note or the whole vault. A snapshot that fails, or no git installed, is `409` with the reason, whether or not `vault.backupOnSave` is on. With `vault.backupOnSave` on, a snapshot that does not hold a note it would change is `409`. Either way nothing is removed.

`GET /tasks/migration` reports what the boot-time bracket-syntax migration did: `{ran, blocked, snapshotError?, changed, files, flagged, skipped, snapshot}`.
`blocked` means the pre-migration snapshot failed and nothing was rewritten.
The `files`, `flagged` and `skipped` lists are filtered by path, and `changed` is re-summed from the filtered `files`, so a restricted caller cannot infer hidden counts.

## Bismuth Jots

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `POST /jot` | `{text}` | `{path, place}`: the note written, and the name of the note or folder it went to | owner only; full |

`/jot` appends `text` as a bullet to the note `jot.note` names, creating the note when it is missing. With `jot.separateNotes` on it makes a new note in `jot.folder` instead. Either carries the date and time unless `jot.dateTime` is off. Empty text, a folder named outside the vault, or one that is a link to a dot-folder, is a 400. A folder that is a link to one outside the vault is written.

## Flashcards

Card syntax and scheduling are in [flashcards](../flashcards/srs.md).

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /cards/decks` | none | Decks with total and due counts, recomputed over visible cards. | filtered; none |
| `GET /cards/all` | none | Every card. | filtered; none |
| `GET /cards/note` | `?path=` required | Every card parsed from one note. | path-gated; none |
| `GET /cards/due` | `?deck=` optional | Cards due today, each with an `id`. | filtered; none |
| `POST /cards/review` | row form or markdown form | `{note}`, the row as it reads after the review, for the row form (`{}` when the base is hidden from the caller); `ok` for the markdown form | invalidates `file` for rows, full for markdown cards |

`POST /cards/review` takes one of two bodies:

| Form | Body |
|---|---|
| Base row | `{file, index, response, was?, dueField?, easeField?, intervalField?}`, with `was` as in [bases and rows](#bases-and-rows) |
| Markdown card | `{id, response, question?}`, where `id` is `notePath::cardIndex::subIndex` |

`response` is `again`, `hard`, `good` or `easy`; anything else is a `400`. The three field names choose which scheduling columns to advance; give all three or none. Errors: `400 missing cardId` when neither form is complete, `400 row not found: <file>#<index>`, and `404` for an unknown markdown card id.

## Settings and themes

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /config` | none | `{vault, memory}`; `memory` is `null` when unset. | open; none |
| `GET /settings` | none | Parsed settings merged over defaults. Each key that is set, such as `localModel.apiKey`, reads `(set and kept on this computer)`. | open; none |
| `GET /themes` | none | A `ThemesFeed` of custom themes. | filtered; none |
| `GET /schema` | none | The property registry from `.settings`. | open; none |
| `GET /property-schemas` | none | `{properties, schemas, folderSchemas}`: the registry over the built-ins, the named schemas, and each bound folder's schema names. | filtered; none |
| `GET /status-bar` | none | `{segments}` from the `statusBar:` setting. | owner only; none |
| `POST /set-setting` | `{path: string[], value}` | `{ok: true}`. `400 bad path` unless `path` is an array of strings. A `mods.<id>` of `true` [records that mod as agreed to](../guides/mods.md#what-a-mod-reads-in-a-vault-that-hides-notes), as does a `PUT /file` of `.settings` that switches it on; any other value takes that back. | owner only; invalidates `.settings` |
| `POST /folder-icon` | `{path, icon?}` | `ok`. An empty or null `icon` clears it. | owner only; invalidates `.settings` |
| `POST /folder-visibility` | `{path, visibility?}` | `ok`. | owner only; invalidates `.settings` |
| `POST /agent/settings` | `{vault?}` with one of `{path, value}`, `{path, unset: true}`, `{folderVisibility: {folder, level}}`, `{folderIcon: {folder, icon}}` or `{fileTheme: {file, theme}}` | `{ok: true}`. `400 bad change`; `409` when `vault` is not the one served; `403` with the reason for a change [an agent may not make](../vault/visibility-for-agents.md#what-may-an-agent-change-in-the-settings). | open to the agent keys, checked as an agent's write; invalidates `.settings` |
| `POST /file-theme` | `{path, theme}` | `ok`. A null `theme` clears it. | owner only; invalidates `.settings` |
| `POST /status-bar/trust` | `{command}` | `{ok: true}` | owner only; none |

`GET /settings` omits the `properties` registry and the `schemas` and `folderSchemas` maps (read them from `GET /schema` and `GET /property-schemas`). `appearance.tokens` is the vault's token overrides as a flat map of token key to value, containing only keys the file sets. Settings keys and defaults are in the [settings reference](../settings/reference.md).

`POST /set-setting` merges one value at a path such as `["appearance", "uiFont"]`, preserving comments, the property registry and unknown keys. A dotted string like `"appearance.theme"` is rejected.

`POST /folder-icon` and `POST /folder-visibility` take a vault-relative folder path and reject an empty, absolute or `.`/`..` path with `400`.
`POST /file-theme` is for a file with no properties, such as a sheet; any other has a `theme` property, and its path answers `400`. It takes the path the same way, and answers `400` when `theme` is neither `null` nor shaped like a theme name. It does not check that a theme of that name exists.
`visibility` is `chat-only`, `hidden`, `null` or absent; absent and `null` clear the rule, and anything else is `400 invalid visibility`.
When `.settings` has a YAML error, or its top level or the section to change does not hold `name: value` lines, `POST /set-setting`, `/folder-icon`, `/folder-visibility`, `/file-theme` and `/chat/visibility` answer `409` with what to fix, and write nothing.
A successful change re-gates every open chat on its next turn.

### GET /themes

`GET /themes` returns every theme in `<vault>/.themes/*.yaml`, sorted by name, uncached; a lowered channel gets none whose file is hidden from it.

```ts
{
    themes: {
        name: string
        label: string
        extends: 'ink' | 'paper' | 'cathode' | 'riso' | 'blueprint' | 'chalkboard'
        isLight: boolean
        tokens: Record<string, string>   // the file's overrides only
        colors: ColorTokens              // the built-in plus overrides, resolved
    }[]
    invalid: { name: string; diagnostics: { field: string; severity: 'error' | 'warning'; message: string }[] }[]
}
```

A missing folder returns both lists empty.
A symlinked file, or one over 64 KB, is listed under `invalid`.
Editing a theme file publishes an event with its path; creating, deleting or renaming one also marks the tree dirty.
A theme never dirties the graph.
Writing a theme is in [custom themes](../guides/custom-themes.md).

### GET /status-bar

`GET /status-bar` evaluates the vault's `statusBar:` list; an absent or invalid list yields the built-in segments.
A `run:` command that the owner has not approved is reported as `untrusted` and never spawned.
A per-segment failure becomes an `error` on that segment instead of failing the request.
The route is owner only because command output and vault-wide counts cannot be filtered per path.

### POST /status-bar/trust

`POST /status-bar/trust` approves a `run:` command, recording the approval per machine and per vault against the command's exact text. It is owner only, so an agent cannot approve its own command.

The request is refused with `400` unless `command` equals a `run` entry in the vault's current `statusBar`, so an approval can cover only what `.settings` holds right now.
A command containing a newline, a carriage return or a bidi control character (U+202A to U+202E, U+2066 to U+2069) is `400` and can never be approved.
`bismuth api` refuses this path for agents as well.
See [status bar](../settings/status-bar.md).

## Personal mods

A mod is a folder `<vault>/.mods/<id>/` holding `mod.json` and one `.js` entry file. Every mods route is owner only: a request off the owner channel gets `403 forbidden` and nothing runs.

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /mods` | none | A `ModListEntry[]` sorted by id: state (`on`, `off`, `crashed` or `invalid`), problems, last fault, permissions, what each mod adds and its parsed `manifest` (`null` when `mod.json` is missing or not JSON). A mod that [reads only what is not hidden](../guides/mods.md#what-a-mod-reads-in-a-vault-that-hides-notes) has `limited: true`, and a `reason` where the vault hides notes. One that is on and [waits for you](../guides/mods.md#what-a-mod-reads-in-a-vault-that-hides-notes) has `waits: true` and a `reason`. A valid mod has `made`, a hash of what it asks and of its files. | owner only; none |
| `GET /mods/file` | `?id=&path=`, `reads=1` | The text of a file inside `.mods/<id>/`. `400` when `path` is empty, absolute, holds `..` or resolves outside the folder; `404` when missing, and for a link or second name of a note hidden from AI sessions; `503` when that cannot be told now. With `reads`, which the app sends for a mod that reads every note, in a vault that hides some: `403` for a file that [is not as you agreed to it](../guides/mods.md#what-a-mod-reads-in-a-vault-that-hides-notes). | owner only; none |
| `GET /mods/notes` | none | The paths of the vault's notes, without those hidden from any AI session: what a `limited` mod lists. | owner only; none |
| `GET /mods/note` | `?path=` required | `{hidden, text}`: whether the note is hidden from any AI session, and its text, `null` for one that is hidden or not there. What a `limited` mod reads, and what is asked before its writes and hooks. | owner only; none |
| `POST /mods/switch` | `{id, on, made?}` | The updated `ModListEntry`. `404` for an unknown id. `400 {error, problems}` when turning on a mod whose `mod.json` has problems. Turning one on records it as agreed to, and turning it off takes that back. `made` is the one that `GET /mods` gave: a mod that has another by the time it is turned on is recorded as changed since. The answer has a `made` too. | owner only; invalidates `.settings` and `.mods/.faults.json` |
| `POST /mods/fault` | `{id, kind, message, during}` | The updated `ModListEntry`. `kind` is `threw` or `hung`. Records the fault with the time and sets `mods.<id>` to `false`. `404` for an unknown id. | owner only; invalidates `.settings` and `.mods/.faults.json` |
| `POST /mods/fetch` | `{id, url, method?, headers?, body?}` | `{status, headers, text}` of the response. `403` unless the mod is `on` and declares `network`. `400` for a url that is not http or https, or a bad method or headers. `403` for a url whose host is, or resolves to, this machine (loopback, unspecified, link-local or one of its own addresses), on any port and any redirect hop. `502` when the request fails. `504` after ten seconds. Bodies are capped at 5 MB. | owner only; none |

Only a boolean `true` under `mods:` in `.settings` turns a mod on. Turning a mod on clears its fault, and a mod with a recorded fault is `crashed` and does not load until it is turned on again.
`POST /mods/fetch` makes the request from core, so a mod reaches any http or https host on the network or the internet except this machine itself. Headers pass through as given, plus `x-bismuth-mod-fetch: 1`, which no mod can drop; core answers any request carrying that header with `403`, so no Bismuth app is reachable from a mod.

A write under `.mods/` publishes an event carrying its path, so the app refetches `GET /mods`; it never marks the graph or tree dirty, and nothing under `.mods/` appears in the tree, the graph or search.

On the in-process backend for mobile, `GET /mods`, `GET /mods/file`, `GET /mods/note` and `POST /mods/fault` work (the fault is recorded without a `.settings` write, which keeps the mod off), and no mod is `limited`; `POST /mods/switch` and `POST /mods/fetch` answer `501`.

## Daemon

The daemon routes read and write the daemon's files.
Machine-level state (`status`, `devices`, `install`) lives under `~/.bismuth/daemon`; crons, processes, pages and logs belong to the vault under `<vault>/.daemon`.
None invalidates the vault caches except routes that write a page file; the app polls `GET /daemon/snapshot` and `GET /daemon/pages`.
Concepts are in the [daemon docs](../daemon/setup.md).

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /daemon/status` | none | `{running, thisDeviceId, owner, name}`. `owner` is `{ownerDeviceId, ownerLabel, updatedAt}` or `null`. | filtered; none |
| `GET /daemon/devices` | none | `{devices: [{deviceId, label, lastSeenISO, isOwner, isThis}], ownerDeviceId}` | open; none |
| `POST /daemon/name` | `{name}` | `{name}`, trimmed to one line. `400` for a blank name. | owner only; sets `name:` in `.daemon/identity.md`, creating the stock file when it is absent |
| `GET /daemon/snapshot` | none | `{daemon, crons, processes, identity}` for this vault. | filtered; none |
| `GET /daemon/logs` | `?limit=&kind=&name=&since=` | Activity events, newest first. | filtered; none |
| `POST /daemon/logs/delete` | `{file, ts, kind, name, event, outcome?}` | `{ok: true, line}`, the removed line. `404` when no line matches. | owner only; rewrites one day file under `.daemon/logs/` |
| `POST /daemon/logs/restore` | `{file, line}` | `{ok: true}`; `400` when `line` is not an event or `file` is not a day file. | owner only; writes the line back into its day file in time order (the undo) |
| `GET /daemon/install` | none | `{installed, running, binPath}` | open; none |
| `POST /daemon/setup` | none | `{ok, binPath, error?}` | owner only; none |
| `POST /daemon/update` | none | `{ok, binPath, error?}`, the same action as setup. | owner only; none |
| `POST /daemon/owner` | `{deviceId}` | The new owner `{ownerDeviceId, ownerLabel, updatedAt}`. `400` for an unknown device. | owner only; writes `owner.json` outside the vault and publishes an event with a non-vault sentinel path |
| `POST /daemon/cron/toggle` | `{name, enabled}` | `{ok: true}` | owner only; none |
| `POST /daemon/cron/template` | `{id}` | `{file, name}` of the added cron, switched on. `400` without an id, `404` for an unknown template, `409` when the cron exists. | owner only; writes the cron file under `.daemon/crons/` |
| `GET /daemon/run` | `?id=<run>` | `RunView`: the files one daemon run changed with diffs, and what changed beside it. `400` without an id, `404` for an unknown run. | owner only; none |
| `POST /daemon/run/undo` | `{id}` | `UndoResult` `{changed, already, left}`. `404` for an unknown run, `409` when nothing is left to put back or the run is live. | owner only; puts the run's files back, notes every path as the person's own write, invalidates them |
| `POST /daemon/run/redo` | `{id}` | `UndoResult`. Same errors as undo. | owner only; brings a put back run's changes back, same marks |
| `POST /daemon/cron/run` | `{name}` | `{ok: true}` | owner only; none |
| `POST /daemon/cron/delete` | `{name}` | `{ok: true}` | owner only; none |
| `POST /daemon/process/toggle` | `{name, enabled}` | `{ok: true}` | owner only; none |
| `POST /daemon/process/delete` | `{name}` | `{ok: true}` | owner only; none |
| `GET /daemon/pages` | none | `DaemonPage[]` | filtered; none |
| `POST /daemon/pages` | `{slug, title?, body?, actions?, source?, deliverAt?}` | `{path, slug}` | owner only; invalidates the new page path |
| `POST /daemon/pages/resolve` | `{path, actionId}` | `{status, alreadyResolved}` | owner only; none |
| `POST /outside-write` | `{places, args, cwd, piped?, words, chat?}`: every place the command needs, one or more `{path, landing, replaces}` (the vault path to write, or a whole path when the command names a place outside the vault, where the command found that it leads, and whether the write replaces the entry there), the command's arguments, folder and piped text, how many of the arguments name the command, and a chat id | `{answer}`: `allow`, `deny`, `waiting` after 90 seconds, `moved` when a path leads somewhere other than its `landing`, or `nobody` when no window shows a chat to ask in | owner only; none |
| `POST /process-change` | `{action, name, landing, args, cwd, piped?, words, chat?}`: `create`, `on`, `off` or `delete`, the process's name, the key of the change as the command found it, and the rest as for `POST /outside-write` | `{answer}`, as for `POST /outside-write`; `moved` when the process reads otherwise by now | owner only; none |
| `POST /daemon/pages/reply` | `{path, text}` | `{status, alreadyResolved}` | owner only; none |
| `POST /daemon/pages/mark-failed` | `{path}` | `{ok: true}` | owner only; none |
| `POST /daemon/pages/archive` | `{path}` | `{ok: true}` | owner only; none |
| `POST /buttons/press` | `{host, body, index}` | `{ok: true, key, state}`, or `{ok: false, reason, message}` with `reason` one of `running`, `not-found`, `invalid`, `daemon-off` | owner only; writes the button's state file and a trigger under `.daemon/buttons/` |
| `POST /buttons/states` | `{keys}` | An object of `ButtonState` by key; a key with no stored state is absent | owner only; none |

`GET /daemon/status` reports `running` when `daemon.pid` exists and the process is alive. `name` is the display name from the vault's daemon identity.

`GET /daemon/snapshot` returns `daemon: {label, running, home}`, `crons`, `processes` and `identity: {name, blurb}`.
A cron is `{name, file, schedule, on, watch, reactTo?, enabled, lastFired, running, startedAt}`, where `on` is `schedule` or `file-change`, `reactTo` lists `tasks` and `events` for a cron that also runs after they change, and `lastFired` is `{timestamp, result, detail?}` or `null`.
A process is `{name, file, enabled, running}`, and its `running` is always `false` because the daemon exposes no per-process liveness file.
`name` is the frontmatter name or the file basename and is the key the toggle, run and delete routes take; `file` is the definition's basename without `.md`.

`POST /daemon/setup` runs the bundled daemon binary's self-install, which writes the launchd or systemd unit.
It is idempotent, never throws, and reports failure in the body.
There is no create route for crons or processes; the daemon creates them through `bismuth daemon cron create` and `bismuth daemon process create`.

The cron and process routes return `400` for a missing field and `404` for an unknown name.
`cron/delete` returns `409` while the daemon has the cron recorded as running.
`process/delete` also tells a running daemon to stop that process.
`cron/run` drops a trigger file the daemon polls, under `<vault>/.daemon/crons/.triggers/`.

### GET /daemon/logs

`GET /daemon/logs` reads `<vault>/.daemon/logs/activity-YYYY-MM-DD.jsonl` and returns events newest first as `{ts, kind, name, event, outcome?, cause?, durationMs?, detail?, summary?, file}`, where `file` is the day file the event was read from.
All four query parameters are optional: `limit` defaults to 100 and is capped at 1000, `kind` is `cron`, `process`, `daemon`, `session`, `doctor`, `page` or `button`, `name` is a cron or process name, and `since` is an ISO instant.
The route never fails; it returns `[]` when the daemon has never run in this vault.
The event vocabulary and retention are in [daemon storage](../daemon/storage.md).

`POST /daemon/logs/delete` removes the first line in `file` whose `ts`, `kind`, `name`, `event` and `outcome` match the body, rewriting the day file in place. `file` must be a day-file name (`activity-YYYY-MM-DD.jsonl`, no directory); anything else returns `404`, as does a body that matches no line. It returns `400` when `file`, `ts`, `kind` or `event` is missing.

### Daemon pages

A page is a daemon-authored note at `<vault>/.daemon/pages/<slug>.md` that asks the user to approve or dismiss an action. Its changing state (status, prompt, model) lives in a JSON sidecar under `.daemon/pages/.state/`, so an editor save of the page can never race a daemon status write.

A `DaemonPage` is `{path, slug, title, createdAt, deliverAt?, source?, actions, body, status, pressedAction?, pressedAt?, daemonNote?, completedAt?}`.
`status` is `pending`, `working`, `done`, `failed` or `dismissed`, and is `pending` when no sidecar exists.
`GET /daemon/pages` also deletes pages whose completion is older than the `daemon.inboxRetentionDays` setting (default 7), so the app's polling is what runs the cleanup.

`POST /daemon/pages` validates the slug (`400` for dots or slashes; `409 page already exists`; it never overwrites) and stamps `type: daemon-page` and `createdAt`.

`POST /outside-write` asks the person, on a card in the chat, whether an agent's `bismuth` command may [write outside the vault](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault). The `bismuth` command calls it; an agent's own key is refused. `POST /process-change` asks the same way whether it may [change a background process](../daemon/crons-and-processes.md#when-an-agent-changes-a-background-process). Both answer `allow` at once while [`agents.fullAuto`](../settings/reference.md#agents) is on.

`POST /daemon/pages/resolve` presses an action.
An action with no `prompt` is a dismiss and resolves without the daemon; one with a `prompt` sets the page to `working` and drops a trigger file the daemon polls about every 5 seconds.
A page already `done`, `dismissed` or `working` returns its status with `alreadyResolved: true`; `failed` is not final, so pressing again retries.
Errors: `400 missing path/actionId`, `404 page not found: <path>`, `400 unknown action "<actionId>" on <path>`, `400 not a daemon page: <path>`.

`POST /daemon/pages/reply` answers a page in plain words: it sets the page to `working` with the reply and drops a trigger, and the daemon presses the button the reply means or appends a question to the page's `thread` and sets it back to `pending`.
A page already `done`, `dismissed` or `working` returns its status with `alreadyResolved: true`. Errors: `400 missing path/text`, `400 empty reply` (whitespace only), `404 page not found: <path>`.

`POST /daemon/pages/mark-failed` sets a stuck `working` page to `failed`; it leaves a page already `done`, `failed` or `dismissed` unchanged. `POST /daemon/pages/archive` deletes the page and its sidecar whatever its status, and answers `409` while the page is `working`.

`POST /buttons/press` presses a prompt button in a ` ```button ` fence: `host` is `{kind: 'note', path}` or `{kind: 'chat', chatId}`, `body` is the fence body and `index` the button's position in it.
A note press is refused `not-found` unless the note on disk holds a fence with exactly that body; a press on a button still `working` within its timeout plus a minute is refused `running`. Both button routes answer `403` on a lowered channel. See [buttons](../editor/buttons.md).

## Memory recall

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `POST /memory/recall` | `{mode, sessionId, agentId?, prompt?, transcriptPath?, toolCalls?, source?}` | `{context, injected, reason?}` | open; none |

`mode` is `prompt`, `tool`, `session-start` or `subagent`.
`sessionId` is required and non-empty; `source` is the SessionStart source (`startup`, `resume`, `clear` or `compact`); `toolCalls` is `[{tool_name, tool_input?, tool_response?}]`.
A bad mode, a missing `sessionId`, a wrongly typed field or invalid JSON is `400`.

`context` is the block to inject as additional context, or `null`; `injected` lists the note names it contains; `reason` is `disabled`, `mid-turn-off`, `no-memory` or `no-match` when nothing was injected.
Recall ranks the vault's memory graph and keeps a per-session ledger so a note already shown is not injected again unless it changed.
The ledger clears on `session-start` with source `compact` or `clear` and expires after 6 hours idle.
`transcriptPath` only widens the ranking query.

The settings `daemon.recall.enabled`, `daemon.recall.midTurn` and `embeddings.enabled` are read on each call, and an absent key means false.
The memory directory is read only when `daemon.enabled` is true.
Any request carrying an `Origin` header is refused with `403 cross-origin recall refused`, since relay hooks send none.
Recall returns only notes visible to the daemon channel, and, like every route, needs the credential.

## Chat history and agents

Chat history routes are owner only because a transcript has no single path to check. The chat itself runs over the [`/chat` WebSocket](#get-chat). Backends are covered in [chat backends](../chat/backends.md).

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /chat/sessions` | `?scope=&quick=&every=` optional; `quick=1` leaves out backends that need a server started to list their chats; `every=1` answers the id of every chat in the scope and nothing else; starts reading the listed chats ahead of a search | `{sessions: [{sessionId, summary, lastModified, origin, visibility?, ownVisibility?}]}`; `visibility` is the resolved level, omitted for `all`, and `ownVisibility` the chat's own entry, omitted when it takes the default. | owner only; none |
| `GET /chat/session-messages` | `?id=&provider=` | `{frames: ChatFrame[]}`, empty without `id`. | owner only; none |
| `POST /chat/search` | `{query?, scope?}` | `{hits}`, empty for an empty query; each hit carries `visibility` and `ownVisibility` like a session row. | owner only; none |
| `GET /chat/visibility` | none | `{default}`, the level of every chat without its own. | owner only; none |
| `POST /chat/visibility` | `{sessionId, level}` (`level: null` clears it) or `{default: level}` | `{}`; `400` for an unknown level, `409` when `.settings` is invalid. | owner only; writes `.settings` `chatVisibility`, removes the transcript notes of chats now hidden from the daemon, re-gates open chats |
| `POST /chat/delete` | `{sessionIds}` or `{scope}` (`user`, `daemon` or `all`) | `{deleted, sessionIds}`, the ids moved to the trash; `400` without ids or a valid scope. | owner only; moves each session file and subagent folder to `.bismuth-trash/` beside it, removes unprocessed transcript notes, purges trash older than 10 minutes |
| `POST /chat/restore` | `{sessionIds}` | `{restored}`; `400` without ids. | owner only; moves the chats back from the trash (the undo) |

`scope` is `user`, `daemon` or `all`; anything else, or absent, is `user`.
`origin` is `user` or `daemon`.
`provider` on `session-messages` selects which backend's session store to replay and defaults to the vault's `chat.provider` setting.
Frames replay in order in the same shape the live socket streams.

### OpenCode provider manager (`/opencode/*`)

Owner-only routes manage provider credentials and local model servers over the running `opencode serve`. They change no vault file except `POST /opencode/local-servers`, which writes `chat.opencodeServers` in `.settings`. Keys go straight to opencode's own store and are never logged or echoed. The guide is [opencode providers](../chat/opencode-providers.md).

| Route | Request | Response |
|---|---|---|
| `GET /opencode/providers` | none | `{connected: [{id, name, kind}], available: [{id, name, methods}], local?: [{id, name, url, models, source}], saved?: [{id, name, url}]}` |
| `POST /opencode/auth` | `{id, key}` | `{ok: true}`. Re-sends the models and auth frames to live opencode chats. |
| `POST /opencode/oauth/authorize` | `{id, method}` | `{url, method: "auto"\|"code", instructions}` |
| `POST /opencode/oauth/callback` | `{id, method, code?}` | `{ok: true}`. Re-sends the models and auth frames. |
| `POST /opencode/refresh` | none | `{ok: true}`. Re-sends the models and auth frames to live opencode chats. |
| `POST /opencode/local-servers` | `{add: {url, apiKey?}}` or `{remove: id}` | `add`: `{outcome: "saved", server, list}`, `{outcome: "nothing", url}` or `{outcome: "existing", name}`; `remove`: the provider list. Both write `chat.opencodeServers` in `.settings`, where the key reads as set, and the key [goes to this computer](../settings/overview.md#where-does-a-key-that-you-type-into-settings-go). |

`kind` is `api`, `oauth` or `env`; `env` means one of the provider's environment variables is set.
`available` lists every provider not connected, sorted by name, and each entry's `methods` is never empty.
`method` is the index into the provider's methods.
`code` is the pasted code for a `code` method and is omitted for `auto`.

These routes share these errors, as JSON:

| Status | Body | When |
|---|---|---|
| 403 | `{error: "forbidden"}` | The request is not from the owner. |
| 409 | `{error: "opencode-missing", message}` | The opencode binary is absent, or its server did not start. |
| 400 | `{error: "bad-request", message}` | A malformed body, or opencode refused it. `message` never contains the key. |

### Free agent (`/agents/free`)

Two owner-only routes manage the one-click opencode install, which downloads opencode's official release into `~/.bismuth/agents/bin/opencode` so chat can use free models. A lowered channel gets `403` with the plain body `forbidden`.

| Route | Request | Response |
|---|---|---|
| `GET /agents/free` | none | `{opencode: {installed, path, managed}, claude: {installed}, backends: [{id, label, installed}], progress}` |
| `POST /agents/free/install` | none | The current `FreeAgentProgress`. |

`FreeAgentProgress` is `{phase, received?, total?, message?, action?, version?, path?}`. `phase` is `idle`, `downloading`, `verifying`, `installing`, `ready` or `error`; `received` and `total` are bytes during `downloading`; `action` is `installed` or `already-installed` when `ready`.

The install starts in the background and returns at once, so poll `GET /agents/free`.
A second call while an install runs returns the running progress and starts no second download.
If opencode is already on the machine, nothing downloads and the progress ends `ready` with `already-installed`.
The download is hashed while it streams and compared with the sha256 digest GitHub publishes; a mismatch, a missing digest, a failed response, an archive without the binary or an unsupported platform ends in `error` and leaves nothing at the final path.

### One provider (`/agents/provider`)

These owner-only routes back the model dialog's provider line ([update, configure or open a provider](../chat/backends.md#how-do-i-update-configure-or-open-a-provider)). `id` is a backend id from the catalog; an unknown or hidden one is `404`. A lowered channel gets `403`.

| Route | Request | Response |
|---|---|---|
| `GET /agents/provider` | `id`, `latest?` | `{id, label, installed, version, latest, newer, updating, problem?, fixed?, config}` |
| `POST /agents/provider/update` | `{id}` | The same status, with `updating: true`. |
| `GET /agents/provider/config` | `id` | `{path, text}`; `text` is `null` when there is no file. |
| `GET /agents/provider/schema` | `id` | `{schema}`: the JSON Schema the provider publishes for that file, or `null`. |
| `POST /agents/provider/config` | `{id, text, was}` | `{path, text}` as saved. |
| `POST /agents/provider/open` | `{id, windowId?}` | The window's reply, as from `POST /ui/command`. |

Only `latest=1` contacts the npm registry or GitHub; without it `latest` is `null` and `newer` is `false`.
An update runs in the background, so poll `GET /agents/provider` until `updating` is `false`. `problem` is why the last update failed, and `fixed` is why this copy cannot be updated from here.
`was` is the text the edit started from, or `null` for no file. A file that differs from it is `409`, and text the CLI could not load is `400`; neither writes anything.

## Google Calendar

Google credentials, the token and the sync manifest live in `~/.bismuth/gcal`, outside any vault, and are shared by every core on the machine.
For that reason the routes that call Google or change that state are refused with `403` and a JSON `{error}` unless the core is the installed app (`BISMUTH_APP_PATH` is set) or `BISMUTH_GCAL_AUTOSYNC=1` is set.
The refusal happens before anything is read, written or sent.
`GET /gcal/status` only reads, so it stays open.
The model is in [Google Calendar sync](../gcal/overview.md).

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /gcal/status` | none | `{connected, needsCredentials, account?, timeZone?, connectedAt?}` | open; none |
| `POST /gcal/credentials` | `{clientId, clientSecret}` | `{ok: true}`. `400 missing clientId/clientSecret`. | owner only, app only; none |
| `POST /gcal/auth/start` | none | `{url}`, the Google consent URL. `400` when credentials are not set. | owner only, app only; none |
| `GET /gcal/callback` | `?code=&state=` or `?error=` | An HTML page, never JSON. | app only; none |
| `POST /gcal/disconnect` | none | `{ok: true}`, after a running sync has ended. `409` when another process keeps syncing. | owner only, app only; none |
| `POST /gcal/sync` | `{basePath?}` | The sync result with pulled, pushed, deleted and conflict counts. | owner only, app only; invalidates the base |

The sign-in uses authorisation code with PKCE and the single scope `calendar.events`.
`POST /gcal/auth/start` builds the redirect `http://127.0.0.1:<port>/gcal/callback`, so Google's redirect lands on the core that started the flow.
`GET /gcal/callback` is a browser navigation: it renders a small page with the outcome, a success message with the account, or an error message, and a refused request renders the same page with status `403`.

`POST /gcal/sync` syncs one calendar base in both directions.
The Google calendar comes from that base's own frontmatter (`googleCalendarId`, default `primary`); the conflict policy (`lastWriteWins` by default), time zone and theme come from the `googleCalendar` setting.
Errors: `400 no calendar base to sync` when no base is named, `404 calendar base not found: <path>`, and `400` with the message when the sync itself fails.

In the installed app (or with `BISMUTH_GCAL_AUTOSYNC=1`), while Google is connected, the core also runs a 60-second timer that syncs every sync-enabled calendar base one after another, once the `googleCalendar.syncIntervalMinutes` interval (default 15, minimum 1) has passed.
Failures for one base are logged and do not stop the rest.

## Relay and app control

The relay routes keep an in-memory registry of agent sessions in the app's terminal tabs. The app-control routes drive a window's tabs. None invalidates vault caches. See [app control](../mcp/app-control.md).

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `POST /relay/session` | `{sessionId, terminalId, cwd?, backend?}` | `{ok: true}`. `400 missing sessionId/terminalId`. | open; registry only |
| `POST /relay/session/end` | `{sessionId}` | `{ok: true}`. `400 missing sessionId`. | open; registry only |
| `POST /relay/subagent/start` | `{parentSessionId, agentId, agentType?, workflowId?}` | `{ok: true}`. `400 missing parentSessionId/agentId`. | open; registry only |
| `POST /relay/subagent/stop` | `{agentId, lastMessage?}` | `{ok: true}`. `400 missing agentId`. | open; registry only |
| `POST /relay/tool-write` | `{path, cwd?, response}`, `response` being what the agent's file tool answered, with the file's text before in `originalFile` | `{ok: true}`, also when nothing is marked. `400 missing path/response`. | owner only; marks the [lines ai wrote](../editor/ai-lines.md) in that note, and changes no note |
| `GET /relay/snapshot` | none | `{sessions, subagents}` | filtered; none |
| `GET /ui/windows` | none | `[{id, label, activeTabId, tabCount}]`, `[]` when none. | filtered; none |
| `POST /ui/command` | `{windowId?, action, args?}` | The window's reply `{ok, result?, error?}`. | open; none |
| `POST /render/pdf` | `{html, assets?}`, `assets` mapping a path relative to the page to its bytes in base64 | `{pdf}`, the PDF in base64. `411` without a `Content-Length`; `413` over 64 MB; `504` when the page does not load in 30 seconds. | open; none |

The relay plugin's hooks post to the four ingest routes; they are best-effort and their errors are ignored.
`backend` is the id of the reporting agent CLI and defaults to `claude`; `agentType` defaults to `agent`.
For `GET /relay/snapshot`, a request on a lowered channel gets the same shape with each subagent's `lastMessage` removed, and without a session or subagent that names or quotes a hidden note.

`POST /ui/command` sends `action` to the target window over its `/ui` socket.
The route requires only a non-empty `action`; the app handles `list-tabs`, `open-tab`, `close-tab`, `focus-tab`, `rename-tab`, `pin-tab`, `reorder-tab`, `split-pane`, `scroll-pane`, `zoom-pane`, `run-command` and `path-moved`.
Without `windowId`, the single open window is used: none open is `404 no Bismuth window is open`, several is `409`.
A window that never answers resolves `{ok: false}` after about 8 seconds.
Two guards run first: `run-command` with an id outside the app-control allow-list is `403`, and `open-tab` with `::chat:` content is `403`.
`open-tab` drops a `start` argument, so app control cannot run a program in a terminal tab.
A missing `action` is `400 missing action`.
On the chat key, `GET /ui/windows` labels each window by its id, `list-tabs` leaves out every pane showing a file hidden from the chat, a reply naming a hidden file is `{ok: false, error: "no such pane is open"}`, `open-tab` or `split-pane` of a hidden file is the same `404` as a missing file, and `path-moved` naming one is `400`.

`POST /render/pdf` prints `html` in headless Chrome for `bismuth render pdf` from a sandboxed shell. The page loads only the `assets` it was sent and public `https` addresses, which the app fetches itself.

## Install, doctor and update

These routes act on the machine rather than the vault. They never invalidate vault caches and they never throw; a failure is reported in the body.

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /bismuth/install` | none | `{installed, version, cliPath, cliLinked, mcpRegistered}` | open; none |
| `POST /bismuth/install` | none | `{action, status, warnings}` | owner only; installs |
| `GET /doctor` | none | A `DoctorReport` from a dry run. | owner only; none |
| `POST /doctor/fix` | `{only?: string[]}` | The `DoctorReport` after repairs. | owner only; applies repairs |
| `POST /feedback` | `{kind, title, body, contact?, meta?, errors?}` | `{id}` | owner only; sends the feedback to the hosted relay. `errors` are saved errors as `GET /feedback/errors` returns them |
| `GET /feedback/errors` | | `{errors: [{ts, kind, message, stack?, source?, where?, build?}]}` | owner only; this machine's newest saved errors, newest first, without their vault, clipped to what a report may attach |
| `POST /app-errors` | `{kind: "error"\|"rejection"\|"caught", message, stack?, source?, where?}` | The entry as written | owner only; appends to the app error log, stamped with this vault and this build. An invalid body is `400` |
| `GET /update/status` | `?fresh=1` skips a downloaded copy's 30-minute release cache | `{available, behind, localSha, remoteSha, builtSha, dirty, reason?, release?, auto, busy}` | open; none |
| `POST /update/apply` | `{reset?: true, toRelease?: true, notice?: number}` | The initial `UpdateProgress`. | owner only; starts an update |
| `GET /update/progress` | `seen=1` from an app window in view | `{phase, message?, log?, diverged?, backupBranch?, cancelling?, percent?}` | open; none |
| `POST /update/cancel` | none | The `UpdateProgress` once the run has stopped. | owner only; stops a running update |

`POST /bismuth/install` runs the idempotent, version-gated install of the CLI and MCP server from `BISMUTH_INSTALL_SRC`.
`action` is `up-to-date`, `installed`, `updated`, `would-install`, `would-update` or `skipped-no-src`; the last means the source is unset, as in a dev run.
See [install](../overview/install.md).

`GET /doctor` and `POST /doctor/fix` are owner only because findings carry paths and a fix deletes files. `POST /doctor/fix` with an `only` that is not an array of strings is `400`; a malformed list is never widened to fix everything. Findings and repair risks are in [doctor](../overview/doctor.md).

`POST /feedback` validates the body and forwards it to the feedback relay. A failure is not reported in a `200` body: an invalid body is `400`, a build with no relay address `503`, a rate-limited send `429`, and an unreachable or failing relay `502`, each with the reason as text. See [feedback](../overview/feedback.md).

`GET /update/status` answers for the kind of build that serves it. A downloaded copy (a release build) gets a `release` object `{current, latest, page, manual?}`: `latest` is the newest published release's version or `null`, `page` is the release page, and `manual` is `package` (installed from the `.deb`) or `read-only` (the copy's folder cannot be replaced) when the copy cannot update itself. `available` is true when `latest` is newer and carries a file for this OS and CPU, `behind` is `0`, and `reason` is `offline` when GitHub could not be read; no published release is `available: false` with no reason. A build from source has no `release`; it fetches `origin/main` and compares it with `HEAD`.
It reports `available: false` with a `reason` when this is not a source build (`not-a-source-build`), `not-a-git-repo`, `access-denied`, `repo-missing`, `git-not-found`, `no-upstream` or `fetch-failed` (`origin` did not answer and the last fetched `origin/main` holds nothing newer).
`auto` says whether this build applies updates by itself, and `busy` that an agent session is open in an app terminal or a chat is answering, which [holds an automatic update](../overview/self-update.md#automatic-updates). `notice` in `POST /update/apply` is a countdown in seconds, at most 60, before the app quits to relaunch.

`POST /update/apply` starts the update in the background and returns at once; poll `GET /update/progress`, whose `phase` is `idle`, `pulling`, `building`, `downloading`, `installing`, `ready`, `error` or `cancelled`. A source build pulls and rebuilds; a downloaded copy downloads, verifies and installs the release, and `percent` is a whole 0 to 100 while it downloads with a known size.
It answers with an error phase for a dev run, an update that would overwrite a dirty working tree, or a copy that cannot update itself (`this copy can't update itself`), and `idle` when already up to date.
A check that could not run, such as an unreadable source repository or, for a downloaded copy, an unreachable GitHub, is an error phase whose `message` gives the reason.
When the clone and `origin/main` have diverged, the run ends in an error phase carrying `diverged: {ahead, behind}`; `POST /update/apply` with `{reset: true}` then saves the clone's HEAD on a `backup/pre-update-<stamp>` branch, resets to `origin/main` and rebuilds, and `backupBranch` names that branch in later progress.
`POST /update/apply` with `{toRelease: true}` turns a build from source into a downloaded copy: it checks that the newest release's tag holds the build's commit, then downloads, verifies and installs that release like a release update. A copy that is already a release build, or a build newer than the release, ends in an error phase.
`POST /update/cancel` kills a running install, build or download, lets a git step finish, and answers once the run has stopped, with phase `cancelled`; `progress` reports `cancelling: true` meanwhile. With nothing running, or once the phase is `installing` or `ready`, it answers with the current state unchanged.
See [self-update](../overview/self-update.md).

## Server state and change events

| Route | Request | Response | Access and effects |
|---|---|---|---|
| `GET /version` | none | `{version}` | open; none |
| `GET /events` | `sig` for a browser `EventSource` | A server-sent event stream. | filtered; none |

`version` starts at 0 and rises on every vault change, so a client can poll it when the stream drops. The frontend keeps one `EventSource` and falls back to polling `GET /version`.

`GET /events` answers `text/event-stream` with `Cache-Control: no-store`.
The server sends a `: connected` comment at once, so a client connecting at version 0 gets headers immediately.
When `version` is above 0 it then sends a snapshot frame, and it sends a `: keepalive` comment every `server.sseHeartbeatMs`.
Clients must ignore lines starting with `:`.

Each change is one `data:` line followed by a blank line:

```text
data: {"version":42,"paths":["Notes/Idea.md"],"dirty":{"graph":false,"tree":false}}
```

The snapshot frame is `{"version":42,"paths":[]}` with no `dirty` field. `paths` lists the changed notes; an empty list means the extent is unknown. `dirty.graph` and `dirty.tree` tell consumers whether to refetch those views; editors reconcile on every version bump regardless.

A frame with `"running":true` says that a `bismuth transcribe` began in a terminal: the vault has not changed, and `GET /transcribe/jobs` has one more entry.

## WebSockets

Three upgrades are handled before the route tables.
All pass the [access gate](#access) first: a browser opens each with a `sig` query parameter that signs that one address, and a client that can send headers uses `X-Bismuth-Token`. A missing or wrong credential is `401 owner token required`, and an origin outside the allow-list is `403 forbidden origin`.
A failed upgrade is `400 upgrade failed`; success is the Bun-managed `101`.

| Upgrade | Query | Purpose |
|---|---|---|
| `GET /chat` | `chatId?`, `rebind?` | The in-app visual chat. |
| `GET /ui` | `w?` | The per-window app-control channel. |
| `GET /terminal` | `cols`, `rows`, `termId?`, `start?` | A terminal page over a PTY. |

### GET /chat

`GET /chat` drives the chat driver over JSON text frames.
`chatId` is a stable id that lets a reconnect resume the same conversation; if absent the server generates one.
`rebind=1` marks a reconnect. The server first sends `{type: "received", ids}`, the ids of the latest `user` frames it took from this chat. When the session it expects has already been torn down, the server sends `{type: "error", code: "session-gone"}` instead of silently starting fresh.

Client to server frames, discriminated by `type`:

| Frame | Effect |
|---|---|
| `{type: "open", provider?}` | Starts the session without a turn, so the header manifest, models and permission mode stream back first. A no-op when a session exists. |
| `{type: "user", text, images?, id?, provider?}` | Runs a turn. `id` is the client's own name for the message, which `received` answers with after a reconnect. `images` is `[{media_type, data}]` in base64; only `image/png`, `image/jpeg`, `image/gif` and `image/webp` with non-empty data are kept. |
| `{type: "resume", sessionId, provider?}` | Binds the socket to an existing session; the next `user` frame continues it. The server answers with exactly one `{type: "history", frames, turnActive}` frame holding the conversation so far. |
| `{type: "permission_response", id, behavior, always?}` | Answers a permission frame. `behavior` is `allow` or `deny`. |
| `{type: "question_response", id, answers?, cancelled?}` | Answers a question frame. `answers` maps each question's text to the chosen string. |
| `{type: "set_permission_mode", mode}` | Switches permission mode live. |
| `{type: "set_model", model}` | Switches model live. |
| `{type: "set_effort", effort}` | Switches reasoning effort live. |
| `{type: "stop"}` | Interrupts the running turn. |

A frame that is not valid JSON, or whose fields do not match, is ignored.
`provider` is resolved against the `chat.provider` setting; a `chatId` with a live session stays on its backend.
The server streams `ChatFrame` JSON back, the same shape `GET /chat/session-messages` replays.
A reconnect with the same `chatId` mid-turn re-points the running session to the new socket, so the rest of the turn arrives there.

A clean close (code 1000) ends the session at once. Any other close keeps it alive for a grace period of 30 seconds (`BISMUTH_CHAT_GRACE_MS`), and the grace restarts while a turn is still running, so a reply survives a sleep, a reload or a dropped socket. After a resume of the live conversation, unanswered permission and question frames are sent again after the `history` frame. A socket without `rebind=1` that opens or resumes a live session also gets that session's latest `models`, `agents`, `auth`, `context` and `manifest` frames.

### GET /ui

`GET /ui` registers one window.
`w` is the window's stable id and defaults to `main`.
The client sends `{type: "tabs", snapshot}` as a tab-layout heartbeat that powers `GET /ui/windows`, and `{type: "reply", reqId, ok, result?, error?}` to answer a command.
The server sends `{type: "command", reqId, action, args?}`.
A reconnect re-registers under the same id, and a stale close after a reconnect does not drop the live window.

### GET /terminal

`GET /terminal` requires `cols` and `rows` as integers from 1 to 500, else `400 bad cols/rows`. The socket resolves to a shell in this order:

1. If `termId` names a still-running PTY inside the grace window, the socket reattaches to the same shell, keeping its process, working directory and environment.
2. Otherwise the server claims a pre-warmed login shell from its pool, so the prompt appears at once.
3. Otherwise it spawns a fresh shell in the vault directory, reporting to this core's port.

`start=<backend id>` types that backend's command into a shell from step 2 or 3, never into one reattached to.

Frames from the client start with a tag byte.
`0x00` followed by bytes is terminal input.
`0x01` followed by two little-endian `Uint16` values (`cols`, then `rows`) resizes the PTY.
The server sends PTY output as binary frames, flushing buffered output first.
When the shell exits the server closes with code 1000 and the reason `exited`.

A clean close kills the PTY. Any other close keeps it for 30 seconds (`BISMUTH_TERMINAL_GRACE_MS`) so a client can reattach by `termId`. The server pre-warms one shell at boot. Memory injection and relay variables are set in the PTY's environment; see [terminal](../terminal/overview.md).

## How it works

`createServer` in `core/src/server.ts` builds one `Bun.serve` instance.
It owns the state: the graph, tree, rows and tasks caches, the file watcher, the SSE registry, the owner token, `version` and the self-write marks.
It builds a single `RouteContext` and merges per-area route factories from `core/src/routes/`.
Each module in `core/src/routes/` exports a read factory, a mutating one or both, and `createServer` merges them into the two route tables.
`core/src/server/` holds the pieces `createServer` composes: `access.ts` (the access gate), `dispatch.ts` (request routing), `websocket.ts`, `watchers.ts`, `invalidation.ts`, `mutatingHandler.ts`, `denyMemo.ts` and `gcalTicker.ts`.

`refuseAccess` (`core/src/server/access.ts`) runs first in `createServer`'s `fetch`, before the WebSocket upgrade and the route tables. It checks the `Host` and `Origin` allow-lists, then `credentialOf`, which accepts the `X-Bismuth-Token` header or, on a `GET` of one of the six paths in `SIGNED_PATHS`, a `sig` that matches the HMAC of `signaturePayload(url)` (`core/src/urlSignature.ts`). The app signs an address with `signUrl` (`app/src/signedUrl.ts`). A route added to the tables is covered by the gate; a new address a browser requests without headers is added to `SIGNED_PATHS` and signed in the app.
`resolveRequestChannel` (`core/src/ownerToken.ts`) turns the credential and the `X-Bismuth-Channel` header into the channel a route reads through `ctx.requestChannel`.

The read table holds reads and the writes that do not touch the vault, such as daemon files and credentials.
A route that must refuse the agent channel wraps its handler in `ownerOnly(ctx, handler)` (`core/src/routes/ownerOnly.ts`), which answers `403 forbidden` unless the request came on the owner channel.
The mutating table wraps each handler in `mutatingHandler(run, pathOf?)` (`core/src/server/mutatingHandler.ts`), which clones the request, marks the paths from `pathOf` as self-written before `run`, takes the marks back off on an error response, then calls `invalidate`.
`invalidate` (`core/src/server/invalidation.ts`) with no paths marks graph and tree dirty.
With paths it fingerprints the changed notes (wikilinks, tags, icon) to decide which are dirty, patches the search, rows and tasks caches, increments `version` and publishes the event.

`PUT /file`, `POST /daily-note` and `POST /gcal/sync` sit outside this wrapper's table but invalidate by hand, for the reasons given in their rows: a no-op daily note must not bump `version`, and a save should publish one event, not two.
The route key set is pinned by `core/test/routes/routeTable.test.ts`, so a route moved between modules cannot appear, vanish or change method unnoticed.
The in-process backend for mobile (`core/src/localBackend.ts`) answers the same keys without HTTP and refuses the machine-level ones, including doctor, status-bar trust and the daemon cron and process routes, with `501`; see the [mobile overview](../mobile/overview.md).

Source: `core/src/server.ts`, `core/src/server/*.ts`, `core/src/routes/*.ts`, `core/src/mods/*.ts`, `core/src/server/access.ts`, `core/src/urlSignature.ts`, `core/src/routes/ownerOnly.ts`, `core/src/routes/voice.ts`, `core/src/writeGate.ts`, `core/src/ownerToken.ts`, `core/src/runRegistry.ts`, `core/src/processEnv.ts`, `core/src/sse.ts`, `app/src/signedUrl.ts`
