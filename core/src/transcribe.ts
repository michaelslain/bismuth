// core/src/transcribe.ts
// Transcribe one image or pdf into its companion note. Shared by POST /transcribe and `bismuth
// transcribe` (which agents reach through bismuth_cli), so both run the same checks and write.
//
// The iPad runs core in-process, with no node:child_process: the engines are reached through
// dynamic import() only, so this file loads there, and a missing engine answers 503.
import { AppError } from './error'
import { companionPathFor, inkSidecarFor, isEpubPath, isImagePath, isPdfPath } from './fileKinds'
import { arrangedIn } from './drawing/model'
import { getFileAccess } from './fileAccess'
import { holdNote } from './noteWriteLock'
import { mutateFrontmatter, parseFrontmatter } from './frontmatter'
import { emptyPageChecks, onDeviceChecks, type ScoredLine } from './transcriptChecks'
import {
    readTranscript,
    writeApprovedCheck,
    writeTranscript,
    type TranscriptCheck,
    type PageFileKind,
    type PageText,
    type TranscribeEngine,
    type TranscriptEngine,
    withCompanion,
} from './transcript'
import { pagesFingerprint, sha } from './pdfFingerprint'
import { readOrNull, settlePagesFor } from './pdfPagesSave'
import { DEFAULTS } from './schema/settingsSchema'
import { addMarks, marksOnPage, removeMarks } from './bookMarks'
import type { TextLine } from './visionOcr'
import { looksLikeMath } from './mathDetect'
import type { TranscribePageState } from './transcribeJobTypes'

/** What auto does with a page that looks like math: re-read it with marker (`careful`), re-read it
 *  with ai (`ai`) or keep the fast read (`fast`). */
export type MathChoice = 'careful' | 'fast' | 'ai'

export type TranscribeRequest = {
    file: string
    engine?: TranscribeEngine
    pages?: number[]
    book?: string
    onlyMissing?: boolean
    /** auto only; the `transcription.math` setting when omitted, where `ask` reads as `careful` unless
     *  the run has an `onMath` listener (a background job), which then asks mid-run. */
    math?: MathChoice
}

/** What a run reports and obeys beyond its request: the hooks a background job or `--progress` uses. */
export type TranscribeOpts = {
    mark?: (paths: string[]) => void
    settings?: TranscriptionSettings
    /** Abort stops the run: at once for marker, after the page in hand for on-device and ai. Rejects CANCELLED. */
    signal?: AbortSignal
    /** Present: the run goes page by page and reports every page state change (queued, reading, done, failed). */
    onPage?: (p: TranscribePageState) => void
    /** The same reports from a run that still reads as a whole and stores its text once, at the end. */
    onRead?: (p: TranscribePageState) => void
    /** With `onRead`: hand the on-device and ai engines a page at a time, so the reports move page by page.
     *  It costs the engine a start for every page. */
    eachPage?: boolean
    /** auto with `math` at `ask`: the math pages read fast and still waiting for a choice, whenever the list changes. */
    onMath?: (pages: number[]) => void
    /** auto with `math` at `ask`: the choice made so far, consulted after every page. */
    mathChoice?: () => MathChoice | undefined
    /** The math reader is not installed, so math pages went to ai. */
    onMarkerMissing?: () => void
}

export type TranscribeResult = {
    ok: true
    companion: string
    engine: TranscriptEngine
    pages: { page: number; chars: number }[]
    skipped?: true
    /** `auto` only: pages re-read after on-device, by marker (math) or ai (read poorly or not at all). */
    escalated?: number[]
    /** `auto` only: pages that look like math and still hold the on-device text. */
    math?: number[]
    /** `auto` only: why marker could not re-read the math pages (they went to ai instead). */
    markerSkipped?: string
    /** `auto` only: why pages stayed on-device text (ai was needed and could not run). */
    aiSkipped?: string
}

/** `auto` re-runs a page with ai when on-device confidence (0..1) is below this, or the text is blank. */
export const AUTO_AI_BELOW = 0.5

/** The `transcription` settings section as the transcriber reads it. */
export type TranscriptionSettings = {
    auto: boolean
    engine: TranscribeEngine
    math: 'ask' | MathChoice
    provider: string
    model: string
    /** `chat.provider`, which a `provider` of `auto` follows. */
    chatProvider?: unknown
}

export type RecognizedText = PageText & { confidence?: number; lines?: ScoredLine[] }

/** An on-device page as stored: its text, and a check for every line the fitted rule flags. */
function onDevicePage(rec: RecognizedText): PageText {
    const checks = onDeviceChecks(rec.lines)
    return checks.length ? { page: rec.page, text: rec.text, checks } : { page: rec.page, text: rec.text }
}

/** A math reader page as stored: flagged whole when it came back empty for a page with writing. */
function markerPage(page: number, text: string, onDeviceLines: number): PageText {
    const checks = emptyPageChecks(text, onDeviceLines)
    return checks.length ? { page, text, checks } : { page, text }
}
/** `vault`: the vault the pages come from, whose `localModel` the ai engine runs on. */
export type AiTarget = { vault: string; provider: string; model?: string; chatProvider?: unknown }

/** `arranged` (a PDF only): the mark of the page order the text is in, null for a PDF never rearranged. An
 *  edit of one page sends it back, so one made on an older order is refused (`editCompanion`). */
export type StoredTranscript = { engine?: TranscriptEngine; at?: string; pages: PageText[]; arranged?: string | null }

/** What each engine does with an absolute file path. Tests swap these; production loads the real ones. */
export type TranscribeEngines = {
    /** `inkSure` as in visionOcr.ts's `recognizePages`. */
    onDevice: (abs: string, kind: 'image' | 'pdf', pages?: number[], inkSure?: number) => Promise<RecognizedText[]>
    ai: (abs: string, kind: 'image' | 'pdf', pages: number[] | undefined, target: AiTarget) => Promise<PageText[]>
    marker: (abs: string, kind: 'image' | 'pdf', pages?: number[], signal?: AbortSignal) => Promise<PageText[]>
    lines: (abs: string, pages?: number[]) => Promise<{ page: number; lines: TextLine[] }[]>
}

