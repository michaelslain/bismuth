// A binary's companion note `<file>.md` stands for the binary: opening it shows the file.
import { binaryForCompanion } from '../../core/src/fileKinds'

/** The path to open for `path`: the binary a companion note stands for while `tree` still lists it,
 *  else `path` itself (a companion whose binary is gone is a normal note). */
export function companionTarget(path: string, tree: readonly { kind: string; path: string }[]): string {
    const bin = binaryForCompanion(path)
    return bin && tree.some(e => e.kind === 'file' && e.path === bin) ? bin : path
}
