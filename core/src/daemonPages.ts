// core/src/daemonPages.ts
// Core's read/write window onto "daemon pages" — the daemon's inbox: a page is an ordinary
// markdown note the daemon authors at `<vault>/.daemon/pages/<slug>.md` (full-YAML frontmatter,
// parsed via ./frontmatter), asking the user to approve or dismiss an action. Its DYNAMIC
// execution state (status/prompt/model/…) lives in a separate JSON sidecar under
// `.daemon/pages/.state/<slug>.json` — never in the page's own frontmatter, because
// Editor.tsx's external-reload reconcile blocks while the user has un-flushed edits and the
// pending autosave would clobber a same-file daemon write. This mirrors the daemon's own
// `.last-fired.json`/`.running.json` split for crons.
//
// Core resolves the pressed action's PROMPT here (not the daemon): the daemon's frontmatter
// reader (daemon/src/lib/frontmatter.ts) is a single-line `key: value` parser that can't handle
// nested `actions[]` YAML, but core's parseFrontmatter has the real `yaml` library. So
// `resolvePage` looks up the action, stamps its prompt/model/timeout into the sidecar, and drops
// a trigger file — the daemon's `processPageTriggers` just reads the sidecar + the page body and
// fires a session; it never parses the page's frontmatter itself.
import { join, resolve } from 'node:path'
import { readdirSync, existsSync, lstatSync, unlinkSync } from 'node:fs'
import { stringify as yamlStringify } from 'yaml'
import { createHere, replaceHere } from './atomicWrite'
import { parseFrontmatter } from './frontmatter'
import { beginUserWrite } from './daemonRuns/userWrites'
import { checkTrigger, writeKeptTrigger } from './writeTrigger'
import { checkOutsideWrite, mayWriteAt, outsideWriteAt, type ProcessAction, type ProcessChange } from './outsideWrite'
import { processChangeAt } from './definitionFiles'
import { isProcessAction } from './processChange'
import { allowEachAlways, allowOnce, canAllowAlways, asksByPage, commandPrint, pagePrint, readAsk, takeBack, type OutsideAsk } from './outsideWriteStore'
import { assertKeptKnown, changeInKept, checkKeptFile, deleteKept, inKeptFolder, makeKeptFolder, readAllKept, readKept, writeKept } from './keptFolder'
import { openHere, readHere, SETTLED_MS, type OpenedHere } from './standIn'
import { hiddenNameCheck, isOwnPlace, isStrayLink } from './strayLink'
import { frontmatterVisibility, leadsTo, normalizeForCompare } from './visibility'
import { AppError } from './error'

/** One action button on a page — parsed straight from its frontmatter `actions[]`. Presence of
 *  `prompt` distinguishes an "approve" action (the daemon acts) from a pure "dismiss" (resolved
 *  entirely by core, no daemon round-trip) — one less field to desync. */
export interface PageAction {
    id: string
    label: string
    /** Cosmetic only — button styling. Defaults to "default". */
    kind: 'primary' | 'default' | 'danger'
    /** Falls back to sendMessage's default model when omitted. */
    model?: string
    /** Session timeout in seconds. Defaults to 300 when omitted. */
    timeout?: number
    /** Present => "approve" (the daemon runs this prompt). Absent => pure dismiss. */
    prompt?: string
    /** The write outside the vault that a press allows, as the id of its question (outsideWritePage.ts). Only the
     *  person's own press does, and only while the page reads as Bismuth made it. */
    allows?: string
    /** The press allows every write in the place the link leads to, not this one alone. */
    always?: boolean
}

export type PageStatus = 'pending' | 'working' | 'done' | 'failed' | 'dismissed'

/** One message in a page's reply thread: what the user wrote (in the app or by email) and the
 *  daemon's clarifying questions back. */
export interface ThreadEntry {
    from: 'you' | 'daemon'
    text: string
    at: string
    via?: 'app' | 'email'
}

/** The dynamic sidecar — everything that changes after the page is authored. A page with no
 *  sidecar yet reads as `pending` (the synthesized default in {@link listDaemonPages}). */