let override: Partial<TranscribeEngines> | null = null

/** Test seam: replace any of the engines for the process; null restores the real ones. */
export function setTranscribeEngines(engines: Partial<TranscribeEngines> | null): void {
    override = engines
}

const unavailable = (what: string) => new AppError('VISION_UNAVAILABLE', what, 503)

type VisionModule = {
    recognizePages: (abs: string, opts?: { pages?: number[]; inkSure?: number }) => Promise<RecognizedText[]>
    recognizeLines: (abs: string, opts?: { pages?: number[] }) => Promise<{ page: number; lines: TextLine[] }[]>
    renderPages: (abs: string, outDir: string, opts?: { pages?: number[] }) => Promise<{ page: number; path: string }[]>
}

async function loadVision(): Promise<VisionModule> {
    try {
        return (await import('./visionOcr')) as unknown as VisionModule
    } catch {
        throw unavailable('on-device text recognition needs the mac app')
    }
}

export type AiPageDeps = {
    aiTranscribe: (images: { page: number; path: string }[], target: AiTarget) => Promise<PageText[]>
    renderPages: (abs: string, outDir: string, opts?: { pages?: number[] }) => Promise<{ page: number; path: string }[]>
}

/** Render the pages to capped PNGs in a temp folder and send those to ai. An image the helper cannot
 *  render goes as the file itself only when it is already a png, jpeg, gif or webp; a pdf never does. */
export async function aiOnRenderedPages(
    abs: string,
    kind: 'image' | 'pdf',
    pages: number[] | undefined,
    target: AiTarget,
    deps: AiPageDeps,
): Promise<PageText[]> {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'bismuth-pages-'))
    try {
        let images: { page: number; path: string }[]
        try {
            images = await deps.renderPages(abs, dir, { pages: kind === 'pdf' ? pages : undefined })
        } catch (e) {
            if (kind === 'pdf' || !/\.(png|jpe?g|gif|webp)$/i.test(abs)) throw e
            images = [{ page: 1, path: abs }]
        }
        return await deps.aiTranscribe(images, target)
    } finally {
        await rm(dir, { recursive: true, force: true })
    }
}

type AiModule = {
    aiTranscribe: AiPageDeps['aiTranscribe']
    refuseHiddenPage: (root: string, file: string) => Promise<void>
}
let loadAi: (() => Promise<AiModule>) | undefined

/** Desktop entry points register the ai transcriber with a literal import(), so a compiled
 *  binary embeds it; the iPad's in-process core registers none and answers AI_UNAVAILABLE.
 *  `undefined` clears it (tests). */
export function registerAiTranscriber(load: (() => Promise<AiModule>) | undefined): void {
    loadAi = load
}

const realEngines: TranscribeEngines = {
    onDevice: async (abs, _kind, pages, inkSure) => (await loadVision()).recognizePages(abs, { pages, inkSure }),
    lines: async (abs, pages) => (await loadVision()).recognizeLines(abs, { pages }),
    marker: async (abs, _kind, pages, signal) => {
        let mod: {
            markerPageTexts: (abs: string, pages?: number[], signal?: AbortSignal) => Promise<PageText[]>
        }
        try {
            mod = await import('./marker')
        } catch {
            throw new AppError('MARKER_UNAVAILABLE', 'marker runs only on the desktop', 503)
        }
        try {
            return await mod.markerPageTexts(abs, pages, signal)
        } catch (e) {
            // requireTool's ENOENT names the install command; the caller decides whether to fall back.
            if (e instanceof Error && (e as { code?: string }).code === 'ENOENT')
                throw new AppError('MARKER_UNAVAILABLE', e.message, 503)
            throw e
        }
    },
    ai: async (abs, kind, pages, target) => {
        if (!loadAi) throw new AppError('AI_UNAVAILABLE', 'ai transcription is not available here', 503)
        const mod = await loadAi()
        return aiOnRenderedPages(abs, kind, pages, target, {
            aiTranscribe: mod.aiTranscribe,
            renderPages: async (file, dir, opts) => (await loadVision()).renderPages(file, dir, opts),
        })
    },
}

function engineFor<K extends keyof TranscribeEngines>(engine: K): TranscribeEngines[K] {
    return (override?.[engine] ?? realEngines[engine]) as TranscribeEngines[K]
}

/** Pages of one vault file through the ai engine, refused for a file hidden from ai. */
async function readWithAi(
    root: string,
    file: string,
    ...page: Parameters<TranscribeEngines['ai']>
): Promise<PageText[]> {
    if (loadAi) await (await loadAi()).refuseHiddenPage(root, file)
    return engineFor('ai')(...page)
}

/** The ai engine as the vault's `transcription` settings name it. */
const aiTarget = (root: string, settings: TranscriptionSettings): AiTarget => ({
    vault: root,
    provider: settings.provider,
    ...(settings.model ? { model: settings.model } : {}),
    chatProvider: settings.chatProvider,
})

/** One picture of the ink on vault file `file`, read by one engine. `picture` is an absolute path outside
 *  the vault; `ai` refuses a file hidden from ai. */
export async function readInkPicture(
    root: string,
    file: string,
    picture: string,
    engine: 'on-device' | 'ai',
    settings: TranscriptionSettings,
): Promise<{ text: string; confidence?: number }> {
    const [page] =
        engine === 'ai'
            ? await readWithAi(root, file, picture, 'image', undefined, aiTarget(root, settings))
            : await engineFor('onDevice')(picture, 'image', undefined, AUTO_AI_BELOW)
    const confidence = (page as RecognizedText | undefined)?.confidence
    return { text: page?.text.trim() ?? '', ...(confidence === undefined ? {} : { confidence }) }
}

