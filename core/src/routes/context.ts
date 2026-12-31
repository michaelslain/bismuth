import { AppError } from '../error'
import { allowedOrigin } from '../server/access'
import type { CoreConfig } from '../server'
import type { createSseRegistry } from '../sse'
import type { AsyncCache } from '../asyncCache'
import type { GraphData, TreeEntry } from '../graph'
import type { Row } from '../bases/types'
import type { MigrationReport } from '../taskMigrateRun'
import type { AppConfig } from '../settings'
import type { createStatusRunner } from '../statusBarRun'
import type { normalizeStatusBar } from '../statusBarItems'
import type { MutatingOptions } from '../server/mutatingHandler'
import type { RequestChannel } from '../ownerToken'
import type { DenyEntry, ReadAlready } from '../visibility'
import type { WriteMarks } from '../selfWriteMarks'
import { exactJson } from '../bases/exactNumbers'

/** Request handler type. */
export type Handler = (
    req: Request,
    url: URL,
    cfg: CoreConfig,
) => Promise<Response> | Response

/** Everything a route handler reads from createServer's closure. Mutable createServer locals are
 *  exposed as getters, so a handler always reads the live value — never destructure those three
 *  (appConfig, version, taskMigration) out of the context, read them as `ctx.x` at the point of use. */
export type RouteContext = {
    cfg: CoreConfig
    appConfig: AppConfig
    readonly version: number
    readonly server: { readonly port: number | undefined }
    readonly taskMigration: MigrationReport | null
    sse: ReturnType<typeof createSseRegistry>
    graphCache: AsyncCache<GraphData>
    treeCache: AsyncCache<TreeEntry[]>
    rowsCache: AsyncCache<Row[]>
    tasksCache: AsyncCache<Row[]>
    bootReconcile: Promise<void>
    statusRunner: ReturnType<typeof createStatusRunner>
    statusItems: () => Promise<ReturnType<typeof normalizeStatusBar>>
    invalidate: (...paths: string[]) => Promise<void>
    markSelfWritten: (paths: string[]) => void
    rearmSelfWritten: (paths: string[]) => void
    unmarkSelfWritten: (paths: string[]) => void
    readNoteOrEmpty: (vault: string, path: string) => Promise<string>
    readNoteOrNull: (vault: string, path: string) => Promise<string | null>
    requestChannel: (req: Request) => RequestChannel
    /** This boot's owner token. Only POST /open-folder reads it, to hand the same token to the
     *  sibling backend it spawns (openFolder.ts). */
    ownerToken: string
    denyEntriesForRequest: (req: Request) => Promise<DenyEntry[]>
    /** The same, worked out anew: for an answer read from the disk just now, which may hold a note hidden
     *  since the last list. */
    denyEntriesAfterRead: (req: Request) => Promise<DenyEntry[]>
    /** The list as saves of a note's text leave it, for a route that looks at the note it answers of itself
     *  (server/denyMemo.ts). */
    denyEntriesKept: (req: Request) => Promise<DenyEntry[]>
    /** Whether `path` is hidden from the caller, by the list and by the file as it is on the disk now; of
     *  several paths, whether any is. Asked once a file's content is read, before it is answered: `read` is
     *  that text, or `true` where it is not at hand. `list` is `denyEntriesKept` for a route that is asked after each save. Never
     *  for the app. */
    hiddenNow: (req: Request, path: string | string[], read?: ReadAlready, list?: RouteContext['denyEntriesForRequest']) => Promise<boolean>
    /** Whether the caller may not change a path: a file hidden from an agent's channel, a new one in a
     *  hidden folder, or an owner-only area. Never for the app. A route whose paths `mutatingHandler`'s `pathOf` cannot name asks it before it writes. */
    /** `list` is `denyEntriesAfterRead` for a route that goes over the whole vault. */
    writeRefusedFor: (req: Request, list?: RouteContext['denyEntriesForRequest']) => Promise<(rel: string) => boolean>
    mutatingHandler: (
        run: (req: Request, url: URL) => Promise<Response> | Response,
        pathOf?: (body: any) => string | string[] | undefined,
        gatedOf?: (paths: string[]) => string[],
        opts?: MutatingOptions,
    ) => Handler
}

/** The marks as code outside the routes takes them. A path whose write came to nothing is refreshed: when
 *  someone else took the name meanwhile, the watcher's word of their file went to the mark. */
