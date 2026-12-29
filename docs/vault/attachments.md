# Attachments and embeds

An embed shows a vault file inside a note: an image, a PDF, audio, video, a live HTML page, another note, part of a note or a base.
You write it as `![[file]]`, drag or paste files in to create attachments, and the `attachments:` settings choose where new files land.
Read this page for the embed syntax, resizing, adding files, and the settings; the matching rules for plain links are on [Wikilinks and tags](wikilinks-tags.md).

```markdown
![[photo.png|300]]
![[report.pdf#page=3]]
![[clip.mp4]]
![[viz.html#region=form]]
![[Other Note]]
![[Other Note#Heading]]
![[Books]]
![remote](https://example.com/photo.jpg)
```

Each line sits on its own, so each renders as a block in the note. Move the cursor onto an embed's line, or click beside it, to see and edit the raw text.

## Which embed syntaxes are supported?

Two forms exist. Both render the same way; only the wikilink form carries a size in a slot of its own.

| Form | Example | Notes |
|---|---|---|
| Wikilink embed | `![[photo.png]]` | The file is found by name anywhere in the vault. |
| With size | `![[photo.png\|300]]`, `![[photo.png\|300x200]]` | Width, or width by height, in pixels. |
| With a fragment | `![[report.pdf#page=3]]` | Opens a PDF on that page. For HTML, the fragment becomes the page's `location.hash`. |
| Markdown image | `![alt](photo.png)` | A vault path or a URL. |
| Remote image | `![](https://example.com/p.jpg)` | `https:`, `http:`, `data:` and `blob:` URLs always render as images. |
| Markdown with size | `![alt\|300](photo.png)`, `![alt\|300x200](report.pdf)` | The size after the last `\|` in the alt text. |

Embed syntax inside a code span or fenced block is shown as text and not rendered. A size alias that is not a number (`![[photo.png|caption]]`) is ignored.

## What kinds of file can I embed?

The extension decides how an embed renders.

| Extensions | Renders as |
|---|---|
| `png jpg jpeg gif webp svg avif bmp ico` | image |
| `pdf` | PDF viewer |
| `mp3 wav ogg m4a flac aac opus` | audio player |
| `mp4 webm mov m4v ogv mkv` | video player |
| `html htm` | live HTML page in a sandboxed frame |
| `draw` | not embeddable; the line stays plain text |
| anything else, or no extension | another note or a base, live on the page |

