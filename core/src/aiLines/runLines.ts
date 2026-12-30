// core/src/aiLines/runLines.ts: marks what a daemon run wrote in notes with its own tools, from the snapshots that
// record its changes (daemonRuns/recorder.ts).
import { existsSync, lstatSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { areaRoot, gitRaw, readFileBlob } from '../daemonRuns/store'
import { buildDenyPaths, findDeniedEntry } from '../visibility'
import { copyOf, linksMoved, tellingLines } from './othersText'
import { hasLedger, isMarkable, moveLedgers, noteAiChange } from './store'

export type RunChange = { path: string; before: string | null; after: string | null }

/** More notes than this in one step is a bulk change (a pull, an import), not something the run wrote. */
const MAX_NOTES = 300
/** Marks not made by then are left out. */
const LIMIT_MS = 60_000
/** Notes looked at to find the one that a new note was. */
const MAX_LIKE = 1000

/** What git-crypt and git-lfs store in place of a file. */
const FILTERED = /^(\0GITCRYPT\0|version https:\/\/git-lfs)/

/** The texts of the blobs `names` of the vault's repo (an id, or `<tree>:<path>`), those that are there. */
async function blobs(vault: string, names: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    const asked = [...new Set(names)].filter(n => !n.includes('\n'))
    if (asked.length === 0) return out
    const r = await gitRaw(areaRoot(vault, 'vault'), ['cat-file', '--batch'], { stdin: `${asked.join('\n')}\n`, timeoutMs: LIMIT_MS })
    if (r.code !== 0) return out
    let at = 0
    for (const name of asked) {
        const end = r.out.indexOf(10, at)
        if (end === -1) break
        const head = /^[0-9a-f]+ (\w+) (\d+)$/.exec(new TextDecoder().decode(r.out.subarray(at, end)))
        at = end + 1
        if (!head) continue // missing
        if (head[1] === 'blob') out.set(name, new TextDecoder().decode(r.out.subarray(at, at + Number(head[2]))))
        at += Number(head[2]) + 1
    }
    return out
}

/** Marks the lines that the run `name` wrote in the notes among `changes`, all of one step. `trees`: the vault when the
 *  step began and when the run did. */
export async function markRunChanges(vault: string, name: string, changes: readonly RunChange[], trees: readonly string[]): Promise<void> {
    const notes = changes.filter(c => isMarkable(c.path))
    if (notes.length === 0 || notes.length > MAX_NOTES) return
    const until = Date.now() + LIMIT_MS
    const texts = await blobs(vault, notes.flatMap(c => [c.before, c.after]).filter(s => s !== null))
    for (const c of notes)
        for (const sha of [c.before, c.after])
            if (sha !== null && FILTERED.test(texts.get(sha) ?? ''))
                texts.set(sha, new TextDecoder().decode(await readFileBlob(vault, 'vault', c.path, sha)))
    // a note that the run moved or copied holds what the person wrote in it
    const from = new Map<string, { path: string; text: string }>()
    const moves: { from: string; to: string }[] = []
    const added = notes.filter(c => c.before === null && c.after !== null && texts.has(c.after))
    const ids = added.length > 0 ? await idsOf(vault, trees) : undefined
    // a run cannot have copied a note that is hidden from it; when that cannot be told, this throws
    const hidden = added.length > 0 ? await buildDenyPaths(vault, 'daemon') : []
    const isUsable = (path: string) => !findDeniedEntry(hidden, join(vault, path))
    const taken = new Set<string>()
    const left = new Map<string, boolean>()
    const isLeft = (path: string) => left.get(path) ?? (left.set(path, existsSync(join(vault, path))), left.get(path)!)
    /** Gone, and not the one that another new note was. */
    const isFree = (path: string) => !isLeft(path) && !taken.has(path)
    // new notes of which it is not known what they were: they are left unmarked
    const unknown = new Set<string>()
    for (const c of added) {
        if (Date.now() > until) return
        const after = texts.get(c.after!)!
        const alike = ids!.get(c.after!) ?? []
        const name = basename(c.path)
        const same = alike.find(p => basename(p) === name && isFree(p) && isUsable(p)) ?? alike.find(p => isFree(p) && isUsable(p)) ?? alike.find(isUsable)
        const was = same !== undefined ? { path: same, text: after } : await likeIt(vault, trees, c.path, after, isUsable, isFree)
        if (was === 'unknown') unknown.add(c.path)
        if (!was || was === 'unknown') continue
        from.set(c.path, was)
        if (!isFree(was.path)) continue
        taken.add(was.path)
        moves.push({ from: was.path, to: c.path })
        // a move by Bismuth has taken them along
        if (hasLedger(vault, was.path)) moveLedgers(vault, was.path, c.path)
    }
    for (const c of notes) {
        const after = c.after === null ? undefined : texts.get(c.after)
        const before = c.before === null ? (from.get(c.path)?.text ?? '') : texts.get(c.before)
        if (after === undefined || before === undefined || unknown.has(c.path) || Date.now() > until) continue
        const file = join(vault, c.path)
        // a link put there since leads to text that no snapshot holds
        if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue
        noteAiChange(vault, c.path, linksMoved(before, after, moves), after, { by: 'daemon', name }, readPlainSync(file))
    }
}

/** The notes of `trees` by the id of their text. */
async function idsOf(vault: string, trees: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>()
    for (const tree of new Set(trees)) {
        const r = await gitRaw(areaRoot(vault, 'vault'), ['ls-tree', '-r', '-z', tree], { timeoutMs: 10_000 })
        for (const entry of r.code === 0 ? new TextDecoder().decode(r.out).split('\0') : []) {
            const [, id, path] = /^\d+ blob ([0-9a-f]+)\t([^]*)$/.exec(entry) ?? []
            if (id && path && isMarkable(path)) out.get(id)?.push(path) ?? out.set(id, [path])
        }
    }
    return out
}

/** The note of one of `trees` that the new note `text` at `path` was; 'unknown' when git could not tell. */
async function likeIt(vault: string, trees: readonly string[], path: string, text: string, isUsable: (path: string) => boolean, isFree: (path: string) => boolean): Promise<{ path: string; text: string } | 'unknown' | undefined> {
    const lines = tellingLines(text)
    if (lines.length === 0) return undefined
    const found = await gitRaw(areaRoot(vault, 'vault'), ['grep', '-lzF', ...lines.flatMap(l => ['-e', l]), ...new Set(trees), '--', '*.md'], { timeoutMs: 10_000 })
    if (found.code === 1) return undefined // no note holds one
    if (found.code !== 0) return 'unknown'
    const pathOf = (name: string) => name.slice(name.indexOf(':') + 1)
    const names = new TextDecoder()
        .decode(found.out)
        .split('\0')
        .filter(n => n !== '' && isUsable(pathOf(n)))
    if (names.length > MAX_LIKE) return 'unknown'
    const texts = await blobs(vault, names)
    if (texts.size < names.length) return 'unknown'
    return copyOf(path, text, [...texts].map(([name, was]) => ({ path: pathOf(name), text: was })), isFree)
}