/** A vault-relative page path, or a throw: no traversal, no absolute path, an image, a pdf or an epub. */
export function checkPageFile(file: unknown): PageFileKind {
    if (typeof file !== 'string' || file === '' || file.startsWith('/') || file.split('/').includes('..'))
        throw new AppError('EINVAL', 'file must be a vault-relative path', 400)
    if (isImagePath(file)) return 'image'
    if (isPdfPath(file)) return 'pdf'
    if (isEpubPath(file)) return 'epub'
    throw new AppError('UNSUPPORTED_FILE', `only images, PDFs and epubs can be transcribed: ${file}`, 422)
}

const ENGINE_NAMES: readonly string[] = ['auto', 'on-device', 'marker', 'ai']
const MATH_NAMES: readonly string[] = ['ask', 'careful', 'fast', 'ai']

/** The vault's `transcription` settings over the schema defaults. Loads the settings reader on demand,
 *  because it is bound to Bun, which the iPad's in-process core lacks. */
export async function readTranscriptionSettings(root: string): Promise<TranscriptionSettings> {
    const d = (DEFAULTS as unknown as { transcription: Omit<TranscriptionSettings, 'chatProvider'> }).transcription
    let data: Record<string, unknown> = {}
    try {
        const { readSettings } = await import('./settings')
        data = (await readSettings(root))?.data ?? {}
    } catch {
        // no settings reader here: the defaults stand
    }
    const t = (data.transcription ?? {}) as Record<string, unknown>
    const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback)
    const engine = str(t.engine, d.engine)
    const math = str(t.math, d.math)
    return {
        auto: typeof t.auto === 'boolean' ? t.auto : d.auto,
        engine: (ENGINE_NAMES.includes(engine) ? engine : d.engine) as TranscribeEngine,
        math: (MATH_NAMES.includes(math) ? math : d.math) as TranscriptionSettings['math'],
        provider: str(t.provider, d.provider),
        model: str(t.model, d.model),
        chatProvider: (data.chat as { provider?: unknown } | undefined)?.provider,
    }
}

/** A transcript is stamped into the companion's frontmatter, so a companion whose frontmatter does
 *  not parse is refused before any page is read. */
async function checkCompanion(root: string, companion: string): Promise<void> {
    const current = await (await getFileAccess()).readNote(root, companion).catch(() => '')
    try {
        mutateFrontmatter(current, () => ({ keep: true, result: current }))
    } catch (e) {
        if (!(e instanceof AppError)) throw e
        throw new AppError(e.code, `${companion}: ${e.message}`, e.statusCode)
    }
}

export async function transcribe(
    root: string,
    req: TranscribeRequest,
    opts: TranscribeOpts = {},
): Promise<TranscribeResult> {
    const kind = checkPageFile(req.file)
    if (req.engine !== undefined && !ENGINE_NAMES.includes(req.engine))
        throw new AppError('EINVAL', 'engine must be auto, on-device, marker or ai', 400)
    if (req.math !== undefined && req.math !== 'careful' && req.math !== 'fast' && req.math !== 'ai')
        throw new AppError('EINVAL', 'math must be careful, fast or ai', 400)
    const settings = opts.settings ?? (await readTranscriptionSettings(root))
    const requested: TranscribeEngine = req.engine ?? settings.engine
    const target = aiTarget(root, settings)
    const files = await getFileAccess()
    if (!(await files.statNote(root, req.file))) throw new AppError('ENOENT', `no such file: ${req.file}`, 404)
    const companion = companionPathFor(req.file)
    await checkCompanion(root, companion)
    if (kind === 'epub') return transcribeEpub(root, req, companion, opts)
    if (req.onlyMissing && !opts.onPage && kind === 'image') {
        const current = await files.readNote(root, companion).catch(() => '')
        if (current && parseFrontmatter(current).data.transcribed)
            return { ok: true, companion, engine: requested === 'auto' ? 'on-device' : requested, skipped: true, pages: [] }
    }
    const abs = `${root.replace(/\/+$/, '')}/${req.file}`
    throwIfCancelled(opts.signal)
    if (opts.onPage) {
        const pager = createPager(root, req, opts, { kind, abs, companion, target, settings, requested })
        return pager.run()
    }
    const stillThere = samePages(root, req.file)
    // `onlyMissing` on a PDF: only the pages with no stored text are read and replaced
    let wanted = req.pages
    if (req.onlyMissing && kind === 'pdf') {
        const current = await files.readNote(root, companion).catch(() => '')
        if (readTranscript(current).some(p => p.text.trim())) {
            const all = req.pages?.length ? req.pages : await pdfPageNumbers(root, req.file)
            wanted = await pagesWithoutText(root, companion, all)
            if (!wanted.length)
                return { ok: true, companion, engine: requested === 'auto' ? 'on-device' : requested, skipped: true, pages: [] }
        }
    }
    const read = await reader(kind, opts, async () => (wanted?.length ? wanted : kind === 'pdf' ? pdfPageNumbers(root, req.file) : [1]))
    const ai = (only?: number[]) => readWithAi(root, req.file, abs, kind, only, target)
    let pages: PageText[]
    let engine: TranscriptEngine
    let auto: AutoRun | undefined
    if (requested === 'ai') {
        engine = 'ai'
        pages = await read('ai', wanted, ai)
    } else if (requested === 'marker') {
        engine = 'marker'
        pages = await read('marker', wanted, only => engineFor('marker')(abs, kind, only, opts.signal))
        throwIfCancelled(opts.signal)
    } else if (requested === 'on-device') {
        engine = 'on-device'
        pages = (await read('on-device', wanted, only => engineFor('onDevice')(abs, kind, only))).map(onDevicePage)
    } else {
        const chosen = req.math ?? settings.math
        const math: MathChoice = chosen === 'fast' || chosen === 'ai' ? chosen : 'careful'
        auto = await transcribeAuto(abs, kind, wanted, ai, math, read, opts.signal)
        pages = auto.pages
        engine = auto.engine
    }
    // A run limited to some pages replaces only those pages; the rest of the stored transcript stays.
    await editCompanion(root, req.file, async () => {
        await stillThere()
        let out = pages
        if (wanted?.length) {
            const prev = readTranscript(await files.readNote(root, companion).catch(() => ''))
            const got = new Set(pages.map(p => p.page))
            out = [...prev.filter(p => !got.has(p.page)), ...pages].sort((a, b) => a.page - b.page)
        }
        await writeTranscript(root, companion, out, engine, kind, { book: req.book, mark: opts.mark })
    })
    return {
        ok: true,
        companion,
        engine,
        pages: pages.map(p => ({ page: p.page, chars: p.text.length })),
        ...(auto?.escalated.length ? { escalated: auto.escalated } : {}),
        ...(auto?.math.length ? { math: auto.math } : {}),
        ...(auto?.markerSkipped ? { markerSkipped: auto.markerSkipped } : {}),
        ...(auto?.aiSkipped ? { aiSkipped: auto.aiSkipped } : {}),
    }
}

