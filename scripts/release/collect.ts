// Copies this machine's Tauri bundles into one directory under the release asset names.
//
//   bun scripts/release/collect.ts --out <dir> [--target <triple>] [--require-all]
//
// macOS also makes the `.app.tar.gz` the updater downloads: top-level entry `Bismuth.app`,
// symlinks kept, no `._*` AppleDouble files. Signing the update files is the workflow's job
// (`tauri signer sign`), not this script's. `--target` is for a cross build, whose bundles sit
// under target/<triple>/release/bundle. The update file is required; an installer (.dmg, .deb) that
// was not built is a note, and a failure with --require-all.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PLATFORMS } from './assets'
import { agreedVersion } from './version'

export type Collected = { from: string; to: string }

const REPO = join(import.meta.dir, '..', '..')

function find(dir: string, test: (name: string) => boolean): string | null {
    if (!existsSync(dir)) return null
    const hits = readdirSync(dir)
        .filter(test)
        .sort()
    return hits.length ? join(dir, hits[hits.length - 1]) : null
}

// The files to copy for `platform` (a process.platform value) and `arch`, as source -> asset name.
// The macOS .app is not copied but archived, so it is returned separately.
export function plan(
    bundleDir: string,
    version: string,
    platform: string,
    arch: string,
): {
    files: Collected[]
    app?: { dir: string; archive: string }
    /** Without these there is no update file, so no release. */
    missing: string[]
    /** Installers for a person; a build of one bundle type (`--bundles app`) has none. */
    absent: string[]
} {
    const files: Collected[] = []
    const missing: string[] = []
    const absent: string[] = []
    const mine = (n: string) => n.includes(`_${version}_`)
    const want = (
        dir: string,
        test: (n: string) => boolean,
        to: string,
        what: string,
        optional = false,
    ) => {
        const from = find(join(bundleDir, dir), test)
        if (from) files.push({ from, to })
        else (optional ? absent : missing).push(`${what} in ${join(bundleDir, dir)}`)
    }
    if (platform === 'darwin') {
        const key = arch === 'arm64' ? 'darwin-aarch64' : 'darwin-x86_64'
        const p = PLATFORMS.find(x => x.key === key)!
        want('dmg', n => mine(n) && n.endsWith('.dmg'), p.installers(version)[0], 'a .dmg', true)
        const appDir = join(bundleDir, 'macos')
        if (!existsSync(join(appDir, 'Bismuth.app')))
            missing.push(`Bismuth.app in ${appDir}`)
        return { files, app: { dir: appDir, archive: p.update(version) }, missing, absent }
    }
    if (platform === 'linux') {
        const p = PLATFORMS.find(x => x.key === 'linux-x86_64')!
        const [appImage, deb] = p.installers(version)
        want('appimage', n => mine(n) && n.endsWith('.AppImage'), appImage, 'an .AppImage')
        want('deb', n => mine(n) && n.endsWith('.deb'), deb, 'a .deb', true)
        return { files, missing, absent }
    }
    if (platform === 'win32') {
        const p = PLATFORMS.find(x => x.key === 'windows-x86_64')!
        want('nsis', n => mine(n) && n.endsWith('-setup.exe'), p.update(version), 'a -setup.exe')
        return { files, missing, absent }
    }
    throw new Error(`no release bundles on ${platform}`)
}

function makeTarball(appDir: string, out: string): void {
    // COPYFILE_DISABLE stops macOS tar writing `._*` entries for extended attributes.
    const r = spawnSync('tar', ['-czf', out, '-C', appDir, 'Bismuth.app'], {
        stdio: 'inherit',
        env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
    if (r.status !== 0) throw new Error(`tar failed making ${out}`)
    const list = spawnSync('tar', ['-tzf', out], {
        encoding: 'utf8',
        maxBuffer: 1 << 28,
    })
    if (list.status !== 0) throw new Error(`tar could not read back ${out}`)
    const names = list.stdout.split('\n').filter(Boolean)
    const bad = names.filter(n => /(^|\/)\._/.test(n) || !n.startsWith('Bismuth.app'))
    if (bad.length)
        throw new Error(
            `${out} has entries it must not (${bad.slice(0, 3).join(', ')}); the top-level entry must be Bismuth.app with no ._ files`,
        )
}

if (import.meta.main) {
    const argv = process.argv.slice(2)
    const flag = (name: string): string | undefined => {
        const i = argv.indexOf(name)
        return i === -1 ? undefined : argv[i + 1]
    }
    const fail = (message: string): never => {
        console.error(`Error: ${message}`)
        process.exit(1)
    }
    const out = flag('--out')
    if (!out) fail('--out <dir> is required, for example --out release-assets')
    try {
        const version = agreedVersion(REPO)
        const target = flag('--target')
        const bundleDir = join(
            REPO,
            'app',
            'src-tauri',
            'target',
            ...(target ? [target] : []),
            'release',
            'bundle',
        )
        const arch = target?.startsWith('x86_64') ? 'x64' : target?.startsWith('aarch64') ? 'arm64' : process.arch
        const p = plan(bundleDir, version, process.platform, arch)
        // --require-all: a release build makes every bundle type, so a missing installer is a defect.
        const absent = argv.includes('--require-all') ? [] : p.absent
        for (const a of absent) console.warn(`note: no ${a}`)
        const lacking = argv.includes('--require-all') ? [...p.missing, ...p.absent] : p.missing
        if (lacking.length)
            fail(
                `bundles not found: ${lacking.join('; ')}. Fix: build first with \`cd app && bun run tauri build\` (BISMUTH_RELEASE_VERSION=${version} for a release build)`,
            )
        mkdirSync(out!, { recursive: true })
        for (const f of p.files) {
            copyFileSync(f.from, join(out!, f.to))
            console.log(`${f.to} (${(statSync(f.from).size / 1e6).toFixed(1)}MB)`)
        }
        if (p.app) {
            const archive = join(out!, p.app.archive)
            makeTarball(p.app.dir, archive)
            console.log(`${p.app.archive} (${(statSync(archive).size / 1e6).toFixed(1)}MB)`)
        }
    } catch (e) {
        fail(e instanceof Error ? e.message : String(e))
    }
}
