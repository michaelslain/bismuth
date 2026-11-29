// Prebuild step: stage relay/ as a Tauri resource so the bundled app's terminal tabs can
// auto-load the agent-graph relay plugin. At runtime the compiled core sidecar resolves
// BISMUTH_RELAY_BUNDLE to this staged dir (core/src/terminal.ts) — import.meta.dir is a virtual
// path in the compiled binary, so the source-relative relay/ wouldn't exist.
//
// Excludes:
//   - node_modules/  (dev-only @types/bun + typescript; the hook scripts use Bun builtins)
//   - .mcp.json      (the bismuth MCP is installed MACHINE-WIDE instead — see
//                     core/src/bismuthInstall.ts — so the bundled relay is hooks-only.
//                     Dev keeps relay/.mcp.json untouched.)
//
// The staged dir is gitignored. Run: cd app && bun run scripts/bundle-relay.ts
//   (or the `prebundle:relay` package.json script).
import { cpSync, rmSync, existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'

export type StageRelayOptions = {
    relayDir: string
    memoryDir: string
    stagedDir: string
}

type PackageJson = { name?: string; dependencies?: Record<string, string> }

const readPackageJson = (dir: string): PackageJson =>
    JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))

// Node resolution from `fromDir`: the nearest `node_modules/<name>` walking up. Bun's isolated
// installs make these symlinks into node_modules/.bun/, so the real path is what gets copied.
export const findPackageDir = (
    name: string,
    fromDir: string,
): string | null => {
    let dir = fromDir
    for (;;) {
        const candidate = join(dir, 'node_modules', name)
        if (existsSync(join(candidate, 'package.json')))
            return realpathSync(candidate)
        const parent = dirname(dir)
        if (parent === dir) return null
        dir = parent
    }
}

// Copy every runtime dependency of the package at `pkgDir` (and theirs, transitively) into
// `nodeModulesDir`, flat. A name already staged is skipped: one copy per package name, which
// holds while the tree has no version conflicts (memory's runtime tree is `yaml` alone).
export const stageRuntimeDeps = (
    pkgDir: string,
    nodeModulesDir: string,
    staged: Set<string> = new Set(),
): Set<string> => {
    for (const name of Object.keys(
        readPackageJson(pkgDir).dependencies ?? {},
    )) {
        if (staged.has(name)) continue
        const depDir = findPackageDir(name, pkgDir)
        if (!depDir)
            throw new Error(
                `runtime dependency ${name} of ${pkgDir} is not installed`,
            )
        staged.add(name)
        cpSync(depDir, join(nodeModulesDir, name), {
            recursive: true,
            dereference: true,
            filter: src => basename(src) !== 'node_modules',
        })
        stageRuntimeDeps(depDir, nodeModulesDir, staged)
    }
    return staged
}

export const stageRelay = ({
    relayDir,
    memoryDir,
    stagedDir,
}: StageRelayOptions): string[] => {
    if (!existsSync(relayDir))
        throw new Error(`relay/ not found at ${relayDir}`)
    if (!existsSync(memoryDir))
        throw new Error(`memory/ not found at ${memoryDir}`)

    rmSync(stagedDir, { recursive: true, force: true })
    cpSync(relayDir, stagedDir, {
        recursive: true,
        filter: src => {
            const b = basename(src)
            // Drop node_modules (dev-only), .mcp.json (machine-wide install instead), and the
            // stray .zsh_history artifact (the bundle is read-only, so zsh would fail to lock it).
            //
            // `test` is dropped for TWO reasons. It is dead weight in a shipped .app — but more
            // importantly it breaks test discovery: `bun test <name>` is a SUBSTRING match on the
            // whole path, so a staged copy at app/src-tauri/resources/relay/test/ matches `relay`
            // just as the real relay/test/ does. With the staged copy plus the two under
            // src-tauri/target/, `bun test relay` ran 36 tests against a 16-test file — and would
            // happily run a STALE copy of a test whose source had since changed.
            return (
                b !== 'node_modules' &&
                b !== '.mcp.json' &&
                b !== '.zsh_history' &&
                b !== 'test'
            )
        },
    })

    // Stage @bismuth/memory into the bundle's node_modules so the recall/collect hooks'
    // `import "@bismuth/memory"` resolves at runtime. In dev this comes from the Bun workspace
    // symlink (relay/node_modules/@bismuth/memory -> ../../memory), but the copy above drops
    // node_modules entirely, so a real copy ships here, beside memory's own runtime
    // dependencies (its package.json `dependencies`, e.g. `yaml`): the app bundle sits outside
    // the repo, so nothing up the tree would resolve them.
    const nodeModulesDir = join(stagedDir, 'node_modules')
    cpSync(memoryDir, join(nodeModulesDir, '@bismuth', 'memory'), {
        recursive: true,
        // The package's own node_modules holds dev-only @types/* and symlinks into the
        // workspace store; its runtime deps are staged flat below instead.
        filter: src => basename(src) !== 'node_modules',
    })
    return [...stageRuntimeDeps(memoryDir, nodeModulesDir)]
}

if (import.meta.main) {
    const appDir = join(import.meta.dir, '..') // app/
    try {
        const deps = stageRelay({
            relayDir: join(appDir, '..', 'relay'),
            memoryDir: join(appDir, '..', 'memory'),
            stagedDir: join(appDir, 'src-tauri', 'resources', 'relay'),
        })
        console.log(
            `staged relay (hooks-only) + @bismuth/memory + ${deps.join(', ') || 'no deps'} -> ${join(appDir, 'src-tauri', 'resources', 'relay')}`,
        )
    } catch (err) {
        console.error((err as Error).message)
        process.exit(1)
    }
}