`![[Other Note]]` puts a whole note on the page; see [Put whole notes on one page](#put-whole-notes-on-one-page), and `![[Books]]` naming a base [draws the base](#embed-a-base-in-a-note). A name with an unrecognised extension (`![[foo.xyz]]`) is also tried as a note.

## Put whole notes on one page

A line holding `![[Name]]` shows that note whole and live, so a page of such lines is one note made of others, such as a dashboard:

```markdown
![[Today]]

![[Projects]]
```

Each note works as it does on its own: you type in it, tick its tasks, press its buttons, and its query blocks, charts and tables are live. What you type is saved to that note's own file, and the page keeps only the `![[Name]]` line. Point at a note's name and press the button beside it to open the note by itself.

These are the ways to put a note on a page:

| Do this | Result |
|---|---|
| Type `/`, pick **Note**, then pick the note | The note goes where the caret is. |
| Right-click the page and pick **Note below** or **Note beside**, then pick the note | The note goes under or next to the part you clicked. |
| Drag a note from the file tree | Between two parts, or on the top or bottom half of a note already there, it goes in whole. Past the right edge of the text it goes beside that part. A dashed line shows where. Over words it becomes a `[[link]]`. |
| Select several notes in the file tree, right-click, and pick **Combine into one note**, then **One under the other** or **Side by side** | A note holding all of them opens. The notes you picked stay as they are. Side by side takes up to four. |

Notes stand next to each other as [side by side columns](../editor/markdown.md#side-by-side-columns), so you drag the line between them to change the widths.

The `editor.noteEmbed` setting picks how each embedded note, part or base is set off from the page: `line` (its name on a thin line, the default), `heading` (its name as a heading), `box` (a dashed box around it) or `plain` (nothing until you point at it).

A note that cannot be shown says why in its place:

- `there is no note called Holiday`: no note has that name.
- `this page is already inside that note`: showing it would repeat without end.

Deleting a shown note in the app replaces it at once with `there is no note called X`, and undoing the delete brings it back.
Typing under way at the delete is never written back as a new file, and the trash keeps the note.

## Embed one section or block of a note

A `#` after the note name shows only that part of the note, live, under the title `Note // Heading`:

```markdown
![[Bread#Dough]]
![[Bread#Dough#Resting]]
![[Bread#^bake-time]]
```

- `#Heading` shows that heading and everything under it, up to the next heading of the same or a higher level. The heading matches regardless of case and spacing.
- `#Parent#Child` looks for `Child` inside the `Parent` section.
- `#^id` shows the block marked `^id` at the end of its line: a paragraph, or a list item with the items nested under it. An `^id` alone on its own line marks the table, quote or list just above it, and one written straight after an embed (`![[photo.png]]^id`) marks that line.

In a note, you type in the part where it sits, and it saves to its own file, set off as `editor.noteEmbed` says.
The rest of the note is out of view and out of reach: select all takes the part, and `Backspace` at its start leaves the text before alone.
A heading you type in the part stays in view. When something else changes the note, the embed keeps to the part it shows, also beside another section of the same name, and a `#Parent#Child` part stays under its parent. If that part is deleted, the embed shows whichever part the name matches, or says there is none.
Ink a part already holds shows. New ink does not go in there: draw mode works on whole notes.
The button beside the title opens the note at that part.

A part of the page you are on can be shown; only a part placed inside itself is refused.
A part the note does not have says so in its place: `there is no section called Nope in Bread`, or `there is no block marked ^nope in Bread`.

In a chat reply, on a card and in an export, a part is a fixed box of rendered text.

## Embed a base in a note

A line holding `![[Name]]` that names a base draws it in the base's own layout, with its own toolbar and the base's name as the title:

```markdown
![[Books]]
```

It works as a [query block](../bases/query-block.md) over that base does, so you edit rows where the layout allows.
To change how the base looks on one page, write a ` ```query ` block with `of: [[Books]]`.
A `#section` after a base's name is ignored.
A base draws this way only in notes, not in chat, on card faces or in exports.

## How does each kind render?

- Image. With no size it shows at its natural width, up to the editor width. An unsized embed in the middle of a line is capped at 1.4 em tall so it flows like an icon.
- PDF. The same page viewer as the PDF preview tab, in a card whose header names the file (click the name to edit the embed's text) and carries a zoom group (25% to 800%, not saved in the note; see [Zoom a page](../bases/views/book.md#zoom-a-page)) and a `N/M` readout. The default size is full width and 520 px tall. `#page=N` opens page N. Highlights saved inside the PDF show on its pages; the card has no highlight or draw tools, so open the PDF in its preview tab to add them.
- HTML. A live, interactive page: its inline scripts run. Default size is full width and 520 px tall. See [Security of HTML embeds](#security-of-html-embeds) for the isolation it runs under.
- Audio. A player at most 420 px wide.
- Video. A player that fits the editor width.
- Note. The whole note, live, without its frontmatter; see [Put whole notes on one page](#put-whole-notes-on-one-page).
- Section or block of a note. That part, live; see [Embed one section or block of a note](#embed-one-section-or-block-of-a-note).
- Base. The base's layout, live; see [Embed a base in a note](#embed-a-base-in-a-note).
- A note or part inside a chat message. A fixed box of rendered markdown under a small title bar. A missing note shows `note not found: <target>`, and a read failure shows `failed to load: <target>`.
- Broken image. Shows `can't load image: <name>` in place.

An embed that is the only thing on its line, or follows a list marker (`- ![[photo.png]]`), renders as a block. An embed in the middle of text renders inline.

## See an image large

Click an image in a note or a chat message to open it over the app, as large as the window holds. `Escape`, `[x]` or a click outside closes it.

- An image more than three times as tall as it is wide, or one that would come out smaller than it is on the page, opens at its natural width, as far as the window allows, and scrolls.
- It works for an image on its own line, in the middle of text, and in a table cell, a callout, an embedded note or raw HTML, and for one you attached to a chat message, before or after you send it.
- An image inside a link opens the link.

## How do I resize an embed?

Drag the bottom-right corner of an image, PDF, video or HTML embed that sits on its own line. The new size is written back into the note, so it survives a reload.

| Kind | Resize | Written as |
|---|---|---|
| Image | Keeps its aspect ratio; width only | `![[photo.png\|300]]` |
| PDF, video, HTML | Free width and height | `![[report.pdf\|800x600]]` |
| Markdown image | Keeps its aspect ratio; width only | `![alt\|300](photo.png)` |
| Markdown PDF, video, HTML | Free width and height | `![alt\|800x600](report.pdf)` |

The resize handle is invisible; the pointer changes to a diagonal arrow over the corner. Audio, note and base embeds do not resize.

## How do I add attachments?

New files can come from a paste, a drop onto a note, a drop onto the file tree, or a drag from the tree into a note.

- Paste an image. The image is saved to the attachments folder under the `attachments.naming` template and embedded as `![[name]]`.
- Drop files onto a note. By default they are copied into the attachments folder; images, PDFs, audio and video are embedded, and other files are linked.
  With `attachments.onDrop` set to `reference`, nothing is copied and only the file's name is inserted (`![[photo.png]]`, `[[data.csv]]`), so a file that is not in the vault does not show.
  In the browser build, holding Option/Alt while dropping does the same for one drop. In the desktop app, a file dropped from Finder carries no modifier key, so the setting alone decides.
- Drop things from other apps onto a note.
  Images dragged out of a browser, Photos or Messages files, links and selected text are handled by what the drag carries.
  Real file paths win over image bytes, then an image inside dragged HTML, then an image URL, then any other URL, then plain text.
  A browser image is downloaded into the attachments folder and embedded.
  A link with no image is inserted as plain text.
  A drag that carries nothing readable shows one toast, `Couldn't read that drop`.
  Dragging selected text within the editor moves it instead.
- Drag a tree row into a note. Dropping an image or PDF row onto a note's centre inserts `![[name]]` at the drop point; a note row goes in whole or as a `[[link]]`, depending on [where you drop it](#put-whole-notes-on-one-page). The name is path-qualified when another file shares it.

### Dropping files onto the file tree

Dropping files from outside the app onto the sidebar creates vault files in the folder under the cursor, or the vault root if you drop on empty tree space.
Only file types the sidebar lists are accepted (images, PDFs, `.epub`, `.md`, `.base.jsonl`, `.draw`, `.sheet`, `.yaml`, `.yml`); the toast names anything skipped and counts what was created.
A HEIC or HEIF photo is converted to JPEG first.
Name collisions get a numeric suffix.

## Which settings control attachments?

The `attachments:` section of `.settings` holds three keys.

| Key | Type | Default | Effect |
|---|---|---|---|
| `attachments.folder` | string | `attachments` | Vault-relative folder for new pasted and dropped files. Created on first use. `""` is the vault root and `.` is the current note's folder. |
| `attachments.onDrop` | `copy` or `reference` | `copy` | Whether a file dropped onto a note is copied into the vault, or only its name is inserted. Pasted files always copy. |
| `attachments.naming` | string | `Pasted image {timestamp}` | File name for pasted images; the extension is added from the image type. `{timestamp}` is a sortable date-time stamp. |

In the browser build, a file dropped on a terminal is uploaded to `attachments.folder`; a terminal has no note, so `.` means the vault root.
`reference` does not record where the dropped file is, in the desktop app or the browser: the name is found only among vault files.
Embeds resolve by file name, so changing `attachments.folder` or moving a file later never breaks existing `![[name]]` embeds.
Full key list: [Settings reference](../settings/reference.md).

## What goes wrong silently?

- Two files with one name. `![[photo.png]]` shows the first match found while walking the vault. Use `![[folder/photo.png]]` to pick one.
- A replaced file looks stale. The app caches asset bytes for 60 seconds. Hard-reload to see a same-name replacement sooner.
- An unknown extension tries a note. `![[data.csv]]` says there is no note called `data.csv`.
- A drawing embed. `![[sketch.draw]]` stays plain text; drawings are not embeddable.

## How it works

### Resolving an embed target

`resolveAsset(root, target)` in `core/src/files.ts` finds the file an embed names, filename first:

1. Strip any `#fragment` and `|size`.
2. If the cleaned target is an existing vault-relative file, use it.
3. Otherwise take the last path segment and return the first file anywhere in the vault with that name.
4. If nothing matches, return `null`, which `GET /asset` turns into a 404.

A target that escapes the vault in step 2 falls through to the name search rather than throwing, so a bad embed target cannot crash the server. The name search walks the vault on each miss; the 60-second browser cache avoids repeating it.

### The asset routes

These routes live in `core/src/routes/vault.ts`.

| Route | Purpose |
|---|---|
| `GET /asset?path=<target>` | Stream the file with a content type from its extension and `Cache-Control: private, max-age=60` (`private, no-cache` for a PDF). A `Range` request gets `206` with `no-store`, so a browser never keeps one piece of a file to answer another. A miss is a 404 `asset not found` with `no-store`. |
| `POST /asset?path=<dest>` | Upload raw bytes to a vault-relative destination. Returns `{ path }`, the path actually written. |
| `POST /asset/fetch` | Owner only. Body `{ url, path }`. Downloads a remote image into the vault. |
| `POST /convert/heic` | Converts HEIC or HEIF bytes to JPEG and writes nothing. |

Rules each route applies:

- `GET /asset` answers 403 `forbidden` to a request on a lowered channel (`chat` or `daemon`) when the file is restricted for that channel; see [Visibility controls](visibility.md).
- `POST /asset` rejects a destination with an empty, `.` or `..` segment, or any segment that starts with a dot, with `400 invalid attachment path`. The dot rule blocks `.git/hooks/pre-commit`, which the next git-backed save would run.
- `POST /asset` and `POST /convert/heic` reject bodies over 100 MB (`MAX_ASSET_BYTES`) with 413, checking `Content-Length` before buffering and the real size after.
- `uniqueAssetPath` picks the final name: the requested path if free, else ` 1`, ` 2`, up to ` 9999` appended to the stem, else a timestamp.
- Uploads are not mutating routes, because attachments never enter the graph or search caches. The note edit that inserts the embed triggers its own invalidation, and the file watcher updates the sidebar.

`POST /asset/fetch` (`core/src/assetFetch.ts`) downloads through the web clip's request (`core/src/webClip/fetchPage.ts`), which follows at most five redirects and checks each hop.
An address that is not on the public internet is refused (loopback, private, link-local, carrier-grade NAT, multicast and reserved ranges), and so is a name with any such address; the connection goes to the address that was checked.
The address must be `http` or `https` with no username or password.
A response whose content type is not `image/*` fails with `415 not an image`, and the file extension is corrected from the response's content type.

### Security of HTML embeds

`![[viz.html]]` renders in an `<iframe sandbox="allow-scripts">` without `allow-same-origin`, so the page has an opaque origin and cannot read the app's DOM, storage or cookies.
Sandboxing alone does not stop it fetching vault content from the core server, so `GET /asset` also stamps every `.html` and `.htm` response with a Content-Security-Policy:

```http
Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'
```

`connect-src 'none'` blocks fetch, XHR, WebSocket and EventSource; `form-action 'none'` blocks form posts; `default-src 'none'` blocks every other external resource.
A self-contained page with inline scripts, styles, SVG and `data:` or `blob:` images still runs.
Both layers are required.
Raw HTML anywhere else in the app goes through `sanitizeHtml.ts`, which strips scripts, so an iframe is the only way to keep a page interactive.

### Rendering and resize code

`app/src/editor/embedBlock.ts` scans the document for `EMBED_RE`, which matches `![[...]]` and `![alt](url "title")`, after `stripCode` has masked code.
A `StateField` caches the tokens and recomputes them only when the text changes; moving the cursor only re-derives which embeds to reveal.
CodeMirror runs no handler for an event that a widget ignores, so an embed ignores every event but the one `pressedFrame` finds: a left press on its own frame, in a note that can be edited.
`app/src/editor/embedSpec.ts` holds the pure parts: `kindForTarget`, `parseSize`, `altSize`, `specForWikiEmbed`, `specForMarkdownImage`, `pageIndexFromFragment`, `computeSizeEdit`, `markupFor` (the embed or link written for an attached file) and `intakePaths` (copy or reference for files dropped by path).

Image resize uses a custom 20 by 20 px corner handle (`div.cm-embed-handle`) that sets width and height together on every pointer move, clamped between 40 px and the editor width.
PDF, video and HTML use native CSS `resize: both`.
On release, `commitEmbedSize` locates the embed with `view.posAtDOM`, builds the edit with `computeSizeEdit` (keeping the target and fragment, replacing the part after `|`), and dispatches it as a transaction.
If the widget's position cannot be found, the commit is skipped without error.
A plain click on an image is `imageClicks` (`app/src/editor/imageClicks.ts`), in the capture phase so a table cell, a callout or an HTML block under the image does not act on it; a click with a modifier key held goes to them.
An image that is a markdown link's words opens the link's address, and an image inside a live block or an embedded note belongs to the editor that draws it.
When the keyboard was in another pane, that pane gives it up, so typing after the image closes does not land there.
It calls `openDrawnImage` (`app/src/ui/openImage.ts`), which mounts `ImageViewer`.

### Notes, parts and bases on a page

`embedBlock` hands a note embed, with its `#` part, to the `mountNote` its host passes; a host that passes none (a chat message) gets the fixed box.
`app/src/Editor.tsx` passes one that mounts `NoteEmbed` around a second `Editor` with its `within` prop set.
`within.notes` lists the notes and parts around it, which is how `embedProblem` (`embedSpec.ts`) stops one from holding itself.
`within.section` names the part: `showPart.ts` keeps the rest of the note out of view and out of reach, and `noteSection.ts` finds the part.
A target that is a base mounts `BaseView` in the same frame.
`fileGone.ts` drops a shown file as soon as the app deletes it.
A nested editor saves through the same path as any open note, so one note shown twice merges its edits.
It keeps no scroll position, takes no pending jump and is not a Tab stop.

`noteParts.ts` holds the pure edit: `addNote` puts an embed above, below or beside the part of the page at a position.
`noteMenu.ts` (right-click) and `noteDrop.ts` (drag, drawn by `NoteDropLine.tsx`) both go through it, and `embedPlace.ts` climbs from a nested note to the page that holds it, so a note is added to the page and not to the note under the pointer.
`app/src/combineNotes.ts` builds the note the file tree's combine creates.

### Drop handling

`planDrop` in `app/src/dropIntake.ts` picks the actions, and `runDropActions` in `app/src/Editor.tsx` carries them out.
A Photos or Messages file promise arrives through the macOS-only `read_drag_pasteboard` command, which writes it under `~/Library/Caches/bismuth-drop/`; subfolders older than an hour are swept on the next drop.
The tree drop plan is `planTreeUploads` in `app/src/fileTreeDrop.ts`.
On the desktop app a native OS drop arrives as the `bismuth-native-drag` window event (`app/src/nativeDrop.ts`) with absolute paths read through `@tauri-apps/plugin-fs`, and `claimNativeDrop` in `app/src/nativeDropRouting.ts` ensures only one surface takes each drop.
The folder under the cursor comes from the nearest `data-drop-folder` or `data-drop-root` attribute.
A tree row dragged into a note uses `descriptorEmbedPath` and `embedFor` in `app/src/dnd/noteRef.ts`.

Source: `app/src/editor/embedBlock.ts`, `app/src/editor/imageClicks.ts`, `app/src/ui/openImage.ts`, `app/src/ui/ImageViewer.tsx`, `app/src/editor/embedSpec.ts`, `app/src/editor/NoteEmbed.tsx`, `app/src/editor/noteParts.ts`, `app/src/editor/noteMenu.ts`, `app/src/editor/noteDrop.ts`, `app/src/editor/embedPlace.ts`, `app/src/combineNotes.ts`, `core/src/noteSection.ts`, `app/src/editor/showPart.ts`, `app/src/editor/fileGone.ts`, `app/src/editor/PdfEmbed.tsx`, `app/src/dropIntake.ts`, `app/src/fileTreeDrop.ts`, `app/src/nativeDropRouting.ts`, `app/src/dnd/noteRef.ts`, `app/src/attachmentPath.ts`, `core/src/files.ts`, `core/src/assetFetch.ts`, `core/src/routes/vault.ts`, `core/src/routes/context.ts`, `core/src/schema/settingsSchema.ts`
