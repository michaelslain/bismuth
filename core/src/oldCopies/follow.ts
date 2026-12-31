// When the old copies of hidden notes are looked at while the app runs: at the start, after a change that may hide a note,
// and after each snapshot, which holds the hidden notes again.
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { readPlainBytes } from '@bismuth/memory'
import { isBasePath } from '../bases/basePath'
import { onSnapshot } from '../backup'
import { isSettingsPath } from '../changeClassifier'
import { otherVaults } from '../strayLink'
import { nameFoldFor } from '../diskNames'
import { readFolderVisibilityResult } from '../folderVisibility'
import { isVisibleToChannel, realOr, resolveFolderVisibility, visibilityOfBytes } from '../visibility'
import { followOldCopies } from './index'
import { hidesSomething, loadState } from './known'
import { hiddenNow } from './state'

/** How long after a change, so that one burst of changes is one look. */
const SOON_MS = 400
/** How long after the start the other vaults are looked at: the app has better things to do first. */
const OTHERS_MS = 20_000
/** How often it is asked whether another vault has a new snapshot, and every how many times whether it hides other notes. */
const OTHERS_EVERY_MS = 60_000
const NOTES_EVERY = 5

/** Whether a change of `paths` may hide or show something, or take a hidden note away. None are a change of unknown extent.
 *  Asked for every save, so it reads the changed notes alone. */
async function mayHide(vault: string, paths: string[]): Promise<boolean> {
    const s = loadState(vault)
    if (!s || paths.length === 0) return true
    const known = Object.keys(s.closed)
    let rules: Awaited<ReturnType<typeof readFolderVisibilityResult>> | undefined
    for (const p of paths) {
        if (isSettingsPath(p)) return true
        if (p.startsWith('.')) continue
        const st = statSync(join(vault, p), { throwIfNoEntry: false })
        if (!st) {
            if (known.some(k => k === p || k.startsWith(`${p}/`))) return true
        } else if (st.isDirectory()) return true
        else {
            const own = p.endsWith('.md') || isBasePath(p) ? await visibilityOfBytes(p, await readPlainBytes(join(vault, p))).catch(() => null) : undefined
            if (own === null) return true
            rules ??= await readFolderVisibilityResult(vault)
            if (!rules.ok) return true
            const says = own ?? resolveFolderVisibility(p, rules.map, nameFoldFor(vault))
            const wasShut = p in s.closed && !s.shown.includes(p)
            if (wasShut === isVisibleToChannel(says, 'daemon') || s.hidden.includes(p) === isVisibleToChannel(says, 'chat')) return true
        }
    }
    return false
}

export type Follower = {
    /** These paths of the vault changed; none when that is not known. */
    changed(paths: string[]): void
    stop(): void
}

/** Follows the vault from now on. `asks` is called when what the person is asked is another than before. */
export function followVault(vault: string, asks: () => void, soonMs = SOON_MS): Follower {
    let timer: ReturnType<typeof setTimeout> | undefined
    let isStopped = false
    const idsOf = () => loadState(vault)?.asks.map(a => a.id).join() ?? ''
    let shown = idsOf()
    const look = async () => {
        if (isStopped) return
        await followOldCopies(vault).catch(e => console.error('[old copies] the look at what is hidden failed:', e instanceof Error ? e.name : 'unknown'))
        const now = idsOf()
        if (now !== shown && !isStopped) asks()
        shown = now
    }
    const soon = () => {
        if (isStopped) return
        clearTimeout(timer)
        timer = setTimeout(() => void look(), soonMs)
    }
    const forget = onSnapshot(dir => {
        if (realOr(dir) === realOr(vault) && hidesSomething(vault)) soon()
    })
    soon()
    let again: ReturnType<typeof setTimeout> | undefined
    const seen = new Map<string, string>()
    const others = async (round: number) => {
        await closeInOthers(vault, seen, round % NOTES_EVERY === 0).catch(() => {})
        if (isStopped) return
        again = setTimeout(() => void others(round + 1), OTHERS_EVERY_MS)
        again.unref?.()
    }
    const later = setTimeout(() => void others(0), OTHERS_MS)
    later.unref?.()
    return {
        changed: paths => void mayHide(vault, paths).then(is => is && soon(), soon),
        stop() {
            isStopped = true
            clearTimeout(timer)
            clearTimeout(later)
            clearTimeout(again)
            forget()
        },
    }
}

/** Closes the old copies in the other vaults of this computer, one after another: in each once, then where a snapshot was
 *  made or, with `asksNotes`, other notes are hidden than at the last look. No app may be open that does it there. */
export async function closeInOthers(vault: string, seen: Map<string, string>, asksNotes: boolean): Promise<void> {
    for (const other of otherVaults(realOr(vault)) ?? []) {
        const stamp = () => ['logs/HEAD', 'index'].map(f => statSync(join(other, '.git', f), { throwIfNoEntry: false })?.mtimeMs).join()
        try {
            if (seen.get(other) === stamp() && !(asksNotes && (await hidesOther(other)))) continue
            await followOldCopies(other)
            seen.set(other, stamp())
        } catch {
            // a disk that is not there, or a vault that does not say what it hides: asked again the next time
        }
    }
}

async function hidesOther(vault: string): Promise<boolean> {
    const s = loadState(vault)
    if (!s) return true
    const now = await hiddenNow(vault)
    const names = (all: string[]) => [...all].sort().join('\0')
    return names(Object.keys(now.files)) !== names(Object.keys(s.closed).filter(p => p in now.files || s.hidden.includes(p))) || names(now.notes) !== names(s.hidden) || names(now.set.folders) !== names(s.shut)
}