/** An epub's text is read straight from its chapters: no engine, no math choice, nothing to wait on.
 *  The engine asked for is ignored; `pages` limits the run to those chapters. */
async function transcribeEpub(
    root: string,
    req: TranscribeRequest,
    companion: string,
    opts: TranscribeOpts,
): Promise<TranscribeResult> {
    const files = await getFileAccess()
    throwIfCancelled(opts.signal)
    const { epubChapterTexts } = await import('./epub')
    const all = epubChapterTexts(await files.readBinary(root, req.file))
    // the merge reads the stored transcript, so no other edit of it may run between that read and the write
    return editCompanion(root, req.file, async () => {
        let wanted = req.pages?.length ? new Set(req.pages) : null
        if (req.onlyMissing) {
            // A chapter that already has text is never rewritten (its marks live there): only the empty ones are read.
            const current = await files.readNote(root, companion).catch(() => '')
            if (current && parseFrontmatter(current).data.transcribed) {
                const have = new Set(readTranscript(current).filter(p => p.text.trim()).map(p => p.page))
                const missing = all.filter(p => p.text.trim() && !have.has(p.page) && (!wanted || wanted.has(p.page)))
                if (!missing.length) return { ok: true as const, companion, engine: 'epub' as const, skipped: true as const, pages: [] }
                wanted = new Set(missing.map(p => p.page))
            }
        }
        const pages = wanted ? all.filter(p => wanted.has(p.page)) : all
        let out = pages
        if (wanted) {
            const prev = readTranscript(await files.readNote(root, companion).catch(() => ''))
            const got = new Set(pages.map(p => p.page))
            out = [...prev.filter(p => !got.has(p.page)), ...pages].sort((a, b) => a.page - b.page)
        }
        await writeTranscript(root, companion, out, 'epub', 'epub', { book: req.book, mark: opts.mark })
        return { ok: true as const, companion, engine: 'epub' as const, pages: pages.map(p => ({ page: p.page, chars: p.text.length })) }
    })
}

/** Runs one engine over `only` (all pages when undefined) and says how far it is. */
type Reader = <T extends PageText>(
    engine: TranscriptEngine,
    only: number[] | undefined,
    run: (only?: number[]) => Promise<T[]>,
    /** whether another engine reads the page again, so it does not count as done yet */
    again?: (page: T) => boolean,
) => Promise<T[]>

/** The engines of a run that stores its text once, reporting to `opts.onRead` when it is given. Marker always
 *  takes its pages in one go: loading its models is most of its time. */
async function reader(kind: 'image' | 'pdf', opts: TranscribeOpts, listPages: () => Promise<number[]>): Promise<Reader> {
    const { onRead, eachPage, signal } = opts
    // a PDF whose pages cannot be counted is read all the same, and its engine says what is wrong
    const all = onRead && (await listPages().catch(() => undefined))
    if (!onRead || !all) return (_engine, only, run) => run(only)
    const say = (pages: number[], status: TranscribePageState['status'], engine?: TranscriptEngine) =>
        pages.forEach(page => onRead({ page, status, ...(engine ? { engine } : {}) }))
    say(all, 'queued')
    return async (engine, only, run, again) => {
        const list = only ?? all
        const go = async (pages: number[], ask: number[] | undefined) => {
            say(pages, 'reading', engine)
            const got = await run(ask)
            const more = new Set(again ? got.filter(again).map(p => p.page) : [])
            say(pages.filter(n => more.has(n)), 'queued')
            say(pages.filter(n => !more.has(n)), 'done', engine)
            return got
        }
        if (!eachPage || engine === 'marker' || kind === 'image') return go(list, only)
        const out: Awaited<ReturnType<typeof go>> = []
        // a page named twice is read once, as an engine given the whole list does
        for (const n of [...new Set(list)].sort((a, b) => a - b)) {
            throwIfCancelled(signal)
            out.push(...(await go([n], [n])))
        }
        return out
    }
}

type AutoRun = {
    pages: PageText[]
    engine: TranscriptEngine
    escalated: number[]
    math: number[]
    markerSkipped?: string
    aiSkipped?: string
}

function throwIfCancelled(signal?: AbortSignal): void {
    if (signal?.aborted) throw new AppError('CANCELLED', 'transcribe cancelled', 499)
}

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** On-device first. A page that looks like math goes to marker when `math` is careful (ai where
 *  marker cannot run) and to ai when `math` is ai; any other page read below AUTO_AI_BELOW, or blank, goes to ai. A failed
 *  re-read keeps the on-device text and says why. With no on-device helper, every page goes to
 *  marker, then ai. */
