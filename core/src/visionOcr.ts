// core/src/visionOcr.ts
// On-device handwriting and scan recognition: runs the bundled `bismuth-vision` helper (Apple
// Vision, app/src-tauri/vision/main.swift) over an image or a pdf and returns text per page.
// Reached only through a dynamic import() from the book route, never statically: it needs
// node:child_process and node:fs, which the iPad's in-process core does not have.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { bismuthHome } from './bismuthHome'
import { AppError } from './error'

/** One recognised line; x, y, w, h are fractions of the page (0..1), origin top-left. */
export type TextLine = { text: string; x: number; y: number; w: number; h: number }

/** One line of a recognised page, in text order: Vision's confidence (0..1) and the spell checker's
 *  count of misspelled words. */
export type ScoredTextLine = { text: string; confidence?: number; misspelled?: number }
/** One recognised page; confidence (0..1) is the mean over its lines, absent when not reported. */
export type RecognizedPage = { page: number; text: string; confidence?: number; lines?: ScoredTextLine[] }

const TIMEOUT_MS = 120_000

let cached: string | null | undefined

/** Forget the located helper so the next call looks again (tests). */
export function resetVisionHelperCache(): void {
    cached = undefined
}

const SWIFTC_TIMEOUT_MS = 120_000

function triple(): string {
    return process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
}

let compiling: Promise<boolean> | null = null

/** Compile main.swift to `out`, once at a time: concurrent first callers share one swiftc run.
 *  It builds at a temp path and renames, so a killed or failed compile leaves nothing at `out`.
 *  Resolves false when swiftc fails or runs past SWIFTC_TIMEOUT_MS. */
function compileHelper(source: string, out: string): Promise<boolean> {
    compiling ??= (async () => {
        mkdirSync(dirname(out), { recursive: true })
        const tmp = `${out}.tmp-${process.pid}`
        const proc = Bun.spawn(['swiftc', '-O', source, '-o', tmp], { stdout: 'ignore', stderr: 'ignore' })
        const timer = setTimeout(() => proc.kill(), SWIFTC_TIMEOUT_MS)
        let code: number
        try {
            code = await proc.exited
        } finally {
            clearTimeout(timer)
        }
        if (code !== 0 || !existsSync(tmp)) {
            rmSync(tmp, { force: true })
            return false
        }
        renameSync(tmp, out)
        return true
    })().finally(() => {
        compiling = null
    })
    return compiling
}

/** Where the helper is: BISMUTH_VISION_PATH, the app bundle's MacOS dir (BISMUTH_APP_PATH, set by
 *  the Tauri shell), the dev build in app/src-tauri/binaries when it is not older than main.swift, then (darwin with swiftc) a build of
 *  app/src-tauri/vision/main.swift cached in ~/.bismuth/cache/vision, compiled on first use. Null
 *  when none exists. The first hit is cached for the process. */
export async function findVisionHelper(): Promise<string | null> {
    if (cached) return cached
    const source = join(import.meta.dir, '..', '..', 'app', 'src-tauri', 'vision', 'main.swift')
    const devBuild = join(import.meta.dir, '..', '..', 'app', 'src-tauri', 'binaries', `bismuth-vision-${triple()}`)
    // A dev build older than main.swift predates the helper's current output (dev.ts rebuilds it
    // on its next start); until then the build cached by the source's hash below stands in.
    const freshDev = existsSync(devBuild) && !(existsSync(source) && statSync(source).mtimeMs > statSync(devBuild).mtimeMs)
    const candidates = [
        process.env.BISMUTH_VISION_PATH,
        process.env.BISMUTH_APP_PATH
            ? join(process.env.BISMUTH_APP_PATH, 'Contents', 'MacOS', 'bismuth-vision')
            : undefined,
        freshDev ? devBuild : undefined,
    ]
    for (const c of candidates) {
        if (c && existsSync(c)) {
            cached = c
            return c
        }
    }
    if (process.platform === 'darwin' && Bun.which('swiftc')) {
        if (existsSync(source)) {
            const sha8 = new Bun.CryptoHasher('sha1').update(readFileSync(source)).digest('hex').slice(0, 8)
            const out = bismuthHome('cache', 'vision', `bismuth-vision-${sha8}`)
            if (!existsSync(out) && !(await compileHelper(source, out))) return null
            cached = out
            return out
        }
    }
    return null
}

