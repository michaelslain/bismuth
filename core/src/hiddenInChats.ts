// Which past chats an agent may read in a vault that hides notes. A session log quotes whatever its session
// read, with no path to check, so a chat is judged by its WHOLE log (tool calls, tool results, subagents),
// not only the turns `bismuth history` prints. It is withheld when the log
//   - names a hidden file, or anything in a hidden folder: catches a chat that read the note and only
//     paraphrased it, or
//   - holds a run of words, or a whole short line, that stands in a hidden file and in no visible one:
//     catches text that came with no name beside it (`cat *`, a paste, a renamed note).
//
// It fails closed. A hidden file that cannot be opened (an agent's sandboxed shell) or a hidden folder that is
// not there (a disk that is not mounted) throws `HiddenUnreadableError`: no chat can be called clean against
// text nobody read. A log that cannot be read is withheld.
//
// What it misses is listed for the user in docs/vault/visibility.md ("Which past chats can an agent search?").
import { homedir } from 'node:os'
import { readPlainSync, readPlainBytesSync } from '@bismuth/memory'
import { lstatSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { linesOf } from '../../memory/src/logLines'
import { foldCase } from './diskNames'
import { walkDir } from './walkDir'
import { readFolderVisibilityResult } from './folderVisibility'
import { realpathLoose } from './realPath'
import {
    buildDenyPaths,
    isDeniedPath,
    isNoteEntry,
    isVisibleToChannel,
    unseenForms,
    type DenyEntry,
    type VisibilityChannel,
} from './visibility'

/** Words in a row that count as a quote. Fitted on 55 real chats against a vault's 125 hidden text files:
 *  the shortest run that no turn of the first half shared by chance (6 words hit one chat, 7 none), then
 *  checked on the other half (none). */
export const RUN_WORDS = 7

export class HiddenUnreadableError extends Error {
    /** `sandbox`: another process may open them; `missing`: nobody can until the folder is back. */
    constructor(readonly why: 'sandbox' | 'missing' = 'sandbox') {
        super('the hidden notes cannot be opened here, so past chats cannot be checked against them')
        this.name = 'HiddenUnreadableError'
    }
}

/** A chat's log file, the folder beside it that holds its subagents' logs and long tool results, and any
 *  subagent logs that lie beside it instead. */
export type ChatLog = { id: string; file: string; sideDir: string; agentFiles?: string[] }

/** What one vault hides from a channel. */
export type HiddenSet = { vault: string; entries: DenyEntry[]; folders: string[] }

/** Throws when the vault does not say what it hides. `entries`: the channel's deny list, when the caller has it. */
export async function hiddenSet(vault: string, channel: VisibilityChannel, entries?: DenyEntry[]): Promise<HiddenSet> {
    const rules = await readFolderVisibilityResult(vault)
    if (!rules.ok) throw new Error(rules.reason)
    return {
        vault,
        entries: entries ?? (await buildDenyPaths(vault, channel)),
        folders: Object.keys(rules.map).filter(f => !isVisibleToChannel(rules.map[f]!, channel)),
    }
}

// ---- words ----------------------------------------------------------------------------------------------

/** 1 for a UTF-16 unit that belongs to a word, 2 for a character of a script written without spaces, which is
 *  a word of its own. Surrogates count, so an emoji name is a word too. */
const WORD = (() => {
    const t = new Uint8Array(65536)
    const re = /[\p{L}\p{N}\p{M}\p{Cs}]/u
    const alone = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
    for (let i = 0; i < 65536; i++) {
        const c = String.fromCharCode(i)
        if (re.test(c)) t[i] = alone.test(c) ? 2 : 1
    }
    return t
})()

/** The letters that lower case alone does not bring to one spelling: `ß` for `SS`, `ς` for `σ`. `Σ` is one of them for
 *  what stands around it. */
const foldsFurther = (() => {
    let re: RegExp | undefined
    return () => {
        if (re) return re
        let letters = 'Σ'
        for (let i = 0x80; i < 0x10000; i++) {
            const c = String.fromCharCode(i)
            // half of a surrogate pair is no letter
            if (c.isWellFormed() && foldCase(c) !== c.toLowerCase().normalize('NFC')) letters += c
        }
        return (re = new RegExp(`[${letters}]`))
    }
})()

/** {@link foldCase} for a long text, most of which has no such letter. */
export function foldText(text: string): string {
    // eslint-disable-next-line no-control-regex
    if (/^[\x00-\x7f]*$/.test(text)) return text.toLowerCase()
    return foldsFurther().test(text) ? foldCase(text) : text.normalize('NFC').toLowerCase().normalize('NFC')
}

/** Calls `word` with a hash of each word, case and Unicode form folded. An escaped `\n`, `\t` or `\r` (JSON
 *  printed inside a string) separates words like the character it stands for. */
function eachWord(text: string, word: (hash: number) => void): void {
    const s = /[^\x00-\x7f]/.test(text) ? foldText(text.normalize('NFKC')) : text
    let h = 0
    let open = false
    for (let i = 0; i < s.length; i++) {
        let c = s.charCodeAt(i)
        if (WORD[c] === 2) {
            if (open) word(h)
            open = false
            word(Math.imul(0x811c9dc5 ^ c, 0x01000193))
            continue
        }
        if (WORD[c]) {
            if (c >= 65 && c <= 90) c += 32
            h = Math.imul((open ? h : 0x811c9dc5) ^ c, 0x01000193)
            open = true
            continue
        }
        if (open) word(h)
        open = false
        if (c === 92 && /[nrt]/.test(s[i + 1] ?? '')) i++
    }
    if (open) word(h)
}

function wordsOf(text: string): number[] {
    const out: number[] = []
    eachWord(text, h => void out.push(h))
    return out
}

// ---- what is looked for ---------------------------------------------------------------------------------

const RING = 64
const slot = (last: number, prev: number) => (Math.imul(last, 0x9e3779b1) ^ prev) >>> 8

/** Runs of words, by length, with a table of their last two words so ordinary text is passed over fast. */
class Runs {
    private readonly byLength = new Map<number, Set<number>>()
    private readonly ends = new Uint8Array(1 << 24)
    private readonly ring = new Int32Array(RING)

    /** Every run of `n` words in `words`. Returns the key of the last one. */
    add(words: number[], n = words.length): number | undefined {
        if (n < 1 || n > RING || words.length < n) return undefined
        let k: number | undefined
        let set = this.byLength.get(n)
        if (!set) this.byLength.set(n, (set = new Set()))
        for (let i = 0; i < words.length; i++) {
            this.ring[i % RING] = words[i]!
            if (i + 1 < n) continue
            set.add((k = this.key(i + 1, n)))
            this.ends[slot(words[i]!, n === 1 ? 0 : words[i - 1]!)] = 1
        }
        return k
    }

    /** Calls each `hit` with the key of every run of its `Runs` found in `text`. */
    static find(text: string, wanted: [Runs, (key: number) => void][]): void {
        let i = 0
        let prev = 0
        eachWord(text, h => {
            const last = slot(h, prev)
            const only = slot(h, 0)
            for (const [runs, hit] of wanted) {
                runs.ring[i % RING] = h
                if (!runs.ends[last] && !runs.ends[only]) continue
                for (const [n, set] of runs.byLength) {
                    if (i + 1 < n) continue
                    const k = runs.key(i + 1, n)
                    if (set.has(k)) hit(k)
                }
            }
            prev = h
            i++
        })
    }

    /** 53 bits for the `n` words before `end`, their number included. */
    private key(end: number, n: number): number {
        let a = 0x9e3779b1 ^ n
        let b = 0x85ebca6b ^ n
        for (let i = end - n; i < end; i++) {
            const w = this.ring[i % RING]!
            a = Math.imul(a ^ w, 0x01000193)
            a ^= a >>> 15
            b = Math.imul(b + w, 0x5bd1e995)
            b ^= b >>> 13
        }
        return (a >>> 0) * 0x200000 + (b >>> 11)
    }
}

const baseOf = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1)
const stemOf = (rel: string) => rel.replace(/(\.base\.jsonl|\.[^./]+)$/i, '')

