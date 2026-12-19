// In-process backend — the no-HTTP "server" for iPad/iOS, where the Bun
// HTTP server can't run. It reuses the exact same logic modules the HTTP server
// does (engine, bases, search, tasks, srs, frontmatter), but instead of
// Bun.serve it exposes `dispatch(method, path, body)` that the WebView calls
// directly (see app/src/mobile/inProcessTransport.ts). All vault IO goes through
// the active FileAccess (a tauri-plugin-fs impl on iOS), so nothing here statically
// imports Bun/node:fs.
//
// COVERED: the read path (graph, tree, file, meta, base, rows, tasks, cards,
// search, settings, themes) and content-only writes (file, set/delete-property,
// row update/delete, tasks/toggle, cards/review, replace). NOT YET COVERED
// (throw NOT_SUPPORTED): structural fs ops (create/move/delete/restore),
// folder-icon + set-setting + mods/switch (settings.yaml writer), mods/fetch (no server), asset upload, backup/git,
// open-folder — these need FileAccess extended with create/move/delete + a
// settings writer, tracked as the next increment. Also NOT_SUPPORTED: the doctor
// (GET /doctor, POST /doctor/fix — it works on the machine home) and every
// /daemon/* write (cron/process toggle, cron run, cron/process create, cron/process
// delete) and POST /status-bar/trust (it writes the machine trust store) — the HTTP server owner-gates these (they mutate the shared daemon
// machine dir, not the vault, and CORS is `*`), and the in-process transport has no
// notion of an owner channel at all, so it refuses them outright rather than
// silently running unauthenticated.
import { buildGraph } from './engine'
import { attachLayout, computeViewLayouts } from './layout-cache'
import { getFileAccess } from './fileAccess'
import { holdNote } from './noteWriteLock'
import { besidePages, settlePagesFor } from './pdfPagesSave'
import { approveTranscriptCheck, checkPageFile, editCompanion, markTranscript, readStoredTranscript, transcribe, type TranscribeRequest } from './transcribe'
import { writeTranscriptPage } from './transcript'
import {
    editPdfHighlights,
    highlightIOFor,
    readStoredPdfHighlights,
    migrateSidecarHighlights,
} from './pdfHighlightStore'
import { companionPathFor, inkSidecarFor, isEpubPath } from './fileKinds'
import {
    parseFrontmatter,
} from './frontmatter'
import { parseBaseFile } from './bases/parse'
import { setBaseConfigKey, deleteBaseConfigKey } from './bases/baseFile'
import { resolveSource } from './bases/source'
import { upsertRow, upsertRows, deleteRow, reorderRow } from './bases/rowOps'
import { collectVaultTasks, applyTaskToggle } from './tasks'
import {
    collectDecks,
    dueCards,
    collectCards,
    noteCards,
    applyReview,
} from './srs/cards'
import { applyReviewToRow, scheduleFieldsFrom } from './srs/reviewRow'
import { DEFAULT_SRS, type SrsConfig } from './srs/scheduler'
import { buildVaultRows } from './basesData'
import { searchVault } from './search'
import { replaceInVault } from './replace'
import { todayISO } from './dates'
import { fileBasename } from './pathUtils'
import { listMods, readModFile, recordFault } from './mods/modStore'
import { FAULTS_FILE } from './mods/types'
import { parse as parseYaml } from 'yaml'
import { AppError } from './error'
import { acceptLinkFix, linksBase, undoLinkFix } from './linkFix/service'
import { LINK_FIXES_FILE, setIgnored } from './linkFix/store'
import { normalizeStatusBar } from './statusBarItems'
import { evaluateStatusBar, countTree } from './statusBarEval'
import { DEFAULTS as SETTINGS_DEFAULTS } from './schema/settingsSchema'
import { serializeSettingsFromText } from './settingsSerialize'
import { loadSchemaSet } from './schema/namedSchemas'
import { THEMES_DIR } from './theme/customTheme'
import { themesFeedFromFiles } from './theme/themeFeed'
import type { SourceSpec } from './bases/types'
import { isReviewResponse, type ReviewResponse } from './srs/types'

export interface LocalBackendConfig {
    vault: string
    memory?: string
}

export type HttpMethod = 'GET' | 'POST' | 'PUT'

/** A change listener (replaces SSE). Fires after any mutating dispatch. */
export type ChangeListener = (evt: { version: number; paths: string[] }) => void

