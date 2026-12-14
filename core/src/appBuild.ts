// core/src/appBuild.ts — which build of Bismuth this process is. Every package says `0.1.0`, so the
// version alone cannot tell two builds apart; the commit and the build time can. A bundled app reads
// them (and, for a release build, the version it was released as) from the `build-origin.json` its build baked into the tools resource (BISMUTH_INSTALL_SRC,
// app/scripts/build-bismuth-tools.ts). A run from source reads the checkout's HEAD commit and its
// commit time. Each saved error carries this stamp (appErrors.ts), so an error from a build older
// than the fix for it reads as fixed, and feedback's app version is the same stamp (feedback.ts).
// Never throws: a stamp it cannot work out is just the version.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import corePkg from '../package.json'

export type AppBuild = {
    /** The package version, `0.1.0`. */
    version: string
    /** The commit the build was made from, 12 characters. */
    sha?: string
    /** When it was built (a bundle), or when its commit was made (a run from source). */
    builtAt?: string
}

const SHA_LEN = 12

/** Pure: the stamp a `build-origin.json` text describes, or null when it names no commit. */
export function buildFromOrigin(text: string, version: string): AppBuild | null {
    try {
        const o = JSON.parse(text) as { kind?: unknown; version?: unknown; sha?: unknown; builtAt?: unknown }
        if (typeof o.sha !== 'string' || !o.sha.trim()) return null
        // A release build's package versions are all `0.1.0`; the version it was released as is the
        // one that names it.
        const released = o.kind === 'release' && typeof o.version === 'string' && o.version.trim()
        const b: AppBuild = { version: released ? (o.version as string).trim() : version, sha: o.sha.trim().slice(0, SHA_LEN) }
        if (typeof o.builtAt === 'string' && o.builtAt.trim()) b.builtAt = o.builtAt.trim()
        return b
    } catch {
        return null
    }
}

/** Pure: one line naming a build, `0.1.0+63d24c5b22fd`. Feedback's `appVersion` and `bismuth
 *  errors` show it. */
export function buildLabel(b: AppBuild): string {
    return b.sha ? `${b.version}+${b.sha}` : b.version
}

function fromSource(version: string): AppBuild {
    const r = spawnSync('git', ['-C', import.meta.dir, 'log', '-1', '--format=%H %cI'], {
        encoding: 'utf8',
        timeout: 5000,
    })
    const [sha, at] = r.status === 0 ? r.stdout.trim().split(' ') : []
    if (!sha) return { version }
    return at ? { version, sha: sha.slice(0, SHA_LEN), builtAt: at } : { version, sha: sha.slice(0, SHA_LEN) }
}

let cached: AppBuild | undefined

/** This process's build, worked out once. `env` is the test seam for the bundle path. */
export function appBuild(env: Record<string, string | undefined> = process.env): AppBuild {
    if (cached && env === process.env) return cached
    const version = corePkg.version
    let b: AppBuild | null = null
    const src = env.BISMUTH_INSTALL_SRC
    if (src) {
        const file = join(src, 'build-origin.json')
        if (existsSync(file)) {
            try {
                b = buildFromOrigin(readFileSync(file, 'utf8'), version)
            } catch {}
        }
    }
    const out = b ?? fromSource(version)
    if (env === process.env) cached = out
    return out
}
