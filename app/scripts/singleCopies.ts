// app/scripts/singleCopies.ts
// Keeps one copy of each editor package in the built app, and the right one. CodeMirror tells its
// extensions apart with `instanceof`, so an app holding two copies of @codemirror/state builds without
// a complaint and then opens no editor at all: "Unrecognized extension value in extension set". Old
// links left in node_modules bring the second copy in, and `bun install` can say "no changes" about them.
//
// Two layers, both used by vite.config.ts: `DEDUPE` makes Vite take the copy the app itself links, and
// `singleCopies()` fails the build when a copy other than bun.lock's got in anyway. [update]
// (core/src/selfUpdate.ts) knows that failure by the plugin's name, reinstalls and builds once more.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

/** Packages the app depends on directly, so Vite can always resolve them from the app. */
export const DEDUPE = [
    '@codemirror/state',
    '@codemirror/view',
    '@codemirror/language',
    '@codemirror/autocomplete',
    '@codemirror/commands',
    '@codemirror/lint',
    '@codemirror/search',
    '@lezer/highlight',
]

/** Every package that must be in the app once: those, and what only they bring in. */
export const SINGLE = [...DEDUPE, '@lezer/common', '@lezer/lr']

/** The plugin's name, which Rollup prints in front of its error. */
export const SINGLE_COPIES = 'bismuth-single-copies'

/** The folder a module's package sits in, and its name; null for a module of no scoped package. */
function packageOf(id: string): { name: string; dir: string } | null {
    const m = /^(.*[\\/]node_modules[\\/](@[^\\/]+[\\/][^\\/]+))[\\/]/.exec(id)
    return m && { name: m[2].replaceAll('\\', '/'), dir: m[1] }
}

/** The version bun.lock gives a package, or null when it lists none. */
export const lockedVersion = (lock: string, name: string): string | null =>
    lock.split(`\n    "${name}": ["${name}@`)[1]?.split('"')[0] ?? null

/** One line per copy among `ids` of a `SINGLE` package that is there twice, or once at a version other
 *  than bun.lock's. Empty when the build is right. */
export function wrongCopies(ids: Iterable<string>, lock: string, versionOf: (dir: string) => string): string[] {
    const copies = new Map<string, Set<string>>()
    for (const id of ids) {
        const pkg = packageOf(id)
        if (!pkg || !SINGLE.includes(pkg.name)) continue
        copies.set(pkg.name, (copies.get(pkg.name) ?? new Set()).add(pkg.dir))
    }
    return [...copies].flatMap(([name, dirs]) => {
        const want = lockedVersion(lock, name)
        const found = [...dirs].sort().map(dir => ({ dir, version: versionOf(dir) }))
        if (found.length === 1 && (!want || found[0].version === want)) return []
        return found.map(c => `  ${name} ${c.version} (bun.lock: ${want ?? 'none'}) from ${c.dir}`)
    })
}

/** Fails a build that holds a wrong copy; `root` is the folder of bun.lock. */
export function singleCopies(root: string): Plugin {
    return {
        name: SINGLE_COPIES,
        apply: 'build',
        buildEnd(error) {
            if (error) return
            const wrong = wrongCopies(
                this.getModuleIds(),
                readFileSync(join(root, 'bun.lock'), 'utf8'),
                dir => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version,
            )
            if (!wrong.length) return
            this.error(
                `node_modules holds old packages, and an app built from them can fail to open any editor:\n${wrong.join('\n')}\n` +
                    'Delete every node_modules folder in the repo, run `bun install`, and build again.',
            )
        },
    }
}
