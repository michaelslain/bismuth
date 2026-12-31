// The brain block: the bounded orientation text (profile, vault map, memory index) an agent session
// starts with, composed per channel and cached per vault until the vault or memory changes.
import {
    MEMORY_BANNER,
    MEMORY_BLOCK_TAG,
    defang,
    formatAnswers,
    formatProfile,
    formatSessionStart,
    isMemoryNoteVisibleToDaemon,
} from '@bismuth/memory'
import type { MemoryNote } from '@bismuth/memory'
import { resolve } from 'node:path'
import { withDeadline } from './deadline'
import { loadShownNotes } from './shownMemory'
import { buildVaultMap, formatVaultMap } from './vaultMap'
import type { VaultMap } from './vaultMap'
import { formatUsedFiles, rankUsedFiles, USED_BUDGET_CHARS, USED_WINDOW_DAYS } from './usedFiles'
import { noteUseRank } from './usedNotes'
import type { NoteUse } from './usedNotes'
import { buildDenyPaths } from './visibility'
import type { DenyEntry } from './visibility'

export type BrainChannel = 'chat' | 'daemon'

export const BRAIN_BUDGET_CHARS = 9500
const MAP_BUDGET_CHARS = 2200
const PROFILE_BUDGET_CHARS = 1500
const NOW_BUDGET_CHARS = 1500
const NOW_NOTE_NAME = 'now'
const DEFAULT_WAIT_MS = 1000
// A map older than this rebuilds even if nothing called invalidateBrain (long-lived processes).
const MAP_MAX_AGE_MS = 5 * 60 * 1000

export type BrainOpts = {
    vaultDir: string
    memoryDir: string | null
    channel: BrainChannel
    budgetChars?: number
    waitMs?: number
    /** The session's instructions settle the page on how to answer (chatAnswersNote.ts): they hold it, or it is hidden from the session. */
    instructed?: boolean
}

export type BrainDeps = {
    buildMap: (root: string, opts: { deny: DenyEntry[] }) => Promise<VaultMap>
    formatMap: (map: VaultMap, budgetChars: number) => string
    denyFor: (vaultDir: string, channel: BrainChannel) => Promise<DenyEntry[]>
    loadNotes: (memoryDir: string, channel: BrainChannel) => Promise<MemoryNote[]>
    /** The vault's most-used files, most used first (core/src/usedFiles.ts); built with the map and cached with it. */
    usedFiles?: (vaultDir: string, opts: { channel: BrainChannel; deny: DenyEntry[] }) => Promise<string[]>
    /** The memory notes agents opened in the vault's recent chats (core/src/usedNotes.ts); built and cached like `usedFiles`.
     *  Without it, or when it fails or is late, the index keeps the order the notes alone give; with no chats to go by it is ordered by when notes were written. */
    noteUses?: (vaultDir: string, opts: { channel: BrainChannel }) => Promise<NoteUse[]>
    formatProfile?: typeof formatProfile
    formatSessionStart?: typeof formatSessionStart
    now?: () => number
}

/** The `# Now (written <updated>)` section from the `now` note, its body cut at a line boundary;
 *  null when there is no such note or its body is empty. */
function formatNow(notes: MemoryNote[], maxChars: number): string | null {
    const now = notes.find(n => n.name === NOW_NOTE_NAME && (n.frontmatter.type as string) === 'now')
    const body = now?.content.trim()
    if (!now || !body) return null
    const kept: string[] = []
    let used = 0
    for (const line of body.split('\n')) {
        if (used + line.length + 1 > maxChars) break
        kept.push(line)
        used += line.length + 1
    }
    const text = kept.join('\n').trimEnd()
    if (!text) return null
    return `# Now (written ${now.frontmatter.updated})\n\n${text}`
}

// The most-used list builds beside the map and never holds it up: `used` fills in when it lands, and
// `usedReady` lets a caller wait for it within its own time.
type Built = { map: VaultMap; used: string[]; noteUses?: NoteUse[]; usedReady: Promise<void> }
type Entry = { built?: Built; builtAt?: number; pending?: Promise<Built | null> }

