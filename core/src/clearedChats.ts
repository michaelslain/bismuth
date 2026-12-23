// Past chats an agent may be shown in a vault that hides something from it, for the callers that cannot wait:
// memory recall answers inside a prompt, and judging every log (hiddenInChats.ts) takes seconds. The verdicts
// are kept, by chat, and made in the background: a chat nobody has judged yet, or whose log or whose hidden
// notes changed since, counts as withheld until the next pass reaches it.
//
// A verdict does not follow the visible files. Words that stood in a visible note as well are cleared once and
// stay cleared after that note is gone: the agent could read them there.
import { lstatSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { claudeProjectDirs } from '../../memory/src/chatVisibility'
import { chatLogs, chatsHoldingHidden, hiddenSet, HiddenUnreadableError, type ChatLog, type HiddenSet } from './hiddenInChats'
import { realpathLoose } from './realPath'
import { absDenyPaths, type DenyEntry, type VisibilityChannel } from './visibility'

/** A chat in use changes its log at every turn, and a hidden note being written changes every verdict. A pass
 *  nobody waits for therefore starts this long after the last one, and leaves at least IDLE times as long as
 *  that one took. */
const PASS_EVERY_MS = 60_000
const IDLE = 10

type State = {
    /** What was hidden when the verdicts were made. */
    hidden: string
    /** By chat id, the log judged and whether it holds nothing hidden. */
    verdicts: Map<string, { log: string; clean: boolean }>
    pass: Promise<void> | null
    /** When the next pass nobody waits for may start. */
    nextAt: number
}
const states = new Map<string, State>()

/** Tests only: forget every verdict. */
export function resetClearedChats(): void {
    states.clear()
}

const stampOf = (path: string): string => {
    const st = statSync(path, { throwIfNoEntry: false })
    return st ? `${st.mtimeMs}:${st.size}` : '-'
}

function logStamp(log: ChatLog): string {
    const parts = [log.file, ...(log.agentFiles ?? [])].map(f => `${f}=${stampOf(f)}`)
    let side: string[] = []
    try {
        side = readdirSync(log.sideDir, { recursive: true }) as string[]
    } catch (err) {
        // Most chats have no folder. One that cannot be listed is left to the check, which withholds it.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') parts.push('unlisted')
    }
    for (const rel of side) {
        const st = lstatSync(join(log.sideDir, rel), { throwIfNoEntry: false })
        if (st?.isFile()) parts.push(`${rel}=${st.mtimeMs}:${st.size}`)
    }
    return parts.join('\n')
}

function logsOf(vault: string): ChatLog[] {
    const real = realpathLoose(vault)
    return claudeProjectDirs(real === vault ? [vault] : [vault, real]).flatMap(dir => {
        try {
            const ids = readdirSync(dir)
                .filter(f => f.endsWith('.jsonl') && !f.startsWith('agent-'))
                .map(f => f.slice(0, -'.jsonl'.length))
            return chatLogs(dir, ids)
        } catch {
            return []
        }
    })
}

/** Whether a chat may be shown to `channel`, by its id, as far as what it quotes goes; its own level is asked
 *  separately (`chatVisibility`). `entries` is the channel's deny list. Waits at most `waitMs` for chats not
 *  judged yet. Never throws: when nothing can be judged, no chat may be shown. */
export async function clearedChats(
    vault: string,
    channel: VisibilityChannel,
    entries: DenyEntry[],
    opts: { waitMs?: number; skip?: string } = {},
): Promise<(id: string) => boolean> {
    const none = () => false
    let set: HiddenSet
    try {
        set = await hiddenSet(vault, channel, entries)
    } catch {
        return none
    }
    // A chat's own level is no hidden text, and its log grows at every turn.
    const files = absDenyPaths(entries.filter(e => e.kind !== 'chat'))
    const hidden = [...set.folders, ...files.map(p => `${p}=${stampOf(p)}`)].join('\n')

    const key = `${channel}|${vault}`
    let state = states.get(key)
    if (state?.hidden !== hidden) states.set(key, (state = { hidden, verdicts: new Map(), pass: null, nextAt: 0 }))
    const { verdicts } = state

    const logs = logsOf(vault).filter(l => l.id !== opts.skip)
    const stamps = new Map(logs.map(l => [l, logStamp(l)]))
    const isJudged = (l: ChatLog) => verdicts.get(l.id)?.log === stamps.get(l)
    const open = logs.filter(l => !isJudged(l))
    const waitMs = opts.waitMs ?? 0
    if (open.length && !state.pass && (waitMs > 0 || Date.now() >= state.nextAt)) {
        const own = state
        const started = Date.now()
        own.pass = chatsHoldingHidden(set, open, { home: vault })
            .then(held => {
                for (const l of open) verdicts.set(l.id, { log: stamps.get(l)!, clean: !held.has(l.id) })
            })
            .catch(err => {
                if (!(err instanceof HiddenUnreadableError)) console.warn('[chats] past chats could not be checked:', err)
            })
            .finally(() => {
                own.pass = null
                own.nextAt = Date.now() + Math.max(PASS_EVERY_MS, IDLE * (Date.now() - started))
            })
    }
    if (state.pass && open.length && waitMs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([state.pass, new Promise<void>(r => (timer = setTimeout(r, waitMs)))])
        clearTimeout(timer)
    }
    const clean = new Set(logs.filter(l => isJudged(l) && verdicts.get(l.id)!.clean).map(l => l.id))
    return id => clean.has(id)
}
