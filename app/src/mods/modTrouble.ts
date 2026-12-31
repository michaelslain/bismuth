// app/src/mods/modTrouble.ts: why a mod is not running, or runs without the hidden notes, for the mods page. `short` is the few words
// a row shows on hover; `detail` is the full account its tooltip carries. A `reason` from core is both.
import type { ModListEntry } from '../../../core/src/mods/types'
import { faultTime } from './modTime'

type Troubled = Pick<ModListEntry, 'state' | 'problems' | 'lastFault' | 'reason'>

/** A few words on why the mod is not running, or null when it is simply on or off. */
export function troubleShort(m: Troubled): string | null {
    if (m.reason) return m.reason
    if (m.state === 'invalid') {
        const n = m.problems.length
        return `${n} ${n === 1 ? 'problem' : 'problems'} in mod.json`
    }
    if (m.state !== 'crashed' || !m.lastFault) return null
    return m.lastFault.kind === 'hung' ? 'stopped answering' : 'threw an error'
}

/** The full account: every manifest problem, or when and how the mod was switched off. */
export function troubleDetail(m: Troubled, now: Date): string | null {
    if (m.reason) return m.reason
    if (m.state === 'invalid') return m.problems.map(p => `${p.path}: ${p.message}`).join('\n')
    const f = m.lastFault
    if (m.state !== 'crashed' || !f) return null
    const at = faultTime(f.at, now)
    return f.kind === 'hung'
        ? `switched off at ${at}: it stopped answering during ${f.during}`
        : `switched off at ${at}: it threw during ${f.during}: ${f.message}`
}
