import { chatProviderOf } from '../chatProviderSetting'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { renameLayoutIds } from '../layout-cache'
import {
    listTemplates,
    readNote,
    writeNote,
    createEntry,
    resolveAsset,
    resolveInVault,
    createBinary,
    uniqueAssetPath,
} from '../files'
import { commitVault, scheduleBackup, snapshotMessage } from '../backup'
import { requireInSnapshot } from '../snapshotGuard'
import { parseFrontmatter } from '../frontmatter'
import { AppError } from '../error'
import { ownerOnly } from './ownerOnly'
import { toPosix } from '../posixPath'
import { readDeniedIn } from '../readDenied'
import { deleteEntrySynced, moveEntrySynced } from '../gcal/moveSynced'
import { THEME_NAME_RE } from '../theme/customTheme'
import { moveWithLinks, type MoveLinksOpts } from '../linkFix/moveLinks'
import { refusedNow, refuseHidden } from './refusedNow'
import { writingLinks } from './writingLinks'
import type { MovedLinks } from '../linkFollow'
import { SyncLocked } from '../gcal/lock'
import { fetchRemoteAsset, extForContentType } from '../assetFetch'
import { deleteProperty, propertyFileOf, setProperties, setProperty, type PropertyWrite } from '../noteEdits'
import type { TreeEntry } from '../graph'
import { followHiddenNotes, invalidateChatVisibility } from '../chat'
import { convertHeicToJpeg } from '../heic'
import { stageTmpFile } from '../tmpFiles'
import { getFileAccess } from '../fileAccess'
import { besidePages, settlePagesFor } from '../pdfPagesSave'
import { holdNote } from '../noteWriteLock'
import { fileKey, openedBlank, rememberNote, renamedTo, startedBlank } from '../noteIdentity'
import {
    editPdfHighlights,
    highlightIOFor,
    migrateSidecarHighlights,
    readStoredPdfHighlights,
    type PdfHighlightEdits,
} from '../pdfHighlightStore'
import { inkSidecarFor, isEpubPath } from '../fileKinds'
import {
    reconcileSettings,
    SETTINGS_FILE,
    setFileTheme,
    setFolderIcon,
    setFolderVisibility,
    readDailyNotes,
} from '../settings'
import {
    resolveVisibility,
    resolveFolderVisibility,
    ownFolderRule,
    isDeniedPath,
    buildDenyPaths,
    type DenyEntry,
    type Visibility,
} from '../visibility'
import { filterByPath, filterDocuments, filterTree, folderRestricted } from '../visibilityFilter'
import { normalizeVaultRel } from '../writeGate'
import { visibleRows } from '../bases/source'
import { hiddenInFeed, underDenyList } from '../server/denyMemo'
import { isSameFolder, nameFoldFor } from '../diskNames'
import { readFolderVisibilityResult } from '../folderVisibility'
import { folderMove, holdsRuleFor, moveWritesSettings, themeEntryFollows } from '../movedFolderRules'
import { dailyNotePath, dailyNoteContent } from '../dailyNote'
import { searchVault } from '../search'
import { promptSearch } from '../searchPrompt'
import { vaultSemanticNeighbours, vaultSemanticSearch } from '../vaultEmbed'
import { chatSemanticSearch } from '../chatEmbed'
import { hybridSearchRoute } from '../hybridSearch'
import { docsSearchRoute } from '../docsHybrid'
import { listFsPaths } from '../fsPaths'
import { replaceInVault } from '../replace'
import { beginLongUserWrite } from '../daemonRuns/userWrites'
import { noteDefinition } from '../definitionNotes'
import { noteSettingsSaved } from '../fullAuto'
import { noteLockSaved } from '../settingsGuard'
import { carryKeysSaved } from '../settingsKeys'
import { opensSettings, withoutSettings } from '../settingsPlace'
import { agreeToModFileSaved, agreeToModsSaved } from '../mods/modConsent'
import { spawnVaultBackend } from '../openFolder'
import {
    ok,
    error,
    requireQueryParam,
    isSafeAssetTarget,
    type Handler,
    type RouteContext,
} from './context'

/** One spelling per folder, so a vault named through a link or with a trailing slash still matches. */
function realPathOf(path: string): string {
    try {
        return realpathSync(path)
    } catch {
        return resolve(path)
    }
}

/** Cap on a single uploaded attachment (POST /asset). Bounds memory + disk per request. */
const MAX_ASSET_BYTES = 100 * 1024 * 1024 // 100 MB

