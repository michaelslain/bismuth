// core/src/outsideWriteStore.ts
// What the person allowed an agent to write outside a vault, and to change of its background processes. It is kept on this machine
// and never in the vault, where an agent could write itself an answer: `~/.bismuth/outside-writes.json`, by the
// vault's real path. A file that is missing or cannot be read allows nothing.
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writeFileAtomicSync } from './atomicWrite'
import { bismuthHome } from './bismuthHome'

/** A yes to one command given in a chat is for its next run, which comes soon. */
const SOON_MS = 60 * 60 * 1000
/** As long as an answered page may stay in the inbox. */
const ASK_MS = 90 * 24 * 60 * 60 * 1000

/** A command as it was run, whole, so that it can run again: its arguments, its folder and the text piped to it. */
export type Command = { args: string[]; cwd: string; piped?: string }

/** One place that a question is about. */
export type AskedPlace = {
    path: string
    replaces: boolean
    landing: string
    place: string
    folder: boolean
    /** It is always allowed because of a press on this page, so a no on it takes that back. */
    gaveAlways?: boolean
}

/** A question that waits on an inbox page. `print` is of the page as it was made: its buttons allow nothing once it
 *  says something else. */
export type OutsideAsk = {
    at: number
    /** The question is about this change of a background process, and the `landing` of its one place is its key (processChange.ts). */
    process?: { action: string; name: string }
    slug: string
    print: string
    /** One or more. */
    places: AskedPlace[]
    command: Command
    /** Its command has run: what is left is for a later no. The {@link commandPrint} of that command, whose text is not kept. */
    ran?: string
}

/** A yes to one run of a command, by its {@link commandPrint}: when it ends, and the landings it covers. */
type Once = { until: number; landings: string[] }

type Entry = {
    /** Files any agent write may land in, and folders, which end in a separator. */
    always: string[]
    /** What one run of a command may reach. */
    once: Record<string, Once>
    asks: Record<string, OutsideAsk>
    /** The person turned `agents.fullAuto` on (fullAuto.ts). */
    fullAuto?: true
    /** The person turned `agents.lockSettings` on (settingsGuard.ts). */
    lockSettings?: true
}

export const outsideWritesFile = (): string => bismuthHome('outside-writes.json')

const print = (text: string): string => createHash('sha256').update(text).digest('hex')

export const pagePrint = (page: string): string => print(page)

export const commandPrint = ({ args, cwd, piped }: Command): string => print(JSON.stringify([args, cwd, piped ?? null]))

