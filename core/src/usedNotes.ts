// Which memory notes a session that starts now is likely to need: the order of the brain's memory index. A logistic
// model over how recently a note was written and how agents opened it in the vault's recent chats; its weights are fit
// by `bench/openingReplay.ts --index` on graded chats, on older chats than it is scored on. Pure:
// core/src/usedFilesEvidence.ts reads the chats.
import type { MemoryNote } from '@bismuth/memory'
import { WRITE_TOOLS } from './toolPaths'
import bundled from './usedNotesModel.json'

/** An agent opened the memory note `name` in `chat`. */
export type NoteUse = { name: string; at: number; chat: string }

/** Days of chats read back from now: as long as Claude Code keeps a chat's log. */
export const NOTE_USE_DAYS = 30
const DAY_MS = 86_400_000

export const USE_FEATURES = ['sinceWritten', 'sinceOpened', 'chatsOpened'] as const
export type UseFeature = (typeof USE_FEATURES)[number]
export type UsedNotesModel = { weights: Record<UseFeature, number>; bias: number; fitOn: Record<string, unknown> }

/** Every note's features as of `now`. A note nobody opened in the window reads as opened a whole window ago. */
export function noteUseFeatures(uses: readonly NoteUse[], now: number): (note: Pick<MemoryNote, 'name' | 'frontmatter'>) => Record<UseFeature, number> {
    const last = new Map<string, number>()
    const chats = new Map<string, Set<string>>()
    for (const u of uses) {
        if (u.at > now || u.at < now - NOTE_USE_DAYS * DAY_MS) continue
        last.set(u.name, Math.max(last.get(u.name) ?? 0, u.at))
        const seen = chats.get(u.name)
        if (seen) seen.add(u.chat)
        else chats.set(u.name, new Set([u.chat]))
    }
    return note => {
        const written = Date.parse(note.frontmatter.updated)
        const opened = last.get(note.name)
        return {
            // an unreadable date says nothing of when: as old as the memory gets
            sinceWritten: Math.log1p(Number.isNaN(written) ? 3650 : Math.max(0, (now - written) / DAY_MS)),
            sinceOpened: Math.log1p(opened === undefined ? NOTE_USE_DAYS : (now - opened) / DAY_MS),
            chatsOpened: Math.log1p(chats.get(note.name)?.size ?? 0),
        }
    }
}

/** The rank `formatSessionStart` orders the index by. */
export function noteUseRank(uses: readonly NoteUse[], now: number, model: UsedNotesModel = bundled): (note: Pick<MemoryNote, 'name' | 'frontmatter'>) => number {
    const of = noteUseFeatures(uses, now)
    return note => {
        const x = of(note)
        return USE_FEATURES.reduce((a, f) => a + model.weights[f] * x[f], model.bias)
    }
}

/** The memory notes one tool call names, when it is a read inside `.daemon/memory`: a path to a note, or bare names in
 *  a command that works in that folder. A name that is no note is dropped by whoever ranks. */
export function memoryNotesIn(tool: string, input: unknown): string[] {
    if (WRITE_TOOLS.has(tool)) return []
    const text = JSON.stringify(input ?? '').replace(/\\\\/g, '/').replace(/\\[nt]/g, ' ')
    if (!text.includes('.daemon/memory')) return []
    // words, then a look at each one's end: one pattern for both takes the square of a long word's length
    const names = text.split(/[\s"'`;|&<>()*\\]+/).flatMap(word => {
        const end = word.lastIndexOf('.md')
        if (end < 0 || /^\w/.test(word.slice(end + 3))) return []
        const path = word.slice(0, end)
        const at = path.lastIndexOf('.daemon/memory/')
        return [(at < 0 ? path : path.slice(at + '.daemon/memory/'.length)).replace(/^\.\//, '')]
    })
    return [...new Set(names)].filter(n => n && !n.startsWith('/'))
}