export function hiddenText(e: DenyEntry): string | null {
    // stands for files this process cannot name, let alone read
    if (e.kind === 'folder') throw new HiddenUnreadableError()
    let bytes: Buffer
    try {
        const st = statSync(e.abs)
        if (st.isDirectory()) return null
        // Linux's sandbox puts a device over a denied file, which reads as empty.
        if (!st.isFile()) throw new HiddenUnreadableError()
        bytes = readPlainBytesSync(e.abs)
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new HiddenUnreadableError()
        // A link whose target is away still hides what is there. Deleted since the walk: nothing to quote.
        if (lstatSync(e.abs, { throwIfNoEntry: false })) throw new HiddenUnreadableError('missing')
        return null
    }
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
    return bytes.subarray(0, 8192).includes(0) ? null : bytes.toString('utf8')
}

/** Whether a line shorter than a run says enough to be a quote by itself: three words, two with a digit
 *  among them, or one that mixes letters and digits. A heading, a lone word or a lone number turns up anywhere.
 *  `count` is the line's words as `eachWord` counts them, a character each in a script without spaces. */
function tellingLine(line: string, count: number): boolean {
    // The key that hides the note is no part of what it says.
    if (/^\s*(#|"?visibility"?\s*:)/.test(line)) return false
    if (count >= 3) return true
    return /\p{N}/u.test(line) && (count === 2 || /\p{L}/u.test(line))
}

/** `runs` are quotes wherever they stand; `lines`, whole short lines, only in what was said or read. */
function quotesIn(notes: DenyEntry[]): { runs: Runs; lines: Runs } {
    const runs = new Runs()
    const lines = new Runs()
    for (const e of notes) {
        const text = hiddenText(e)
        if (text === null) continue
        runs.add(wordsOf(text), RUN_WORDS)
        for (const line of text.split('\n')) {
            const words = wordsOf(line)
            if (words.length < RUN_WORDS && tellingLine(line, words.length)) lines.add(words)
        }
    }
    return { runs, lines }
}

/** A path as it stands in text that went through {@link foldCase}, its spaces plain or escaped. */
const typed = (path: string) =>
    foldCase(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\\\? ')
const AWAY = '(?<![\\p{L}\\p{N}])'

/** The vault and the folders it stands in, as a path starts with them. One can share its name with a hidden
 *  folder (`~/Documents/vault` hiding `Documents`) and is not it. */
function foldersAbove(vault: string): RegExp {
    const forms = new Set<string>()
    for (const root of [vault, realpathLoose(vault)])
        for (let dir = root; dirname(dir) !== dir; dir = dirname(dir)) {
            forms.add(dir)
            if (dir.startsWith(homedir() + '/')) forms.add('~' + dir.slice(homedir().length))
        }
    const longest = [...forms].sort((a, b) => b.length - a.length)
    return new RegExp(`${AWAY}(?:${longest.map(typed).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
}

/** `paths` identify a hidden file wherever they stand. `names` are bare file names, which do so only when no
 *  visible file's name ends the same way. `spelled` holds the paths without an extension, which read like
 *  prose once the slash is gone (`Health/Insurance`), so a match is looked at again as written; it is keyed by
 *  the match, since one pattern of every hidden path outgrows what a regex may hold. */
function namesIn(set: HiddenSet, visibleNames: string[]) {
    const visibleEnds = new Set<string>()
    for (const name of visibleNames) {
        const w = wordsOf(name)
        for (let i = 0; i < w.length; i++) visibleEnds.add(w.slice(i).join())
    }
    const paths = new Runs()
    const names = new Runs()
    const stems = new Runs()
    const spelled = new Map<number, string[]>()
    const whole = (runs: Runs, text: string) => runs.add(wordsOf(text).slice(-RING))
    const home = basename(set.vault)
    for (const e of set.entries) {
        if (e.kind === 'chat') {
            // A hidden chat is named by its session id.
            whole(paths, stemOf(baseOf(e.rel)))
            continue
        }
        if (!isNoteEntry(e)) continue
        const name = baseOf(e.rel)
        // A hidden folder's own `.git` is no note, and `git` is a word of half the commands in a log.
        if (name === '.git') continue
        // A note in the vault's root has no folder to tell it by, only the vault's own.
        const path = e.rel.includes('/') ? e.rel : `${home}/${e.rel}`
        whole(paths, path)
        const key = whole(stems, stemOf(path))
        if (key !== undefined) spelled.set(key, [...(spelled.get(key) ?? []), stemOf(path)])
        for (const alias of e.aliases ?? []) whole(paths, alias)
        if (!visibleEnds.has(wordsOf(name).join())) whole(names, name)
    }
    const either = (forms: string[], after: string) =>
        forms.length ? new RegExp(`${AWAY}(?:${forms.map(typed).join('|')})${after}`, 'iu') : null
    const folder = either(set.folders, '/[^\\s/"\'`\\\\]')
    const above = foldersAbove(set.vault)
    return {
        paths,
        names,
        stems,
        stemAt: (key: number, text: string) => either(spelled.get(key) ?? [], '(?![\\p{L}\\p{N}])')?.test(text) ?? false,
        // `Health/x`: whatever is or was in a hidden folder, deleted notes included.
        inFolder: (text: string) => (folder?.test(text) && folder.test(text.replace(above, ''))) ?? false,
    }
}

// ---- reading a log --------------------------------------------------------------------------------------

/** Claude Code's own records of a request. In a sandboxed chat they list every hidden path, as the sandbox's
 *  rules, so a name there says nothing about what the chat read. */
function isRequestRecord(o: LogRecord): boolean {
    return (
        o.type === 'api-request-shape' ||
        o.type === 'api-request-blob' ||
        o.attachment?.type === 'sandbox_instructions' ||
        o.attachment?.type === 'prompt_snapshot'
    )
}

/** What Bismuth's recall put beside a prompt. Its text is filtered by visibility already and holds memory
 *  notes and file names in passing, so only a full path counts there. */
function isRecallRecord(o: LogRecord): boolean {
    return o.attachment?.type === 'session_context' || o.attachment?.type === 'hook_additional_context'
}

/** The vault map in a recall block: it lists files the agent could open, so one hidden since was not read by it. */
const VAULT_MAP = /# Vault map \(\d+ notes\)\n[\s\S]*?(?=\n# Memory index|<\/bismuth-memory>|$)/

type LogRecord = { type?: string; cwd?: unknown; attachment?: { type?: string }; content?: string }

/** Fields that Claude Code fills in itself. A short hidden line that matches one (`text`, a date) is chance. */
const OWN_FIELDS = new Set(
    'type subtype role model id uuid parentUuid timestamp cwd sessionId version gitBranch name tool_use_id requestId userType entrypoint permissionMode slug promptId stop_reason'.split(' '),
)

/** Every string in a record, object keys included. `own` marks the ones Claude Code filled in. */
function eachString(v: unknown, f: (s: string, own: boolean) => void, own = false): void {
    if (typeof v === 'string') {
        // An image's bytes hold no words.
        if (v.length < 2000 || !/^[A-Za-z0-9+/=]+$/.test(v)) f(v, own)
    } else if (Array.isArray(v)) for (const x of v) eachString(x, f, own)
    else if (v && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) {
            if (/[^A-Za-z_]/.test(k)) f(k, false)
            eachString(x, f, OWN_FIELDS.has(k))
        }
}

/** `Private%2Fsecret.md`, as a request to the app spells a path. */
const unescapeUrl = (s: string) =>
    /%[0-9a-f]{2}/i.test(s)
        ? s.replace(/(%[0-9a-f]{2})+/gi, m => {
              try {
                  return decodeURIComponent(m)
              } catch {
                  return m
              }
          })
        : s

/** Every record of a chat: its log's lines, its subagents' lines, and its saved tool results. */
function* recordsOf(log: ChatLog): Generator<LogRecord> {
    yield* recordsIn(log.file)
    for (const file of log.agentFiles ?? []) yield* recordsIn(file)
    let side: string[]
    try {
        side = readdirSync(log.sideDir, { recursive: true }) as string[]
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
        throw err
    }
    for (const rel of side) {
        const file = join(log.sideDir, rel)
        if (lstatSync(file).isFile()) yield* recordsIn(file)
    }
}

function* recordsIn(file: string): Generator<LogRecord> {
    if (!file.endsWith('.jsonl')) {
        // Read whatever its bytes: `cat Private/*` saves pictures and notes in one file.
        yield { content: readPlainSync(file) }
        return
    }
    for (const line of linesOf(file)) {
        if (!line) continue
        try {
            yield JSON.parse(line) ?? {}
        } catch {
            yield { content: line }
        }
    }
}

// ---- which files a chat is -----------------------------------------------------------------------

/** Subagent logs that lie beside the chats instead of in a chat's own folder, by the chat they belong to;
 *  under `''` the ones that do not say, which count against every chat. */
function strayAgentLogs(dir: string): Map<string, string[]> {
    const by = new Map<string, string[]>()
    for (const f of readdirSync(dir)) {
        if (!/^agent-.*\.jsonl$/.test(f)) continue
        const file = join(dir, f)
        const id = chatOfAgentLog(file)
        by.set(id, [...(by.get(id) ?? []), file])
    }
    return by
}

function chatOfAgentLog(file: string): string {
    try {
        for (const line of linesOf(file)) {
            try {
                const id = JSON.parse(line).sessionId
                if (typeof id === 'string') return id
            } catch {}
        }
    } catch {}
    return ''
}

/** The logs of the chats `ids` in the log folder `dir`. */
export function chatLogs(dir: string, ids: string[]): ChatLog[] {
    const stray = strayAgentLogs(dir)
    return ids.map(id => ({
        id,
        file: join(dir, `${id}.jsonl`),
        sideDir: join(dir, id),
        agentFiles: [...(stray.get(id) ?? []), ...(stray.get('') ?? [])],
    }))
}

// ---- the judgement --------------------------------------------------------------------------------------

/** Files whose text is read to tell a hidden note's own words from words a visible file holds too. A kind
 *  missing here only withholds a chat more. */
const TEXT_EXT = new Set(
    '.md .jsonl .json .txt .csv .tsv .sheet .yaml .yml .toml .html .css .js .ts .tsx .py .sh .tex .bib .sql'.split(' '),
)

/** What a hidden set is looked for by, among the vault's `visible` files. Plain texts are judged by the same
 *  (hiddenInTexts.ts). */
export function hiddenLook(set: HiddenSet, visible: { name: string }[]) {
    return { ...quotesIn(set.entries.filter(isNoteEntry)), ...namesIn(set, visible.map(f => f.name)) }
}

export type HiddenLook = ReturnType<typeof hiddenLook>

/** Whether `s` names something hidden. The keys of the quotes it holds go to `quote`: whether those are
 *  hidden words is for {@link explainBy} to say. `request` and `recall`: see the records of those names.
 *  `own`: a field the program filled in itself. */
export function namesHidden(
    look: HiddenLook,
    s: string,
    quote: (key: number) => void,
    { request = false, recall = false, own = false } = {},
): boolean {
    const { runs, lines, paths, names, stems, stemAt, inFolder } = look
    let named = false
    const name = () => void (named = true)
    const plain = request ? s : unescapeUrl(recall ? s.replace(VAULT_MAP, '') : s)
    const stemmed = new Set<number>()
    const byName: [Runs, (k: number) => void][] = request
        ? []
        : [[paths, name], [stems, k => void stemmed.add(k)], ...(recall ? [] : [[names, name] as [Runs, () => void]])]
    const byQuote: [Runs, (k: number) => void][] =
        request || own ? [[runs, quote]] : [[runs, quote], [lines, quote]]
    if (plain === s) Runs.find(s, [...byQuote, ...byName])
    else {
        Runs.find(s, byQuote)
        Runs.find(plain, byName)
    }
    if (request) return named
    const written = foldText(plain)
    if (inFolder(written) || [...stemmed].some(k => stemAt(k, written))) named = true
    return named
}

/** Calls `held` with the key of every quote that the visible file `rel` holds too: those words are not hidden
 *  from anyone. A file that cannot be read explains nothing. */
export function explainBy(look: HiddenLook, vault: string, rel: string, held: (key: number) => void): void {
    if (!TEXT_EXT.has(extname(rel).toLowerCase())) return
    try {
        Runs.find(readPlainSync(join(vault, rel)), [[look.runs, held], [look.lines, held]])
    } catch {
        // Unreadable: its words stay unexplained, and the text stays withheld.
    }
}

/** Throws {@link HiddenUnreadableError} where this process cannot read all that `set` hides. */
export function checkHiddenReadable(set: HiddenSet, env: Record<string, string | undefined> = process.env): void {
    // Claude Code marks a shell it sandboxed. On Linux a denied file is empty there, not refused, so even
    // the list of hidden notes comes out short.
    if (env.SANDBOX_RUNTIME && (set.entries.some(isNoteEntry) || process.platform === 'linux'))
        throw new HiddenUnreadableError()
    const there = (folder: string) => statSync(join(set.vault, folder), { throwIfNoEntry: false })?.isDirectory()
    if (unseenForms(set.entries).length && !set.folders.every(there))
        throw new HiddenUnreadableError('missing')
}

/** How long the check runs before it lets the rest of the process go on: the app's server runs it too, and a
 *  vault's logs are hundreds of MB. */
const SLICE_MS = 10

function pacer(): { due(): boolean; rest(): Promise<void> } {
    let since = performance.now()
    return {
        due: () => performance.now() - since > SLICE_MS,
        rest: async () => {
            await new Promise<void>(r => setImmediate(r))
            since = performance.now()
        },
    }
}

/** The ids of the chats that hold something `set` hides, or that were not held in `home`, the vault whose past
 *  chats these are: two folders can share one log folder (`My Vault`, `My-Vault`). Never call it for the
 *  owner, who sees every chat. */
export async function chatsHoldingHidden(
    set: HiddenSet,
    logs: ChatLog[],
    opts: { home?: string; env?: Record<string, string | undefined> } = {},
): Promise<Set<string>> {
    const { vault, entries } = set
    const held = new Set<string>()
    checkHiddenReadable(set, opts.env ?? process.env)

    const visible = (await walkDir(vault, d => d.isFile(), rel => baseOf(rel) !== '.git')).filter(
        f => !isDeniedPath(entries, f.rel),
    )
    const look = hiddenLook(set, visible)
    const home = opts.home === undefined ? undefined : realpathLoose(opts.home)

    const pace = pacer()
    const quoted = new Map<string, Set<number>>()
    for (const log of logs) {
        const keys = new Set<number>()
        const quote = (k: number) => void keys.add(k)
        let named = false
        let cwd: unknown
        try {
            for (const o of recordsOf(log)) {
                if (pace.due()) await pace.rest()
                if (cwd === undefined && home !== undefined && typeof o.cwd === 'string') {
                    cwd = o.cwd
                    if (realpathLoose(o.cwd) !== home) named = true
                }
                const request = isRequestRecord(o)
                const recall = isRecallRecord(o)
                eachString(o, (s, own) => {
                    if (namesHidden(look, s, quote, { request, recall, own })) named = true
                })
                if (named) break
            }
        } catch {
            named = true
        }
        if (named) held.add(log.id)
        else if (keys.size) quoted.set(log.id, keys)
    }

    // Words a visible file holds too are not hidden from anyone.
    const open = new Set([...quoted.values()].flatMap(keys => [...keys]))
    const explain = (k: number) => void open.delete(k)
    for (const f of visible) {
        if (!open.size) break
        if (pace.due()) await pace.rest()
        explainBy(look, vault, f.rel, explain)
    }
    for (const [id, keys] of quoted) if ([...keys].some(k => open.has(k))) held.add(id)
    return held
}
