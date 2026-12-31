// core/src/chat/chatProcessWrites.ts
// A file tool of a chat's agent that writes the definition of a background process. Claude's own sessions are asked before each
// write (processWriteGuard.ts). Any other agent says what it wrote only once that is done, so there the process is held then:
// the daemon reads such a file again when it starts or is told to, and is told nothing before the person has said yes to the
// card in the chat (chatProviders/outsideAsk.ts). With no yes, the process reads as before the write, and what the agent
// wrote stays beside it. As in Claude's sessions, a shell is not looked at.
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import type { ChatFrame } from '../chat'
import { askInChat } from '../chatProviders/outsideAsk'
import type { SessionSink } from '../chatProviders/sessionSink'
import { setProcessEnabled, tellProcess, writeProcess } from '../daemon'
import { beginUserWrite } from '../daemonRuns/userWrites'
import { processSettings } from '../definitionHead'
import { definitionNotes } from '../definitionNotes'
import { fullAutoOf } from '../fullAuto'
import type { ProcessAction } from '../outsideWrite'
import { asMayBeShown } from '../outsideWritePage'
import { processChange, switched } from '../processChange'
import { processVaults, runs } from '../processWriteGuard'
import { leadsTo } from '../visibility'
import { isReadOnlyTool } from './chatToolWrites'
import { forgetHeld, keepHeld, leftHeld } from './heldProcesses'
import { lateInput } from './toolInputs'

type Call = Extract<ChatFrame, { type: 'tool-use' }>

/** What is known of a chat: the text of each process by its file as of the last look, but for one that a call that goes on may
 *  have written since, and those calls. */
type Watched = {
    texts: Map<string, string>
    at: number
    calls: Map<string, Call>
    /** Aborted once the chat is over: nobody can answer then. */
    over: AbortController
}

const watched = new WeakMap<object, Watched>()
/** A chat that no window has, such as one that summarizes a note, may be dropped with no word of its end. */
const chats = new Map<string, WeakRef<SessionSink>>()

const SHELL = /^(bash|sh|shell|zsh|terminal|execute|exec|command_execution|local_shell|run_shell_command|execute_command)$/i

/** What a call that names no file is called when it may have written any. An agent of the agent is one: its own calls are not told
 *  of by every agent. */
const WRITES = /edit|write|patch|replace|delete|remove|move|rename|create|file_change|^(task|agent|subagent)$/i

/** As long as the card waits before it is shown again; the agent goes on meanwhile. */
const WAIT_MS = 24 * 3_600_000

const log = (e: unknown) => console.error(`[chat] background process: ${e instanceof Error ? e.message : String(e)}`)

function textOf(file: string): string | undefined {
    try {
        return readPlainSync(file)
    } catch {
        return undefined
    }
}

/** The text of each process of `vaults`, by its file. */
function textsIn(vaults: string[]): Map<string, string> {
    const out = new Map<string, string>()
    for (const vault of vaults) {
        const dir = join(vault, '.daemon', 'processes')
        let names: string[] = []
        try {
            names = readdirSync(dir).filter(n => n.endsWith('.md'))
        } catch {
            // it has none
        }
        for (const file of names.map(n => join(dir, n))) {
            const text = textOf(file)
            if (text !== undefined) out.set(file, text)
        }
    }
    return out
}

/** What holds words: a path in there is none that the call writes, but for one in a patch. */
const WORDS = /^(description|title|prompt|content|text|old_?\w*|new_?\w*)$/i

/** The paths that a call names, in a patch too. */
function pathsIn(input: unknown, key = ''): string[] {
    if (typeof input === 'string')
        return input.includes('\n') || WORDS.test(key)
            ? Array.from(input.matchAll(/^(?:\*\*\* (?:Add File|Update File|Delete File|Move to): |(?:\+\+\+|---) (?:[ab]\/)?)(.+)$/gm), m => m[1]!.trim())
            : [input]
    if (Array.isArray(input)) return input.flatMap(i => pathsIn(i, key))
    return typeof input === 'object' && input !== null ? Object.entries(input).flatMap(([k, v]) => pathsIn(v, k)) : []
}

const isPathLike = (text: string): boolean => text.length < 4_096 && /[\\/]|\.md$/i.test(text)

const isShell = (call: Call): boolean => SHELL.test(call.name) || SHELL.test(call.kind ?? '')

