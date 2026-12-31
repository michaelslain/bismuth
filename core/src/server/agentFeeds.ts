// core/src/server/agentFeeds.ts
// What an agent is told of what has no one note's path to judge it by: free text (logs, pages, crons), which
// may name or quote a hidden note, and the live stream of changed paths.
import { join, posix } from 'node:path'
import { checkHiddenReadable, hiddenSet, type HiddenSet } from '../hiddenInChats'
import { textsHoldingHidden } from '../hiddenInTexts'
import { formatEvent } from '../sse'
import { buildDenyPaths, hidesAnything, isDeniedPath, isNoteEntry, type DenyEntry, type VisibilityChannel } from '../visibility'
import { shownPaths } from '../visibilityFilter'

/** Folders whose words show nothing is public: the daemon and agents write them, and what they copied out of a
 *  note before it was hidden stands there. */
const NOT_PUBLIC = ['.daemon', '.trash']

/** What the app itself writes in these fields, such as the name of a log's day file: no words of a note. Any other
 *  value there is read like the rest, since a script can write a log line too. */
const FIXED: Record<string, RegExp> = {
    file: /^activity-\d{4}-\d\d-\d\d\.jsonl$/,
    ts: /^[\d:.TZ+-]+$/,
    on: /^(schedule|file-change)$/,
    kind: /^(cron|process|daemon|session|doctor|page|button)$/,
    event: /^(brain-started|cron-retired|exited|finished|reaped|restarting|spawn-failed|started)$/,
    outcome: /^(existing|killed|nothing|saved|success)$/,
    status: /^(dismissed|done|failed|pending|running|working)$/,
}
const isFixed = (key: string, value: unknown): boolean => typeof value === 'string' && Object.hasOwn(FIXED, key) && FIXED[key]!.test(value)

/** Every string in `value` that may hold words of a note, keys left out, a line each. */
function stringsOf(value: unknown): string {
    if (typeof value === 'string') return value
    if (!value || typeof value !== 'object') return ''
    return Object.entries(value).filter(([key, held]) => !isFixed(key, held)).map(([, held]) => stringsOf(held)).filter(Boolean).join('\n')
}

/** Whether a text names one of the notes `entries` hides by its title alone, as a page or a log line writes it:
 *  textsHoldingHidden reads a log, where a note is named by its file. */
function titleIn(entries: DenyEntry[]): (text: string) => boolean {
    const titles = entries
        .filter(isNoteEntry)
        .map(e => posix.basename(e.rel).replace(/\.[^.]+$/, '').normalize('NFC'))
        .filter(Boolean)
        .map(title => title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    if (!titles.length) return () => false
    const named = new RegExp(`(?<![\\p{L}\\p{N}])(?:${titles.join('|')})(?![\\p{L}\\p{N}])`, 'iu')
    return text => named.test(text.normalize('NFC'))
}

/** `items` without those that sit in a hidden file, or name or quote one. `entries` is the caller's list. */
export async function shownItems<T>(
    vault: string,
    channel: VisibilityChannel,
    entries: DenyEntry[],
    items: T[],
    pathOf?: (item: T) => string,
): Promise<T[]> {
    if (!items.length) return items
    const set = await hiddenSet(vault, channel, entries)
    if (!hidesAnything(set.entries) && !set.folders.length) return items
    checkHiddenReadable(set)
    // a `runs` entry is not read for what it hides, and no words in it count as public
    const judged: HiddenSet = {
        ...set,
        entries: [...set.entries, ...NOT_PUBLIC.map(rel => ({ rel, abs: join(vault, rel), kind: 'runs' as const }))],
    }
    const texts = items.map((item, i) => ({ id: String(i), text: stringsOf(item) }))
    const held = textsHoldingHidden(judged, texts)
    const isTitled = titleIn(set.entries)
    return items.filter(
        (item, i) => !held.has(String(i)) && !isTitled(texts[i]!.text) && !(pathOf && isDeniedPath(set.entries, pathOf(item))),
    )
}

type SseController = ReadableStreamDefaultController<Uint8Array>

/** Stands in for `out` among the event stream's clients: each event is passed on without the paths hidden from
 *  `channel`, and not at all when it named only those. */
export function agentEvents(vault: string, channel: VisibilityChannel, out: SseController): SseController {
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()
    // every note seen hidden while the stream is open: one that is deleted is on no later list
    const seen = new Set<string>()
    const remember = async () => {
        for (const e of await buildDenyPaths(vault, channel)) if (isNoteEntry(e)) seen.add(e.rel)
    }
    const wasHidden = (path: string) => [...seen].some(rel => path === rel || path.startsWith(`${rel}/`))
    let chain: Promise<void> = remember().catch(() => {})
    const pass = async (frame: Uint8Array) => {
        const event = JSON.parse(decoder.decode(frame).slice('data: '.length)) as { paths?: string[]; asks?: boolean }
        // what the person is asked about a note just hidden
        if (event.asks) return
        if (!event.paths?.length) return out.enqueue(frame)
        await remember()
        const paths = (await shownPaths(vault, channel, event.paths)).filter(p => !wasHidden(p))
        if (paths.length) out.enqueue(encoder.encode(formatEvent({ ...event, paths })))
    }
    return {
        // one after another, so events keep their order. What cannot be judged is dropped, as is one for a closed stream.
        enqueue(frame: Uint8Array) {
            chain = chain.then(() => pass(frame)).catch(() => {})
        },
    } as SseController
}