export default function vaultRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const {
        denyEntriesForRequest,
        denyEntriesAfterRead,
        hiddenNow,
        invalidate,
        markSelfWritten,
        rearmSelfWritten,
        readNoteOrEmpty,
        requestChannel,
        rowsCache,
        treeCache,
        unmarkSelfWritten,
        cfg,
    } = ctx
    /** The app is writing `paths` outside mutatingHandler: note it for a daemon run that is
     *  recording, owner channel only. Call the result once the write is over. */
    const userWrite = (req: Request, paths: string[]): (() => void) | undefined =>
        requestChannel(req) === 'owner' ? beginLongUserWrite(cfg.vault, paths) : undefined
    /** Save an attachment under the first free name for `rel` and return that name. The name is claimed by the
     *  create itself, so two attachments dropped at once never land on one file. */
    const saveAsset = async (req: Request, rel: string, bytes: Uint8Array): Promise<string> => {
        const refused = await ctx.writeRefusedFor(req)
        // a few tries: another attachment can claim a name between the look and the create
        for (let tries = 0; tries < 50; tries++) {
            const free = uniqueAssetPath(cfg.vault, rel)
            if ([rel, free].some(refused)) throw new AppError('FORBIDDEN', 'forbidden', 403)
            const endUserWrite = userWrite(req, [free])
            try {
                if (await createBinary(cfg.vault, free, bytes)) return free
            } finally {
                endUserWrite?.()
            }
        }
        throw new AppError('EEXIST', `could not find a free name for ${rel}`, 409)
    }
    /** The epub's bytes through the file layer (traversal-guarded), or null when the file is missing. */
    const readEpubBytes = async (path: string): Promise<Uint8Array | null> => {
        try {
            return await (await getFileAccess()).readBinary(cfg.vault, path)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw e
        }
    }
    /** A note's text and which file it is; no file when another took the name during the read. */
    const readWithFile = async (path: string): Promise<{ text: string; file: string | null }> => {
        const abs = resolveInVault(cfg.vault, path)
        const file = fileKey(abs)
        const text = await readNote(cfg.vault, path)
        return { text, file: fileKey(abs) === file ? file : null }
    }
    const fileHeader = (file: string | null): Record<string, string> => (file ? { 'X-Bismuth-File': file } : {})
    const readDenied = (denied: DenyEntry[], rel: string): boolean => readDeniedIn(cfg.vault, denied, rel)
    return {
        'GET /templates': async (req, __) => {
            const folder = ctx.appConfig.templates?.folder ?? 'Templates'
            const templates = await listTemplates(cfg.vault, folder)
            return ok(filterByPath(templates, await denyEntriesAfterRead(req), t => t.path))
        },

        'GET /tree': async (req, __) => {
            const cachedTree = await treeCache.get()
            // Overlay per-folder icons + resolved AI visibility (both stored in settings.yaml)
            // onto tree entries. Done per-request on a shallow copy so a folder-icon/visibility
            // change is reflected even when the underlying file tree (cachedTree) hasn't
            // structurally changed and so we never mutate the cache with a value tied to a
            // specific request. Visibility is RESOLVED here (core/src/visibility.ts) from each
            // entry's own raw frontmatter value (files) or path (dirs) + folderVisibility, so
            // the badge the tree shows can never disagree with what buildDenyPaths enforces —
            // both call the same resolver.
            const folderIcons =
                (ctx.appConfig.folderIcons as
                    Record<string, string> | undefined) ?? {}
            const folderVisibility =
                (ctx.appConfig.folderVisibility as
                    Record<string, Visibility> | undefined) ?? {}
            // The disk's own name comparison: a rule `Private` marks `private/` where the disk opens
            // one as the other, as the chat's deny list does.
            const fold = nameFoldFor(cfg.vault)
            const entries = cachedTree.map(e => {
                const next: TreeEntry = { ...e }
                if (e.kind === 'dir' && folderIcons[e.path])
                    next.icon = folderIcons[e.path]
                // Stash the node's OWN explicit setting before `visibility` gets overwritten below —
                // a file's raw frontmatter value (dropping a rare explicit "all", which the context
                // menu doesn't need to distinguish from absent) or a dir's own folderVisibility entry.
                const own =
                    e.kind === 'dir'
                        ? ownFolderRule(e.path, folderVisibility, fold)
                        : e.visibility
                if (own === 'chat-only' || own === 'hidden')
                    next.ownVisibility = own
                else delete next.ownVisibility
                const resolved =
                    e.kind === 'dir'
                        ? resolveFolderVisibility(e.path, folderVisibility, fold)
                        : resolveVisibility(
                              e.path,
                              e.visibility,
                              folderVisibility,
                              fold,
                          )
                if (resolved === 'all') delete next.visibility
                else next.visibility = resolved
                return next
            })
            const channel = requestChannel(req)
            if (channel === 'owner') return ok(entries)
            const denied = await denyEntriesAfterRead(req)
            const shown = filterTree(entries, denied, await folderRestricted(cfg.vault, channel))
            // the cached tree may still hold a note that was hidden and is gone, which no list tells of
            return ok(shown.filter(e => e.kind === 'dir' || existsSync(join(cfg.vault, e.path))))
        },

        'GET /vault-data': async (req, __) => {
            const rows = await underDenyList(
                () => denyEntriesForRequest(req),
                async denied => visibleRows(await rowsCache.get(), hiddenInFeed(cfg.vault, denied)),
            )
            return ok(rows)
        },

        'GET /file': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            if (requestChannel(req) !== 'owner' && opensSettings(cfg.vault, path))
                return error('forbidden: an AI session reads the settings with `bismuth settings get`', 403)
            // settings.yaml is opened as a normal file, but a vault that never had one
            // must not surface a blank editor — reconcile the schema defaults on open
            // (writes a full file if absent; fills any missing keys otherwise). Idempotent
            // and write-only-if-changed; the boot reconcile can't be relied on alone since
            // it's fire-and-forget and a long-running server may predate a schema change.
            if (path === SETTINGS_FILE) await reconcileSettings(cfg.vault)
            // Owner-token gate: THE verified live bypass this whole gate exists to close
            // (`curl 'localhost:4321/file?path=Private/secret.md'`) — a non-owner request whose
            // channel can't see this path is refused outright, never served empty-or-partial.
            const denyEntries = await denyEntriesForRequest(req)
            if (readDenied(denyEntries, path)) return error('forbidden', 403)
            await settlePagesFor(await getFileAccess(), cfg.vault, path)
            // Only a MISSING file is an empty body (a brand-new note/drawing). Any other read
            // failure (EACCES, EIO, EISDIR) must surface as an error: an empty 200 reads to a
            // client as "nothing here", and a drawing page then opens an editable blank doc whose
            // next autosave overwrites the real file.
            let noteText: string
            let file: string | null = null
            try {
                ;({ text: noteText, file } = await readWithFile(path))
                rememberNote(resolveInVault(cfg.vault, path)) // so a save can follow a rename
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
                noteText = ''
                // `fresh`: a view of that window starts on this name, so what is typed there is not an older file's
                const window = url.searchParams.get('fresh')
                if (window) openedBlank(resolveInVault(cfg.vault, path), window)
            }
            // the note may have been hidden outside the app since the list above was made
            if (await hiddenNow(req, path, noteText)) return error('forbidden', 403)
            return new Response(noteText, { status: 200, headers: fileHeader(file) })
        },

        // An epub's table of contents: the reader's chapter count and titles. The book is read from
        // the zip on every call and never written.
        'GET /epub/info': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            if (!isEpubPath(path)) return error('path must be an epub', 400)
            if (readDenied(await denyEntriesForRequest(req), path)) return error('forbidden', 403)
            const bytes = await readEpubBytes(path)
            if (bytes && (await hiddenNow(req, path, true))) return error('forbidden', 403)
            if (!bytes) return error('epub not found', 404, { 'Cache-Control': 'no-store' })
            try {
                const { readEpub } = await import('../epub')
                const book = readEpub(bytes)
                return ok({ title: book.title, chapters: book.chapters.map(c => ({ index: c.index, title: c.title })) })
            } catch (e) {
                if (e instanceof AppError) return error(e.message, e.statusCode)
                throw e
            }
        },

        // One entry of an epub's zip (a chapter's image) with its mime type, for an `<img src>`.
        'GET /epub/resource': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            const entry = requireQueryParam(url, 'entry')
            if (!isEpubPath(path)) return error('path must be an epub', 400)
            if (readDenied(await denyEntriesForRequest(req), path)) return error('forbidden', 403)
            const bytes = await readEpubBytes(path)
            if (bytes && (await hiddenNow(req, path, true))) return error('forbidden', 403)
            if (!bytes) return error('epub not found', 404, { 'Cache-Control': 'no-store' })
            try {
                const { epubEntry } = await import('../epub')
                const found = epubEntry(bytes, entry)
                // Only images are served: an xhtml or svg entry is a document that could run script here.
                if (!found || !found.mime.startsWith('image/'))
                    return error('entry not found', 404, { 'Cache-Control': 'no-store' })
                return new Response(new Uint8Array(found.bytes), {
                    headers: {
                        'Content-Type': found.mime,
                        'Cache-Control': 'private, max-age=60',
                        'X-Content-Type-Options': 'nosniff',
                        'Content-Security-Policy': 'sandbox',
                    },
                })
            } catch (e) {
                if (e instanceof AppError) return error(e.message, e.statusCode)
                throw e
            }
        },

        // Optional `baseText` is an OPTIMISTIC-CONCURRENCY guard (#46 — data-loss bug: an autosave
        // racing an external writer to the same file silently clobbered whichever side wrote last).
        // When present, the write only proceeds if the file still holds exactly `baseText` — the
        // content the caller's buffer was derived from; a mismatch means someone else wrote to this
        // file since, so we 409 with the CURRENT on-disk content instead of overwriting it, letting
        // the caller (Editor.tsx's autosave, via `threeWayMerge` in saveReconcile.ts) merge the two
        // edits rather than silently discarding one. Omitting `baseText` preserves the historical
        // unconditional-write behavior for every other PUT /file caller (sheets, drawings, bases,
        // settings import, template creation, …) — none of those have a meaningful "expected prior
        // content" to compare against, and widening the check to all of them is out of scope here.
        'PUT /file': async (req, __) => {
            const { path, contents, baseText, window, fresh, from } = (await req.json()) as {
                path: string
                contents: string
                baseText?: string
                /** The caller's own id, as it gave it in `GET /file?fresh=`. */
                window?: string
                /** A note being made at a free name, never an older note's save. */
                fresh?: boolean
                /** The `X-Bismuth-File` of the text these contents were edited from. */
                from?: string
            }
            if (typeof path !== 'string') return error('path is required', 400)
            // An agent channel writes only what it may read, and never a config area an owner-only
            // route guards (writeGate.ts). Checked before the concurrency guard, which reads the file.
            if ((await ctx.writeRefusedFor(req))(path)) return error('forbidden', 403)
            // checked and written as one step beside a save of the pdf's pages, which moves its side files
            // and as one step beside a jot appended to the same note (routes/jot.ts)
            let written: string | null = null
            const write = async (): Promise<Response | void> => {
                // it can have been hidden from an agent while the request waited for the file
                if (requestChannel(req) !== 'owner' && (await refusedNow(ctx, req)(path, await readNoteOrEmpty(cfg.vault, path)))) return error('forbidden', 403)
                if (baseText !== undefined) {
                    const onDisk = await readNoteOrEmpty(cfg.vault, path)
                    // The note may have been renamed outside the app since it was read. An agent is not
                    // told of a name it may not read.
                    const source = typeof from === 'string' && from !== '' ? from : undefined
                    const isNew =
                        baseText === '' &&
                        source === undefined &&
                        (fresh === true || (!!window && startedBlank(resolveInVault(cfg.vault, path), window)))
                    const moved = isNew ? null : await renamedTo(cfg.vault, path, baseText !== '', source)
                    const movedTo =
                        moved !== null && !(await hiddenNow(req, moved)) ? moved : undefined
                    if (onDisk !== baseText || movedTo !== undefined) {
                        // Nothing is written on a 409 — do NOT mark, there's no write to echo.
                        // A rename landing since the read above has taken `onDisk` along.
                        const now = await readWithFile(path).catch(e => {
                            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
                            return { text: '', file: null }
                        })
                        // The path can come to point at another note while the vault was walked.
                        if ((await ctx.writeRefusedFor(req))(path) || (await hiddenNow(req, path, now.text)))
                            return error('forbidden', 403)
                        return new Response(JSON.stringify({ current: now.text, movedTo }), {
                            status: 409,
                            headers: { 'Content-Type': 'application/json', ...fileHeader(now.file) },
                        })
                    }
                }
                // PUT /file bypasses mutatingHandler (it's in the read-table routes, not
                // mutatingRoutes — see the table comment at the top of the file), so it must mark
                // its own write for self-write suppression exactly like mutatingHandler does: mark
                // on intent before the write, unmark on a throw (nothing was written), rearm once
                // the write actually resolves. Without this every save produced TWO SSE events —
                // this handler's own invalidate() below, then the OS watcher noticing its own echo
                // a beat later and scheduling a second, identical one.
                const endUserWrite = userWrite(req, [path])
                markSelfWritten([path])
                const isOwner = requestChannel(req) === 'owner'
                try {
                    // before the write: the changed address is on the disk with its key kept for it
                    if (isOwner && path === SETTINGS_FILE && baseText !== undefined) carryKeysSaved(cfg.vault, baseText, contents)
                    await writeNote(cfg.vault, path, contents, { mustExist: !!baseText })
                    // what the editor had shown them before is what they changed
                    if (isOwner && path === SETTINGS_FILE) {
                        noteSettingsSaved(cfg.vault, baseText, contents)
                        noteLockSaved(cfg.vault, baseText, contents)
                        agreeToModsSaved(cfg.vault, baseText, contents)
                    }
                    if (isOwner) agreeToModFileSaved(cfg.vault, path, baseText, contents)
                    written = fileKey(resolveInVault(cfg.vault, path))
                    if (isOwner) noteDefinition(cfg.vault, path, contents)
                } catch (e) {
                    unmarkSelfWritten([path])
                    throw e
                } finally {
                    endUserWrite?.()
                }
            }
            const refused = await besidePages(await getFileAccess(), cfg.vault, path, () =>
                holdNote(cfg.vault, path, () =>
                    write().catch(e => {
                        // renamed or deleted in the middle of the write: a second look says which
                        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return write()
                        throw e
                    }),
                ),
            )
            if (refused) return refused
            rearmSelfWritten([path])
            await invalidate(path)
            return new Response('ok', { headers: fileHeader(written) })
        },

        // The PDF's highlights through the light reader, so the viewer never asks pdf.js for every
        // page's annotations (which text-extracts, and range-fetches, each highlighted page).
        // Deny-checked on the raw AND the symlink-resolved path, like /asset.
        'GET /pdf/highlights': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            const abs = resolveInVault(cfg.vault, path)
            if (readDeniedIn(cfg.vault, await denyEntriesForRequest(req), path)) return error('forbidden', 403)
            if (!existsSync(abs)) return error('pdf not found', 404)
            await settlePagesFor(await getFileAccess(), cfg.vault, path)
            const io = highlightIOFor(await getFileAccess(), cfg.vault)
            const read = await readStoredPdfHighlights(io, path)
            if (!read) return error('pdf not found', 404)
            if (await hiddenNow(req, path, true)) return error('forbidden', 403)
            return Response.json(read)
        },

        // Serve a vault file as BINARY (image/PDF/audio/video) for `![[...]]` embeds. Resolves
        // FILENAME-FIRST (resolveAsset), streams the bytes with a Content-Type inferred from the
        // extension (Bun.file). Read-only; traversal is guarded inside resolveAsset/resolveInVault.
        //
        // This URL is handed straight to a native `<img src>`/`<embed>`/`<video src>`/`<source>`
        // element (app/src/PreviewView.tsx, CardsView.tsx, embedSpec.ts), none of which can attach a
        // header, so the app signs the address (app/src/signedUrl.ts) and the access gate
        // (server/access.ts) accepts that signature for exactly this URL. The signature is the owner's.
        'GET /asset': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            const abs = await resolveAsset(cfg.vault, path)
            // Channel-filtered like every other content-returning read route. This route serves BYTES —
            // a hidden PDF, image or drawing is exactly the kind of note someone hides, and it is one
            // `curl` away otherwise. The owner (the app, which carries the token) is never filtered, so
            // ordinary <img src>/<embed> rendering is unaffected. Checked AFTER resolution against the
            // requested path, the resolved path and the vault-relative REALPATH of the resolved file, so
            // a symlink to a hidden file is denied like the file itself, matching GET /pdf/highlights.
            // A symlink whose target is outside the vault matches no deny entry and is served.
            if (abs) {
                if (await hiddenNow(req, toPosix(relative(cfg.vault, abs)))) return error('forbidden', 403, { 'Cache-Control': 'no-store' })
                const denied = await denyEntriesForRequest(req)
                if (denied.length > 0) {
                    let real: string | null = null
                    try {
                        real = relative(
                            realpathSync(cfg.vault),
                            realpathSync(abs),
                        )
                    } catch {
                        real = null
                    }
                    if (
                        isDeniedPath(denied, path) ||
                        isDeniedPath(denied, relative(cfg.vault, abs)) ||
                        (real !== null && isDeniedPath(denied, real))
                    ) {
                        return error('forbidden', 403, {
                            'Cache-Control': 'no-store',
                        })
                    }
                }
            }
            // `no-store` on the miss (#38): a "not found" is only ever a TRANSIENT fact about a
            // mutable vault — the file can be created/renamed into place moments later (a pasted
            // screenshot, a race with the file watcher, a wikilink clicked before its target
            // exists yet). 404 is heuristically cacheable by default (RFC 9110 §15.3) with no
            // explicit Cache-Control, so a long-lived cache — a packaged desktop app's WKWebView
            // keeps one NSURLCache for the whole session, unlike a browser tab reloaded fresh each
            // dev test — could otherwise pin a stale 404 for this exact `?path=` forever, long
            // after the underlying file (and any resolution bug) is fixed: every retry keeps
            // hitting the cached miss instead of ever re-asking the (now-correct) server.
            if (!abs)
                return error('asset not found', 404, {
                    'Cache-Control': 'no-store',
                })
            const file = Bun.file(abs)
            // Short cache so re-opening a note doesn't re-fetch (and re-walk the vault for the
            // filename-first resolution) every time; `private` keeps it out of shared proxies.
            // A validator from size + mtime: any rewrite of the file changes it. A PDF is revalidated
            // on every use (`no-cache`) instead of trusted for a minute, so a remount or reconnect
            // costs a 304, not the whole file, and an edited PDF is never served stale.
            // A ranged request (pdf.js reads a PDF in 256 KB pieces) is never stored and never
            // answered 304: WebKit's cache keys an entry by URL alone, so it would keep one piece and,
            // after a 304, hand it back for a different range, and pdf.js fails with "Bad end offset".
            // The `r2-` prefix retires validators stored before ranged answers became `no-store`, so a
            // piece a cache kept under the old ETag never matches again.
            const etag = `W/"r2-${file.size.toString(16)}-${Math.floor(file.lastModified).toString(16)}"`
            const isPdf = /\.pdf$/i.test(abs)
            const ranged = req.headers.has('range')
            const headers: Record<string, string> = {
                'Content-Type': file.type || 'application/octet-stream',
                'Cache-Control': ranged ? 'no-store' : isPdf ? 'private, no-cache' : 'private, max-age=60',
                // pdf.js range-loads only a file that advertises it.
                'Accept-Ranges': 'bytes',
                ETag: etag,
                'Last-Modified': new Date(file.lastModified).toUTCString(),
            }
            const inm = req.headers.get('if-none-match')
            if (!ranged && inm && inm.split(',').some(t => t.trim() === etag || t.trim() === '*')) {
                return new Response(null, { status: 304, headers })
            }
            // SECURITY — a `.html` asset embedded via `![[viz.html]]` is served as text/html and framed
            // as a LIVE document (sandboxed iframe, sandbox="allow-scripts", opaque origin — see
            // app/src/editor/embedBlock.ts). The sandbox alone does NOT protect the vault: relative URLs
            // inside the artifact resolve against THIS server (its document URL). The access gate
            // (server/access.ts) asks every route for the owner token, a signed address opens only
            // itself, and the frame's `null` origin is refused, so the artifact has no way in. This CSP
            // is the second half and holds on its own: `connect-src 'none'` kills
            // fetch/XHR/WebSocket/EventSource, `form-action 'none'` blocks form POSTs, and `default-src
            // 'none'` + the narrow allowances block every external subresource — while a self-contained
            // artifact still runs FULLY (inline <script>/<style>, inline SVG, data:/blob: images/scripts).
            // BOTH layers are required (the element sandbox AND this response CSP); neither is optional.
            if (/\.html?$/i.test(abs)) {
                headers['Content-Security-Policy'] =
                    "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'"
            }
            return new Response(file, { headers })
        },

        // Resolve a vault-relative path to its ABSOLUTE machine-local path (FILENAME-FIRST, like
        // /asset; traversal-guarded inside resolveAsset). Backs the preview tab's "Open in default
        // app" / "Reveal in Finder" affordances, which need a real filesystem path to hand to the OS
        // opener. Read-only; 404 when nothing matches (never cached — see GET /asset above).
        //
        // Filtered by channel like `/asset`. The app calls it through `api.ts`'s `absPath()`, which
        // sends X-Bismuth-Token. resolveAsset resolves FILENAME-FIRST
        // (the query `path` may be a bare basename that lives anywhere in the vault), so the deny
        // check runs on the RESOLVED path (relative() unjoins resolveAsset's `join(root, hit.rel)`
        // back to a vault-relative form with no realpath/symlink assumptions), not the raw query.
        'GET /abs-path': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            const abs = await resolveAsset(cfg.vault, path)
            if (!abs)
                return error('not found', 404, { 'Cache-Control': 'no-store' })
            if (await hiddenNow(req, toPosix(relative(cfg.vault, abs))))
                return error('forbidden', 403, { 'Cache-Control': 'no-store' })
            return ok({ path: abs })
        },

        // Save pasted/dropped attachment bytes into the vault. The frontend sends the desired
        // vault-relative path (under the configured attachments folder) as ?path= and the raw
        // bytes as the body; the backend de-collides the name and returns the path actually used
        // so the caller inserts the right `![[basename]]`. NOT a mutation: attachments are invisible
        // to the graph/tree/search caches (listTree excludes them), so nothing needs invalidating —
        // the subsequent note edit that inserts the embed triggers its own normal invalidation.
        'POST /asset': async (req, url) => {
            const target = requireQueryParam(url, 'path')
            // Defense in depth: only ever CREATE a plain file under the vault. Reject dotfolder
            // segments (e.g. `.git/hooks/pre-commit`, which the next backupOnSave git commit would
            // execute → RCE) and traversal. resolveInVault (in writeBinary) blocks vault-escape;
            // uniqueAssetPath ensures we never overwrite an existing file.
            if (!isSafeAssetTarget(target))
                return error('invalid attachment path', 400)
            const declared = Number(req.headers.get('content-length') ?? 0)
            if (declared > MAX_ASSET_BYTES)
                return error('attachment too large', 413)
            const bytes = await req.arrayBuffer()
            if (bytes.byteLength > MAX_ASSET_BYTES)
                return error('attachment too large', 413)
            return ok({ path: await saveAsset(req, target, new Uint8Array(bytes)) })
        },

        // Download a remote image (a URL dragged/pasted from the browser, e.g. an <img> src
        // lifted off a web page) into the vault, the server-side half of `POST /asset`'s upload
        // path — the frontend has bytes in neither case, only a URL, so this fetches them first.
        // Same target-safety + size-cap reasoning as `POST /asset`; NOT a mutation for the same
        // reason (attachments are invisible to the graph/tree/search caches).
        'POST /asset/fetch': ownerOnly({ requestChannel }, async req => {
            const { url, path: target } = (await req.json()) as {
                url?: string
                path?: string
            }
            if (!url) throw new AppError('EINVAL', 'missing url', 400)
            if (!target) throw new AppError('EINVAL', 'missing path', 400)
            if (!isSafeAssetTarget(target))
                return error('invalid attachment path', 400)
            const { bytes, contentType } = await fetchRemoteAsset(url, {
                maxBytes: MAX_ASSET_BYTES,
            })
            // A URL rarely names its own extension reliably (query strings, redirects, extensionless
            // CDN paths) — trust the server's declared content type over the URL when they disagree,
            // same as a browser "Save Image As" would.
            const wantExt = extForContentType(contentType)
            const dot = target.lastIndexOf('.')
            const haveExt =
                dot >= 0 ? target.slice(dot + 1).toLowerCase() : undefined
            const desiredPath =
                wantExt && wantExt !== haveExt
                    ? `${dot >= 0 ? target.slice(0, dot) : target}.${wantExt}`
                    : target
            return ok({ path: await saveAsset(req, desiredPath, bytes) })
        }),

        // Transcode HEIC/HEIF bytes to JPEG (heic.ts). A photo dragged out of Finder is almost
        // always HEIC, which no model — and no Chromium build — can read; the frontend posts the
        // bytes here and attaches/embeds the JPEG that comes back. NOT a mutation: nothing is
        // written to the vault, this is a pure byte transform.
        'POST /convert/heic': async req => {
            const declared = Number(req.headers.get('content-length') ?? 0)
            if (declared > MAX_ASSET_BYTES) return error('image too large', 413)
            const bytes = new Uint8Array(await req.arrayBuffer())
            if (bytes.byteLength > MAX_ASSET_BYTES)
                return error('image too large', 413)
            // AppError("HEIC_DECODE_ERROR", …, 400) for undecodable input is mapped to its status by
            // the route wrapper, so an unreadable photo surfaces as a 400 the composer can explain.
            const jpeg = await convertHeicToJpeg(bytes)
            return new Response(jpeg as unknown as BodyInit, {
                headers: {
                    'Content-Type': 'image/jpeg',
                    'Cache-Control': 'no-store',
                },
            })
        },

        // Stage bytes at a real filesystem path OUTSIDE the vault (tmpFiles.ts) and return that
        // absolute path. Chat references dropped files by path rather than base64-inlining them,
        // but a PASTED file (or a browser-build drop) carries bytes with no path — this is what
        // gives those a path without turning every dropped file into a permanent vault attachment.
        // NOT a mutation: nothing under the vault changes, so no cache invalidation is owed.
        'POST /tmp-file': async (req, url) => {
            const name = requireQueryParam(url, 'name')
            const declared = Number(req.headers.get('content-length') ?? 0)
            if (declared > MAX_ASSET_BYTES) return error('file too large', 413)
            const bytes = new Uint8Array(await req.arrayBuffer())
            if (bytes.byteLength > MAX_ASSET_BYTES)
                return error('file too large', 413)
            // safeTmpName (tmpFiles.ts) reduces the untrusted name to one path segment, so a
            // traversal-shaped name can't escape the scratch dir.
            return ok({ path: await stageTmpFile(name, bytes) })
        },

        'GET /meta': async (req, url) => {
            const path = requireQueryParam(url, 'path')
            const denyEntries = await denyEntriesForRequest(req)
            if (readDenied(denyEntries, path)) return error('forbidden', 403)
            const noteText = await readNoteOrEmpty(cfg.vault, path)
            if (await hiddenNow(req, path, noteText)) return error('forbidden', 403)
            const { data } = parseFrontmatter(noteText)
            return ok(data)
        },

        'POST /backup': async (_, __) => {
            // Coalesced: editor autosave hits this on every save, so debounce into one commit per quiet
            // window instead of committing on each keystroke-save (the .git-bloat / iCloud-conflict cause).
            scheduleBackup(cfg.vault, () => snapshotMessage())
            return ok({ scheduled: true })
        },

        // Open (or create) today's daily note. Lives in routes — NOT mutatingRoutes —
        // so the no-op case (note already exists) doesn't bump version / broadcast SSE.
        // When we DO create the note, invalidate ONLY its path (not the whole vault).
        'POST /daily-note': async req => {
            const { id } = (await req.json()) as { id: string }
            const config = (await readDailyNotes(cfg.vault)).find(
                c => c.id === id,
            )
            if (!config) return error(`unknown daily note: ${id}`, 400)
            const now = new Date()
            const path = dailyNotePath(config, now)
            // the template's text goes into the note, so a hidden one is refused like the note
            if (requestChannel(req) !== 'owner') {
                const hiddenTemplate = !!config.template && (await hiddenNow(req, config.template))
                if (hiddenTemplate || (await ctx.writeRefusedFor(req))(path)) return error('forbidden', 403)
            }
            // Looked for and made under the note's hold, so a jot that just made it is not overwritten.
            const created = await holdNote(cfg.vault, path, async () => {
                if (await Bun.file(join(cfg.vault, path)).exists()) return false
                let templateRaw: string | null = null
                if (
                    config.template &&
                    (await Bun.file(join(cfg.vault, config.template)).exists())
                ) {
                    templateRaw = await readNote(cfg.vault, config.template)
                }
                const endUserWrite = userWrite(req, [path])
                try {
                    await writeNote(
                        cfg.vault,
                        path,
                        dailyNoteContent(config, now, templateRaw),
                    )
                } finally {
                    endUserWrite?.()
                }
                return true
            })
            if (!created) return ok({ path, created: false })
            await invalidate(path)
            return ok({ path, created: true })
        },

        // Open a folder as its own brain in a new window: spawn a sibling core server
        // pointed at `folder` (process-per-vault, like Obsidian) and return its URL. The
        // frontend opens a window with `?api=<url>`. Read-only w.r.t. THIS vault (it only
        // launches a new process), so it lives in routes, not mutatingRoutes. The new
        // backend runs on the folder's own memory, never this server's (openFolder.ts).
        // Owner-only: it starts a server, and the server it starts answers to this boot's owner
        // token, so the window that asked can open the folder as its owner.
        'POST /open-folder': ownerOnly(ctx, async (req, _url) => {
            const { folder } = (await req.json()) as { folder: string }
            const spawned = await spawnVaultBackend({
                folder,
                // The server's own entry, not this module: in dev the child is `bun run <entry>`
                // (a compiled binary re-execs itself and ignores it, openFolder.ts).
                serverEntry: join(import.meta.dir, '..', 'server.ts'),
                cwd: join(import.meta.dir, '..'),
                ownerToken: ctx.ownerToken,
            })
            return ok({ url: spawned.url, vault: spawned.vault })
        }),

        // Vault full-text search (Omnisearch-style ranking). Read-only despite POST
        // (the body carries the query + toggles), so it lives in routes, not mutatingRoutes.
        'POST /search': async (req, __) => {
            const { query, opts, snippetLimit, path } = (await req.json()) as {
                query: string
                opts: {
                    caseSensitive: boolean
                    wholeWord: boolean
                    regex: boolean
                }
                snippetLimit?: number
                path?: string
            }
            try {
                const results = await searchVault(cfg.vault, query, opts, {
                    snippetLimit,
                    path,
                })
                const denyEntries = await denyEntriesAfterRead(req)
                const shown = filterDocuments(results, denyEntries, r => r.path)
                return Response.json(requestChannel(req) === 'owner' ? shown : withoutSettings(cfg.vault, shown, r => r.path))
            } catch (e) {
                // Invalid regex etc. — surface as a 400 so the UI shows it inline.
                return new Response((e as Error).message, { status: 400 })
            }
        },

        // Keyword + meaning search for `bismuth search` (core/src/hybridSearch.ts). Read-only despite POST.
        'POST /search/hybrid': async (req, __) =>
            hybridSearchRoute(req, {
                vault: cfg.vault,
                deny: await denyEntriesAfterRead(req),
                channel: requestChannel(req),
                sameVault: v => realPathOf(v) === realPathOf(cfg.vault),
            }),

        // Keyword + meaning search over Bismuth's own docs for `bismuth docs search` (core/src/docsHybrid.ts).
        'POST /docs/search': async (req, __) => docsSearchRoute(req, { vault: cfg.vault }),

        // Semantic (embedding) search over vault files (notes, PDFs by page, described images) and past
        // chats, or the neighbours of one file (`around`, files only). Read-only despite POST.
        // Answers 200 with `{ hits }` or `{ unavailable, message }`; denied files are dropped before
        // `k` is applied. An agent gets no chat that quotes what is hidden from it;
        // the owner's token may narrow its chat view to `daemon` with `channel`, and `chats: false`
        // leaves chats out for any caller. A chat source that is unavailable while files answered
        // leaves files alone.
        'POST /search/semantic': async (req, __) => {
            const { query, around, k, channel, chats: withChats } = (await req.json()) as {
                query?: string
                around?: string
                k?: number
                channel?: string
                chats?: boolean
            }
            if (typeof query !== 'string' && typeof around !== 'string')
                return new Response('query or around is required', { status: 400 })
            const deny = await denyEntriesAfterRead(req)
            const kk = typeof k === 'number' && k > 0 ? Math.floor(k) : undefined
            const opts = { k: kk, deny }
            if (typeof around === 'string') {
                const r = await vaultSemanticNeighbours(cfg.vault, around, opts)
                if (!Array.isArray(r)) return Response.json(r)
                return Response.json({ hits: requestChannel(req) === 'owner' ? r : withoutSettings(cfg.vault, r, h => h.path) })
            }
            const files = await vaultSemanticSearch(cfg.vault, query!, opts)
            if (!Array.isArray(files)) return Response.json(files)
            const asked = requestChannel(req)
            const shown = asked === 'owner' ? files : withoutSettings(cfg.vault, files, h => h.path)
            const chatChannel = asked === 'owner' ? (channel === 'daemon' ? 'daemon' : 'chat') : asked
            const chats =
                withChats === false
                    ? []
                    : await chatSemanticSearch(cfg.vault, query!, { k: kk, channel: chatChannel, deny })
            const merged = [
                ...shown.map(h => ({ ...h, kind: h.kind ?? 'note' })),
                ...(Array.isArray(chats)
                    ? chats.map(c => ({
                          path: `chat ${c.id}`,
                          score: c.score,
                          excerpt: c.excerpt,
                          kind: 'chat' as const,
                          date: c.date,
                          session: c.id,
                      }))
                    : []),
            ].sort((a, b) => b.score - a.score)
            return Response.json({ hits: kk ? merged.slice(0, kk) : merged })
        },

        // AI prompt-search fallback: re-rank keyword candidates with a one-shot Haiku turn when the
        // literal /search comes up empty for a natural-language question (searchPrompt.ts). Read-only
        // despite POST (like /search) — no cache-invalidate/SSE — so it lives in routes. Errors map to
        // AppError.statusCode: no-claude → 400 (shown inline), model failure → 500.
        'POST /search-prompt': async (req, __) => {
            const { query } = (await req.json()) as { query: string }
            try {
                const results = await promptSearch(cfg.vault, query)
                const denyEntries = await denyEntriesAfterRead(req)
                const shown = filterDocuments(results, denyEntries, r => r.path)
                return Response.json(requestChannel(req) === 'owner' ? shown : withoutSettings(cfg.vault, shown, r => r.path))
            } catch (e) {
                const status = e instanceof AppError ? e.statusCode : 500
                return new Response((e as Error).message, { status })
            }
        },

        // `bismuth ask` for an agent that cannot start an ai turn in its own sandbox (askRoute.ts). Read-only
        // despite POST. A dynamic import, as below.
        'POST /ask': async (req, __) => {
            const { askRoute } = await import('../askRoute')
            return askRoute(req, {
                vault: cfg.vault,
                deny: await denyEntriesAfterRead(req),
                channel: requestChannel(req),
                sameVault: v => realPathOf(v) === realPathOf(cfg.vault),
            })
        },

        // Ask ai about one note (findAi.ts): the query and the editor's text go to one headless turn on
        // chat.provider's backend, which answers ranges into that text; with `ask` (the find bar's
        // Enter on `no results ↵ ask`) it also answers the query as a question. Read-only. The note must be visible to the caller AND to
        // chat (a note hidden from ai never reaches a backend). A refusal names a `.md` path a note and
        // any other (a code or text file a preview asks about) a file. findAi is a dynamic import: the
        // iPad's in-process core has no child_process.
        'POST /find-ai': async (req, __) => {
            const body = (await req.json()) as { path?: string; query?: string; text?: string; ask?: boolean; vault?: unknown }
            if (typeof body.path !== 'string' || typeof body.query !== 'string' || typeof body.text !== 'string') {
                return error('path, query and text are required', 400)
            }
            try {
                if (typeof body.vault === 'string' && realPathOf(body.vault) !== realPathOf(cfg.vault))
                    return error('this app serves another vault', 409)
                const channel = requestChannel(req)
                const denied = readDenied(await denyEntriesForRequest(req), body.path)
                // an agent is not told a hidden file from one that is not there
                if (channel !== 'owner' && (denied || !existsSync(resolveInVault(cfg.vault, body.path))))
                    return error(`${body.path}: not found`, 404)
                if (denied) return error('forbidden', 403)
                const { findAi, findAiNoun } = await import('../findAi')
                const noun = findAiNoun(body.path)
                if (readDenied(await buildDenyPaths(cfg.vault, 'chat'), body.path)) {
                    return error(`this ${noun} is hidden from ai`, 403)
                }
                const chatProvider = await chatProviderOf(cfg.vault)
                const { holdFor } = await import('../askRoute')
                const hold = holdFor(cfg.vault, channel)
                return ok(
                    await findAi({ vault: cfg.vault, query: body.query, text: body.text, ask: body.ask === true, chatProvider, noun, ...(hold ? { hold } : {}) }),
                )
            } catch (e) {
                if (e instanceof AppError) return error(e.message, e.statusCode)
                return error((e as Error).message || 'ai find failed', 500)
            }
        },

        // List filesystem directory entries matching a partial path — backs autocomplete
        // for `scope:"fs"` settings, which name a path OUTSIDE the vault.
        // Read-only despite POST (the body carries the partial path), so it lives here.
        // Owner only: it names what is in any folder of the disk, hidden notes among them.
        'POST /list-dir': ownerOnly(ctx, async req => {
            const { path, only } = (await req.json()) as {
                path?: string
                only?: 'dir' | 'file'
            }
            return ok({ entries: await listFsPaths(path ?? '', only) })
        }),
    }
}