/** Run the helper and parse its one JSON array. */
async function runHelper(file: string, extra: string[], opts: { pages?: number[]; timeoutMs?: number }): Promise<unknown[]> {
    const helper = await findVisionHelper()
    if (!helper) {
        throw new AppError('VISION_UNAVAILABLE', 'on-device text recognition is not available here', 503)
    }
    const args = [helper, file, ...extra]
    if (opts.pages?.length) args.push('--pages', opts.pages.join(','))
    const proc = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe' })
    const timer = setTimeout(() => proc.kill(), opts.timeoutMs ?? TIMEOUT_MS)
    try {
        const [out, err, code] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
            proc.exited,
        ])
        if (code !== 0) {
            throw new AppError(
                'VISION_FAILED',
                `text recognition failed: ${err.trim() || `exit ${code}`}`,
                500,
            )
        }
        let parsed: unknown
        try {
            parsed = JSON.parse(out)
        } catch {
            throw new AppError('VISION_FAILED', 'text recognition returned unreadable output', 500)
        }
        if (!Array.isArray(parsed)) {
            throw new AppError('VISION_FAILED', 'text recognition returned unreadable output', 500)
        }
        return parsed
    } finally {
        clearTimeout(timer)
    }
}

/** Recognise `file` (image or pdf, absolute path). `pages` limits a pdf to those 1-based pages. `inkSure` is for a
 *  picture of pen strokes alone: it is read in this machine's languages, and in a guessed one only where those read
 *  nothing and the guess is surer than that. */
export async function recognizePages(
    file: string,
    opts: { pages?: number[]; timeoutMs?: number; inkSure?: number } = {},
): Promise<RecognizedPage[]> {
    const parsed = await runHelper(file, opts.inkSure === undefined ? [] : ['--ink', String(opts.inkSure)], opts)
    const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
    return (parsed as { page?: unknown; text?: unknown; confidence?: unknown; lines?: unknown }[])
        .filter(p => typeof p?.page === 'number' && typeof p?.text === 'string')
        .map(p => {
            const page: RecognizedPage = { page: p.page as number, text: p.text as string }
            if (finite(p.confidence)) page.confidence = p.confidence
            if (Array.isArray(p.lines))
                page.lines = (p.lines as Record<string, unknown>[])
                    .filter(l => typeof l?.text === 'string')
                    .map(l => ({
                        text: l.text as string,
                        ...(finite(l.confidence) ? { confidence: l.confidence } : {}),
                        ...(finite(l.misspelled) ? { misspelled: l.misspelled } : {}),
                    }))
            return page
        })
}

/** Write each page of `file` (image or pdf) to `outDir/page-<n>.png`; returns the written paths. */
export async function renderPages(
    file: string,
    outDir: string,
    opts: { pages?: number[]; timeoutMs?: number } = {},
): Promise<{ page: number; path: string }[]> {
    const parsed = await runHelper(file, ['--render', outDir], opts)
    return (parsed as { page?: unknown; path?: unknown }[])
        .filter(p => typeof p?.page === 'number' && typeof p?.path === 'string')
        .map(p => ({ page: p.page as number, path: p.path as string }))
}

/** Like recognizePages, but each page carries its lines with boxes (fractions, top-left origin). */
export async function recognizeLines(
    file: string,
    opts: { pages?: number[]; timeoutMs?: number } = {},
): Promise<{ page: number; lines: TextLine[] }[]> {
    const parsed = await runHelper(file, ['--lines'], opts)
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    return (parsed as { page?: unknown; lines?: unknown }[])
        .filter(p => typeof p?.page === 'number' && Array.isArray(p?.lines))
        .map(p => ({
            page: p.page as number,
            lines: (p.lines as Record<string, unknown>[])
                .filter(l => typeof l?.text === 'string')
                .map(l => ({ text: l.text as string, x: num(l.x), y: num(l.y), w: num(l.w), h: num(l.h) })),
        }))
}
