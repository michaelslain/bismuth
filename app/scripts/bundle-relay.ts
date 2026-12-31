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
import { cpSync, rmSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'

export type StageRelayOptions = {
    relayDir: string
    stagedDir: string
}

export const stageRelay = ({
    relayDir,
    stagedDir,
}: StageRelayOptions): void => {
    if (!existsSync(relayDir))
        throw new Error(`relay/ not found at ${relayDir}`)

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
}

if (import.meta.main) {
    const appDir = join(import.meta.dir, '..') // app/
    try {
        const stagedDir = join(appDir, 'src-tauri', 'resources', 'relay')
        stageRelay({ relayDir: join(appDir, '..', 'relay'), stagedDir })
        console.log(`staged relay (hooks-only) -> ${stagedDir}`)
    } catch (err) {
        console.error((err as Error).message)
        process.exit(1)
    }
}