/** `path` with every link followed, as far as it is there. */
function realForm(path: string): string {
    const abs = resolve(path)
    try {
        return realpathSync.native(abs)
    } catch {
        const above = dirname(abs)
        return above === abs ? abs : join(realForm(above), basename(abs))
    }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string')
const isCommand = (v: unknown): v is Command =>
    isRecord(v) && isTexts(v.args) && typeof v.cwd === 'string' && (v.piped === undefined || typeof v.piped === 'string')
const isPlace = (v: unknown): v is AskedPlace =>
    isRecord(v) && typeof v.replaces === 'boolean' && typeof v.folder === 'boolean' && [v.path, v.landing, v.place].every(s => typeof s === 'string')
const isAsk = (v: unknown): v is OutsideAsk =>
    isRecord(v) &&
    typeof v.at === 'number' &&
    Array.isArray(v.places) &&
    v.places.length > 0 &&
    v.places.every(isPlace) &&
    isCommand(v.command) &&
    (v.process === undefined || (isRecord(v.process) && typeof v.process.action === 'string' && typeof v.process.name === 'string')) &&
    [v.slug, v.print].every(s => typeof s === 'string')

/** A question kept by a Bismuth that asked about one place at a time has that place beside the rest. */
function withPlaces(v: unknown): unknown {
    if (!isRecord(v) || v.places !== undefined) return v
    const { path, replaces, landing, place, folder, gaveAlways, ...rest } = v
    return { ...rest, places: [{ path, replaces, landing, place, folder, ...(gaveAlways === true && { gaveAlways }) }] }
}

const gaveAlways = (ask: OutsideAsk): boolean => ask.places.some(p => p.gaveAlways === true)
const isOnce = (v: unknown): v is Once => isRecord(v) && typeof v.until === 'number' && isTexts(v.landings)

function readTable(): Record<string, unknown> {
    try {
        const table = JSON.parse(readFileSync(outsideWritesFile(), 'utf8'))
        return isRecord(table) ? table : {}
    } catch {
        return {}
    }
}

/** Whether the page a question is on is still there, in the vault whose real path is `vault`. */
const hasPage = (vault: string, { slug }: OutsideAsk): boolean => existsSync(join(vault, '.daemon', 'pages', `${slug}.md`))

function entryOf(table: Record<string, unknown>, key: string, now: number): Entry {
    const raw = Object.hasOwn(table, key) && isRecord(table[key]) ? table[key] : {}
    const kept = <T>(from: unknown, keep: (v: unknown) => v is T) =>
        Object.fromEntries(Object.entries(isRecord(from) ? from : {}).filter((e): e is [string, T] => keep(e[1])))
    return {
        always: Array.isArray(raw.always) ? raw.always.filter((p): p is string => typeof p === 'string') : [],
        ...(raw.fullAuto === true && { fullAuto: true as const }),
        ...(raw.lockSettings === true && { lockSettings: true as const }),
        once: kept(raw.once, (v): v is Once => isOnce(v) && v.until > now && v.until <= now + ASK_MS),
        // a question lasts as long as its page, whose buttons mean nothing without it, and one that gave an always as
        // long as that does
        asks: kept(isRecord(raw.asks) ? Object.fromEntries(Object.entries(raw.asks).map(([id, v]) => [id, withPlaces(v)])) : {}, (v): v is OutsideAsk => isAsk(v) && (now - v.at < ASK_MS || gaveAlways(v) || hasPage(key, v))),
    }
}

const LOCK_WAIT_MS = 5_000
/** A lock older than this was left by a process that is gone: a change takes milliseconds. */
const LOCK_STALE_MS = 10_000

/** Runs `work` as the only one that changes the file, in any process. Throws when the lock cannot be had. */
function locked<T>(work: () => T): T {
    const lock = `${outsideWritesFile()}.lock`
    mkdirSync(dirname(lock), { recursive: true, mode: 0o700 })
    const until = Date.now() + LOCK_WAIT_MS
    for (;;) {
        try {
            closeSync(openSync(lock, 'wx', 0o600))
            break
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
        const made = statSync(lock, { throwIfNoEntry: false })?.mtimeMs
        if (made !== undefined && Date.now() - made > LOCK_STALE_MS) rmSync(lock, { force: true })
        else if (Date.now() > until) throw new Error('another process holds the list of writes the person allowed')
        else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
    try {
        return work()
    } finally {
        rmSync(lock, { force: true })
    }
}

/** Puts a file nobody can read out of the way, for the person to look at, before a new one takes its place. */
function setBrokenAside(): void {
    const file = outsideWritesFile()
    try {
        if (isRecord(JSON.parse(readFileSync(file, 'utf8')))) return
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    }
    renameSync(file, `${file}.broken`)
}

function change<T>(vault: string, work: (entry: Entry) => T): T {
    return locked(() => {
        const table = readTable()
        const key = realForm(vault)
        const entry = entryOf(table, key, Date.now())
        const result = work(entry)
        setBrokenAside()
        writeFileAtomicSync(outsideWritesFile(), JSON.stringify({ ...table, [key]: entry }, null, 2), { mode: 0o600 })
        return result
    })
}

const read = (vault: string): Entry => entryOf(readTable(), realForm(vault), Date.now())

const isWithin = (path: string, folder: string): boolean => {
    const rel = relative(folder, path)
    // absolute: the two are on different drives of a Windows computer
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) && resolve(folder, rel) === path)
}

/** Whether every write in `place` may be allowed at once. Not in the home folder as a whole, which holds what runs
 *  when the person signs in, nor where Bismuth keeps its own keys and this list. */
export function canAllowAlways(place: string): boolean {
    const [at, home] = [place, homedir()].map(realForm) as [string, string]
    return !isWithin(home, at) && !touchesOwnFolder(place)
}

/** Whether `place` is in the folder where Bismuth keeps its own files, or holds it. */
export function touchesOwnFolder(place: string): boolean {
    const [at, own] = [place, bismuthHome()].map(realForm) as [string, string]
    return isWithin(own, at) || isWithin(at, own)
}

/** Whether `place` is in the folder where Bismuth keeps its own files, or is that folder. */
export function isInOwnFolder(place: string): boolean {
    const [at, own] = [place, bismuthHome()].map(realForm) as [string, string]
    return isWithin(at, own)
}

export const hasFullAuto = (vault: string): boolean => read(vault).fullAuto === true

export function setFullAuto(vault: string, isOn: boolean): void {
    change(vault, e => {
        if (isOn) e.fullAuto = true
        else delete e.fullAuto
    })
}

export const hasSettingsLock = (vault: string): boolean => read(vault).lockSettings === true

export function setSettingsLock(vault: string, isOn: boolean): void {
    change(vault, e => {
        if (isOn) e.lockSettings = true
        else delete e.lockSettings
    })
}

export function allowedPlaces(vault: string): string[] {
    return read(vault).always
}

const asFolder = (place: string) => (place.endsWith(sep) ? place : place + sep)

/** Whether the always allowed `place` holds `landing`. */
const covers = (place: string, landing: string): boolean => (place.endsWith(sep) ? isWithin(landing, resolve(place)) : landing === place)

/** `counts` says of an allowed place, by its path, whether the yes to it is meant for this one. */
export function isAlwaysAllowed(vault: string, landing: string, counts: (place: string) => boolean = () => true): boolean {
    return canAllowAlways(landing) && read(vault).always.some(place => canAllowAlways(resolve(place)) && covers(place, landing) && counts(resolve(place)))
}

/** The places of `ask` that are `place`. */
const sharedPlaces = (ask: OutsideAsk, place: string) => ask.places.filter(p => resolve(p.place) === resolve(place))
const gaveIt = (ask: OutsideAsk, place: string) => sharedPlaces(ask, place).some(p => p.gaveAlways)

/** A no on a page counts no more for `place`. */
function unlinkPages(e: Entry, place: string): void {
    for (const ask of Object.values(e.asks)) for (const p of sharedPlaces(ask, place)) delete p.gaveAlways
}

/** Allows every write to `place`: to that file, or to everything in that folder. `ask` is the question it answers. */
export function allowAlways(vault: string, place: string, folder: boolean, ask?: string): void {
    allowEachAlways(vault, [{ place, folder }], ask)
}

/** {@link allowAlways} for the places of one question, which often name the same folder many times. */
export function allowEachAlways(vault: string, places: Pick<AskedPlace, 'place' | 'folder'>[], ask?: string): void {
    const distinct = new Map(places.map(({ place, folder }) => [folder ? asFolder(place) : place, place]))
    change(vault, e => {
        for (const [kept, place] of distinct) {
            const isNew = !e.always.includes(kept)
            if (isNew) e.always.push(kept)
            // given anywhere but on a page, no page takes it back, and not one where it is given again
            if (ask === undefined) unlinkPages(e, place)
            else if (Object.hasOwn(e.asks, ask) && (isNew || Object.values(e.asks).some(a => gaveIt(a, place))))
                for (const p of sharedPlaces(e.asks[ask]!, place)) p.gaveAlways = true
        }
    })
}

/** Takes `place` back, with each yes to one command there that is still unused. False when it was not allowed. */
export function forgetPlace(vault: string, place: string): boolean {
    return change(vault, e => {
        const had = e.always.length
        unlinkPages(e, place)
        const [taken, left] = [true, false].map(is => e.always.filter(p => (resolve(p) === resolve(place)) === is)) as [string[], string[]]
        e.always = left
        for (const [command, once] of Object.entries(e.once)) {
            once.landings = once.landings.filter(l => !taken.some(p => covers(p, l)))
            if (once.landings.length === 0) delete e.once[command]
        }
        return e.always.length < had
    })
}

/** Lets one run of the command with this {@link commandPrint} reach `landings`, besides what it may reach already.
 *  `inInbox` for a command that waits there: the daemon may run it much later, or ask for another place in between. */
export function allowOnce(vault: string, command: string, landings: string[], { inInbox = false }: { inInbox?: boolean } = {}): void {
    change(vault, e => {
        const had = e.once[command]
        const until = Math.max(Date.now() + (inInbox ? ASK_MS : SOON_MS), had?.until ?? 0)
        e.once[command] = { until, landings: [...new Set([...(had?.landings ?? []), ...landings])] }
    })
}

/** After a no on the page `slug`: takes back the always given there, unless another page gave it too, and the yes to
 *  another place of the same command. */
export function takeBack(vault: string, slug: string): void {
    change(vault, e => {
        const asks = Object.values(e.asks)
        for (const ask of asks.filter(a => a.slug === slug)) {
            delete e.once[ask.ran ?? commandPrint(ask.command)]
            for (const p of ask.places) {
                if (!p.gaveAlways) continue
                delete p.gaveAlways
                if (!asks.some(a => gaveIt(a, p.place))) e.always = e.always.filter(at => resolve(at) !== resolve(p.place))
            }
        }
    })
}

/** Takes what one run of the command may reach: the run that has it is the only one. */
export function takeOnce(vault: string, command: string): string[] {
    if (!Object.hasOwn(read(vault).once, command)) return []
    return change(vault, e => {
        const landings = e.once[command]?.landings ?? []
        delete e.once[command]
        return landings
    })
}

export function saveAsk(vault: string, id: string, ask: Omit<OutsideAsk, 'at'>): void {
    change(vault, e => void (e.asks[id] = { ...ask, at: Date.now() }))
}

/** The question is answered and its command has run: its text is not kept, and it cannot run again. */
export function closeAsk(vault: string, id: string): void {
    change(vault, e => {
        const ask = e.asks[id]
        if (ask) e.asks[id] = { ...ask, command: { args: [], cwd: '' }, ran: commandPrint(ask.command) }
    })
}

export function readAsk(vault: string, id: string): OutsideAsk | undefined {
    const { asks } = read(vault)
    return Object.hasOwn(asks, id) && !asks[id]!.ran ? asks[id] : undefined
}

/** The questions Bismuth asked, by the slug of their page. The page itself does not tell: an agent can write in it. */
export function asksByPage(vault: string): Map<string, OutsideAsk[]> {
    const bySlug = new Map<string, OutsideAsk[]>()
    for (const ask of Object.values(read(vault).asks)) bySlug.set(ask.slug, [...(bySlug.get(ask.slug) ?? []), ask])
    return bySlug
}
