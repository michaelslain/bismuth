import type { BaseConfig, Row } from '../../../core/src/bases/types'
import type { LinkFix, LinkUndo } from '../../../core/src/linkFix/types'
import { api } from '../api'
import { flushEditorsAtOrUnder } from '../editorRegistry'
import { pushFailureToast } from '../ui/toastStore'
import { pushUndoToast } from '../undoToast'

/** Rows per `/links/suggest` turn: the route's cost limit, not a tuned value. */
export const SUGGEST_BATCH = 20

export const CHANGED_SINCE = 'the note changed since, so it was left alone'

/** What a problem row's `fix` column says when its base is empty. */
export const NO_LINK_PROBLEMS = 'no broken links or lonely notes'

/** The empty line for a `links` base; undefined for any other base, which keeps `no matches`. */
export function linksEmptyText(config: BaseConfig): string | undefined {
    return config.source?.kind === 'links' ? NO_LINK_PROBLEMS : undefined
}

const PREFIX: Partial<Record<LinkFix['kind'], string>> = {
    retarget: 'link to ',
    create: 'make the note ',
    relate: 'relate to ',
}

const DONE: Record<LinkFix['kind'], string> = {
    retarget: 'linked to',
    create: 'made the note',
    unlink: 'turned into plain text',
    relate: 'related to',
    leave: 'left as it is',
}

/** The toast after an accept: `linked to Kant`, from the row's own `fix` sentence. */
export function acceptedMessage(fix: LinkFix, sentence: string | undefined): string {
    const prefix = PREFIX[fix.kind]
    const name =
        prefix && sentence?.startsWith(prefix) ? sentence.slice(prefix.length) : ''
    return name ? `${DONE[fix.kind]} ${name}` : DONE[fix.kind]
}

/** Ids of the rows `suggest fixes` sends: unignored, with no fix yet, and a note the ai may read. */
export function suggestCandidates(rows: readonly Row[]): string[] {
    const fresh: string[] = []
    const tried: string[] = []
    for (const r of rows) {
        const h = r.linkFix
        if (h && !h.ignored && !h.fix && !h.noAi) (h.tried ? tried : fresh).push(h.id)
    }
    // Rows the ai already could not answer go last, so they never block the ones below them.
    return [...fresh, ...tried]
}

export type LinkFixDeps = {
    flush: (path: string) => Promise<void>
    accept: typeof api.linkAccept
    ignore: typeof api.linkIgnore
    undo: typeof api.linkUndo
    undoToast: (message: string, undo: () => Promise<void>) => void
    fail: (message: string, error?: unknown) => void
}

const realDeps: LinkFixDeps = {
    flush: flushEditorsAtOrUnder,
    accept: api.linkAccept,
    ignore: api.linkIgnore,
    undo: api.linkUndo,
    undoToast: (message, undo) => void pushUndoToast(message, undo),
    fail: (message, error) => void pushFailureToast(message, error),
}

const messageOf = (e: unknown): string => (e as Error)?.message ?? String(e)

/** An undo the server refuses because the note moved on says so in words, not as a raw error.
 *  The status cannot be read: the transport throws `new Error(<response text>)` (app/src/api.ts's
 *  `request`) and the in-process transport throws the `AppError` message, so neither carries one.
 *  The word check stays; core's 409 message has to contain `changed` or `conflict`. */
async function undoAccept(
    undo: LinkUndo,
    deps: LinkFixDeps,
): Promise<void> {
    try {
        await deps.undo(undo)
    } catch (e) {
        if (/changed|conflict|409/i.test(messageOf(e))) {
            deps.fail(CHANGED_SINCE, e)
            return
        }
        throw e
    }
}

/** Accept the row's fix: save its note's open editors first (nothing is sent when that fails),
 *  send it, and offer an undo. Resolves true when the fix landed. */
export async function acceptRow(
    row: Row,
    deps: LinkFixDeps = realDeps,
): Promise<boolean> {
    const h = row.linkFix
    const fix = h?.fix
    if (!h || !fix || fix.kind === 'leave') return false
    try {
        await deps.flush(row.file.path)
    } catch (e) {
        deps.fail(`couldn't save ${row.file.path} first: ${messageOf(e)}`, e)
        return false
    }
    try {
        const { undo } = await deps.accept(h.id, row.file.path, fix)
        const sentence = row.note.fix
        deps.undoToast(
            acceptedMessage(fix, typeof sentence === 'string' ? sentence : undefined),
            () => undoAccept(undo, deps),
        )
        return true
    } catch (e) {
        deps.fail(`couldn't fix ${row.file.path}: ${messageOf(e)}`, e)
        return false
    }
}

/** `refused` (a fix said no to), `ignored` (nothing to fix, or no fix yet) or `restored`. */
export type IgnoreVerb = 'refused' | 'ignored' | 'restored'

const VERB: Record<IgnoreVerb, string> = {
    refused: 'refuse',
    ignored: 'ignore',
    restored: 'restore',
}

/** Ignore, refuse or restore a row. Edits no note; the toast undoes it. */
export async function ignoreRow(
    row: Row,
    verb: IgnoreVerb,
    deps: LinkFixDeps = realDeps,
): Promise<boolean> {
    const h = row.linkFix
    if (!h) return false
    const ignored = verb !== 'restored'
    const sentence = row.note.fix
    const what =
        typeof sentence === 'string' && sentence
            ? sentence
            : h.target || row.file.name
    try {
        await deps.ignore(h.id, row.file.path, ignored)
        deps.undoToast(`${verb} ${what}`, async () => {
            await deps.ignore(h.id, row.file.path, !ignored)
        })
        return true
    } catch (e) {
        deps.fail(`couldn't ${VERB[verb]} ${what}: ${messageOf(e)}`, e)
        return false
    }
}

export type SuggestTurn = { done: number; total: number; suggested: number; failed: number }
export type SuggestEnd = 'finished' | 'stopped' | 'nothing'

/** Send `ids` to the route SUGGEST_BATCH at a time. Stops when `stopped()` says so, and after a
 *  turn that suggested nothing. A thrown turn propagates to the caller. */
export async function suggestFixes(
    ids: readonly string[],
    o: {
        send: (batch: string[]) => Promise<{ suggested: number; failed: number }>
        stopped: () => boolean
        onTurn: (t: SuggestTurn) => void
    },
): Promise<{ end: SuggestEnd; done: number; suggested: number; failed: number }> {
    let done = 0
    let suggested = 0
    let failed = 0
    for (let i = 0; i < ids.length; i += SUGGEST_BATCH) {
        if (o.stopped()) return { end: 'stopped', done, suggested, failed }
        const batch = ids.slice(i, i + SUGGEST_BATCH)
        const r = await o.send(batch)
        done += batch.length
        suggested += r.suggested
        failed += r.failed
        o.onTurn({ done, total: ids.length, suggested: r.suggested, failed: r.failed })
        if (r.suggested === 0) return { end: 'nothing', done, suggested, failed }
    }
    return { end: 'finished', done, suggested, failed }
}