export function createBrainComposer(deps: BrainDeps) {
    const cache = new Map<string, Entry>()
    // Bumped by invalidate so a build that started before it never writes its stale map back.
    const generations = new Map<string, number>()
    const now = deps.now ?? Date.now
    const keyOf = (vaultDir: string, channel: BrainChannel) => `${resolve(vaultDir)}\0${channel}`
    const generation = (vaultDir: string) => generations.get(resolve(vaultDir)) ?? 0

    function mapFor(vaultDir: string, channel: BrainChannel, waitMs: number): Promise<Built | null> {
        const key = keyOf(vaultDir, channel)
        let entry = cache.get(key)
        if (entry?.built && now() - (entry.builtAt ?? 0) > MAP_MAX_AGE_MS) {
            entry.built = undefined
            entry.builtAt = undefined
        }
        if (entry?.built) return Promise.resolve(entry.built)
        if (!entry) {
            entry = {}
            cache.set(key, entry)
        }
        if (!entry.pending) {
            const gen = generation(vaultDir)
            const live = entry
            live.pending = (async () => {
                const deny = await deps.denyFor(vaultDir, channel)
                const used = deps.usedFiles ? deps.usedFiles(vaultDir, { channel, deny }).catch(() => []) : null
                const uses = deps.noteUses ? deps.noteUses(vaultDir, { channel }).catch(() => undefined) : null
                const map = await deps.buildMap(vaultDir, { deny })
                const built: Built = { map, used: [], usedReady: Promise.resolve() }
                built.usedReady = Promise.all([used?.then(u => void (built.used = u)), uses?.then(u => void (built.noteUses = u))]).then(() => {})
                if (generation(vaultDir) === gen && cache.get(key) === live) {
                    live.built = built
                    live.builtAt = now()
                }
                return built
            })()
                .catch(() => null)
                .finally(() => {
                    if (live.pending) live.pending = undefined
                })
        }
        const pending = entry.pending as Promise<Built | null>
        return withDeadline(pending, waitMs, null)
    }

    async function composeBrain(opts: BrainOpts): Promise<string | null> {
        const budget = opts.budgetChars ?? BRAIN_BUDGET_CHARS
        const waitMs = opts.waitMs ?? DEFAULT_WAIT_MS
        const started = now()
        const built = await mapFor(opts.vaultDir, opts.channel, waitMs)
        const map = built?.map
        if (built) {
            await withDeadline(built.usedReady, Math.max(0, waitMs - (now() - started)))
        }

        let notes: MemoryNote[] = []
        if (opts.memoryDir) {
            try {
                notes = (await deps.loadNotes(opts.memoryDir, opts.channel)).filter(isMemoryNoteVisibleToDaemon)
            } catch {
                notes = []
            }
        }

        const answers = opts.instructed || !notes.length ? null : formatAnswers(notes)
        const answersPart = answers ? [`# How to answer\n\n${answers}`] : []
        const sections: string[] = [...answersPart]
        const profile = notes.length ? (deps.formatProfile ?? formatProfile)(notes, PROFILE_BUDGET_CHARS) : null
        if (profile) sections.push(`# Who you are working with\n\n${profile.trim()}`)
        const nowSection = notes.length ? formatNow(notes, NOW_BUDGET_CHARS) : null
        if (nowSection) sections.push(nowSection)
        if (map && map.notes > 0) {
            const header = `# Vault map (${map.notes} notes)\n\n`
            // The most-used list takes its room out of the map's share, so the brain's total stays put.
            const used = formatUsedFiles(built?.used ?? [], USED_BUDGET_CHARS)
            // formatMap opens with its own title line; the brain's header already says it.
            const text = deps
                .formatMap(map, MAP_BUDGET_CHARS - header.length - (used ? used.length + 2 : 0))
                .replace(/^\s*# [^\n]*\n/, '')
                .trim()
            const body = [text, used].filter(Boolean).join('\n\n')
            if (body) sections.push(header + body)
        }
        const lead = sections.length ? `${sections.join('\n\n')}\n` : undefined

        const fmt = deps.formatSessionStart ?? formatSessionStart
        const profileParts = [
            ...answersPart,
            ...(profile ? [`# Who you are working with\n\n${profile.trim()}`] : []),
            ...(nowSection ? [nowSection] : []),
        ]
        const profileLead = profileParts.length ? `${profileParts.join('\n\n')}\n` : undefined
        const leads = [lead, profileLead && profileLead !== lead ? profileLead : undefined, undefined].filter(
            (l, i, all) => i === all.length - 1 || l !== undefined,
        )
        const rank = built?.noteUses ? noteUseRank(built.noteUses, now()) : undefined
        for (const l of leads) {
            const full = fmt(notes, { budgetChars: budget, ...(l ? { lead: l } : {}), ...(rank ? { rank } : {}) })
            if (!full) break // no notes: every lead variant yields null
            if (full.length <= budget) return full
        }
        if (!lead) return null
        // Nothing fit with the index: the lead alone, cut at a line boundary, always closed.
        const open = `<${MEMORY_BLOCK_TAG}>\n${MEMORY_BANNER}\n\n`
        const close = `</${MEMORY_BLOCK_TAG}>`
        const room = Math.max(0, budget - open.length - close.length - 1)
        let cut = lead.slice(0, room)
        if (lead.length > room) cut = cut.slice(0, Math.max(0, cut.lastIndexOf('\n')))
        return `${open}${defang(cut.trimEnd())}\n${close}`
    }

    function invalidateBrain(vaultDir: string): void {
        const dir = resolve(vaultDir)
        generations.set(dir, generation(dir) + 1)
        for (const channel of ['chat', 'daemon'] as const) cache.delete(keyOf(dir, channel))
    }

    return { composeBrain, invalidateBrain }
}

const shared = createBrainComposer({
    buildMap: (root, o) => buildVaultMap(root, o),
    formatMap: formatVaultMap,
    denyFor: (vaultDir, channel) => buildDenyPaths(vaultDir, channel),
    loadNotes: loadShownNotes,
    usedFiles: async (vaultDir, o) => {
        const { gatherUseEvents } = await import('./usedFilesEvidence')
        const at = Date.now()
        const sources = await gatherUseEvents(vaultDir, { ...o, now: at, days: USED_WINDOW_DAYS })
        return rankUsedFiles(sources, { now: at })
    },
    noteUses: async (vaultDir, o) => {
        const { gatherNoteUses } = await import('./usedFilesEvidence')
        return gatherNoteUses(vaultDir, { ...o, now: Date.now() })
    },
})

export const composeBrain: (opts: BrainOpts) => Promise<string | null> = shared.composeBrain
export const invalidateBrain: (vaultDir: string) => void = shared.invalidateBrain