export interface PageState {
    status: PageStatus
    pressedAction?: string
    pressedAt?: string
    /** The resolved action prompt, stamped by core at press time (see module doc). */
    prompt?: string
    model?: string
    timeoutSecs?: number
    /** Set by the daemon when it finishes (success or failure) — never by the LLM itself. */
    daemonNote?: string
    completedAt?: string | null
    /** A plain-language reply waiting for the daemon to read (status is `working` meanwhile). */
    reply?: { text: string; at: string; via: 'app' | 'email' }
    /** Every reply and every daemon question, oldest first. Carried across presses. */
    thread?: ThreadEntry[]
}

/** A page merged with its sidecar — what `GET /daemon/pages` and the frontend actually consume. */
export interface DaemonPage {
    /** Vault-relative path, e.g. ".daemon/pages/reply-drafts.md". */
    path: string
    slug: string
    title: string
    createdAt: string
    /** ISO instant; omitted (or unparseable) => deliver ASAP / on next open. */
    deliverAt?: string
    /** Provenance, display-only (e.g. "cron:answer-emails"). */
    source?: string
    actions: PageAction[]
    /** Frontmatter-stripped body — the draft, used for the inbox row's snippet. */
    body: string
    status: PageStatus
    pressedAction?: string
    pressedAt?: string
    daemonNote?: string
    completedAt?: string | null
    /** The daemon is reading a reply rather than running an action. Always set by listDaemonPages. */
    replying?: boolean
    /** Replies and daemon questions, oldest first. Always set by listDaemonPages. */
    thread?: ThreadEntry[]
}

/** `<vault>/.daemon/pages` — where daemon-authored pages live. */
export function vaultPagesDir(vault: string): string {
    return join(vault, '.daemon', 'pages')
}

/** Dot-prefixed sidecar dir — kept out of the sidebar by `walkDir`'s hidden-entry skip (files.ts)
 *  for free, and out of the file watcher's graph/tree-dirty paths (server.ts's noise classifier). */
export function pageStateDir(vault: string): string {
    return join(vaultPagesDir(vault), '.state')
}

/** Dot-prefixed trigger dir the daemon polls (~5s), matching the crons/processes `.triggers`
 *  contract in core/src/writeTrigger.ts. */
export function pageTriggerDir(vault: string): string {
    return join(vaultPagesDir(vault), '.triggers')
}

/** Matches a page file under `.daemon/pages/` (one path segment, no dotfiles) — shared by
 *  server.ts's watcher-noise classifier (so a page write bumps `tree`) and this module's own
 *  path guard on `resolvePage`/`markPageFailed`, so both agree on what counts as a page. */
export const DAEMON_PAGE_RE = /^\.daemon\/pages\/[^/.][^/]*\.md$/

function assertPagePath(path: string): void {
    if (!DAEMON_PAGE_RE.test(path))
        throw new AppError('EINVAL', `not a daemon page: ${path}`, 400)
}

function slugOf(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1, -3) // strip ".../" and ".md"
}

function stateFile(vault: string, slug: string): string {
    return join(pageStateDir(vault), `${slug}.json`)
}

const STATUSES: PageStatus[] = ['pending', 'working', 'done', 'failed', 'dismissed']

export const PAGES = '.daemon/pages'
export const PAGE_STATE = `${PAGES}/.state`

/** Read a page's sidecar; null when absent/malformed, or where a link leads to files that are no page's state
 *  (never throws: a fresh page has none yet). */
export const readPageState = (vault: string, slug: string): PageState | null => parseState(readKept(vault, PAGE_STATE, `${slug}.json`))

function parseState(text: string | null | undefined): PageState | null {
    try {
        const state = JSON.parse(text ?? 'null') as PageState | null
        return state && STATUSES.includes(state.status) ? state : null
    } catch {
        return null
    }
}

const STATE_KEYS: Record<keyof PageState, true> = {
    status: true,
    pressedAction: true,
    pressedAt: true,
    prompt: true,
    model: true,
    timeoutSecs: true,
    daemonNote: true,
    completedAt: true,
    reply: true,
    thread: true,
}

/** Whether a file holds a page's state and nothing else: a file of the person's may have a `status` too. */
export const isPageState = (data: unknown): boolean =>
    STATUSES.includes((data as PageState | null)?.status as PageStatus) && Object.keys(data as object).every(key => key in STATE_KEYS)

