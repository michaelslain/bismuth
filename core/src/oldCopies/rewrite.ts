// Making the snapshots of a repository of Bismuth's own anew without some of what they hold, and deleting that. What a
// snapshot has besides, its time and its message stay, and so does every place that names one (branches, checkpoints, the
// log of HEAD).
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { writeFileAtomicSync } from '../atomicWrite'
import { gitRaw } from '../daemonRuns/store'
import { isLinear } from './lines'
import { checkLock, deleteObjects, must, objectFolder, ownFile, SYNCED, textOf } from './gitObjects'

const NONE = /^0+$/
/** Refs that hold the objects of one run of the daemon, by their own hash and at no path. */
export const RUN_PINS = 'refs/bismuth/run-'

/** Why the snapshots at `vault` cannot be made anew, or null when they can. `email` is that of the commits Bismuth makes there. */
export async function whyStays(vault: string, email = 'vault@local'): Promise<string | null> {
    const ask = async (...args: string[]) => {
        const r = await gitRaw(vault, args)
        return r.code === 0 ? textOf(r).trim() : ''
    }
    const { git, objects } = await objectFolder(vault)
    const alternates = existsSync(join(objects, 'info', 'alternates')) ? readPlainSync(join(objects, 'info', 'alternates')).split('\n').filter(l => l && !/^\.\.\/bismuth-(old|now)$/.test(l)) : []
    const own = (await ask('config', '--local', 'user.email')) === email && !(await ask('remote')) && git === join(vault, '.git')
    // every one of them made by Bismuth, each after one other
    const made = (await ask('log', `--exclude=${RUN_PINS}*`, '--all', '--reflog', '--format=%H %ae %ce %P')).split('\n').filter(Boolean).map(l => l.split(' '))
    const theirs = made.some(([, author, committer]) => ![author, committer].every(e => e === email || e === 'bismuth@local'))
    const branches = !isLinear(made.map(([sha, , , ...parents]) => ({ sha: sha!, at: 0, parents: parents.filter(Boolean), changes: [] })))
    const names = (await ask('for-each-ref', '--format=%(objecttype) %(refname)')).split('\n').filter(Boolean)
    const odd = names.some(l => !l.startsWith('commit ') || l.startsWith('commit refs/replace/'))
    if (!own || theirs || branches || odd || alternates.length > 0 || existsSync(join(git, 'shallow')) || (existsSync(join(git, 'worktrees')) && readdirSync(join(git, 'worktrees')).length > 0))
        return YOURS
    if (['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'BISECT_LOG'].some(f => existsSync(join(git, f)))) return 'git is in the middle of something here'
    return null
}

/** Take away the names a rewrite gives the snapshots while it is at work. */
const forgetTemporary = (dir: string) => gitRaw(dir, ['for-each-ref', '--format=delete %(refname)', KEEP_REFS]).then(r => (r.out.length > 0 ? gitRaw(dir, ['update-ref', '--stdin'], { stdin: r.out }) : undefined))

/** What a delete is about to take is listed first, so that one cut short is finished by the next call: delete what that list
 *  has and nothing names any more. Resolves to what is still there of it. */
export async function finishDrop(dir: string): Promise<Set<string>> {
    await forgetTemporary(dir)
    const file = await ownFile(dir, 'going')
    if (!existsSync(file)) return new Set()
    const going = new Set(readFileSync(file, 'utf8').split('\n').filter(Boolean))
    const left = await deleteObjects(dir, going, async () => {
        const all = textOf(await must(dir, ['rev-list', '--objects', '--all', '--reflog', '--indexed-objects'])).split('\n')
        return new Set(all.map(l => l.split(' ')[0]!).filter(sha => going.has(sha)))
    })
    rmSync(file)
    return left
}

const YOURS = 'this is a git repository of yours'
const KEEP_REFS = 'refs/bismuth-rewrite/'
const te = new TextEncoder()

/** What becomes of the file `path`, which the commit `sha` sets to `blob`, or takes away where there is no blob: the blob it
 *  has from now on, or null to have the commit take the file away. */
export type Edit = (sha: string, path: string, blob?: string) => string | null | undefined
/** Whether a file may be another in the new form of the snapshot `sha`: `was` before and `is` now, zeros for none. Asked of
 *  every snapshot in turn, the first one first. */
export type IsRight = (sha: string, path: string, was: string, is: string) => boolean

/** The export of the commits after `edit`. What it holds is text, and where a line says how many bytes follow, those are
 *  passed on as they are. In each commit the files that go come before those that are written: a folder in the place of a file
 *  would go with it. */
function edited(stream: Uint8Array, edit: Edit): Uint8Array {
    const out: Uint8Array[] = []
    let commit = ''
    let written: Uint8Array[] = []
    const flush = () => {
        out.push(...written)
        written = []
    }
    for (let i = 0; i < stream.length; ) {
        const end = stream.indexOf(10, i)
        const stop = end === -1 ? stream.length : end + 1
        const whole = stream.subarray(i, stop)
        const line = new TextDecoder().decode(whole).replace(/\n$/, '')
        i = stop
        const file = /^(?:M (\d+) (\S+)|D) (.+)$/.exec(line)
        if (file) {
            const next = edit(commit, unquoted(file[3]!), file[2])
            if (!file[2]) out.push(whole)
            else if (next === null) out.push(te.encode(`D ${file[3]}\n`))
            else written.push(next === file[2] ? whole : te.encode(`M ${file[1]} ${next} ${file[3]}\n`))
            continue
        }
        flush()
        out.push(whole)
        const data = /^data (\d+)$/.exec(line)
        if (data) {
            i = stop + Number(data[1])
            out.push(stream.subarray(stop, i))
        } else if (line.startsWith('original-oid ')) commit = line.slice(13)
    }
    flush()
    return Buffer.concat(out)
}

/** A path as `fast-export` writes it: in quotes, with C escapes, when it has a sign that needs them. */
function unquoted(path: string): string {
    if (!path.startsWith('"')) return path
    const bytes: number[] = []
    const ESCAPES: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, '"': 34 }
    const s = path.slice(1, -1)
    for (let i = 0; i < s.length; i++) {
        if (s[i] !== '\\') {
            const c = String.fromCodePoint(s.codePointAt(i)!)
            bytes.push(...te.encode(c))
            i += c.length - 1
        } else if (/[0-7]/.test(s[i + 1]!)) {
            bytes.push(parseInt(s.slice(i + 1, i + 4), 8))
            i += 3
        } else bytes.push(ESCAPES[s[++i]!]!)
    }
    return new TextDecoder().decode(new Uint8Array(bytes))
}

/** Every file of the logs of refs. */
function refLogs(dir: string): string[] {
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return []
    return readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? refLogs(join(dir, d.name)) : d.isFile() ? [join(dir, d.name)] : []))
}


