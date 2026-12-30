// Which plain texts (an error of the app, a chat of a backend that keeps no log here) hold something a vault
// hides, judged as a chat's log is (hiddenInChats.ts): the text names a hidden file, or holds a run of words or
// a whole short line that stands in a hidden file and in no visible one. It fails closed in the same cases.
//
// What one HiddenSet hides is read once, however many texts are judged against it, and so is each visible file
// that has to be read to tell whose words a quote is.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
    checkHiddenReadable,
    explainBy,
    hiddenLook,
    hiddenSet,
    namesHidden,
    type HiddenLook,
    type HiddenSet,
} from './hiddenInChats'
import { hidesAnything, isDeniedPath, type VisibilityChannel } from './visibility'

export { HiddenUnreadableError } from './hiddenInChats'

export type TextItem = { id: string; text: string }

type Prepared = {
    look: HiddenLook
    visible: { name: string; rel: string }[]
    /** By quote, whether a visible file holds it too. */
    open: Map<number, boolean>
}

const prepared = new WeakMap<HiddenSet, Prepared>()

/** Every file of the vault, git's own left out, as hiddenInChats walks it. */
function filesOf(vault: string, folder = ''): { name: string; rel: string }[] {
    let entries
    try {
        entries = readdirSync(join(vault, folder), { withFileTypes: true })
    } catch {
        return []
    }
    return entries.flatMap(d => {
        if (d.name === '.git') return []
        const rel = folder ? `${folder}/${d.name}` : d.name
        if (d.isDirectory()) return filesOf(vault, rel)
        return d.isFile() ? [{ name: d.name, rel }] : []
    })
}

function prepare(set: HiddenSet): Prepared {
    let p = prepared.get(set)
    if (!p) {
        const visible = filesOf(set.vault).filter(f => !isDeniedPath(set.entries, f.rel))
        prepared.set(set, (p = { look: hiddenLook(set, visible), visible, open: new Map() }))
    }
    return p
}

/** The ids of the items that name or quote a hidden note. */
export function textsHoldingHidden(set: HiddenSet, items: TextItem[]): Set<string> {
    checkHiddenReadable(set)
    const held = new Set<string>()
    if (!items.length || (!hidesAnything(set.entries) && !set.folders.length)) return held
    const { look, visible, open } = prepare(set)
    const quoted: [string, number[]][] = []
    const unknown = new Set<number>()
    for (const { id, text } of items) {
        const keys: number[] = []
        if (namesHidden(look, text, k => void keys.push(k))) held.add(id)
        else if (keys.length) {
            quoted.push([id, keys])
            for (const k of keys) if (!open.has(k)) unknown.add(k)
        }
    }
    const found = new Set<number>()
    for (const f of visible) {
        if (!unknown.size) break
        explainBy(look, set.vault, f.rel, k => {
            if (unknown.delete(k)) found.add(k)
        })
    }
    for (const k of found) open.set(k, true)
    for (const k of unknown) open.set(k, false)
    for (const [id, keys] of quoted) if (keys.some(k => !open.get(k))) held.add(id)
    return held
}

/** `items` without those whose text names or quotes a note hidden from `channel` in `vault`. */
export async function withoutHiddenTexts<T>(
    vault: string,
    channel: VisibilityChannel,
    items: T[],
    textOf: (item: T) => string,
): Promise<T[]> {
    if (!items.length) return items
    const held = textsHoldingHidden(
        await hiddenSet(vault, channel),
        items.map((item, i) => ({ id: String(i), text: textOf(item) })),
    )
    return items.filter((_, i) => !held.has(String(i)))
}
