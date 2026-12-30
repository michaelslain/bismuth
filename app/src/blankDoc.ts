// app/src/blankDoc.ts
// A new item in the vault: what it is called (the same from the file tree and from the commands), and
// making one at the vault root without the file tree.
import { BASE_VIEW_KINDS, uniqueBaseFileName } from './baseViews'
import { uniqueChildName } from './fileTreeOps'
import { keepCommand } from './outsideCommand'
import type { TreeEntry } from '../../core/src/graph'

/** Every item the app can create. `base` is a `.base.jsonl` seeded with baseTemplate; the rest are the
 *  backend's blank file or folder. */
export type CreateKind = 'file' | 'dir' | 'base' | 'sheet' | 'draw'

/** A free name for a new `kind` in `parentDir`. A base is named after its `view`. */
export function newItemName(
    kind: CreateKind,
    entries: TreeEntry[],
    parentDir: string,
    view?: string,
): string {
    const label = BASE_VIEW_KINDS.find(v => v.view === view)?.label ?? 'Base'
    const name =
        kind === 'dir'
            ? 'New Folder'
            : kind === 'base'
              ? uniqueBaseFileName(entries.map(e => e.path), parentDir, label)
              : kind === 'file'
                ? 'Untitled.md'
                : `Untitled.${kind}`
    return uniqueChildName(entries, parentDir, name)
}

/** Create one at the vault root and open it. `fill` writes what it starts with, before it opens. A
 *  step that fails is handed to `failed`, and nothing opens. */
export async function createAtRoot(
    kind: CreateKind,
    view: string | undefined,
    io: {
        entries: () => Promise<TreeEntry[]>
        create: (path: string, kind: 'file' | 'dir') => Promise<unknown>
        fill?: (path: string) => Promise<unknown>
        open: (path: string) => void
        failed: (e: unknown) => void
    },
): Promise<void> {
    const forIt = keepCommand()
    try {
        const path = newItemName(kind, await io.entries(), '', view)
        await forIt(() => io.create(path, kind === 'dir' ? 'dir' : 'file'))
        await io.fill?.(path)
        io.open(path)
    } catch (e) {
        io.failed(e)
    }
}