export const writeMarks = (ctx: RouteContext): WriteMarks => ({
    mark: ctx.markSelfWritten,
    rearm: ctx.rearmSelfWritten,
    unmark: paths => {
        ctx.unmarkSelfWritten(paths)
        void ctx.invalidate(...paths).catch(() => {})
    },
})

// Access-Control-Allow-Headers must name every custom request header a real client actually
// attaches, or the browser's preflight refuses the follow-up request outright (the request never
// even reaches this server — Bun's `fetch` in tests doesn't enforce this, which is exactly how
// this gap went uncaught; see the OPTIONS-preflight test in ownerToken.test.ts).
// X-Bismuth-Token: attached by every app/src/api.ts transport call once an owner token is resolved
// (ownerTokenHeaders()). X-Bismuth-For: on what a window writes for a command from outside
// (app/src/outsideCommand.ts). X-Bismuth-Channel is not listed because only the relay hooks send it
// and they are not a browser.
// Access-Control-Allow-Origin is not in this table: withCors echoes the request's own origin when
// the gate allows it (server/access.ts) and never sends `*`.
const CORS = {
    'Access-Control-Allow-Methods': 'GET,PUT,POST,OPTIONS',
    // If-None-Match: the PDF cache's revalidation request (a 304 instead of an 88 MB re-download).
    // Range: pdf.js range reads; named so a strict cross-origin preflight (WKWebView) passes.
    'Access-Control-Allow-Headers': 'Content-Type, X-Bismuth-Token, X-Bismuth-For, If-None-Match, Range',
    // A cross-origin page (Vite on :1420, the Tauri webview) can read only the safelisted response
    // headers unless named here. pdf.js needs Content-Length/Accept-Ranges/Content-Range to decide a
    // file is range-loadable, and the PDF cache reads ETag. X-Bismuth-File: which file a note's text is.
    'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Range, Accept-Ranges, X-Bismuth-File',
    // Lets the browser cache a preflight response instead of re-sending OPTIONS before every
    // request to a new URL — each one otherwise costs a full round trip AND occupies one of the
    // browser's 6 per-host connections. 600s (10min) is the value itself: WebKit/Safari caps
    // Access-Control-Max-Age at 600 regardless of what's sent, so anything higher is a no-op there.
    'Access-Control-Max-Age': '600',
}

/** True if `rel` is a safe attachment destination: a vault-relative path of plain
 *  (non-dot) segments with no traversal. Rejecting dot-segments blocks writing into
 *  `.git/` (whose hooks would execute on the next git-backed save), `.obsidian/`, etc. */
export function isSafeAssetTarget(rel: string): boolean {
    const segs = rel.split('/')
    return (
        segs.length > 0 &&
        segs.every(
            s => s !== '' && s !== '.' && s !== '..' && !s.startsWith('.'),
        )
    )
}

/** Standardized success response: JSON data, its numbers with every digit they are written with, or plain "ok". */
export function ok(data?: unknown): Response {
    if (data === undefined) return new Response('ok')
    return new Response(exactJson(data), { headers: { 'content-type': 'application/json;charset=utf-8' } })
}

/** Standardized error response: message + HTTP status code. `headers` lets a call site opt
 *  into e.g. `Cache-Control: no-store` (see GET /asset's 404 below) without every other
 *  error() caller having to think about caching. */
export function error(
    message: string,
    statusCode: number = 400,
    headers?: HeadersInit,
): Response {
    return new Response(message, {
        status: statusCode,
        ...(headers && { headers }),
    })
}

/** `res` with the CORS headers for `req`: the request's own origin is echoed when it is on the
 *  allow-list (`allowedOrigin`), never `*`, and every response varies on `Origin`. */
export function withCors(res: Response, req: Request): Response {
    const headers = new Headers(res.headers)
    const origin = req.headers.get('origin')
    // a foreign origin gets no CORS header at all, only the Vary
    if (origin === null || allowedOrigin(origin))
        for (const [k, v] of Object.entries(CORS)) headers.set(k, v)
    if (origin !== null && allowedOrigin(origin))
        headers.set('Access-Control-Allow-Origin', origin)
    headers.append('Vary', 'Origin')
    return new Response(res.body, { status: res.status, headers })
}

export function requireQueryParam(url: URL, param: string): string {
    const value = url.searchParams.get(param)
    if (!value) throw new AppError('EINVAL', `missing ?${param}=`, 400)
    return value
}
