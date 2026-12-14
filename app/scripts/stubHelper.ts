// The off-macOS stand-ins for the Swift helpers (bismuth-notify, bismuth-service, bismuth-vision).
//
// Tauri requires every externalBin to exist for the target, whatever the OS, so a platform without
// the real helper still ships a file that exits 1 (the daemon and core treat a failing helper as
// "not available"). On Linux that is a two-line shell script. On Windows a script is not an
// executable, so the stub is a real .exe: a ten-line Rust program, ~150KB, compiled with the rustc
// every Tauri build already has (a Bun compile would add a 100MB runtime per stub).
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { compileCwd } from './buildUtils'

const SHELL_STUB = '#!/bin/sh\nexit 1\n'
const RUST_STUB = 'fn main() {\n    std::process::exit(1);\n}\n'

export type StubOptions = {
    /** Compile a real executable, as Windows needs. Defaults to whether this host is Windows. */
    executable?: boolean
    /** Where the compile scratch goes (see compileCwd). Defaults to the repo's .bun-build/. */
    scratchDir?: string
}

// Writes a stub that exits 1 to `outFile` and returns the path. On Windows `outFile` must end in .exe.
export function writeStub(outFile: string, options: StubOptions = {}): string {
    mkdirSync(dirname(outFile), { recursive: true })
    const executable = options.executable ?? process.platform === 'win32'
    if (!executable) {
        writeFileSync(outFile, SHELL_STUB)
        chmodSync(outFile, 0o755)
        return outFile
    }
    const scratch =
        options.scratchDir ?? compileCwd(join(import.meta.dir, '..', '..'))
    mkdirSync(scratch, { recursive: true })
    const source = join(scratch, `stub-${process.pid}-${Date.now()}.rs`)
    writeFileSync(source, RUST_STUB)
    try {
        const r = spawnSync(
            'rustc',
            [
                source,
                '-O',
                '-C',
                'panic=abort',
                '-C',
                'strip=symbols',
                '-o',
                outFile,
            ],
            { stdio: 'inherit' },
        )
        if (r.status !== 0)
            throw new Error(
                `rustc could not compile the helper stub for ${outFile}. Fix: install Rust (https://rustup.rs) and check \`rustc -V\` works`,
            )
    } finally {
        rmSync(source, { force: true })
    }
    return outFile
}