/** A vault-relative epub path, or a throw: the epub routes read only `.epub` files, never outside the vault. */
function epubPath(path: string): string {
    if (!isEpubPath(path) || path.startsWith('/') || path.split('/').includes('..'))
        throw new AppError('EINVAL', 'path must be an epub', 400)
    return path
}

export function createLocalBackend(cfg: LocalBackendConfig) {
    const { vault, memory } = cfg
    let version = 0
    const listeners = new Set<ChangeListener>()

    // Lazy graph cache mirroring the HTTP server's behavior: rebuild on next read
    // after a mutation invalidates it. Tree/rows rebuild per call (cheap enough for
    // a first cut; lazy indexing is a documented follow-up for big vaults).
    let graph: Awaited<ReturnType<typeof buildGraph>> | null = null

    async function getGraph() {
        if (!graph)
            graph = await attachLayout(await buildGraph(vault, memory), vault)
        return graph
    }

    function emit(paths: string[]) {
        version++
        graph = null // structural-or-content change: rebuild graph lazily
        for (const cb of listeners) cb({ version, paths })
    }

    const fa = () => getFileAccess()

    /** Read a note, or null if it doesn't exist (parity with the server's exists() guard). */
    async function readOrNull(rel: string): Promise<string | null> {
        try {
            return await (await fa()).readNote(vault, rel)
        } catch {
            return null
        }
    }

    /** A note's text, '' only when there is none: one that cannot be read throws, so nothing is written over it. */
    async function readNoteOrEmpty(rel: string): Promise<string> {
        const access = await fa()
        return access.readNote(vault, rel).catch(async e => {
            if ((await access.statNote(vault, rel)) === null) return ''
            throw e
        })
    }

    /** `<vault>/.themes/*.yaml` through FileAccess (never throws: no dir = no custom themes). */
    async function loadThemesFeed() {
        const names = await (await fa()).listDir(vault, THEMES_DIR)
        return themesFeedFromFiles(names, readOrNull)
    }

    /** The vault's own `srs` settings over the defaults; a missing or broken `.settings` is the defaults. */
    async function srsConfig(): Promise<SrsConfig> {
        try {
            const merged = serializeSettingsFromText(
                await readOrNull('.settings'),
                [],
            ) as { srs?: Partial<SrsConfig> }
            return { ...DEFAULT_SRS, ...merged.srs }
        } catch {
            return DEFAULT_SRS
        }
    }

    function notSupported(route: string): never {
        throw new AppError(
            'EINVAL',
            `${route} is not supported by the in-process backend yet`,
            501,
        )
    }

    /** Dispatch an api call (method + path + parsed JSON body) to its handler,
     *  returning the plain data (NOT a Response). Query params are parsed from `path`. */
    async function dispatch(
        method: HttpMethod,
        path: string,
        body?: unknown,
    ): Promise<unknown> {
        const url = new URL(path, 'http://local')
        const route = `${method} ${url.pathname}`
        const q = (name: string) => url.searchParams.get(name) ?? ''
        const b = (body ?? {}) as Record<string, any>
        const access = await fa()

        switch (route) {
            // ---- reads ----
            case 'GET /version':
                return { version }
            case 'GET /graph':
                return getGraph()
            case 'GET /graph/views': {
                const g = await getGraph()
                const views = await computeViewLayouts(g, vault)
                g.views = views
                return views
            }
            case 'GET /tree':
                return access.listTree(vault)
            case 'GET /vault-data':
                return buildVaultRows(vault)
            case 'GET /config':
                return { vault, memory: memory ?? null }
            case 'GET /settings': {
                // Same pure merge the desktop server runs (settingsSerialize.ts), fed from FileAccess:
                // the stored `.settings` over DEFAULTS, so appearance.theme / .tokens / every other
                // saved key reaches the app. A missing or unparseable file degrades to defaults.
                try {
                    return serializeSettingsFromText(
                        await readOrNull('.settings'),
                        (await loadThemesFeed()).themes.map(t => t.name),
                    )
                } catch {
                    return SETTINGS_DEFAULTS
                }
            }
            case 'GET /themes':
                return loadThemesFeed()
            case 'GET /status-bar': {
                // parses .settings itself: readSettings is bound to Bun fs, which mobile lacks
                const raw = await readOrNull('.settings')
                let statusBar: unknown
                if (raw !== null) {
                    try {
                        statusBar = (parseYaml(raw) as Record<string, unknown> | null)
                            ?.statusBar
                    } catch {
                        statusBar = undefined
                    }
                }
                return {
                    segments: await evaluateStatusBar(normalizeStatusBar(statusBar), {
                        root: vault,
                        // no agents run here, so nothing is hidden from ai
                        aiDeny: async () => [],
                        countFiles: async () => countTree(await access.listTree(vault)),
                        run: async () => ({ error: 'shell segments are desktop-only' }),
                        isTrusted: () => true,
                    }),
                }
            }
            case 'GET /schema':
                return { properties: {} }
            case 'GET /property-schemas': {
                const raw = await readOrNull('.settings')
                let data: Record<string, unknown> | null = null
                if (raw !== null) {
                    try {
                        data = parseYaml(raw) as Record<string, unknown> | null
                    } catch {
                        data = null
                    }
                }
                return loadSchemaSet(data)
            }
            case 'GET /templates':
                return [] // listTemplates needs a dir walk — follow-up
            case 'GET /file': {
                const p = q('path')
                await settlePagesFor(await fa(), vault, p)
                try {
                    return await (await fa()).readNote(vault, p)
                } catch (e) {
                    // absent = empty body; present-but-unreadable must fail, or a
                    // caller treats it as a blank doc and autosave overwrites it
                    if ((await (await fa()).statNote(vault, p)) === null)
                        return ''
                    throw e
                }
            }
            case 'GET /meta': {
                const text = (await readOrNull(q('path'))) ?? ''
                return parseFrontmatter(text).data
            }
            case 'GET /base': {
                const file = q('file')
                const text = await readOrNull(file)
                if (text === null)
                    throw new AppError('ENOENT', 'not found', 404)
                return parseBaseFile(text, {
                    name: fileBasename(file),
                    path: file,
                })
            }
            case 'GET /tasks':
                return collectVaultTasks(vault)
            case 'GET /cards/decks':
                return collectDecks(vault, todayISO())
            case 'GET /cards/all':
                return collectCards(vault)
            case 'GET /cards/note':
                return noteCards(vault, q('path'))
            case 'GET /cards/due':
                return dueCards(
                    vault,
                    todayISO(),
                    url.searchParams.get('deck') ?? undefined,
                )

            // ---- reads via POST (body carries args) ----
            case 'POST /rows':
                return resolveSource(b.spec as SourceSpec, {
                    root: vault,
                    today: todayISO(),
                    // no agents run here, so nothing is hidden from ai
                    aiDeny: async () => [],
                })
            case 'POST /search':
                return searchVault(vault, b.query as string, b.opts, {
                    snippetLimit: b.snippetLimit,
                    path: b.path,
                })

            // ---- content-only writes ----
            case 'PUT /file': {
                // checked and written as one step, like the server's PUT /file
                const conflict = await besidePages(access, vault, b.path, () => holdNote(vault, b.path, async () => {
                    const current = b.baseText === undefined ? undefined : (await readNoteOrEmpty(b.path))
                    if (current !== b.baseText) return { conflict: true, current }
                    await access.writeNote(vault, b.path, b.contents)
                }))
                if (conflict) return conflict
                emit([b.path])
                return 'ok'
            }
            case 'POST /set-property': {
                await holdNote(vault, b.path, async () => {
                    const raw = await readOrNull(b.path)
                    if (raw === null)
                        throw new AppError('ENOENT', 'note not found', 404)
                    const next = setBaseConfigKey(b.path, raw, b.key, b.value)
                    await access.writeNote(vault, b.path, next)
                })
                emit([b.path])
                return 'ok'
            }
            case 'POST /set-properties': {
                // Batches per-note like server.ts's handler: fold every write to the same
                // path into one read-modify-write, skip a note that vanished rather than
                // failing the whole batch, emit each written path once.
                const writes = (b.writes ?? []) as Array<{
                    path: string
                    key: string
                    value: unknown
                }>
                const byPath = new Map<
                    string,
                    Array<{ key: string; value: unknown }>
                >()
                for (const w of writes) {
                    const list = byPath.get(w.path) ?? []
                    list.push({ key: w.key, value: w.value })
                    byPath.set(w.path, list)
                }
                const written: string[] = []
                const skipped: string[] = []
                for (const [path, ops] of byPath) {
                    // one hold per note, never one around the batch
                    await holdNote(vault, path, async () => {
                        const raw = await readOrNull(path)
                        if (raw === null) {
                            skipped.push(path) // vanished: reported, not fatal to the batch
                            return
                        }
                        let next = raw
                        for (const op of ops)
                            next = setBaseConfigKey(path, next, op.key, op.value)
                        await access.writeNote(vault, path, next)
                        written.push(path)
                    })
                }
                emit(written)
                return { skipped }
            }
            case 'POST /delete-property': {
                await holdNote(vault, b.path, async () => {
                    const raw = await readOrNull(b.path)
                    if (raw === null)
                        throw new AppError('ENOENT', 'note not found', 404)
                    const next = deleteBaseConfigKey(b.path, raw, b.key)
                    await access.writeNote(vault, b.path, next)
                })
                emit([b.path])
                return 'ok'
            }
            case 'POST /row/update': {
                // A MISSING index is not an append. A caller building this body from a row
                // with no write-back handle (Row.index) simply leaves the key out, and
                // `b.index ?? null` used to turn that into an append — silently DUPLICATING
                // the row the user was editing instead of updating it. Only an explicit null
                // means append. Same guard as `POST /row/update` in server.ts: this is the
                // same write path over a different transport, and on iPad it is the ONLY
                // one. It lives here rather than in `upsertRow` because only the dispatch
                // boundary can tell an omitted key from a deliberate null.
                if (
                    b.index !== null &&
                    (typeof b.index !== 'number' || !Number.isInteger(b.index))
                )
                    throw new AppError(
                        'EINVAL',
                        `row index must be an integer or null to append, got ${JSON.stringify(b.index)}`,
                        400,
                    )
                await holdNote(vault, b.file, async () => {
                    const text = (await readOrNull(b.file)) ?? ''
                    const name = fileBasename(b.file)
                    await access.writeNote(
                        vault,
                        b.file,
                        upsertRow(
                            text,
                            { name, path: b.file },
                            b.index ?? null,
                            b.note,
                        ),
                    )
                })
                emit([b.file])
                return 'ok'
            }
            case 'POST /rows/update': {
                // Same missing-key hazard as /row/update, batched: this is the row analogue
                // of /set-properties on the in-process transport, for the same reason server.ts
                // has one — a kanban drop is inherently a batch of row writes and looping the
                // single-row case would rewrite the file once per row.
                if (!Array.isArray(b.updates))
                    throw new AppError(
                        'EINVAL',
                        'updates must be an array',
                        400,
                    )
                for (const u of b.updates)
                    if (
                        u.index !== null &&
                        (typeof u.index !== 'number' ||
                            !Number.isInteger(u.index))
                    )
                        throw new AppError(
                            'EINVAL',
                            `row index must be an integer or null to append, got ${JSON.stringify(u.index)}`,
                            400,
                        )
                await holdNote(vault, b.file, async () => {
                    const text = (await readOrNull(b.file)) ?? ''
                    const name = fileBasename(b.file)
                    await access.writeNote(
                        vault,
                        b.file,
                        upsertRows(
                            text,
                            { name, path: b.file },
                            b.updates.map(
                                (u: {
                                    index?: number | null
                                    note: Record<string, unknown>
                                }) => ({
                                    index: u.index ?? null,
                                    note: u.note,
                                }),
                            ),
                        ),
                    )
                })
                emit([b.file])
                return 'ok'
            }
            case 'POST /row/delete': {
                // Same missing-key hazard as /row/update, and worse: deleteRow's bounds check
                // `index < 0 || index >= rows.length` is FALSE for undefined (every
                // comparison with NaN is false), so it fell through to
                // `rows.splice(undefined, 1)` — which coerces to `splice(0, 1)` and removed
                // the FIRST row whichever one the user actually meant.
                if (typeof b.index !== 'number' || !Number.isInteger(b.index))
                    throw new AppError(
                        'EINVAL',
                        `row index must be an integer, got ${JSON.stringify(b.index)}`,
                        400,
                    )
                await holdNote(vault, b.file, async () => {
                    const text = await readOrNull(b.file)
                    if (text === null)
                        throw new AppError('ENOENT', 'note not found', 404)
                    const name = fileBasename(b.file)
                    await access.writeNote(
                        vault,
                        b.file,
                        deleteRow(text, { name, path: b.file }, b.index),
                    )
                })
                emit([b.file])
                return 'ok'
            }
            case 'POST /row/reorder': {
                await holdNote(vault, b.file, async () => {
                    const text = await readOrNull(b.file)
                    if (text === null)
                        throw new AppError('ENOENT', 'note not found', 404)
                    const name = fileBasename(b.file)
                    await access.writeNote(
                        vault,
                        b.file,
                        reorderRow(text, { name, path: b.file }, b.from, b.to),
                    )
                })
                emit([b.file])
                return 'ok'
            }
            case 'POST /tasks/toggle': {
                await holdNote(vault, b.path, async () => {
                    const content = await readOrNull(b.path)
                    if (content === null)
                        throw new AppError('ENOENT', 'note not found', 404)
                    await access.writeNote(
                        vault,
                        b.path,
                        applyTaskToggle(content, b.line, b.status, todayISO()),
                    )
                })
                emit([b.path])
                return 'ok'
            }
            case 'POST /cards/review': {
                if (!isReviewResponse(b.response))
                    throw new AppError(
                        'EINVAL',
                        'response must be one of again | hard | good | easy',
                        400,
                    )
                const srs = await srsConfig()
                if (b.file != null && b.index != null) {
                    await holdNote(vault, b.file, async () => {
                        const text = await readOrNull(b.file)
                        if (text === null)
                            throw new AppError('ENOENT', 'note not found', 404)
                        const name = fileBasename(b.file)
                        const { rows } = parseBaseFile(text, { name, path: b.file })
                        const row = rows[b.index]
                        if (!row)
                            throw new AppError(
                                'EINVAL',
                                `row not found: ${b.file}#${b.index}`,
                                400,
                            )
                        const note = applyReviewToRow(
                            row.note,
                            b.response as ReviewResponse,
                            todayISO(),
                            srs,
                            scheduleFieldsFrom(b),
                        )
                        await access.writeNote(
                            vault,
                            b.file,
                            upsertRow(text, { name, path: b.file }, b.index, note),
                        )
                    })
                    emit([b.file])
                    return 'ok'
                }
                if (!b.id) throw new AppError('EINVAL', 'missing cardId', 400)
                await applyReview(
                    vault,
                    b.id,
                    b.response as ReviewResponse,
                    todayISO(),
                    b.question,
                    srs,
                )
                emit([])
                return 'ok'
            }
            case 'POST /replace': {
                const result = await replaceInVault(
                    vault,
                    b.query,
                    b.replacement,
                    b.opts,
                    b.scope,
                )
                emit(b.scope && b.scope !== 'vault' ? [b.scope] : [])
                return result
            }

            case 'GET /pdf/highlights': {
                await settlePagesFor(await fa(), vault, q('path'))
                const io = highlightIOFor(await fa(), vault)
                const read = await readStoredPdfHighlights(io, q('path'))
                if (!read) throw new AppError('ENOENT', 'pdf not found', 404)
                return read
            }
            case 'POST /pdf/highlights': {
                const io = highlightIOFor(await fa(), vault)
                const result = await besidePages(await fa(), vault, b.path, () => editPdfHighlights(io, b.path, b.edits, undefined, b.arranged, b.pages))
                emit([b.path])
                return result
            }
            case 'POST /pdf/highlights/migrate': {
                const io = highlightIOFor(await fa(), vault)
                const result = await besidePages(await fa(), vault, b.path, () => migrateSidecarHighlights(io, b.path))
                if (result.moved) emit([b.path, inkSidecarFor(b.path)])
                return result
            }

            // ---- structural ops: not in this increment (need FileAccess create/move/
            // delete + a settings.yaml writer + binary asset IO) ----
            case 'GET /transcript':
                return readStoredTranscript(vault, q('file'))
            case 'POST /transcript/mark': {
                // Emit after the write: emit bumps the version and notifies synchronously.
                const r = await markTranscript(vault, b as Parameters<typeof markTranscript>[1])
                emit([r.companion])
                return r
            }
            case 'POST /transcript/check': {
                const r = await approveTranscriptCheck(vault, b as Parameters<typeof approveTranscriptCheck>[1])
                emit([r.companion])
                return r
            }
            case 'POST /transcript/page': {
                const kind = checkPageFile(b.file)
                if (!Number.isInteger(b.page) || b.page < 1)
                    throw new AppError('EINVAL', 'page must be a positive integer', 400)
                if (typeof b.text !== 'string') throw new AppError('EINVAL', 'text must be a string', 400)
                await editCompanion(vault, b.file, () => writeTranscriptPage(vault, companionPathFor(b.file), b.page, b.text, kind), b.arranged)
                emit([companionPathFor(b.file)])
                return { ok: true }
            }
            case 'GET /pdf/pages': {
                const { pdfPageCount } = await import('./pdfPages')
                return pdfPageCount(vault, q('path'))
            }
            case 'POST /pdf/pages': {
                // pdf-lib is pure JS, so the rewrite runs here as it does on the desktop; only a HEIC
                // image needs the desktop converter and answers 415.
                const { rewritePdfPages } = await import('./pdfPages')
                const r = await rewritePdfPages(vault, b.file, b.order, { with: b.with, expect: b.expect })
                emit([b.file, inkSidecarFor(b.file), companionPathFor(b.file)])
                return r
            }
            case 'POST /pdf/merge/plan':
                // the pages are drawn with pdf.js and a native canvas, which the iPad's core has not
                throw new AppError('MERGE_UNAVAILABLE', 'merging a newer version needs the desktop app', 503)
            // no plan ever runs here, so there is nothing to report or stop
            case 'POST /pdf/merge/progress':
                return { done: 0, total: 0 }
            case 'POST /pdf/merge/stop':
                return { ok: true }
            // ---- epubs: read from the zip with pure JS (fflate), so the iPad serves them like the desktop ----
            case 'GET /epub/info': {
                const path = epubPath(q('path'))
                const { readEpub } = await import('./epub')
                const book = readEpub(await (await fa()).readBinary(vault, path))
                return { title: book.title, chapters: book.chapters.map(c => ({ index: c.index, title: c.title })) }
            }
            // The whole book's bytes, for the mobile transport to cut chapter images out of: a sync
            // `src` URL cannot wait on an async read, so the transport holds the bytes (see epubEntry).
            case 'GET /epub/bytes':
                return (await fa()).readBinary(vault, epubPath(q('path')))
            case 'GET /epub/resource': {
                const bytes = await (await fa()).readBinary(vault, epubPath(q('path')))
                const { epubEntry } = await import('./epub')
                const found = epubEntry(bytes, q('entry'))
                if (!found || !found.mime.startsWith('image/'))
                    throw new AppError('ENOENT', 'entry not found', 404)
                return found
            }
            // ---- personal mods: listing, a mod's own files and fault reports work in-process; switching
            // needs a .settings writer and fetch needs a server, so both answer 501 below ----
            case 'GET /mods':
                return listMods(vault)
            case 'GET /mods/file':
                return readModFile(vault, q('id'), q('path'))
            case 'POST /mods/fault': {
                if (
                    typeof b.id !== 'string' ||
                    (b.kind !== 'threw' && b.kind !== 'hung') ||
                    typeof b.message !== 'string' ||
                    typeof b.during !== 'string'
                )
                    throw new AppError('EINVAL', 'id, kind, message and during are required', 400)
                // Recorded without a settings write: the fault latches the mod off, since a mod loads
                // only with no fault recorded.
                const entry = await recordFault(vault, b.id, {
                    kind: b.kind,
                    message: b.message,
                    during: b.during,
                })
                emit([FAULTS_FILE])
                return entry
            }
            case 'GET /transcribe/job':
                return null
            case 'POST /transcribe/job': {
                // An epub's text is read from its chapters in one pass: nothing to wait on, so the job
                // answers already done.
                if (checkPageFile(b.file) !== 'epub')
                    throw new AppError('VISION_UNAVAILABLE', 'transcription needs the desktop app', 503)
                const startedAt = Date.now()
                const r = await transcribe(vault, b as TranscribeRequest)
                emit([r.companion])
                return {
                    file: b.file,
                    state: 'done',
                    pages: r.pages.map(p => ({ page: p.page, status: 'done', engine: 'epub' })),
                    startedAt,
                    mathPending: [],
                }
            }
            case 'POST /transcribe/job/cancel':
            case 'POST /transcribe/job/math':
                throw new AppError('VISION_UNAVAILABLE', 'transcription needs the desktop app', 503)
            case 'POST /transcribe': {
                if (checkPageFile(b.file) === 'epub') {
                    const r = await transcribe(vault, b as TranscribeRequest)
                    emit([r.companion])
                    return r
                }
                // The ai transcriber runs an agent backend, a child process the iPad cannot start.
                if ((b as { engine?: unknown }).engine === 'ai')
                    throw new AppError('AI_UNAVAILABLE', 'ai transcription needs the desktop app', 503)
                // Marker is a local program the iPad cannot run either.
                if ((b as { engine?: unknown }).engine === 'marker')
                    throw new AppError('MARKER_UNAVAILABLE', 'marker runs only on the desktop', 503)
                throw new AppError(
                    'VISION_UNAVAILABLE',
                    'on-device text recognition needs the mac app',
                    503,
                )
            }
            // Marker is a desktop program: the iPad never has it and cannot install it.
            case 'GET /transcribe/setup':
            case 'POST /transcribe/setup':
                return {
                    installed: false,
                    missing: ['marker_single', 'llama-server'],
                    job: { state: 'failed', step: 'uv', error: 'the math reader runs only on the desktop' },
                }
            case 'POST /transcript/lines':
                throw new AppError(
                    'VISION_UNAVAILABLE',
                    'on-device text recognition needs the mac app',
                    503,
                )
            // ---- link fixes: edits to a saved note, checked before they are written ----
            case 'POST /links/accept': {
                if (typeof b.id !== 'string' || typeof b.path !== 'string' || typeof b.fix?.kind !== 'string')
                    throw new AppError('EINVAL', 'id, path and fix are required', 400)
                const r = await acceptLinkFix(vault, { id: b.id, path: b.path, fix: b.fix })
                emit([r.undo.path])
                return r
            }
            case 'POST /links/ignore':
                if (typeof b.id !== 'string' || typeof b.ignored !== 'boolean')
                    throw new AppError('EINVAL', 'id and ignored are required', 400)
                await setIgnored(vault, b.id, b.ignored)
                // the path is what makes an open `links` view refetch: a change with no paths does not
                emit([LINK_FIXES_FILE])
                return {}
            case 'POST /links/undo': {
                const u = b.undo
                if (!u || typeof u.path !== 'string') throw new AppError('EINVAL', 'undo is not an undo', 400)
                // a created note goes to the trash, which this backend has none of
                await undoLinkFix(vault, u, {
                    trash: async () => notSupported('POST /links/undo of a created note'),
                })
                emit([u.path])
                return {}
            }
            case 'POST /links/base': {
                const r = await linksBase(vault)
                if (r.created) emit([r.path])
                return r
            }
            case 'POST /links/suggest':
                // no ai runs here; the app hides `suggest fixes` where none does
                throw new AppError('AI_UNAVAILABLE', 'suggesting link fixes needs the desktop app', 503)
            case 'POST /move':
            case 'POST /delete':
            case 'POST /restore':
            case 'POST /create':
            case 'POST /set-setting':
            case 'POST /mods/switch':
            case 'POST /mods/fetch':
            case 'POST /folder-icon':
            case 'POST /daily-note':
            case 'POST /clip':
            case 'POST /backup':
            case 'POST /open-folder':
            case 'POST /status-bar/trust':
            // ---- the doctor inspects (and deletes under) the machine home, which iOS has no view of ----
            case 'GET /doctor':
            case 'POST /doctor/fix':
            // ---- daemon writes: owner-gated on the HTTP server; this transport has no
            // owner-channel concept at all, so refuse rather than run unauthenticated ----
            case 'POST /daemon/cron/toggle':
            case 'POST /daemon/cron/run':
            case 'POST /daemon/process/toggle':
            case 'POST /daemon/cron/delete':
            case 'POST /daemon/process/delete':
            case 'POST /daemon/logs/delete':
                return notSupported(route)
            case 'POST /import/anki':
                throw new AppError('EINVAL', 'importing an anki deck needs the desktop app', 501)

            default:
                throw new AppError(
                    'ENOENT',
                    `no in-process handler for ${route}`,
                    404,
                )
        }
    }

    return {
        dispatch,
        /** Subscribe to change events; returns an unsubscribe fn. */
        subscribe(cb: ChangeListener): () => void {
            listeners.add(cb)
            return () => listeners.delete(cb)
        },
        getVersion: () => version,
    }
}

export type LocalBackend = ReturnType<typeof createLocalBackend>
