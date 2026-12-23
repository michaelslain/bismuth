// app/src/blankDoc.ts
// A new spreadsheet or drawing, named the same from the file tree and from the commands.
import { uniqueChildName } from './fileTreeOps'
import type { TreeEntry } from '../../core/src/graph'

export type BlankDocKind = 'sheet' | 'draw'

export const blankDocName = (kind: BlankDocKind): string => `Untitled.${kind}`

/** Create one at the vault root and open it. A create that fails is handed to `failed`. */
export async function createBlankDoc(
    kind: BlankDocKind,
    io: {
        entries: () => Promise<TreeEntry[]>
        create: (path: string) => Promise<unknown>
        open: (path: string) => void
        failed: (e: unknown) => void
    },
): Promise<void> {
    try {
        const path = uniqueChildName(await io.entries(), '', blankDocName(kind))
        await io.create(path)
        io.open(path)
    } catch (e) {
        io.failed(e)
    }
}