const isFolder = (abs: string): boolean => statSync(abs, { throwIfNoEntry: false })?.isDirectory() ?? false

export function vaultMutatingRoutes(
    ctx: RouteContext,
): Record<string, Handler> {
    const { graphCache, mutatingHandler, cfg, writeRefusedFor, requestChannel } = ctx

    /** What moving `from` to `to` writes: a folder whose rule, icon or property set goes along writes the
     *  settings too. */
    const movedPaths = (from: unknown, to: unknown): string[] => {
        const paths = [from, to] as string[]
        return moveWritesSettings(cfg.vault, paths[0], paths[1]) ? [...paths, SETTINGS_FILE] : paths
    }
    /** An agent never moves a folder that a rule hides from it, an empty one included: the rule would leave
     *  its path. */
    const refuseRuledFolder = async (req: Request, from: string, to: string): Promise<void> => {
        const channel = requestChannel(req)
        if (channel === 'owner') return
        const rules = await readFolderVisibilityResult(cfg.vault)
        const move = folderMove(cfg.vault, from, to)
        const inHidden = async () =>
            isFolder(join(cfg.vault, from)) && (await folderRestricted(cfg.vault, channel))(normalizeVaultRel(from))
        if (!rules.ok || holdsRuleFor({ folderVisibility: rules.map }, move, nameFoldFor(cfg.vault), channel) || (await inHidden()))
            throw new AppError('FORBIDDEN', 'forbidden', 403)
    }
    /** After a move that took a folder's rules along: as in /folder-visibility, open chats get a fresh deny
     *  list, and the client's immediate /tree refetch sees the folder's badge and icon. */
    const followRules = ({ rules }: Awaited<ReturnType<typeof moveEntrySynced>>): void => {
        if (!rules) return
        invalidateChatVisibility()
        ctx.appConfig = rules(ctx.appConfig as unknown as Record<string, unknown>) as unknown as typeof ctx.appConfig
    }
    /** How a move writes the links that follow it: as this route's own writes, and the person's at the app.
     *  A note the caller may not change keeps its links, and the answer does not name it. */
    const linkWrites = async (req: Request): Promise<MoveLinksOpts> => {
        const channel = requestChannel(req)
        return {
            skip: await writeRefusedFor(req, ctx.denyEntriesAfterRead),
            around: writingLinks(ctx, channel === 'owner'),
            agent: channel === 'owner' ? null : channel,
        }
    }
    return {
        // Vault-wide find-and-replace. Takes a git snapshot FIRST (the undo path),
        // then rewrites matched files. pathOf returns the scope path for a single-file
        // replace; for a vault-wide replace it returns undefined → full invalidation.
        'POST /replace': mutatingHandler(
            async req => {
                const { query, replacement, opts, scope } =
                    (await req.json()) as {
                        query: string
                        replacement: string
                        opts: {
                            caseSensitive: boolean
                            wholeWord: boolean
                            regex: boolean
                        }
                        scope: string
                    }
                try {
                    await commitVault(cfg.vault, snapshotMessage())
                    const result = await replaceInVault(
                        cfg.vault,
                        query,
                        replacement,
                        opts,
                        scope,
                        {
                            skip: await writeRefusedFor(req, ctx.denyEntriesAfterRead),
                            beforeWrite: files => requireInSnapshot(cfg.vault, files),
                        },
                    )
                    return Response.json(result)
                } catch (e) {
                    return new Response((e as Error).message, { status: 400 })
                }
            },
            b => (b.scope && b.scope !== 'vault' ? b.scope : undefined),
        ),

        'POST /move': mutatingHandler(
            async req => {
                const { from, to } = (await req.json()) as {
                    from: string
                    to: string
                }
                // Google sync state is keyed by base path: moveEntrySynced re-keys it with the
                // move under one sync lock. The bare legacy key is claimed only by the installed app.
                let links: MovedLinks
                try {
                    await refuseRuledFolder(req, from, to)
                    const { links: followed } = await moveWithLinks(
                        cfg.vault,
                        from,
                        to,
                        // the rules go along at once: a chat must not start on the old ones while links are written
                        async () => {
                            followRules(
                                await moveEntrySynced(cfg.vault, from, to, {
                                    claimLegacy: !!process.env.BISMUTH_APP_PATH,
                                }),
                            )
                            followHiddenNotes(cfg.vault, [from])
                        },
                        await linkWrites(req),
                    )
                    links = followed
                } catch (e) {
                    if (e instanceof SyncLocked)
                        throw new AppError('EBUSY', e.message, 409)
                    throw e
                }
                // Remap this path's cached layout seed id (or, for a renamed FOLDER, every id
                // under it) from `from` to `to` — without this, a rename cold-starts the next
                // layout build instead of warm-starting from the position the renamed node/
                // folder already had, which is most of why a rename's graph took ~11s to
                // settle instead of near-instant. See layout-cache.ts's renameLayoutIds for the
                // exact fromRel matching rule (file vs folder prefix).
                renameLayoutIds(cfg.vault, from, to)
                // Invalidate in the SAME synchronous step, not only later in mutatingHandler's
                // invalidate() (which first awaits classifyVault's reads): a graph build whose walk
                // read the tree before the move could otherwise reach attachLayout inside that gap and
                // lay out a pre-rename graph. Aborted here, a cancellable build never writes its seed;
                // a full settle is guarded by the epoch graphCache captured before its walk. The later
                // invalidate in applyDirty stays — it is what publishes the change.
                graphCache.invalidate()
                return ok({ links })
            },
            b => movedPaths(b.from, b.to),
            paths => paths.slice(0, 2),
        ),

        'POST /delete': mutatingHandler(
            async req => {
                const { path } = (await req.json()) as { path: string }
                // The Google sync state of a synced base rides into the trash with it (and back out
                // on restore), so the restored base keeps its events instead of duplicating them.
                try {
                    return ok(
                        await deleteEntrySynced(cfg.vault, path, {
                            claimLegacy: !!process.env.BISMUTH_APP_PATH,
                        }),
                    )
                } catch (e) {
                    if (e instanceof SyncLocked)
                        throw new AppError('EBUSY', e.message, 409)
                    throw e
                }
            },
            b => (themeEntryFollows(cfg.vault, b.path as string) ? [b.path as string, SETTINGS_FILE] : (b.path as string)),
            paths => paths.slice(0, 1),
        ),

        'POST /restore': mutatingHandler(
            async req => {
                const { trashPath, to } = (await req.json()) as {
                    trashPath: string
                    to: string
                }
                try {
                    await refuseRuledFolder(req, trashPath, to)
                    followRules(
                        await moveEntrySynced(cfg.vault, trashPath, to, {
                            claimLegacy: !!process.env.BISMUTH_APP_PATH,
                        }),
                    )
                } catch (e) {
                    if (e instanceof SyncLocked)
                        throw new AppError('EBUSY', e.message, 409)
                    throw e
                }
                return ok()
            },
            // both ends: what is in the trash was hidden by the folder it came from or by its own
            // frontmatter, and once the vault hides anything the walk closes what nothing shows was visible
            b => movedPaths(b.trashPath, b.to),
            paths => paths.slice(0, 2),
        ),

        // A PDF's highlights are annotations inside the PDF (core/src/pdfHighlightStore.ts). A PDF
        // Bismuth cannot rewrite answers 409 PDF_NOT_WRITABLE and nothing is written.
        'POST /pdf/highlights': mutatingHandler(
            async req => {
                const { path, edits, arranged, pages } = (await req.json()) as {
                    path: string
                    arranged?: string | null
                    pages?: string
                    edits: PdfHighlightEdits
                }
                const io = highlightIOFor(await getFileAccess(), cfg.vault)
                return Response.json(await besidePages(await getFileAccess(), cfg.vault, path, () => editPdfHighlights(io, path, edits, undefined, arranged, pages)))
            },
            b => b.path,
        ),

        'POST /pdf/highlights/migrate': mutatingHandler(
            async req => {
                const { path } = (await req.json()) as { path: string }
                const io = highlightIOFor(await getFileAccess(), cfg.vault)
                return Response.json(await besidePages(await getFileAccess(), cfg.vault, path, () => migrateSidecarHighlights(io, path)))
            },
            b =>
                typeof b.path === 'string'
                    ? [b.path, inkSidecarFor(b.path)]
                    : undefined,
        ),

        'POST /create': mutatingHandler(
            async req => {
                const { path, kind } = (await req.json()) as {
                    path: string
                    kind: 'file' | 'dir'
                }
                createEntry(cfg.vault, path, kind)
                return ok()
            },
            b => b.path,
        ),

        // Used by the Bases kanban drag-drop: flip a single frontmatter key on a note. A `type: base` note
        // still carrying a legacy `views:` list is flattened first, so a view key (column order, colours,
        // sort…) always lands at the top level. A path that does not exist is a 404, never a new note.
        'POST /set-property': mutatingHandler(
            async req => {
                const { path, key, value } = (await req.json()) as PropertyWrite
                await setProperty(cfg.vault, path, key, value, refuseHidden(ctx, req))
                // A file's `visibility:` edit re-gates open chats — but ONLY that key: /set-property is
                // also the Bases kanban drag-drop path, so invalidating on every property write would
                // needlessly respawn every chat on each kanban move.
                if (key === 'visibility') invalidateChatVisibility()
                return ok()
            },
            b => propertyFileOf(b.path) ?? undefined,
            undefined,
            { keysOf: b => [{ key: b.key, value: b.value }] },
        ),

        // Remove a single frontmatter key (e.g. resetting a note's icon to default).
        'POST /delete-property': mutatingHandler(
            async req => {
                const { path, key } = (await req.json()) as { path: string; key: string }
                await deleteProperty(cfg.vault, path, key, refuseHidden(ctx, req))
                if (key === 'visibility') invalidateChatVisibility() // clearing visibility re-gates open chats
                return ok()
            },
            b => propertyFileOf(b.path) ?? undefined,
            undefined,
            { keysOf: b => [{ key: b.key }] },
        ),

        // Batch frontmatter writes across (possibly many) notes in ONE request → ONE invalidation → ONE SSE
        // bump → ONE view refetch. The kanban drag-drop uses this so a reorder (which reindexes several
        // cards) doesn't fire a burst of /set-property calls, each of which would bump the version and
        // re-resolve the base — that storm remounts the whole card grid (flicker).
        'POST /set-properties': mutatingHandler(
            async req => {
                const { writes } = (await req.json()) as { writes?: PropertyWrite[] }
                const { skipped, failure } = await setProperties(cfg.vault, writes ?? [], refuseHidden(ctx, req))
                // before the throw: what was written stands
                if (writes?.some(w => w.key === 'visibility')) invalidateChatVisibility()
                if (failure) throw failure // the watcher announces what was written
                return ok({ skipped })
            },
            b =>
                Array.isArray(b.writes)
                    ? [...new Set((b.writes as PropertyWrite[]).map(w => propertyFileOf(w.path) ?? w.path))]
                    : undefined,
            undefined,
            { keysOf: (b, path) => (b.writes as PropertyWrite[]).filter(w => w.path === path).map(({ key, value }) => ({ key, value })) },
        ),

        'POST /folder-icon': ownerOnly(ctx, mutatingHandler(
            async req => {
                // Assign (or clear) an icon for a folder. Folders have no frontmatter, so
                // the mapping lives in settings.yaml and is overlaid onto /tree dir entries.
                const { path, icon } = (await req.json()) as {
                    path: string
                    icon?: string | null
                }
                if (typeof path !== 'string' || path.length === 0) {
                    return error('missing path', 400)
                }
                // Reject traversal / absolute paths — folder paths are vault-relative.
                const segments = path.split('/')
                if (
                    path.startsWith('/') ||
                    segments.some(s => s === '..' || s === '.')
                ) {
                    return error('invalid path', 400)
                }
                await setFolderIcon(cfg.vault, path, icon ?? '', { asAgent: false })
                // GET /tree overlays icons from the cached ctx.appConfig (no per-request .settings read),
                // and the watcher-driven loadAppConfig refresh lands a debounce (~250ms) AFTER this
                // mutation's SSE — patch the in-memory map synchronously so the client's immediate
                // refetch already sees the new icon instead of a stale flash.
                const icons = {
                    ...((ctx.appConfig.folderIcons as
                        Record<string, string> | undefined) ?? {}),
                }
                if (icon) icons[path] = icon
                else delete icons[path]
                ctx.appConfig = { ...ctx.appConfig, folderIcons: icons }
                return ok()
            },
            // settings.yaml change → invalidate broadly; pass its path so classifyVault
            // marks both graph & tree dirty (isSettingsPath), refreshing /tree.
            () => SETTINGS_FILE,
        )),

        'POST /file-theme': ownerOnly(ctx, mutatingHandler(
            async req => {
                // A theme of its own for a file that holds no properties (a sheet, a drawing, a code
                // file), or back to the app's (`theme` null). Any other file has its `theme` property.
                const { path, theme } = (await req.json()) as { path: string; theme?: string | null }
                if (typeof path !== 'string' || path.length === 0) return error('missing path', 400)
                if (path.startsWith('/') || path.split('/').some(s => s === '..' || s === '.' || s === ''))
                    return error('invalid path', 400)
                if (theme !== null && theme !== undefined && (typeof theme !== 'string' || !THEME_NAME_RE.test(theme)))
                    return error('invalid theme name', 400)
                await setFileTheme(cfg.vault, path, theme ?? null, { asAgent: false })
                return ok()
            },
            () => SETTINGS_FILE,
        )),

        'POST /folder-visibility': ownerOnly(ctx, mutatingHandler(
            async req => {
                // Assign (or clear) AI visibility for a folder. Folders have no frontmatter, so
                // the mapping lives in settings.yaml and is overlaid onto /tree file+dir entries
                // (core/src/visibility.ts resolveVisibility/resolveFolderVisibility).
                const { path, visibility } = (await req.json()) as {
                    path: string
                    visibility?: string | null
                }
                if (typeof path !== 'string' || path.length === 0) {
                    return error('missing path', 400)
                }
                // Reject traversal / absolute paths — folder paths are vault-relative.
                const segments = path.split('/')
                if (
                    path.startsWith('/') ||
                    segments.some(s => s === '..' || s === '.')
                ) {
                    return error('invalid path', 400)
                }
                if (
                    visibility !== 'chat-only' &&
                    visibility !== 'hidden' &&
                    visibility !== null &&
                    visibility !== undefined
                ) {
                    return error('invalid visibility', 400)
                }
                // The in-memory config and badge change only once the write has landed: a broken .settings
                // throws, and a "hidden" badge would then stand for a rule that was never written. Normalize the
                // key to match setFolderVisibility's own write.
                const folderKey = (p: string) => p.replace(/\/+$/, '').replace(/\/{2,}/g, '/')
                const key = folderKey(path)
                // A rule written as `Private` names `private/` on a disk that opens one as the other,
                // so setting or clearing the folder replaces it too.
                const current =
                    (ctx.appConfig.folderVisibility as Record<string, Visibility> | undefined) ?? {}
                const sameFolder = Object.keys(current).filter(k => k !== key && isSameFolder(cfg.vault, folderKey(k), key))
                await setFolderVisibility(cfg.vault, path, visibility ?? null, { asAgent: false })
                // A folder-visibility change re-gates every open chat: flag live sessions so their next
                // turn respawns query() with a fresh deny list (managedSettings/sandbox are spawn-fixed).
                invalidateChatVisibility()
                // Same synchronous ctx.appConfig patch as /folder-icon: GET /tree overlays visibility
                // from the cached ctx.appConfig, and the watcher-driven loadAppConfig refresh lands a
                // debounce (~250ms) AFTER this mutation's SSE — patch in-memory so the client's
                // immediate refetch already sees the new value instead of a stale flash.
                const visibilities = {
                    ...((ctx.appConfig.folderVisibility as
                        Record<string, Visibility> | undefined) ?? {}),
                }
                for (const k of sameFolder) delete visibilities[k]
                if (visibility) visibilities[key] = visibility
                else delete visibilities[key]
                ctx.appConfig = {
                    ...ctx.appConfig,
                    folderVisibility: visibilities,
                }
                return ok()
            },
            // settings.yaml change → invalidate broadly; pass its path so classifyVault
            // marks both graph & tree dirty (isSettingsPath), refreshing /tree.
            () => SETTINGS_FILE,
        )),
    }
}