/** Write a page's sidecar, whole or not at all: core and the daemon read each other's. */
export function writePageState(vault: string, slug: string, state: PageState, may?: (real: string) => boolean): void {
    writeKept(vault, PAGE_STATE, `${slug}.json`, JSON.stringify(state, null, 2), isPageState, may)
}

/** Delete the page's sidecar. The person may keep the folder elsewhere, with files of their own in it, so a file that is
 *  no page's state stays. */
function deletePageState(vault: string, slug: string): void {
    if (readPageState(vault, slug)) deleteKept(vault, PAGE_STATE, `${slug}.json`, isPageState)
}

/** Tells which files of the folder stood in, whose real place is `real`, may be pages. In a folder that the person keeps
 *  elsewhere, one that hides itself is a note of theirs, and so is a base. In the vault's own, a file that may have a
 *  second name on the disk may be a note too: one with another name is a page only when it says so, hides nothing and has
 *  no name in a hidden folder, and one that hides itself only when it certainly has no other name. */
function pageJudge(root: string, real: string): (file: OpenedHere) => boolean {
    const isOwn = isOwnPlace(root, PAGES, real)
    // a whole `.daemon` kept elsewhere may be a folder of notes, where one that hides itself is a page only when it says so
    const isLed = normalizeForCompare(real) !== normalizeForCompare(join(leadsTo(root), PAGES))
    const hasHiddenName = hiddenNameCheck(root, real)
    let hasWaited = false
    /** Asks once more of a page written this very moment. */
    const isAloneLater = (isAlone: () => boolean) => {
        if (!hasWaited) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SETTLED_MS + 20)
        hasWaited = true
        return isAlone()
    }
    return ({ text, stat, isAlone }) => {
        const isPlain = isAlone()
        const isOpen = isShown(text)
        if (!isOwn && !isOpen) return false
        if (isLed && !isOpen && !saysPage(text)) return false
        if (isOwn && isPlain) return true
        if (isPlain) return true
        if (stat.nlink > 1n && !(isOpen && saysPage(text))) return false
        return (isOpen && hasHiddenName(stat) === false) || (stat.nlink === 1n && isAloneLater(isAlone))
    }
}

/** Whether the text of a file in the folder is a note, not a base, that hides nothing. */
const isShown = (text: string) => !text.trimStart().startsWith('{') && (frontmatterVisibility(text) ?? 'all') === 'all'

const saysPage = (text: string) => parseFrontmatter(text).data.type === 'daemon-page'

/** The pages that the inbox leaves out because they have a second name on the disk, and a hidden folder that may hold it
 *  cannot be read. */
export function unjudgedPages(vault: string): string[] {
    const root = resolve(vault)
    const read = (real: string) => {
        const hasHiddenName = hiddenNameCheck(root, real)
        return readdirSync('.').filter(name => {
            if (!DAEMON_PAGE_RE.test(`${PAGES}/${name}`)) return false
            try {
                const { text, stat } = openHere(name)
                return stat.nlink > 1n && saysPage(text) && isShown(text) && hasHiddenName(stat) === undefined
            } catch {
                return false // deleted, or made a link, since
            }
        })
    }
    try {
        return inKeptFolder(vault, PAGES, read)?.done ?? []
    } catch {
        return []
    }
}

/** The text of every page, by slug: a file that is a link is none. Null where `.daemon/pages` leads to a place that is
 *  not the app's, or not known to be: the files there are the person's notes, and may be hidden ones. */
export function readPageFiles(vault: string): Map<string, string> | null {
    const pages = new Map<string, string>()
    const root = resolve(vault)
    const read = (real: string) => {
        const isPage = pageJudge(root, real)
        for (const d of readdirSync('.', { withFileTypes: true })) {
            if (!d.isFile() || !DAEMON_PAGE_RE.test(`${PAGES}/${d.name}`)) continue
            try {
                const file = openHere(d.name)
                if (isPage(file)) pages.set(d.name.slice(0, -3), file.text)
            } catch {
                // deleted, or made a link, since
            }
        }
    }
    try {
        return inKeptFolder(vault, PAGES, read) || !isStrayLink(vault, PAGES) ? pages : null
    } catch {
        return null
    }
}

/** Throws while `.daemon/pages` leads to a place that is not the app's. */
function assertOwnPages(vault: string): void {
    assertKeptKnown(vault, PAGES)
    if (isStrayLink(vault, PAGES)) throw new AppError('EINVAL', `${PAGES} is a link to another folder; remove the link first`, 409)
}

