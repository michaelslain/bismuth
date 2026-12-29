// core/src/repoKinship.ts
// What the histories of two git repositories tell of each other: whether they are copies of one repository, also where
// none names the other as a remote, and by which other names a file went in them. It asks git, which reads the objects of
// a repository somebody else made and runs nothing that its config names (`gitEnv`).
import { spawnSync } from 'node:child_process'
import { gitEnv } from './backup'

const TIMEOUT_MS = 60_000

/** One checkout: its folder and its git folder. */
export type Checkout = { top: string; git: string }

/** A path as git has it. macOS may give a name back with its letters taken apart; elsewhere the two are two files. */
export const composed = (path: string): string => (process.platform === 'darwin' ? path.normalize('NFC') : path)

const run = (at: Checkout, args: string[], input?: string) =>
    spawnSync('git', [`--git-dir=${at.git}`, `--work-tree=${at.top}`, ...args], { cwd: at.top, env: gitEnv() as NodeJS.ProcessEnv, encoding: 'utf8', input, timeout: TIMEOUT_MS, maxBuffer: 1 << 30 })

const cannotTell = (at: Checkout) => new Error(`cannot tell which repositories ${at.top} is a copy of`)

function ask(at: Checkout, args: string[], input?: string): string {
    const r = run(at, args, input)
    if (r.status !== 0) throw cannotTell(at)
    return r.stdout
}

/** Asks each repository once, however many others it is compared with. */
export class Kinship {
    readonly #roots = new Map<string, string[]>()
    readonly #renames = new Map<string, [string, string][]>()

    /** The commits that nothing comes before: the first one, or in a shallow clone the oldest it has. */
    #rootsOf(at: Checkout): string[] {
        let roots = this.#roots.get(at.git)
        if (!roots) this.#roots.set(at.git, (roots = ask(at, ['rev-list', '--max-parents=0', '--all']).split('\n').filter(Boolean)))
        return roots
    }

    /** Whether the history of one begins in the other. Undefined where that of `b` cannot be read; throws where that of
     *  `a` cannot. */
    isShared(a: Checkout, b: Checkout): boolean | undefined {
        const ofA = this.#rootsOf(a)
        let ofB: string[]
        try {
            ofB = this.#rootsOf(b)
        } catch {
            return undefined
        }
        return ofA.some(c => ofB.includes(c)) || this.#has(a, ofB) || this.#has(b, ofA)
    }

    #has(at: Checkout, commits: string[]): boolean {
        if (commits.length === 0) return false
        // damaged objects are left out, with an error at the end
        return (run(at, ['cat-file', '--batch-check'], `${commits.join('\n')}\n`).stdout ?? '').split('\n').some(l => / commit \d+$/.test(l))
    }

    /** Each rename and each copy that a commit of the repository made, by the paths from its top folder: as far
     *  as they can be read. A merge is asked too, since a file can get its name there, and so is a copy that left a stub. */
    #renamesOf(at: Checkout): [string, string][] {
        let renames = this.#renames.get(at.git)
        if (!renames) {
            const r = run(at, ['log', '--all', '-m', '-M', '-C', '--no-rename-empty', '--diff-filter=RC', '--name-status', '-z', '--format=', '--no-ext-diff', '--no-textconv'])
            // one that took too long is not damaged, and may hold a name that is not known
            if (r.error) throw cannotTell(at)
            const out = r.stdout.split('\0')
            renames = []
            for (let i = 0; i + 2 < out.length; ) {
                // line ends stand between two commits
                if (/^\n*[RC]\d+$/.test(out[i]!)) renames.push([out[i + 1]!, out[(i += 3) - 1]!])
                else i++
            }
            this.#renames.set(at.git, renames)
        }
        return renames
    }

    /** Gives every name that a path had, or got, by the renames and copies of `checkouts`, itself included. */
    names(checkouts: Checkout[]): (path: string) => Set<string> {
        const next = new Map<string, Set<string>>()
        const join = (a: string, b: string) => void next.set(a, (next.get(a) ?? new Set()).add(b))
        for (const c of checkouts)
            for (const [from, to] of this.#renamesOf(c)) {
                join(from, to)
                join(to, from)
            }
        return path => {
            const found = new Set([path])
            // it grows meanwhile
            for (const at of found) for (const to of next.get(at) ?? []) found.add(to)
            return found
        }
    }

    /** The files of the last commit of the checkout, by their paths from its top folder, {@link composed}: none where
     *  that cannot be told. */
    known(at: Checkout): Set<string> {
        // a branch with no commit yet has no tree to list
        const r = run(at, ['ls-tree', '-r', '--name-only', '--full-tree', '-z', 'HEAD'])
        return new Set(r.status === 0 ? r.stdout.split('\0').filter(Boolean).map(composed) : [])
    }
}
