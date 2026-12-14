// The machine-wide Bismuth tools the GUI app installs (core/src/bismuthInstall.ts): the compiled
// bismuth-mcp and bismuth binaries under ~/.bismuth/bin and the docs tree under ~/.bismuth/docs.
// Agent sessions get the bismuth MCP by these ABSOLUTE paths (launchd's minimal PATH never resolves
// a bare `bismuth`). Each is existsSync-gated, so a machine where the app never installed the tools
// degrades to no MCP instead of failing. The daemon and the ACP chat driver read them here.
import { existsSync } from 'node:fs'
import { bismuthHome, installedBinaryName } from './bismuthHome'

function installed(p: string): string | undefined {
    return existsSync(p) ? p : undefined
}

/** The installed bismuth-mcp binary, or undefined when the app never installed the tools. */
export function mcpBin(): string | undefined {
    return installed(bismuthHome('bin', installedBinaryName('bismuth-mcp')))
}

/** The installed bismuth CLI binary (the MCP's bismuth_cli tool reads it from BISMUTH_CLI). */
export function cliBin(): string | undefined {
    return installed(bismuthHome('bin', installedBinaryName('bismuth')))
}

/** The installed docs tree (the MCP's docs tools read it from BISMUTH_DOCS_DIR). */
export function docsDir(): string | undefined {
    return installed(bismuthHome('docs'))
}
