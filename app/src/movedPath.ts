// app/src/movedPath.ts
//
// What a move or a change of `from` means for one path. Both are told by the path that was acted on: moving
// a folder says `from` and `to` of the folder, and the server's change event then names the folder, never
// the notes in it. Whoever holds something by path asks here, so a note under a moved folder counts too.
import { isUnder } from './fileTreeOps'

/** Where `path` is once `from` (a file, or a folder and everything in it) is at `to`. */
export function movedPath(path: string, from: string, to: string): string {
    return isUnder(path, from) ? to + path.slice(from.length) : path
}

/** The entries of `map` at or under `from`, taken out of it, each with the path it has under `to`. */
export function takeMoved<T>(map: Map<string, T>, from: string, to: string): [string, T][] {
    const taken: [string, T][] = []
    for (const [path, value] of [...map]) {
        if (!isUnder(path, from)) continue
        map.delete(path)
        taken.push([movedPath(path, from, to), value])
    }
    return taken
}

/** Whether a server change that names `paths` may have changed `path`: it, a folder it is in, or no path at
 *  all, which says that anything may have changed. */
export function touchesPath(paths: string[], path: string): boolean {
    return paths.length === 0 || paths.some(p => isUnder(path, p))
}