/** Whether both are names of one file. */
function isSameFile(a: string, b: string): boolean {
    try {
        const [one, other] = [a, b].map(p => statSync(p, { bigint: true }))
        return one!.ino === other!.ino && one!.dev === other!.dev
    } catch {
        return false
    }
}

/** Whether `call` may have written the process in `file`. A write that names no path may have written any. */
function mayHaveWritten(call: Call, file: string, cwd: string): boolean {
    if (isShell(call) || isReadOnlyTool(call)) return false
    const paths = pathsIn(call.input).filter(isPathLike)
    const real = leadsTo(file)
    if (paths.length === 0) return WRITES.test(call.name) || WRITES.test(call.kind ?? '')
    return paths.some(p => {
        const at = resolve(cwd, p.replace(/^file:\/\//, ''))
        return basename(at) === basename(file) || real === leadsTo(at) || real.startsWith(leadsTo(at) + sep) || isSameFile(at, file)
    })
}

const vaultOf = (file: string) => dirname(dirname(dirname(file)))

/** Whether the app or a `bismuth` command, which asks by itself, left the file as it reads now. */
function isNoted(file: string, text: string | undefined, since: number): boolean {
    const path = `.daemon/processes/${basename(file)}`
    const last = definitionNotes(vaultOf(file), since).find(n => n.path === path)?.changes.at(-1)
    return last !== undefined && last.at >= since && last.text === (text === undefined ? null : Buffer.from(text).toString('latin1'))
}

/** The chat's agent is about to get a message: what the processes read now is what the person knows of. */
export function rememberProcesses(session: SessionSink): void {
    const { cwd, id } = session as { cwd?: string; id?: string }
    if (session.checksWrites || !cwd) return
    try {
        const had = watched.get(session)
        // they go on, and are judged again when they are done
        if (had?.calls.size) judge(session, had, [...had.calls.values()])
        watched.set(session, { texts: textsIn(processVaults(cwd)), at: Date.now(), calls: had?.calls ?? new Map(), over: had?.over ?? new AbortController() })
        for (const [chatId, its] of chats) if (!its.deref()) chats.delete(chatId)
        if (id !== undefined) chats.set(id, new WeakRef(session))
    } catch (e) {
        log(e)
    }
}

/** Goes by a frame of the chat: once a file tool is done, a process that it changed is held until the person says yes. */
export function checkProcessWrites(session: SessionSink, frame: ChatFrame): void {
    if (session.checksWrites) return
    // a call whose end was never told of is over with the turn
    if (frame.type === 'done') return endCalls(session)
    if (frame.type !== 'tool-use' && frame.type !== 'tool-result') return
    if (!watched.has(session)) rememberProcesses(session)
    const its = watched.get(session)
    if (!its) return
    if (frame.type === 'tool-use') return void its.calls.set(frame.id, frame)
    const late = lateInput(frame)
    const kind = (late as { kind?: unknown } | undefined)?.kind
    // an end with no start says at most which files it was about
    const began = its.calls.get(frame.id) ?? { type: 'tool-use', id: frame.id, name: 'write', input: undefined, ...(typeof kind === 'string' && { kind }) }
    its.calls.delete(frame.id)
    judge(session, its, [{ ...began, input: [began.input, late] }])
}

/** Judges the calls that go on as if they were done. */
function endCalls(session: SessionSink): void {
    const its = watched.get(session)
    if (!its || its.calls.size === 0) return
    const calls = [...its.calls.values()]
    its.calls.clear()
    judge(session, its, calls)
}

/** The chat `chatId` is over: what it changed and nobody has said yes to is put back. */
export function endProcessWrites(chatId: string | undefined): void {
    const session = chatId === undefined ? undefined : chats.get(chatId)?.deref()
    if (!session) return
    chats.delete(chatId!)
    watched.get(session)?.over.abort()
    endCalls(session)
}

/** Holds what one of `calls`, which are done, changed. */
function judge(session: SessionSink, its: Watched, calls: Call[]): void {
    if (calls.every(isReadOnlyTool)) return
    try {
        const { cwd } = session as unknown as { cwd: string }
        const { texts, at } = its
        const now = textsIn(processVaults(cwd))
        its.at = Date.now()
        its.texts = now
        for (const file of new Set([...texts.keys(), ...now.keys()])) {
            const [before, after] = [texts.get(file), now.get(file)]
            if (before === after || isNoted(file, after, at)) continue
            if (!calls.some(c => mayHaveWritten(c, file, cwd))) {
                // it may be of a call that goes on, and is judged with that one
                if ([...its.calls.values()].some(c => mayHaveWritten(c, file, cwd))) {
                    before === undefined ? now.delete(file) : now.set(file, before)
                    its.at = Math.min(its.at, at)
                }
                continue
            }
            // of one that is held, a no and the start after a quit have to know what the person did before this, and that it is not theirs
            if (ran.has(file)) {
                const theirs = lastTheirs(file, before, at)
                if (theirs !== undefined && runs(theirs)) keep(file, { text: theirs, held: after ?? null, at: Date.now(), isWritten: true })
                else dropFor(file, before)
            }
            if (!isChange(before, after) || fullAutoOf(vaultOf(file)) === 'on') continue
            try {
                hold(session, its, file, before, after, at)
            } catch (e) {
                log(e)
            }
            const text = textOf(file)
            text === undefined ? now.delete(file) : now.set(file, text)
        }
    } catch (e) {
        log(e)
    }
}

/** Whether the daemon runs something else by `after`, where it ran `before`. */
const isChange = (before = '', after = ''): boolean => (runs(before) || runs(after)) && processSettings(before) !== processSettings(after)

/** What each process that is held read when the daemon was to run it, and when that was kept, until the person has answered in any
 *  chat. */
const ran = new Map<string, { text: string; at: number }>()

function keep(file: string, its: Parameters<typeof keepHeld>[1]): void {
    ran.set(file, { text: its.text, at: its.at })
    try {
        keepHeld(file, its)
    } catch (e) {
        // it is held all the same
        log(e)
    }
}

function forget(file: string): void {
    if (ran.delete(file)) forgetHeld(file)
}

/** When Bismuth itself last wrote each process here: what was noted by then is not the person's. */
const ours = new Map<string, number>()

/** The last note of what was done to the process in `file` in the app or by a command. */
const lastNote = (file: string) => definitionNotes(vaultOf(file), 0).find(n => n.path === `.daemon/processes/${basename(file)}`)?.changes.at(-1)

const asNoted = (text: string | undefined): string | null => (text === undefined ? null : Buffer.from(text).toString('latin1'))

/** Whether the person has the process in `file`, which reads `now`, as they want it: they switched it on, or wrote it since `at`. */
function isTheirs(file: string, now: string | undefined, at: number): boolean {
    if (now !== undefined && runs(now)) return true
    const last = lastNote(file)
    return last !== undefined && last.at > Math.max(at, ours.get(file) ?? 0) && last.text === asNoted(now)
}

/** Writes the process in `file`, as a write that is the person's. Returns when it was noted. */
function writeBack(file: string, text: string): number {
    const [vault, base] = [vaultOf(file), basename(file, '.md')]
    const done = beginUserWrite(vault, [`.daemon/processes/${base}.md`])
    try {
        writeProcess(join(vault, '.daemon'), base, text)
    } finally {
        done?.()
    }
    const at = lastNote(file)?.at ?? Date.now()
    ours.set(file, at)
    return at
}

const setAside = (file: string, text: string) => writeFileSync(freeBeside(leadsTo(file)), text, { flag: 'wx' })

/** Puts back what the process in `file` read when it ran, `ran`, with a copy of what it reads. */
function putBack(file: string, ran: string): void {
    const now = textOf(file)
    if (now?.trim()) setAside(file, now)
    writeBack(file, ran)
}

/** Puts back the processes that an app which is over held: the person can no longer answer. For the start of the server. */
export function putBackLeft(): void {
    for (const { file, text, held, at, isWritten } of leftHeld())
        try {
            // a vault that is away may come back
            if (!existsSync(dirname(file))) continue
            const now = textOf(file)
            // the app was cut off before it could tell when it wrote that
            const isOurs = !isWritten && now === (held ?? undefined)
            const isGone = now === undefined && held !== null
            // a script of the agent may have deleted it as well: a copy starts nothing
            if (isGone && !isNoted(file, now, at)) setAside(file, text)
            else if (isOurs || !isTheirs(file, now, at)) putBack(file, text)
            forgetHeld(file)
        } catch (e) {
            log(e)
        }
}

/** What the process in `file` read as the person last had it: `before`, as of the look at `at`, or what they did since. */
function lastTheirs(file: string, before: string | undefined, at: number): string | undefined {
    const kept = ran.get(file)
    const last = lastNote(file)
    if (last === undefined || last.at <= (kept ? Math.max(kept.at, ours.get(file) ?? 0) : at)) return kept?.text ?? before
    return last.text === null ? undefined : Buffer.from(last.text, 'latin1').toString('utf8')
}

/** The person has the process in `file` off or gone. One that they only switched, over what the agent wrote, leaves a copy of what
 *  ran before that, `before` where nothing is held. */
function dropFor(file: string, before: string | undefined): void {
    const had = ran.get(file)?.text ?? before
    const last = lastNote(file)
    const isOnlySwitched = () => {
        try {
            return last?.text === asNoted(switched(had!, false))
        } catch {
            return false
        }
    }
    if (had !== undefined && runs(had) && last?.keys && !isOnlySwitched()) setAside(file, had)
    forget(file)
}

/** Has the process in `file` start nothing that the person did not allow, and asks them. `before` is what it read at `at`. */
function hold(session: SessionSink, its: Watched, file: string, before: string | undefined, after: string | undefined, at: number): void {
    const [vault, base] = [vaultOf(file), basename(file, '.md')]
    const home = join(vault, '.daemon')
    const since = Date.now()
    const settled = () => forget(file)
    const theirs = lastTheirs(file, before, at)
    let held = after
    try {
        if (after !== undefined && runs(after)) held = switched(after, false)
    } catch {
        // it cannot be turned off, so it cannot be asked about either
        setAside(file, after!)
        writeBack(file, theirs ?? `---\nname: ${JSON.stringify(base)}\nenabled: false\n---\n`)
        return settled()
    }
    const isRunning = theirs !== undefined && runs(theirs)
    if (isRunning) keep(file, { text: theirs, held: held ?? null, at: since, isWritten: held === after })
    else {
        dropFor(file, before)
        // they have it off already
        if (held === after) return
    }
    if (held !== undefined && held !== after) {
        const at = writeBack(file, held)
        if (isRunning) keep(file, { text: theirs, held, at, isWritten: true })
    }
    const action: ProcessAction = after === undefined ? 'delete' : runs(after) ? 'on' : 'off'
    const args = ['daemon', 'process', ...(action === 'delete' ? ['delete', base] : ['toggle', base, ...(action === 'off' ? ['--off'] : [])])]
    /** Asks about the process as it reads `text`, which starts nothing. */
    const ask = async (text: string | undefined): Promise<void> => {
        const answer = its.over.signal.aborted ? 'deny' : await cardFor(text)
        if (answer === 'waiting' && !its.over.signal.aborted) return ask(text)
        const now = textOf(file)
        const reads = (text: string) => its.texts.set(file, text)
        // a call that goes on may have written what it reads, and is judged when it is done
        const isOpen = now !== undefined && runs(now) && !isNoted(file, now, since) && [...its.calls.values()].some(c => mayHaveWritten(c, file, (session as unknown as { cwd: string }).cwd))
        // whoever switched it or wrote it since saw what it reads
        if (!isOpen && isTheirs(file, now, since)) return settled()
        const had = ran.get(file)?.text
        if (answer !== 'allow') {
            // one that was off stays off, with what the agent wrote
            if (had !== undefined) {
                putBack(file, had)
                reads(had)
            }
            return settled()
        }
        if (isOpen) return
        // the agent went on writing in it: the yes was not for that
        if (now !== text && now !== undefined) return ask(now)
        // nor for one to run that it deleted since
        if (now === undefined && action === 'on') return had === undefined ? settled() : hold(session, its, file, had, undefined, since)
        settled()
        if (now === undefined) tellProcess(home, base)
        else {
            setProcessEnabled(base, action === 'on', home)
            reads(textOf(file) ?? now)
        }
    }
    const cardFor = async (text: string | undefined) => {
        const asked = processChange(vault, { action, name: base, base, text: text ?? before ?? '' })
        const chat = { chatId: (session as unknown as { id: string }).id, session }
        return askInChat(chat, await asMayBeShown(asked, 'chat'), { args, cwd: vault }, `bismuth ${args.slice(0, 3).join(' ')}`, { waitMs: WAIT_MS, gone: its.over.signal })
    }
    ask(held).catch(log)
}

/** A free name beside `file`, as a cron run's put-back names its copies: no process has it. */
function freeBeside(file: string): string {
    const name = join(dirname(file), `${basename(file).slice(0, 60)}.replaced-${Date.now()}`)
    for (let i = 0; ; i++) {
        const free = i === 0 ? name : `${name}-${i}`
        if (!existsSync(free)) return free
    }
}
