// A git process that dies leaves its locks behind: `index.lock` makes every later `git add` refuse to run,
// and `HEAD.lock` or the lock of the branch every later `git commit`. A lock is removed only when both hold: it is older than STALE_LOCK_MS, and no git process is
// working in the vault. git works from the top of its work tree, so that covers our own calls,
// another Bismuth process and a git the person runs (a commit waiting in their editor holds the
// lock for as long as they type). When that cannot be told, the lock stays.
import { readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync } from 'node:fs'
import { sep } from 'node:path'

export const STALE_LOCK_MS = 10 * 60_000

/** The working directory of every running `git`. Throws when it cannot be read. */
function gitWorkingDirs(): string[] {
    if (process.platform === 'linux') {
        return readdirSync('/proc').flatMap(pid => {
            try {
                if (readFileSync(`/proc/${pid}/comm`, 'utf8').trim() !== 'git') return []
                return [readlinkSync(`/proc/${pid}/cwd`)]
            } catch {
                return [] // not a process, gone, or another user's
            }
        })
    }
    const r = Bun.spawnSync(['lsof', '-w', '-a', '-c', '/^git$/', '-d', 'cwd', '-Fn'])
    // lsof exits 1 and says nothing when no process matches
    if (r.exitCode !== 0 && r.stderr.toString().trim() !== '') throw new Error(r.stderr.toString())
    return r.stdout
        .toString()
        .split('\n')
        .filter(l => l.startsWith('n'))
        .map(l => l.slice(1))
}

function gitRunsIn(dir: string): boolean {
    // Windows does not tell another process's working directory, so any git counts there.
    if (process.platform === 'win32') {
        const r = Bun.spawnSync(['tasklist', '/NH', '/FI', 'IMAGENAME eq git.exe'])
        return r.exitCode !== 0 || r.stdout.toString().includes('git.exe')
    }
    const real = realpathSync.native(dir)
    return gitWorkingDirs().some(cwd => cwd === real || cwd.startsWith(real + sep))
}

/** Remove `lock`, a git lock of the work tree at `dir`, when it is provably left over. */
export function removeStaleLock(dir: string, lock: string): void {
    try {
        if (Date.now() - statSync(lock).mtimeMs < STALE_LOCK_MS) return
        if (gitRunsIn(dir)) return
        rmSync(lock)
    } catch {
        /* no lock, or no way to tell: git's own error on the next call says what is wrong */
    }
}
