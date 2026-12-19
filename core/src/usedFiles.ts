// The brain's most-used files: the vault files agents opened in recent chats and the person edited, ranked by
// how often, as one flat list. Pure; core/src/usedFilesEvidence.ts gathers the events and core/src/brain.ts
// puts the list under the vault map. bench/brainUsedReplay.ts measured it against today's injection: a flat
// list beat the same files grouped by folder topic, and the window was fit on the replay's earlier sessions.

export type UseEvent = { path: string; at: number }

/** Days of evidence the list reads back from now. */
export const USED_WINDOW_DAYS = 30
/** Characters the list may take out of the map's share of the brain. */
export const USED_BUDGET_CHARS = 1000
export const USED_HEADING = `## most used (last ${USED_WINDOW_DAYS} days)`

/** Files ranked by use. Each source's counts are divided by that source's total, so chats and edits weigh the
 *  same whatever their volume; events outside the window are ignored. Ties go to the newer file, then by path. */
export function rankUsedFiles(sources: readonly (readonly UseEvent[])[], opts: { now: number; days?: number }): string[] {
    const since = opts.now - (opts.days ?? USED_WINDOW_DAYS) * 86_400_000
    const score = new Map<string, number>()
    const last = new Map<string, number>()
    for (const events of sources) {
        const live = events.filter(e => e.at >= since && e.at <= opts.now)
        if (!live.length) continue
        const w = 1 / live.length
        for (const e of live) {
            score.set(e.path, (score.get(e.path) ?? 0) + w)
            last.set(e.path, Math.max(last.get(e.path) ?? 0, e.at))
        }
    }
    return [...score.entries()]
        .sort((a, b) => b[1] - a[1] || last.get(b[0])! - last.get(a[0])! || (a[0] < b[0] ? -1 : 1))
        .map(([p]) => p)
}

/** The list as brain text of at most `budget` characters, whole lines only; empty when no file fits. */
export function formatUsedFiles(paths: readonly string[], budget = USED_BUDGET_CHARS): string {
    const lines = [USED_HEADING]
    let used = USED_HEADING.length
    for (const p of paths) {
        const line = `- ${p}`
        if (used + 1 + line.length > budget) break
        lines.push(line)
        used += 1 + line.length
    }
    return lines.length > 1 ? lines.join('\n') : ''
}