/** The page's text for an answer to it. */
function readForAnswer(vault: string, path: string): string {
    assertPagePath(path)
    assertKeptKnown(vault, PAGES)
    const raw = readPageFile(vault, slugOf(path))
    if (raw === null) throw new AppError('ENOENT', `page not found: ${path}`, 404)
    return raw
}

/** The page's file, as it is in the vault's own pages folder; null when it is not there, is a link, or is behind one to
 *  another place. */
export function readPageFile(vault: string, slug: string): string | null {
    const root = resolve(vault)
    const read = (real: string) => {
        const file = openHere(`${slug}.md`)
        return pageJudge(root, real)(file) ? file.text : null
    }
    try {
        return inKeptFolder(vault, PAGES, read)?.done ?? null
    } catch {
        return null
    }
}

/** Delete the page whose text is `raw`; false when that is not there. By then the folder may be another, with a note of
 *  the same name. `onlyMade`: in a folder that the person keeps elsewhere, only a page made by {@link createDaemonPage}. */
function deletePageFile(vault: string, slug: string, raw: string, { onlyMade = false }: { onlyMade?: boolean } = {}): boolean {
    const remove = (real: string) => {
        if (onlyMade && !isOwnPlace(resolve(vault), PAGES, real) && parseFrontmatter(raw).data.type !== 'daemon-page') return false
        if (readHere(`${slug}.md`) !== raw) return false
        unlinkSync(`${slug}.md`)
        return true
    }
    try {
        return inKeptFolder(vault, PAGES, remove)?.done === true
    } catch {
        return false
    }
}

/** Write the page anew from what it holds. False when {@link readPageFile} finds no page. */
export function writePageDraft(vault: string, slug: string, redraw: (raw: string) => string): boolean {
    const name = `${slug}.md`
    const root = resolve(vault)
    checkOutsideWrite(join(vaultPagesDir(vault), name), { replaces: true })
    return (
        changeInKept(vault, PAGES, name, real => {
            if (lstatSync(name, { throwIfNoEntry: false })?.isFile() !== true) return false
            const file = openHere(name)
            if (!pageJudge(root, real)(file)) return false
            replaceHere(name, redraw(file.text))
            return true
        })?.done === true
    )
}

/** A press writes two files, and one without the other leaves the page stuck: both are checked before either. */
function checkPress(vault: string, slug: string): void {
    assertKeptKnown(vault, PAGE_STATE)
    checkKeptFile(vault, PAGE_STATE, `${slug}.json`, isPageState)
    checkOutsideWrite(stateFile(vault, slug), { replaces: true, ahead: true })
    checkTrigger(vaultPagesDir(vault), slug)
}

/** Tolerant parse of frontmatter `actions[]` — skips any entry missing `id`/`label` rather than
 *  failing the whole page (a daemon-authored file with one malformed action shouldn't vanish). */
function parseActions(raw: unknown): PageAction[] {
    if (!Array.isArray(raw)) return []
    const out: PageAction[] = []
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object') continue
        const a = entry as Record<string, unknown>
        if (typeof a.id !== 'string' || typeof a.label !== 'string') continue
        out.push({
            id: a.id,
            label: a.label,
            kind:
                a.kind === 'primary' || a.kind === 'danger'
                    ? a.kind
                    : 'default',
            model: typeof a.model === 'string' ? a.model : undefined,
            timeout: typeof a.timeout === 'number' ? a.timeout : undefined,
            prompt: typeof a.prompt === 'string' ? a.prompt : undefined,
            ...(typeof a.allows === 'string' ? { allows: a.allows, always: a.always === true } : {}),
        })
    }
    return out
}

/** What the daemon answers to a reply on a page that asks about a write outside the vault. Nothing else of the thread
 *  shows there: an agent can write in it, and could talk the person into a yes. */
export const ONLY_BUTTONS = 'A reply cannot answer this, only the buttons can. Open the page in Bismuth and press one there.'

const isOpen = (status: PageStatus) => status !== 'done' && status !== 'dismissed'