/**
 * Make every commit at `dir` anew after `edit`, and delete the blobs in `gone`. `isRight` is given what differs between each old
 * snapshot and its new form and says whether it should; where one should not, nothing changes. Resolves to those of `gone` that are still
 * there. The caller holds the turn of the repository and has asked {@link whyStays}.
 */
export async function rewrite(dir: string, edit: Edit, gone: Set<string>, isRight: IsRight): Promise<Set<string>> {
    const { git } = await objectFolder(dir)
    const refs = textOf(await must(dir, ['for-each-ref', '--format=%(refname) %(objectname) %(objecttype)'])).trim().split('\n').filter(Boolean).map(l => l.split(' ') as [string, string, string]).filter(([name]) => !name.startsWith(KEEP_REFS))
    const isPin = (name: string) => name.startsWith(RUN_PINS)
    const named = refs.filter(([name, , type]) => !isPin(name) && type === 'commit')
    const other = refs.find(([name, , type]) => !isPin(name) && type !== 'commit')
    if (other) throw new Error(YOURS)
    const head = textOf(await must(dir, ['rev-parse', 'HEAD'])).trim()
    const logs = refLogs(join(git, 'logs'))
    const logged = logs.flatMap(f => readPlainSync(f).split('\n').flatMap(l => /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) /.exec(l)?.slice(1, 3) ?? []))
    const tips = [...new Set([head, ...named.map(([, sha]) => sha), ...logged.filter(s => !NONE.test(s))])]
    const there = textOf(await must(dir, ['cat-file', '--batch-check'], { stdin: `${tips.join('\n')}\n` })).split('\n').flatMap((l, i) => (l.split(' ')[1] === 'commit' ? [tips[i]!] : []))

    // Each tip gets a name of its own for the export. The names in use change last, all at once.
    await forgetTemporary(dir)
    const [marks, seen] = [await ownFile(dir, 'marks'), await ownFile(dir, 'seen')]
    try {
        await must(dir, ['update-ref', '--stdin'], { stdin: there.map(s => `create ${KEEP_REFS}${s} ${s}\n`).join('') })
        const exported = await must(dir, ['fast-export', '--no-data', '--show-original-ids', '--reencode=no', '--signed-tags=strip', '--tag-of-filtered-object=rewrite', `--export-marks=${seen}`, ...there.map(s => KEEP_REFS + s)])
        await must(dir, [...SYNCED, 'fast-import', '--force', '--quiet', `--export-marks=${marks}`], { stdin: edited(exported.out, edit) })
        const read = (file: string) => new Map(readFileSync(file, 'utf8').trim().split('\n').map(l => l.split(' ') as [string, string]))
        const [was, is] = [read(seen), read(marks)]
        const next = new Map([...was].sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1))).flatMap(([mark, sha]) => (is.has(mark) ? [[sha, is.get(mark)!] as const] : [])))
        for (const s of there) if (!next.has(s)) throw new Error(`snapshot ${s} was not made anew`)
        await checkSame(dir, next, isRight)

        const pins = refs.filter(([name]) => isPin(name))
        const lines = [...named.map(([name, sha]) => `update ${name} ${next.get(sha)} ${sha}`)]
        for (const [name, sha] of pins) {
            const pin = await pinWithout(dir, sha, gone)
            if (pin !== sha) lines.push(pin ? `update ${name} ${pin} ${sha}` : `delete ${name} ${sha}`)
        }
        // a HEAD on no branch is a name too
        if ((await gitRaw(dir, ['symbolic-ref', '-q', 'HEAD'])).code !== 0) lines.push(`option no-deref\nupdate HEAD ${next.get(head)} ${head}`)
        await checkLock(dir)
        writeFileAtomicSync(await ownFile(dir, 'going'), `${[...gone].join('\n')}\n`, { mode: 0o600 })
        await must(dir, [...SYNCED, '-c', 'core.logAllRefUpdates=false', 'update-ref', '--stdin'], { stdin: `start\n${lines.join('\n')}\nprepare\ncommit\n` })
        for (const f of logs) {
            const text = readPlainSync(f)
            const made = text.replace(/^([0-9a-f]{40,64}) ([0-9a-f]{40,64})(?= )/gm, (_, a: string, b: string) => `${next.get(a) ?? a} ${next.get(b) ?? b}`)
            if (made !== text) writeFileAtomicSync(f, made)
        }
    } finally {
        await forgetTemporary(dir)
        for (const f of [marks, seen]) rmSync(f, { force: true })
    }
    rmSync(join(git, 'ORIG_HEAD'), { force: true })
    return finishDrop(dir)
}