async function transcribeAuto(
    abs: string,
    kind: 'image' | 'pdf',
    wanted: number[] | undefined,
    ai: (pages?: number[]) => Promise<PageText[]>,
    math: MathChoice,
    readBy: Reader,
    signal?: AbortSignal,
): Promise<AutoRun> {
    const marker = (only?: number[]) => engineFor('marker')(abs, kind, only, signal)
    const isHard = (p: RecognizedText) => p.text.trim() === '' || (p.confidence !== undefined && p.confidence < AUTO_AI_BELOW)
    let read: RecognizedText[]
    try {
        read = await readBy(
            'on-device',
            wanted,
            only => engineFor('onDevice')(abs, kind, only),
            p => (looksLikeMath(p.text) ? math !== 'fast' : isHard(p)),
        )
    } catch (e) {
        if (!(e instanceof AppError) || e.code !== 'VISION_UNAVAILABLE') throw e
        try {
            const pages = await readBy('marker', wanted, marker)
            return { pages, engine: 'marker', escalated: pages.map(p => p.page), math: [] }
        } catch (m) {
            if (!(m instanceof AppError) || m.code !== 'MARKER_UNAVAILABLE') throw m
            const pages = await readBy('ai', wanted, ai)
            return { pages, engine: 'ai', escalated: pages.map(p => p.page), math: [] }
        }
    }
    const mathPages = read.filter(p => looksLikeMath(p.text)).map(p => p.page)
    const hard = read
        .filter(p => !mathPages.includes(p.page))
        .filter(isHard)
        .map(p => p.page)
    const redone = new Map<number, { page: PageText; by: 'marker' | 'ai' }>()
    const linesOn = (n: number) => read.find(p => p.page === n)?.lines?.length ?? 0
    let markerSkipped: string | undefined
    let aiSkipped: string | undefined
    if (math === 'careful' && mathPages.length) {
        try {
            for (const p of await readBy('marker', mathPages, marker))
                if (mathPages.includes(p.page)) redone.set(p.page, { page: markerPage(p.page, p.text, linesOn(p.page)), by: 'marker' })
        } catch (e) {
            throwIfCancelled(signal)
            markerSkipped = why(e)
        }
        for (const n of mathPages) if (!redone.has(n)) hard.push(n)
    } else if (math === 'ai') hard.push(...mathPages)
    if (hard.length) {
        try {
            for (const p of await readBy('ai', hard, ai))
                if (hard.includes(p.page)) redone.set(p.page, { page: p, by: 'ai' })
        } catch (e) {
            aiSkipped = why(e)
        }
    }
    const by = [...redone.values()].map(r => r.by)
    return {
        pages: read.map(r => redone.get(r.page)?.page ?? onDevicePage(r)),
        engine: by.includes('ai') ? 'ai' : by.includes('marker') ? 'marker' : 'on-device',
        escalated: read.map(p => p.page).filter(n => redone.has(n)),
        math: mathPages.filter(n => !redone.has(n)),
        ...(markerSkipped ? { markerSkipped } : {}),
        ...(aiSkipped ? { aiSkipped } : {}),
    }
}

/** The mark the last rearrangement of a PDF's pages left in its sidecar; null when there was none. Throws when
 *  the sidecar is there but cannot be read: that is not "never rearranged". */
async function arrangedOf(root: string, file: string): Promise<string | null> {
    const files = await getFileAccess()
    return arrangedIn(await readOrNull(files, root, inkSidecarFor(file)))
}

/** A read-modify-write of `file`'s companion note: a save of its pages that was cut short is finished
 *  first, then `fn` waits its turn. With `arranged` (the `StoredTranscript.arranged` an edit was made on)
 *  it is refused once a PDF's pages were rearranged, since the edit names a page by number. */
export async function editCompanion<T>(root: string, file: string, fn: () => Promise<T>, arranged?: string | null): Promise<T> {
    await settlePagesFor(await getFileAccess(), root, file)
    return withCompanion(companionPathFor(file), async () => {
        if (arranged !== undefined && isPdfPath(file) && arranged !== (await arrangedOf(root, file)))
            throw new AppError('PDF_CHANGED', `the pages of ${file} were rearranged, so nothing was written to its text`, 409)
        return fn()
    })
}

/** The transcript stored in a page file's companion; `{ pages: [] }` when there is none. */
export async function readStoredTranscript(root: string, file: string): Promise<StoredTranscript> {
    checkPageFile(file)
    const files = await getFileAccess()
    await settlePagesFor(files, root, file)
    // the order before the text, with a save that began in between waited for: the order is then never newer
    // than the text, so an edit of text that has moved is refused, never written to another page
    const order = isPdfPath(file) ? { arranged: await arrangedOf(root, file).catch(() => null) } : {}
    await settlePagesFor(files, root, file)
    const md = await files.readNote(root, companionPathFor(file)).catch(() => '')
    const pages = readTranscript(md)
    if (pages.length === 0) return { ...order, pages: [] }
    const { data } = parseFrontmatter(md)
    const engine = data.transcribed === 'on-device' || data.transcribed === 'marker' || data.transcribed === 'ai' || data.transcribed === 'epub' ? data.transcribed : undefined
    const at = data.transcribedAt instanceof Date ? data.transcribedAt.toISOString() : typeof data.transcribedAt === 'string' ? data.transcribedAt : undefined
    return { ...(engine ? { engine } : {}), ...(at ? { at } : {}), ...order, pages }
}

/** `arranged`: the page order the page number is of (`StoredTranscript.arranged`); absent, it is not checked. */
export type MarkRequest = { file: string; page?: number; add?: string[]; remove?: string[]; arranged?: string | null }