/** What a page shows of its thread. `isQuestion` for one that asks about a write outside the vault. */
export function shownThread(state: PageState | null, isQuestion: boolean): ThreadEntry[] {
    const thread = state?.thread ?? []
    return isQuestion && isOpen(state?.status ?? 'pending') ? thread.filter(m => m.from === 'daemon' && m.text === ONLY_BUTTONS) : thread
}

/** The question a button's press answers, or undefined when the page `raw` is not the one Bismuth asked it on: an agent
 *  can write a page of its own, or change this one. */
function askOf(vault: string, slug: string, raw: string, action: PageAction): OutsideAsk | undefined {
    const ask = action.allows === undefined ? undefined : readAsk(vault, action.allows)
    return ask && ask.slug === slug && ask.print === pagePrint(raw) ? ask : undefined
}

/** The buttons of a page, without those that would allow a write and are not Bismuth's own. */
const pageActions = (vault: string, slug: string, raw: string, actions: unknown): PageAction[] =>
    parseActions(actions).filter(a => a.allows === undefined || askOf(vault, slug, raw, a) !== undefined)

/** Undefined where there is no such process now. */
function tryChange(vault: string, action: ProcessAction, name: string): ProcessChange | undefined {
    try {
        return processChangeAt(vault, action, name)
    } catch {
        return undefined
    }
}

/** Saves the person's yes to a write outside the vault, or to a change of a process. Throws when that is another by now. */
function allowWrite(vault: string, ask: OutsideAsk, { allows, always }: PageAction): void {
    if (ask.process) {
        const { action, name } = ask.process
        if (!isProcessAction(action) || tryChange(vault, action, name)?.landing !== ask.places[0]!.landing)
            throw new AppError('ECHANGED', 'the process was changed since, so nothing was allowed', 409)
        return allowOnce(vault, commandPrint(ask.command), [ask.places[0]!.landing], { inInbox: true })
    }
    for (const p of ask.places) {
        const now = outsideWriteAt(vault, p.path, { replaces: p.replaces })
        if (now?.landing !== p.landing || now.place !== p.place || now.folder !== p.folder)
            throw new AppError('ECHANGED', 'the link leads somewhere else now, so nothing was allowed', 409)
    }
    if (always && ask.places.every(p => canAllowAlways(p.place))) allowEachAlways(vault, ask.places, allows)
    else allowOnce(vault, commandPrint(ask.command), ask.places.map(p => p.landing), { inInbox: true })
}

/**
 * List every daemon page, merged with its sidecar (synthesizing `pending` when absent).
 * Runs a best-effort GC pass first: a page whose sidecar is TERMINAL (done/failed/dismissed) and
 * whose completion/press time is older than `retentionDays` is deleted (page + sidecar) rather
 * than returned — no cron, no ticker; the frontend's own poll of this endpoint is what makes GC
 * run regularly (see plan §7). Never throws: a missing/unreadable pages dir just means no pages
 * yet (a vault whose daemon has never authored one). Where the pages dir is a link to another place of the vault, or to
 * a hidden one outside it, the files are the person's notes and none is a page.
 */
export function listDaemonPages(
    vault: string,
    retentionDays: number,
): DaemonPage[] {
    const dir = vaultPagesDir(vault)
    const files = readPageFiles(vault) ?? new Map<string, string>()

    const retentionMs = Math.max(1, retentionDays) * 24 * 60 * 60 * 1000
    const now = Date.now()
    const pages: DaemonPage[] = []
    const questions = asksByPage(vault)
    const states = readAllKept(vault, PAGE_STATE, Array.from(files.keys(), slug => `${slug}.json`))

    for (const [slug, raw] of files) {
        const file = `${slug}.md`
        const { data, body } = parseFrontmatter(raw)
        const state = parseState(states.get(`${slug}.json`))
        const status: PageStatus = state?.status ?? 'pending'

        if (status === 'done' || status === 'failed' || status === 'dismissed') {
            const anchor = state?.completedAt ?? state?.pressedAt
            const anchorMs = anchor ? Date.parse(anchor) : NaN
            // the daemon may have written the state since it was read
            const isStill = () => readPageState(vault, slug)?.status === status
            const mayDelete = () => isStill() && mayWriteAt(join(dir, file)) && mayWriteAt(stateFile(vault, slug))
            if (!Number.isNaN(anchorMs) && now - anchorMs > retentionMs && mayDelete()) {
                // housekeeping, never the change of a daemon run that is recording
                const endWrite = beginUserWrite(vault, [`.daemon/pages/${file}`])
                // the state may have been read in another folder than the page
                const isGone = deletePageFile(vault, slug, raw, { onlyMade: true })
                if (isGone) deletePageState(vault, slug)
                endWrite?.()
                if (isGone) continue // GC'd — excluded from the result, not just hidden
            }
        }

        const actions = pageActions(vault, slug, raw, data.actions)
        // nothing an agent put beside a button that allows a write shows there
        const asks = isOpen(status) && questions.has(slug)
        pages.push({
            path: `.daemon/pages/${file}`,
            slug,
            title: typeof data.title === 'string' ? data.title : slug,
            createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
            deliverAt:
                typeof data.deliverAt === 'string' ? data.deliverAt : undefined,
            source: typeof data.source === 'string' ? data.source : undefined,
            actions,
            body,
            status,
            pressedAction: state?.pressedAction,
            pressedAt: state?.pressedAt,
            daemonNote: asks ? undefined : state?.daemonNote,
            completedAt: state?.completedAt ?? null,
            replying: status === 'working' && !!state?.reply,
            thread: shownThread(state, questions.has(slug)),
        })
    }

    return pages
}

