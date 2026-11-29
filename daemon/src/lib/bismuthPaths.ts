import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

// The machine-wide Bismuth tools the GUI app installs (core/src/bismuthInstall.ts): the compiled
// bismuth-mcp + bismuth binaries under ~/.bismuth/bin and the docs tree under ~/.bismuth/docs. The
// daemon gives its Claude sessions the bismuth MCP by pointing at these ABSOLUTE paths (launchd's
// minimal PATH never resolves a bare `bismuth`), each existsSync-gated so a machine where the app
// never installed the tools degrades gracefully to no-MCP (matching how memory injection no-ops
// without BISMUTH_MEMORY_DIR).
//
// These paths are a DELIBERATE literal duplicate of bismuthInstall.ts's BIN_DIR/MCP_DEST/CLI_DEST/
// DOCS_DIR — the same convention as daemon/src/lib/claudeWhich.ts: the daemon is a separate
// workspace + separately-bundled binary, so it must not import across into @bismuth/core.
// bismuthHome is likewise a deliberate literal duplicate of core/src/bismuthHome.ts.

/** `~/.bismuth/<parts>`, evaluated per call. `BISMUTH_HOME` replaces `~/.bismuth` (the test preload
 *  sets it), and under `bun test` with no override this throws instead of resolving the real home.
 *  A literal copy of core/src/bismuthHome.ts; core/test/testHomeGuard.test.ts pins the two. */
export function bismuthHome(...parts: string[]): string {
    const override = process.env.BISMUTH_HOME
    if (override) return join(override, ...parts)
    if (process.env.NODE_ENV === 'test')
        throw new Error(
            'refusing to resolve the real ~/.bismuth under test: BISMUTH_HOME is unset (run `bun test` from the repo root so bunfig.toml loads core/test/setup.ts)',
        )
    return join(homedir(), '.bismuth', ...parts)
}

/** The installed bismuth-mcp binary, or undefined when the app never installed the tools. */
export function mcpBin(): string | undefined {
    const p = bismuthHome('bin', 'bismuth-mcp')
    return existsSync(p) ? p : undefined
}

/** The installed bismuth CLI binary (consumed by the MCP's bismuth_cli tool via BISMUTH_CLI). */
export function cliBin(): string | undefined {
    const p = bismuthHome('bin', 'bismuth')
    return existsSync(p) ? p : undefined
}

/** The installed docs tree (consumed by the MCP's docs tools via BISMUTH_DOCS_DIR). */
export function docsDir(): string | undefined {
    const p = bismuthHome('docs')
    return existsSync(p) ? p : undefined
}