/** Mark or unmark quotes in one page's transcript and write the companion back. */
export async function markTranscript(
    root: string,
    req: MarkRequest,
    opts: { mark?: (paths: string[]) => void } = {},
): Promise<{ ok: true; companion: string; marks: string[] }> {
    checkPageFile(req.file)
    const page = req.page ?? 1
    if (!Number.isInteger(page) || page < 1) throw new AppError('EINVAL', 'page must be a positive integer', 400)
    const strings = (v: unknown): string[] | null =>
        v === undefined ? [] : Array.isArray(v) && v.every(q => typeof q === 'string') ? (v as string[]) : null
    const add = strings(req.add)
    const remove = strings(req.remove)
    if (!add || !remove) throw new AppError('EINVAL', 'add and remove must be lists of strings', 400)
    const files = await getFileAccess()
    const companion = companionPathFor(req.file)
    return editCompanion(root, req.file, () => holdNote(root, companion, async () => {
        const current = await files.readNote(root, companion).catch(() => '')
        if (readTranscript(current).length === 0) throw new AppError('ENOENT', `no transcript for ${req.file}`, 404)
        const next = addMarks(removeMarks(current, page, remove), page, add)
        if (next !== current) {
            opts.mark?.([companion])
            await files.writeNote(root, companion, next)
        }
        return { ok: true as const, companion, marks: marksOnPage(next, page) }
    }), req.arranged)
}

export type ApproveCheckRequest = { file: string; page?: number; line?: string; arranged?: string | null }

/** Clear one review check on a page: the line whose text matches `line`, or the whole-page check when
 *  `line` is empty. The text is left as it is. Answers the page's checks still standing. */
export async function approveTranscriptCheck(
    root: string,
    req: ApproveCheckRequest,
    opts: { mark?: (paths: string[]) => void } = {},
): Promise<{ ok: true; companion: string; checks: TranscriptCheck[] }> {
    const kind = checkPageFile(req.file)
    const page = req.page ?? 1
    if (!Number.isInteger(page) || page < 1) throw new AppError('EINVAL', 'page must be a positive integer', 400)
    if (req.line !== undefined && typeof req.line !== 'string') throw new AppError('EINVAL', 'line must be a string', 400)
    const files = await getFileAccess()
    if (!(await files.statNote(root, req.file))) throw new AppError('ENOENT', `no such file: ${req.file}`, 404)
    const companion = companionPathFor(req.file)
    const checks = await editCompanion(root, req.file, () =>
        writeApprovedCheck(root, companion, page, req.line ?? '', kind, { mark: opts.mark }),
        req.arranged,
    )
    return { ok: true, companion, checks }
}

/** Recognise a page file again with line boxes. Nothing is stored. */
export async function transcriptLines(
    root: string,
    req: { file: string; pages?: number[] },
): Promise<{ pages: { page: number; lines: TextLine[] }[] }> {
    if (checkPageFile(req.file) === 'epub')
        throw new AppError('UNSUPPORTED_FILE', `an epub has no page pictures to find lines on: ${req.file}`, 422)
    const files = await getFileAccess()
    if (!(await files.statNote(root, req.file))) throw new AppError('ENOENT', `no such file: ${req.file}`, 404)
    const abs = `${root.replace(/\/+$/, '')}/${req.file}`
    return { pages: await engineFor('lines')(abs, req.pages) }
}

/** Asks whether a PDF still has the pages it had when this was made, or an image is still the same picture:
 *  text read from them is stored by path and page number, and would land on another page, or in the note of
 *  another file put at the path since. Reads the file again only once it changed. */
function samePages(root: string, file: string): () => Promise<void> {
    const read = async () => {
        const files = await getFileAccess()
        const stat = await files.statNote(root, file)
        const key = stat && `${stat.mtimeMs} ${stat.size}`
        const pages = async () => {
            const bytes = stat && (await files.readBinary(root, file).catch(() => null))
            if (!bytes) return null
            return isPdfPath(file) ? pagesFingerprint(bytes, file).catch(() => null) : sha(bytes)
        }
        return { key, pages }
    }
    let seen: string | null
    const before = read().then(async r => {
        seen = r.key
        return r.pages()
    })
    return async () => {
        const was = await before
        const now = await read()
        if (now.key === seen) return
        if ((await now.pages()) !== was)
            throw new AppError(
                'PDF_CHANGED',
                isPdfPath(file)
                    ? `the pages of ${file} changed while they were being read; transcribe it again`
                    : `${file} changed while it was being read; transcribe it again`,
                409,
            )
        seen = now.key
    }
}

type PagerCtx = {
    kind: 'image' | 'pdf'
    abs: string
    companion: string
    target: AiTarget
    settings: TranscriptionSettings
    requested: TranscribeEngine
}

const isUnavailable = (e: unknown) =>
    e instanceof AppError && (e.code === 'VISION_UNAVAILABLE' || e.code === 'AI_UNAVAILABLE')

/** Every page number of a PDF. */
async function pdfPageNumbers(root: string, file: string): Promise<number[]> {
    const { pdfPageCount } = await import('./pdfPages')
    const count = (await pdfPageCount(root, file)).pages
    return Array.from({ length: count }, (_, i) => i + 1)
}

/** `pages` minus those the companion already holds text for (what `onlyMissing` means for a PDF). */
export async function pagesWithoutText(root: string, companion: string, pages: number[]): Promise<number[]> {
    const have = new Set(
        readTranscript(await (await getFileAccess()).readNote(root, companion).catch(() => ''))
            .filter(p => p.text.trim())
            .map(p => p.page),
    )
    return pages.filter(n => !have.has(n))
}

/** The page-by-page runner behind a background job and `--progress`: reports every page state
 *  change through `opts.onPage` and writes each finished page to the companion before the next one
 *  starts, so the stored transcript always shows the pages done so far. */