/** Result of pressing a button: the status the page now reads (for the caller to reflect
 *  immediately, without waiting for the next poll) and whether this call was a no-op because
 *  the page was already resolved (double-click / a sibling window got there first). */
export interface ResolveResult {
    status: PageStatus
    alreadyResolved: boolean
}

/**
 * Resolve a pressed action on a page. Re-reads the page fresh (so it acts on exactly what's on
 * disk — the frontend flushes its buffer before calling this) and looks up `actionId` in its
 * frontmatter `actions[]`.
 *  - done/dismissed => idempotent no-op; "working" is guarded the same way, so a double-click
 *    or a second window can't re-fire (and clobber) a mid-flight run. "failed" is deliberately
 *    NOT terminal here: pressing again re-runs the round-trip (the documented retry flow).
 *  - No `prompt` (a pure dismiss) => write `dismissed`. No daemon involvement.
 *  - Has `prompt` (approve) => write `working` with the resolved prompt/model/timeout, then drop
 *    a trigger file the daemon's `processPageTriggers` polls (~5s).
 */
export function resolvePage(
    vault: string,
    path: string,
    actionId: string,
    /** Whether the person pressed the button. A reply read by the daemon and an agent's command are not that. */
    { byPerson = false }: { byPerson?: boolean } = {},
): ResolveResult {
    const raw = readForAnswer(vault, path)
    const { data } = parseFrontmatter(raw)
    const slug = slugOf(path)
    const actions = pageActions(vault, slug, raw, data.actions)
    const action = actions.find(a => a.id === actionId)
    if (!action)
        throw new AppError(
            'EINVAL',
            `unknown action "${actionId}" on ${path}`,
            400,
        )
    const questions = asksByPage(vault).get(slug) ?? []
    // a no counts for later tries too, so it is the person's as much as a yes
    if (!byPerson && questions.length > 0)
        throw new AppError('EACCES', 'only the person can answer this, with the buttons on the page', 403)

    const current = readPageState(vault, slug)
    const currentStatus = current?.status ?? 'pending'
    const thread = current?.thread?.length ? { thread: current.thread } : {}
    if (
        currentStatus === 'done' ||
        currentStatus === 'dismissed' ||
        currentStatus === 'working'
    ) {
        return { status: currentStatus, alreadyResolved: true }
    }

    checkPress(vault, slug)
    const ask = askOf(vault, slug, raw, action)
    if (ask) allowWrite(vault, ask, action)

    const pressedAt = new Date().toISOString()
    // whatever an agent wrote on a question's page, a button that is not Bismuth's own yes is a no
    const isNo = questions.length > 0 && !ask
    if (!action.prompt || isNo) {
        if (isNo) takeBack(vault, slug)
        writePageState(vault, slug, {
            status: 'dismissed',
            pressedAction: actionId,
            pressedAt,
            ...thread,
        })
        return { status: 'dismissed', alreadyResolved: false }
    }

    writePageState(vault, slug, {
        status: 'working',
        pressedAction: actionId,
        pressedAt,
        prompt: action.prompt,
        model: action.model,
        timeoutSecs: action.timeout ?? 300,
        ...thread,
    })
    writeKeptTrigger(vault, PAGES, slug)
    return { status: 'working', alreadyResolved: false }
}