/** Throws unless every snapshot has its time, its message and all its files as before, but for what `isRight` allows. */
async function checkSame(dir: string, next: Map<string, string>, isRight: IsRight): Promise<void> {
    const list = async (shas: string[], format: string) =>
        textOf(await must(dir, ['log', '--no-walk=unsorted', '--encoding=UTF-8', `--format=${format}%x00`, '--stdin'], { stdin: `${shas.join('\n')}\n` })).split('\0').map(l => l.replace(/^\n/, '')).slice(0, -1)
    const [was, is] = [[...next.keys()], [...next.values()]]
    const SAID = '%an%x01%ae%x01%ad%x01%cn%x01%ce%x01%cd%x01%B'
    const [a, b, before, after] = await Promise.all([list(was, SAID), list(is, SAID), list(was, '%T %P'), list(is, '%T %P')])
    const parents = (l: string) => l.split(' ').slice(1).filter(Boolean)
    if (a.length !== was.length || b.length !== is.length || a.some((l, i) => l !== b[i])) throw new Error('a snapshot would be lost')
    if (before.some((l, i) => parents(l).map(p => next.get(p)).join() !== parents(after[i]!).join())) throw new Error('a snapshot would be lost')
    const trees = before.map((l, i) => `${l.split(' ')[0]} ${after[i]!.split(' ')[0]}`)
    const parts = textOf(await must(dir, ['diff-tree', '-r', '--raw', '-z', '--no-renames', '--stdin'], { stdin: `${trees.join('\n')}\n` })).split('\0')
    // each pair begins with a line of its own, which ends before the first file of it
    let at = -1
    for (let i = 0; i < parts.length; i++) {
        let p = parts[i]!
        for (let head = /^[0-9a-f]{40,64} [0-9a-f]{40,64}\n/.exec(p); head; head = /^[0-9a-f]{40,64} [0-9a-f]{40,64}\n/.exec(p)) {
            at++
            p = p.slice(head[0].length)
        }
        if (!p) continue
        const [, , from, to] = p.split(' ')
        if (at < 0 || !isRight(was[at]!, parts[++i]!, from!, to!)) throw new Error('another file would change')
    }
}

/** The pin of a run without the blobs in `gone`: itself when it has none of them, null when it has no other. */
async function pinWithout(vault: string, pin: string, gone: Set<string>): Promise<string | null> {
    const lines = textOf(await must(vault, ['ls-tree', pin])).split('\n').filter(Boolean)
    const kept = lines.filter(l => !gone.has(l.split('\t')[1]!))
    if (kept.length === lines.length) return pin
    if (kept.length === 0) return null
    const tree = textOf(await must(vault, [...SYNCED, 'mktree'], { stdin: `${kept.join('\n')}\n` })).trim()
    const who = { GIT_AUTHOR_NAME: 'bismuth', GIT_AUTHOR_EMAIL: 'bismuth@local', GIT_COMMITTER_NAME: 'bismuth', GIT_COMMITTER_EMAIL: 'bismuth@local' }
    return textOf(await must(vault, [...SYNCED, 'commit-tree', tree, '-m', textOf(await must(vault, ['log', '-1', '--format=%s', pin])).trim()], { env: who })).trim()
}
