// app/src/moveTargets.ts
// The folders `Move to…` offers.
import type { TreeEntry } from '../../core/src/graph'
import { isUnder, parentOf } from './fileTreeOps'

/** A folder by its full path ("" = the vault root, labelled `top level`). */
export type MoveTarget = { path: string; label: string }

/** Where the items at `paths` can go: the root and every folder, but not one they are all in already, one of
 *  them or anything under it, or a dot folder or system folder. */
export function moveTargets(entries: TreeEntry[], paths: string[]): MoveTarget[] {
    const folders = new Set<string>()
    for (const e of entries) {
        const parts = e.path.split('/')
        const depth = e.kind === 'dir' ? parts.length : parts.length - 1
        for (let i = 1; i <= depth; i++) folders.add(parts.slice(0, i).join('/'))
    }
    const system = entries.filter(e => e.isSystemFolder).map(e => e.path)
    const open = (folder: string): boolean =>
        !paths.every(p => parentOf(p) === folder) && !paths.some(p => isUnder(folder, p))
    const listed = [...folders]
        .filter(f => !f.split('/').some(part => part.startsWith('.')) && !system.some(s => isUnder(f, s)) && open(f))
        .sort((a, b) => a.localeCompare(b))
        .map(f => ({ path: f, label: f }))
    return open('') ? [{ path: '', label: 'top level' }, ...listed] : listed
}