/**
 * Answer a page in plain words instead of pressing a button. The reply joins the page's thread
 * and the page reads `working` while the daemon's `processPageTriggers` reads it: a reply that
 * names a button presses it, one that means a button presses it (with a rewritten draft when the
 * reply changes it), and an unclear one gets a question back and returns the page to `pending`.
 * The same states as {@link resolvePage} refuse it: `working`, `done` and `dismissed`.
 */
export function replyToPage(
    vault: string,
    path: string,
    text: string,
    via: 'app' | 'email' = 'app',
): ResolveResult {
    assertPagePath(path)
    const reply = text.trim()
    if (!reply) throw new AppError('EINVAL', 'empty reply', 400)
    readForAnswer(vault, path)
    const slug = slugOf(path)
    const current = readPageState(vault, slug)
    const status = current?.status ?? 'pending'
    if (status === 'done' || status === 'dismissed' || status === 'working')
        return { status, alreadyResolved: true }
    checkPress(vault, slug)
    const at = new Date().toISOString()
    writePageState(vault, slug, {
        status: 'working',
        pressedAt: at,
        reply: { text: reply, at, via },
        thread: [...(current?.thread ?? []), { from: 'you', text: reply, at, via }],
    })
    writeKeptTrigger(vault, PAGES, slug)
    return { status: 'working', alreadyResolved: false }
}

/** A single page-slug segment (no dots, no slashes) — the middle of the `DAEMON_PAGE_RE` path. */
const PAGE_SLUG_RE = /^[^/.][^/]*$/

/** Input for {@link createDaemonPage} — the well-formed shape a page-authoring caller supplies.
 *  Frontmatter `type`/`createdAt` are stamped by core; the caller owns the slug, title, body, and
 *  action buttons. */
export interface CreatePageInput {
    /** Filename stem (no extension, no path): the page lands at `.daemon/pages/<slug>.md`. */
    slug: string
    title?: string
    /** The draft — the body markdown below the frontmatter. */
    body?: string
    /** Action buttons; each with a `prompt` is an "approve" (daemon acts), each without a pure dismiss. */
    actions?: PageAction[]
    /** Provenance string, display-only (e.g. "cron:answer-emails"). */
    source?: string
    /** ISO instant; omit for deliver-ASAP/next-open. */
    deliverAt?: string
}

/**
 * Create a daemon inbox page with VALIDATED, well-formed frontmatter. Exists so an MCP / CLI /
 * daemon caller authors a page through one guarded path instead of a fragile raw file write:
 * the nested `actions[]` YAML that `resolvePage` depends on is easy to get subtly wrong by hand.
 * Validates the slug against the same shape `DAEMON_PAGE_RE` enforces, stamps `type: daemon-page` +
 * `createdAt`, serializes via the `yaml` library (handles the nested actions), and makes the file
 * whole at once so a concurrent `listDaemonPages` never observes a partial one. Refuses to clobber an
 * existing page, and a pages dir that is a link to the person's notes (409). Returns the vault-relative path so the caller can open it.
 */
