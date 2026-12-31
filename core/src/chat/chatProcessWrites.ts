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

/** What is known of a chat: the text of each process by its file as of the last look, and the last note there was of it, but for
 *  one that a call that goes on may have written since, and those calls. */
type Watched = {
    texts: Map<string, string>
    notes: Map<string, string>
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

/** The processes of `vaults` as they are, and the last note of each. The notes come first: of something done meanwhile the text
 *  may be there without its note, which then counts as a later one and holds the same. */
const lookIn = (vaults: string[]): Pick<Watched, 'texts' | 'notes'> => ({
    notes: new Map(vaults.flatMap(vault => definitionNotes(vault, 0).flatMap(({ path, changes }) => (changes.length > 0 ? [[join(vault, path), changes.at(-1)!.id] as const] : [])))),
    texts: textsIn(vaults),
})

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

/** The chat's agent is about to get a message: what the processes read now is what the person knows of. */
export function rememberProcesses(session: SessionSink): void {
    const { cwd, id } = session as { cwd?: string; id?: string }
    if (session.checksWrites || !cwd) return
    try {
        const had = watched.get(session)
        // they go on, and are judged again when they are done
        if (had?.calls.size) judge(session, had, [...had.calls.values()])
        watched.set(session, { ...lookIn(processVaults(cwd)), calls: had?.calls ?? new Map(), over: had?.over ?? new AbortController() })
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
        const { texts, notes } = its
        const { texts: now } = Object.assign(its, lookIn(processVaults(cwd)))
        for (const file of new Set([...texts.keys(), ...now.keys()])) {
            const [before, after] = [texts.get(file), now.get(file)]
            const seen = notes.get(file)
            if (before === after || isTheirNote(file, after, seen)) continue
            if (!calls.some(c => mayHaveWritten(c, file, cwd))) {
                // it may be of a call that goes on, and is judged with that one
                if ([...its.calls.values()].some(c => mayHaveWritten(c, file, cwd))) {
                    before === undefined ? now.delete(file) : now.set(file, before)
                    seen === undefined ? its.notes.delete(file) : its.notes.set(file, seen)
                }
                continue
            }
            // of one that is held, a no and the start after a quit have to know what the person did before this, and that it is not theirs
            if (ran.has(file)) {
                const { text: theirs, note } = lastTheirs(file, before, seen)
                if (theirs !== undefined && runs(theirs)) keep(file, { text: theirs, held: after ?? null, at: Date.now(), isWritten: true, note })
                else dropFor(file, before)
            }
            if (!isChange(before, after) || fullAutoOf(vaultOf(file)) === 'on') continue
            try {
                hold(session, its, file, before, after, seen)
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

/** What each process that is held read when the daemon was to run it, until the person has answered in any chat. `note`: the last
 *  note there was of it then, so any other is of something the person did since. */
const ran = new Map<string, { text: string; note?: string }>()

function keep(file: string, its: Parameters<typeof keepHeld>[1]): void {
    ran.set(file, { text: its.text, note: its.note ?? undefined })
    try {
        keepHeld(file, { ...its, note: its.note ?? null })
    } catch (e) {
        // it is held all the same
        log(e)
    }
}

function forget(file: string): void {
    if (ran.delete(file)) forgetHeld(file)
}

/** The last note there was of each process once Bismuth itself had written it here: that one is not of the person. */
const ours = new Map<string, string | undefined>()

/** The last note of what was done to the process in `file` in the app or by a command. */
const lastNote = (file: string) => definitionNotes(vaultOf(file), 0).find(n => n.path === `.daemon/processes/${basename(file)}`)?.changes.at(-1)

const asNoted = (text: string | undefined): string | null => (text === undefined ? null : Buffer.from(text).toString('latin1'))

/** The last note of the process in `file`, where it is of something the person did since Bismuth held it. No time is looked at: the
 *  clock does not tell the order within a moment, and that of another process may be behind. */
function noteSince(file: string): ReturnType<typeof lastNote> {
    const last = lastNote(file)
    return last?.id === ours.get(file) || last?.id === ran.get(file)?.note ? undefined : last
}

/** Whether the app or a `bismuth` command, which asks by itself, left the process in `file` as `text`: its last note says so, and is
 *  another than `seen`. */
function isTheirNote(file: string, text: string | undefined, seen: string | undefined): boolean {
    const last = lastNote(file)
    return last !== undefined && last.id !== seen && last.text === asNoted(text)
}

/** Whether the person has the process in `file`, which reads `now`, as they want it: they switched it on, or did what `note` says. */
const isTheirs = (now: string | undefined, note: ReturnType<typeof lastNote>): boolean => (now !== undefined && runs(now)) || (note !== undefined && note.text === asNoted(now))

/** Writes the process in `file`, as a write that is the person's. Returns the note of it. */
function writeBack(file: string, text: string): string | undefined {
    const before = lastNote(file)?.id
    const [vault, base] = [vaultOf(file), basename(file, '.md')]
    const done = beginUserWrite(vault, [`.daemon/processes/${base}.md`])
    try {
        writeProcess(join(vault, '.daemon'), base, text)
    } finally {
        done?.()
    }
    // it may not have been noted, and a command may have written since
    const last = lastNote(file)
    const note = last?.text === asNoted(text) ? last.id : before
    ours.set(file, note)
    return note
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
    for (const { file, text, held, at, isWritten, note } of leftHeld())
        try {
            // a vault that is away may come back
            if (!existsSync(dirname(file))) continue
            const now = textOf(file)
            // the app was cut off before it could tell when it wrote that
            const isOurs = !isWritten && now === (held ?? undefined)
            const isGone = now === undefined && held !== null
            const last = lastNote(file)
            // one of an earlier version does not say which note was the last
            const since = last && (note === undefined ? last.at > at : last.id !== note) ? last : undefined
            // a script of the agent may have deleted it as well: a copy starts nothing
            if (isGone && since?.text !== null) setAside(file, text)
            else if (isOurs || !isTheirs(now, since)) putBack(file, text)
            forgetHeld(file)
        } catch (e) {
            log(e)
        }
}

/** What the process in `file` read as the person last had it: `before`, as of the look that knew the note `seen`, or what they did
 *  since. `note`: the last note that this goes by. */
function lastTheirs(file: string, before: string | undefined, seen: string | undefined): { text: string | undefined; note?: string } {
    const latest = lastNote(file)
    // one that is not held may have been put back for another chat, which this one has not looked at since
    const last = ran.has(file) ? noteSince(file) : latest?.id !== seen ? latest : undefined
    if (last === undefined) return { text: ran.get(file)?.text ?? before, note: latest?.id }
    return { text: last.text === null ? undefined : Buffer.from(last.text, 'latin1').toString('utf8'), note: last.id }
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

/** Has the process in `file` start nothing that the person did not allow, and asks them. `before` is what it read when its last
 *  note was `seen`. */
function hold(session: SessionSink, its: Watched, file: string, before: string | undefined, after: string | undefined, seen: string | undefined): void {
    const [vault, base] = [vaultOf(file), basename(file, '.md')]
    const home = join(vault, '.daemon')
    const settled = () => forget(file)
    const { text: theirs, note } = lastTheirs(file, before, seen)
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
    if (isRunning) keep(file, { text: theirs, held: held ?? null, at: Date.now(), isWritten: held === after, note })
    else {
        dropFor(file, before)
        // they have it off already
        if (held === after) return
    }
    if (held !== undefined && held !== after) {
        // a command of the person's may have written it since it was looked at
        const now = textOf(file)
        if (lastNote(file)?.id !== note || now !== after) return isTheirNote(file, now, note) ? settled() : hold(session, its, file, before, now, seen)
        const noted = writeBack(file, held)
        if (isRunning) keep(file, { text: theirs, held, at: Date.now(), isWritten: true, note: noted })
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
        const isOpen = now !== undefined && runs(now) && !isTheirNote(file, now, note) && [...its.calls.values()].some(c => mayHaveWritten(c, file, (session as unknown as { cwd: string }).cwd))
        // whoever switched it or wrote it since saw what it reads
        if (!isOpen && isTheirs(now, noteSince(file))) return settled()
        // what a command of the person's wrote meanwhile goes before what ran when it was held
        const had = ran.has(file) ? lastTheirs(file, undefined, undefined).text : undefined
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
        if (now === undefined && action === 'on') return had === undefined ? settled() : hold(session, its, file, had, undefined, lastNote(file)?.id)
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
