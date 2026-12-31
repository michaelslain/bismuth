// Shared helpers for the app/scripts/build-*.ts prebuild steps.
import {
    existsSync,
    statSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { writeStub } from './stubHelper'

// A stranded scratch file is only swept once it is this old. No compile in this repo takes
// anywhere near ten minutes (core is the biggest at ~68MB and finishes in well under a second),
// so the window cannot race a build running in parallel — `tauri build` fires several of these
// scripts, and `bun run installer` fires more.
//
// BISMUTH_BUNBUILD_SWEEP_MS overrides it. That exists so the sweep is testable without waiting ten
// minutes: ctime is the only trustworthy age field here (see sweep) and ctime cannot be backdated,
// so a test has to move the threshold rather than the file. Set it to 0 to sweep everything.
const SWEEP_AFTER_MS = Number(
    process.env.BISMUTH_BUNBUILD_SWEEP_MS ?? 10 * 60 * 1000,
)

// Where a `bun build --compile` child process should run.
//
// bun writes its compile scratch file — `.<hash>-<n>.bun-build`, a FULL ~60MB standalone binary,
// not a small temp — next to the process CWD, then renames it onto `--outfile` at the end. So an
// interrupted compile (Ctrl-C, a failed cross-compile, a killed `tauri build`) strands the whole
// binary, and because the hash is different every run they never overwrite each other: they just
// accumulate. Every build script here used to pass `cwd: repoRoot`, which is how 48 of them —
// 2.8GB — piled up in the repo root unnoticed.
//
// Pointing every compile at one directory does not stop the stranding (only bun can fix that), but
// it confines it: `.bun-build/` is gitignored, nothing reads it, and it can be deleted wholesale at
// any time without checking what is in it.
//
// It deliberately lives INSIDE the repo rather than in /tmp. The last step of a compile is a rename
// onto `--outfile`, which is only atomic within a single filesystem; a /tmp scratch dir on a
// separate volume would silently degrade that into a cross-device copy of a 60MB file.
export function compileCwd(repoRoot: string): string {
    const dir = join(repoRoot, '.bun-build')
    mkdirSync(dir, { recursive: true })
    sweep(dir)
    return dir
}

// Delete scratch files left behind by earlier runs.
//
// This is NOT belt-and-braces for the interrupted-build case the .gitignore describes: bun 1.4.0
// strands one on EVERY successful compile. Measured directly — three consecutive green builds left
// three 63.5MB files, one each. So without a sweep the directory grows by ~190MB per full
// `tauri build` forever, which is exactly how the repo root reached 2.8GB.
//
// Age is read from ctime, NOT mtime. bun produces the scratch by copying its own runtime binary
// and the copy preserves that binary's mtime, so every stray reports the date bun itself was
// installed — which is why the strays all looked like one bad afternoon rather than months of
// ordinary builds. ctime is the only field here that tracks when the file actually appeared.
function sweep(dir: string): void {
    const now = Date.now()
    for (const name of readdirSync(dir)) {
        if (!name.endsWith('.bun-build')) continue
        const path = join(dir, name)
        try {
            if (now - statSync(path).ctimeMs < SWEEP_AFTER_MS) continue
            rmSync(path, { force: true })
        } catch {
            // A concurrent build may have renamed it out from under us; nothing to do.
        }
    }
}

// Options of `bun build --compile` for a program that reads no `bunfig.toml` and no `.env` of the folder it is started in: that is
// often a vault, and either file could have it load other code.
export const NO_FOLDER_CONFIG = ['--no-compile-autoload-bunfig', '--no-compile-autoload-dotenv']

// Smoke-check a `bun build --compile` output: the file must exist and be non-trivial in size
// (a too-small binary usually means the compile silently produced a stub/error page instead of
// a real executable). Exits the process on failure; logs a success line with the size otherwise.
export function assertBuiltBinary(
    path: string,
    label: string,
    minBytes = 1_000_000,
): void {
    if (!existsSync(path) || statSync(path).size < minBytes) {
        console.error(`${label} missing or too small: ${path}`)
        process.exit(1)
    }
    console.log(
        `✓ ${label} built: ${path} (${(statSync(path).size / 1e6).toFixed(0)}MB)`,
    )
}

// Target triple Tauri expects in an externalBin filename (`<name>-<triple>`) — taken from the Rust
// host. Exits the process when rustc is missing or its output cannot be parsed.
export function targetTriple(): string {
    const r = spawnSync('rustc', ['-Vv'], { encoding: 'utf8' })
    if (r.status !== 0) {
        console.error(
            'rustc not found — needed to resolve the sidecar target triple',
        )
        process.exit(1)
    }
    const host = r.stdout.split('\n').find(l => l.startsWith('host:'))
    if (!host) {
        console.error('could not parse `host:` from rustc -Vv')
        process.exit(1)
    }
    return host.replace('host:', '').trim()
}

// `.exe` on Windows, nothing elsewhere: every compiled file and every externalBin carries it there.
export function exeSuffix(platform: string = process.platform): string {
    return platform === 'win32' ? '.exe' : ''
}

// The version this checkout builds: tauri.conf.json's, which scripts/release/version.ts keeps equal
// to every other copy.
export function repoVersion(appDir: string): string {
    const conf = JSON.parse(
        readFileSync(join(appDir, 'src-tauri', 'tauri.conf.json'), 'utf8'),
    )
    return String(conf.version)
}

// What build-origin.json holds for a release build, or null for a source build.
//
// BISMUTH_RELEASE_VERSION switches the form: `{ kind: 'release', version, sha, builtAt }` with NO
// repoRoot, so nothing about the build machine ships and the installed app updates from GitHub
// releases instead of git (core/src/selfUpdate.ts). The version must be the one the tree builds, or
// the app would report a version its own files disagree with.
export type ReleaseBuildOrigin = {
    kind: 'release'
    version: string
    sha: string
    builtAt: string
}

export function releaseBuildOrigin(
    env: Record<string, string | undefined>,
    version: string,
    sha: string,
    builtAt: string,
): ReleaseBuildOrigin | null {
    const wanted = env.BISMUTH_RELEASE_VERSION?.trim()
    if (!wanted) return null
    if (wanted !== version)
        throw new Error(
            `BISMUTH_RELEASE_VERSION is ${wanted} but this tree is version ${version}. Fix: run \`bun scripts/release/version.ts --set ${wanted}\` and commit, or build with BISMUTH_RELEASE_VERSION=${version}`,
        )
    return { kind: 'release', version, sha, builtAt }
}

// The package directory of onnxruntime-node from the path its entry resolved to, whichever
// separator the host uses (`\` on Windows).
export function ortPackageDirOf(entry: string): string {
    const m = /^(.*[\\/]onnxruntime-node)[\\/]/.exec(entry)
    if (!m)
        throw new Error(`onnxruntime-node is not a path segment of ${entry}`)
    return m[1]
}

// How to run the `tauri` CLI. `bun run` puts node_modules/.bin on PATH, but on Windows the shim
// there is `tauri.exe` or `tauri.cmd` and a bare name only finds the former, and a `.cmd` can only
// be started through a shell. Elsewhere the bare name is right.
export function tauriCommand(
    platform: string,
    binDirs: string[],
    exists: (path: string) => boolean = existsSync,
): { command: string; shell: boolean } {
    if (platform !== 'win32') return { command: 'tauri', shell: false }
    for (const dir of binDirs) {
        const exe = join(dir, 'tauri.exe')
        if (exists(exe)) return { command: exe, shell: false }
        const cmd = join(dir, 'tauri.cmd')
        if (exists(cmd)) return { command: cmd, shell: true }
    }
    return { command: 'tauri', shell: true }
}

const APP_DIR = join(import.meta.dir, '..')

/** The Swift helpers under src-tauri/, each a folder of main.swift and Info.plist. */
export const SWIFT_HELPERS = [
    { dir: 'notifier', binName: 'bismuth-notify', script: 'scripts/build-notifier.ts' },
    { dir: 'service', binName: 'bismuth-service', script: 'scripts/build-service.ts' },
    { dir: 'vision', binName: 'bismuth-vision', script: 'scripts/build-vision.ts' },
]

// The Info.plist is embedded as the binary's __info_plist section: codesign takes a standalone
// binary's identifier from it, and macOS reads it before the helper's first line.
export function swiftcArgs(dir: string, outFile: string): string[] {
    const source = join(APP_DIR, 'src-tauri', dir)
    const embed = ['-sectcreate', '__TEXT', '__info_plist', join(source, 'Info.plist')]
    return ['-O', join(source, 'main.swift'), '-o', outFile, ...embed.flatMap(a => ['-Xlinker', a])]
}

// Builds one Swift helper to `binaries/<binName>-<triple>`, the name Tauri resolves an externalBin
// by. Off macOS there is nothing to compile, but Tauri still requires the file, so a stub that
// exits 1 is written instead. Exits the process on failure.
export function buildSwiftHelper(dir: string, binName: string, label: string): void {
    const outDir = join(APP_DIR, 'src-tauri', 'binaries')
    const outFile = join(outDir, `${binName}-${targetTriple()}${exeSuffix()}`)
    mkdirSync(outDir, { recursive: true })
    if (process.platform !== 'darwin') {
        writeStub(outFile)
        console.log(`wrote ${label} stub → ${outFile}`)
        return
    }
    console.log(`compiling ${label} → ${outFile}`)
    const build = spawnSync('swiftc', swiftcArgs(dir, outFile), { stdio: 'inherit' })
    if (build.status !== 0) {
        console.error('swiftc failed (Xcode command line tools: xcode-select --install)')
        process.exit(1)
    }
    assertBuiltBinary(outFile, label, 10_000)
}

// Whether a dev run has to build a helper: none yet, or main.swift edited since (an older helper
// rejects newer flags).
export function helperIsStale(binariesDir: string, binName: string, source: string): boolean {
    const built = existsSync(binariesDir)
        ? readdirSync(binariesDir).find(f => f.startsWith(`${binName}-`))
        : undefined
    if (!built) return true
    return existsSync(source) && statSync(source).mtimeMs > statSync(join(binariesDir, built)).mtimeMs
}