function createPager(root: string, req: TranscribeRequest, opts: TranscribeOpts, ctx: PagerCtx) {
    const { kind, abs, companion, target, settings } = ctx
    const states = new Map<number, TranscribePageState>()
    const started = new Map<number, number>()
    const texts = new Map<number, string>()
    let lastEngine: TranscriptEngine = 'on-device'
    const redoneBy = new Set<TranscriptEngine>()
    let markerSkipped: string | undefined
    let aiSkipped: string | undefined
    const escalated = new Set<number>()
    let askPending: number[] = []
    /** Set once the PDF's pages changed: no later page can be stored either, so the run ends. */
    let moved: unknown
    const check = () => {
        throwIfCancelled(opts.signal)
        if (moved) throw moved
    }
    const stillThere = samePages(root, req.file)

    const emit = (page: number, patch: Partial<TranscribePageState>) => {
        const prev: TranscribePageState = states.get(page) ?? { page, status: 'queued' }
        const next: TranscribePageState = { ...prev, ...patch }
        if (patch.status === 'reading') {
            started.set(page, Date.now())
            delete next.error
        }
        if (patch.status === 'done') next.ms = Date.now() - (started.get(page) ?? Date.now())
        states.set(page, next)
        opts.onPage?.({ ...next })
    }

    /** Store one page's text now: read the stored transcript, replace the page, write it back. */
    const save = async (got: PageText, engine: TranscriptEngine) => {
        const { page, text } = got
        check()
        const files = await getFileAccess()
        await editCompanion(root, req.file, async () => {
            await stillThere().catch(e => {
                moved = e
                throw e
            })
            const prev = readTranscript(await files.readNote(root, companion).catch(() => ''))
            const merged = [...prev.filter(p => p.page !== page), got].sort((a, b) => a.page - b.page)
            await writeTranscript(root, companion, merged, engine, kind, { book: req.book, mark: opts.mark })
        })
        texts.set(page, text)
        lastEngine = engine
    }

    const readOnDevice = async (n: number): Promise<RecognizedText> => {
        const r = await engineFor('onDevice')(abs, kind, kind === 'pdf' ? [n] : undefined)
        return r.find(p => p.page === n) ?? r[0] ?? { page: n, text: '' }
    }
    const readAi = async (n: number): Promise<PageText> => {
        const r = await readWithAi(root, req.file, abs, kind, kind === 'pdf' ? [n] : undefined, target)
        const got = r.find(p => p.page === n) ?? r[0]
        return got ? { ...got, page: n } : { page: n, text: '' }
    }
    /** How many lines the on-device pass found on each page this run read, for the math reader's empty-page check. */
    const onDeviceLines = new Map<number, number>()

    /** One page by ai: done on success; on failure the page keeps `fallback` text when it has some. */
    const aiPage = async (n: number, hadText: boolean): Promise<void> => {
        emit(n, { status: 'reading', engine: 'ai' })
        try {
            const got = await readAi(n)
            check()
            await save(got, 'ai')
            redoneBy.add('ai')
            escalated.add(n)
            emit(n, { status: 'done', engine: 'ai' })
        } catch (e) {
            check()
            if (!hadText) {
                emit(n, { status: 'failed', error: why(e) })
                if (isUnavailable(e)) throw e
                return
            }
            aiSkipped = why(e)
            emit(n, { status: 'done', engine: 'on-device' })
        }
    }

    /** Re-read pages with the math reader as one batch (ai page by page where it cannot run), or
     *  with ai page by page when `viaAi`. */
    const rereadMath = async (pages: number[], viaAi = false): Promise<void> => {
        if (!pages.length) return
        if (viaAi) {
            for (const n of pages) await aiPage(n, texts.has(n))
            return
        }
        for (const n of pages) emit(n, { status: 'reading', engine: 'marker' })
        const got = new Map<number, string>()
        try {
            for (const p of await engineFor('marker')(abs, kind, pages, opts.signal))
                if (pages.includes(p.page)) got.set(p.page, p.text)
            check()
        } catch (e) {
            check()
            markerSkipped = why(e)
            if (e instanceof AppError && e.code === 'MARKER_UNAVAILABLE') opts.onMarkerMissing?.()
        }
        for (const n of pages) {
            if (!got.has(n)) continue
            await save(markerPage(n, got.get(n)!, onDeviceLines.get(n) ?? 0), 'marker')
            redoneBy.add('marker')
            escalated.add(n)
            emit(n, { status: 'done', engine: 'marker' })
        }
        for (const n of pages) if (!got.has(n)) await aiPage(n, texts.has(n))
    }

    const pageList = async (): Promise<number[]> => {
        if (kind === 'image') return [1]
        if (req.pages?.length) return [...new Set(req.pages)].sort((a, b) => a - b)
        return pdfPageNumbers(root, req.file)
    }

    const finish = (pages: number[]): TranscribeResult => ({
        ok: true,
        companion,
        engine: lastEngine,
        pages: pages.filter(n => texts.has(n)).map(n => ({ page: n, chars: texts.get(n)!.length })),
        ...(escalated.size ? { escalated: [...escalated].sort((a, b) => a - b) } : {}),
        ...(askPending.length ? { math: askPending } : {}),
        ...(markerSkipped ? { markerSkipped } : {}),
        ...(aiSkipped ? { aiSkipped } : {}),
    })

    /** Every page one at a time with one engine; a page that fails is reported and the run goes on. */
    const single = async (pages: number[], read: (n: number) => Promise<PageText>, engine: TranscriptEngine) => {
        for (const n of pages) {
            check()
            emit(n, { status: 'reading', engine })
            try {
                await save(await read(n), engine)
                emit(n, { status: 'done', engine })
            } catch (e) {
                check()
                emit(n, { status: 'failed', error: why(e) })
                if (isUnavailable(e)) throw e
            }
        }
        if (!pages.some(n => texts.has(n))) {
            const failed = states.get(pages[0])?.error
            throw new AppError('INTERNAL_ERROR', failed ?? 'no page could be read', 500)
        }
    }

    const markerBatch = async (pages: number[]) => {
        for (const n of pages) emit(n, { status: 'reading', engine: 'marker' })
        let got: PageText[]
        try {
            got = await engineFor('marker')(abs, kind, kind === 'pdf' ? pages : undefined, opts.signal)
        } catch (e) {
            check()
            for (const n of pages) emit(n, { status: 'failed', error: why(e) })
            throw e
        }
        check()
        for (const p of got) {
            if (!pages.includes(p.page)) continue
            await save(markerPage(p.page, p.text, onDeviceLines.get(p.page) ?? 0), 'marker')
            emit(p.page, { status: 'done', engine: 'marker' })
        }
        for (const n of pages) if (!texts.has(n)) emit(n, { status: 'failed', error: 'no text came back' })
    }

    const auto = async (pages: number[]) => {
        const base = req.math ?? settings.math
        const asking = base === 'ask' && !!opts.onMath
        const fixed: MathChoice = base === 'fast' || base === 'ai' ? base : 'careful'
        const careful: number[] = []
        const viaAi: number[] = []
        const take = (c: MathChoice, ns: number[]) => {
            if (c === 'careful') careful.push(...ns)
            else if (c === 'ai') viaAi.push(...ns)
        }
        const afterPage = () => {
            if (!askPending.length) return
            const c = opts.mathChoice?.()
            if (!c) return
            take(c, askPending)
            askPending = []
            opts.onMath?.([])
        }
        for (const n of pages) {
            check()
            emit(n, { status: 'reading', engine: 'on-device' })
            let rec: RecognizedText
            try {
                rec = await readOnDevice(n)
            } catch (e) {
                check()
                if (e instanceof AppError && e.code === 'VISION_UNAVAILABLE' && n === pages[0]) {
                    // no on-device helper: the math reader reads the whole run, then ai takes what it cannot
                    try {
                        await markerBatch(pages)
                    } catch (m) {
                        check()
                        if (!(m instanceof AppError) || m.code !== 'MARKER_UNAVAILABLE') throw m
                        opts.onMarkerMissing?.()
                        for (const p of pages) await aiPage(p, false)
                    }
                    return
                }
                emit(n, { status: 'failed', error: why(e) })
                continue
            }
            check()
            const math = looksLikeMath(rec.text)
            const hard = !math && (rec.text.trim() === '' || (rec.confidence !== undefined && rec.confidence < AUTO_AI_BELOW))
            onDeviceLines.set(n, rec.lines?.length ?? 0)
            await save(onDevicePage({ ...rec, page: n }), 'on-device')
            if (hard) await aiPage(n, true)
            else if (!math) emit(n, { status: 'done', engine: 'on-device' })
            else if (asking && !opts.mathChoice?.()) {
                askPending.push(n)
                opts.onMath?.([...askPending])
                emit(n, { status: 'done', engine: 'on-device' })
            } else {
                const c = asking ? opts.mathChoice?.() : fixed
                if (c === 'careful' || c === 'ai') {
                    take(c, [n])
                    emit(n, { status: 'queued' })
                } else emit(n, { status: 'done', engine: 'on-device' })
            }
            afterPage()
        }
        check()
        await rereadMath(careful)
        await rereadMath(viaAi, true)
    }

    return {
        async run(): Promise<TranscribeResult> {
            const all = await pageList()
            const pages = req.onlyMissing ? await pagesWithoutText(root, companion, all) : all
            if (!pages.length) return { ok: true, companion, engine: 'on-device', skipped: true, pages: [] }
            for (const n of pages) emit(n, { status: 'queued' })
            if (ctx.requested === 'marker') await markerBatch(pages)
            else if (ctx.requested === 'ai') await single(pages, readAi, 'ai')
            else if (ctx.requested === 'on-device') await single(pages, async n => onDevicePage({ ...(await readOnDevice(n)), page: n }), 'on-device')
            else await auto(pages)
            return finish(pages)
        },
        /** Re-read already stored pages with the math reader (a choice that came after the run). */
        async math(pages: number[], viaAi = false): Promise<TranscribeResult> {
            const files = await getFileAccess()
            for (const p of readTranscript(await files.readNote(root, companion).catch(() => ''))) {
                texts.set(p.page, p.text)
                // the stored on-device text's lines stand for the lines that pass found
                onDeviceLines.set(p.page, p.text.split('\n').filter(l => l.trim()).length)
            }
            await rereadMath(pages, viaAi)
            return finish(pages)
        },
    }
}

/** Re-read `pages` with the math reader (ai where it cannot run, or ai outright with `viaAi`), reporting through the same hooks as
 *  a paged run. Used when the math choice arrives after the reading pass. */
export async function transcribeMathPages(
    root: string,
    req: TranscribeRequest,
    pages: number[],
    opts: TranscribeOpts,
    viaAi = false,
): Promise<TranscribeResult> {
    const kind = checkPageFile(req.file)
    if (kind === 'epub') throw new AppError('UNSUPPORTED_FILE', `an epub has no math pages to re-read: ${req.file}`, 422)
    const settings = opts.settings ?? (await readTranscriptionSettings(root))
    const target: AiTarget = {
        vault: root,
        provider: settings.provider,
        ...(settings.model ? { model: settings.model } : {}),
        chatProvider: settings.chatProvider,
    }
    const companion = companionPathFor(req.file)
    await checkCompanion(root, companion)
    const pager = createPager(root, req, opts, {
        kind,
        abs: `${root.replace(/\/+$/, '')}/${req.file}`,
        companion,
        target,
        settings,
        requested: 'auto',
    })
    return pager.math(pages, viaAi)
}