export function createDaemonPage(
    vault: string,
    input: CreatePageInput,
    /** The page is Bismuth's own question about a write, whose buttons may allow one. */
    { asksToWrite = false }: { asksToWrite?: boolean } = {},
): { path: string; slug: string } {
    const slug = (input.slug ?? '').trim()
    if (!PAGE_SLUG_RE.test(slug)) {
        throw new AppError(
            'EINVAL',
            `invalid page slug: ${JSON.stringify(input.slug)} (no dots or slashes)`,
            400,
        )
    }
    const rel = `.daemon/pages/${slug}.md`
    // Belt-and-suspenders: the assembled path must satisfy the same guard the watcher + resolvePage use.
    if (!DAEMON_PAGE_RE.test(rel)) {
        throw new AppError(
            'EINVAL',
            `invalid page slug: ${JSON.stringify(input.slug)}`,
            400,
        )
    }
    const dir = vaultPagesDir(vault)
    const file = join(dir, `${slug}.md`)
    const taken = () => new AppError('EEXIST', `page already exists: ${rel}`, 409)
    assertOwnPages(vault)
    if (existsSync(file)) throw taken()

    const fm: Record<string, unknown> = {
        type: 'daemon-page',
        title: input.title?.trim() || slug,
        createdAt: new Date().toISOString(),
    }
    if (input.source) fm.source = input.source
    if (input.deliverAt) fm.deliverAt = input.deliverAt
    if (Array.isArray(input.actions) && input.actions.length) {
        // Re-project through parseActions so only well-formed {id,label,…} entries land (same tolerance
        // as the reader), then serialize.
        const clean = parseActions(input.actions).map(a => ({
            id: a.id,
            label: a.label,
            ...(a.kind && a.kind !== 'default' ? { kind: a.kind } : {}),
            ...(a.model ? { model: a.model } : {}),
            ...(a.timeout != null ? { timeout: a.timeout } : {}),
            ...(a.prompt ? { prompt: a.prompt } : {}),
            ...(asksToWrite && a.allows ? { allows: a.allows, ...(a.always ? { always: true } : {}) } : {}),
        }))
        if (clean.length) fm.actions = clean
    }

    const body = (input.body ?? '').replace(/\s+$/, '')
    const md = `---\n${yamlStringify(fm)}---\n\n${body}\n`

    checkOutsideWrite(file, { replaces: true })
    // what an earlier page of this name left says nothing of this one
    if (mayWriteAt(stateFile(vault, slug))) deletePageState(vault, slug)
    const name = `${slug}.md`
    makeKeptFolder(vault, PAGES, name)
    const made = changeInKept(vault, PAGES, name, () => {
        // a link to nothing holds no page
        if (!existsSync(name) && lstatSync(name, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(name)
        return createHere(name, md, { whole: true })
    })
    if (!made) {
        assertOwnPages(vault)
        throw new AppError('ECHANGED', `${PAGES} was replaced meanwhile, so the page was not made; try again`, 409)
    }
    if (!made.done) throw taken()
    return { path: rel, slug }
}

/**
 * Belt-and-suspenders client escape hatch (see plan §5): mark a page `failed` with no daemon
 * involvement, for when a page reads `working` implausibly long (the daemon process itself died
 * mid-run, no writer left to ever settle it). Compare-and-swap against the LIVE sidecar: if the
 * daemon already settled a real outcome (done/failed/dismissed) between the client's stale
 * "stuck" render and this call, that outcome wins — the daemon is the authoritative writer, and
 * a genuinely-sent email must never be relabeled "failed" by a late click.
 */
/**
 * Archive a page from the inbox page: delete it outright — the page `.md` and its
 * sidecar — whatever state it is in (pending, failed, done, dismissed), the same removal the
 * retention GC in `listDaemonPages` performs, just now. A pending page archived this way is
 * never answered; the daemon simply stops seeing it. Refused while the daemon is mid-run on it
 * (`working` → 409 EBUSY), since its trigger is in flight and it will write the outcome back.
 * Recoverable: `.daemon/pages/` is on the vault backup allow-list (core/src/backup.ts).
 * Refused while the pages dir is a link to another place of the vault: the file there is a note.
 */
export function archivePage(vault: string, path: string): void {
    assertPagePath(path)
    assertKeptKnown(vault, PAGE_STATE)
    assertOwnPages(vault)
    const slug = slugOf(path)
    if (readPageState(vault, slug)?.status === 'working')
        throw new AppError('EBUSY', `page is being worked on: ${path}`, 409)
    // Only the app archives: a daemon run that is recording must not bring the page back.
    const raw = readForAnswer(vault, path)
    const endWrite = beginUserWrite(vault, [path])
    const isGone = deletePageFile(vault, slug, raw)
    endWrite?.()
    if (!isGone) throw new AppError('ENOENT', `page not found: ${path}`, 404)
    deletePageState(vault, slug)
}

export function markPageFailed(vault: string, path: string): void {
    assertPagePath(path)
    const slug = slugOf(path)
    const existing = readPageState(vault, slug)
    const cur = existing?.status
    if (cur === 'done' || cur === 'failed' || cur === 'dismissed') return
    writePageState(vault, slug, {
        ...existing,
        status: 'failed',
        daemonNote:
            existing?.daemonNote ||
            'Marked failed — no response from the daemon.',
        completedAt: new Date().toISOString(),
    })
}
