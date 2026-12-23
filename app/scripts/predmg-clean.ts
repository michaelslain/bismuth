// Make `tauri build` self-healing: detach the disk images an earlier bundle left mounted and
// remove leftover rw.*.dmg files before bundling. tauri's bundle_dmg.sh intermittently fails when a prior
// (failed) build left a /Volumes/dmg.* volume mounted — the next build then can't create
// its scratch. Running this first clears that. macOS-only; a no-op elsewhere.
//
// Wired as the first step of beforeBuildCommand. Run standalone: bun run scripts/predmg-clean.ts
import { spawnSync } from 'node:child_process'
import { readdirSync, rmSync } from 'node:fs'
import { basename, join, sep } from 'node:path'

/** An entry of `hdiutil info -plist`: a mounted disk image and where its partitions are. */
export type AttachedImage = {
    'image-path'?: string
    'system-entities'?: { 'mount-point'?: string }[]
}

/** Runs a command, `input` on its stdin. */
export type Run = (cmd: string, args: string[], input?: string) => { status: number | null; stdout: string }

const spawn: Run = (cmd, args, input) => spawnSync(cmd, args, { encoding: 'utf8', input })

/** The mount points to detach: of an image built under `targetDir` (the bundler's scratch), or of
 *  a Bismuth installer dmg. Only disk images are listed, so a drive or share whose name starts
 *  with Bismuth is never touched. */
export function installerMounts(images: AttachedImage[], targetDir: string): string[] {
    return images
        .filter(i => {
            const path = i['image-path'] ?? ''
            return path.startsWith(targetDir + sep) || /^Bismuth_.*\.dmg$/.test(basename(path))
        })
        .flatMap(i => (i['system-entities'] ?? []).flatMap(e => e['mount-point'] ?? []))
}

/** Detaches those mounts and returns them. A listing that cannot be read detaches nothing. */
export function detachInstallers(targetDir: string, run: Run = spawn): string[] {
    const info = run('hdiutil', ['info', '-plist'])
    const json = info.status === 0 ? run('plutil', ['-convert', 'json', '-o', '-', '-'], info.stdout) : info
    if (json.status !== 0) {
        console.warn('predmg: could not list the mounted disk images, so none were detached')
        return []
    }
    const { images } = JSON.parse(json.stdout) as { images?: AttachedImage[] }
    return installerMounts(images ?? [], targetDir).filter(
        mount => run('hdiutil', ['detach', '-force', mount]).status === 0,
    )
}

if (import.meta.main && process.platform === 'darwin') {
    const targetDir = join(import.meta.dir, '..', 'src-tauri', 'target')
    for (const mount of detachInstallers(targetDir)) console.log(`predmg: detached ${mount}`)

    // Remove leftover read-write scratch images from a prior failed bundle.
    const macosDir = join(targetDir, 'release', 'bundle', 'macos')
    try {
        for (const f of readdirSync(macosDir)) {
            if (f.startsWith('rw.') && f.endsWith('.dmg')) {
                rmSync(join(macosDir, f), { force: true })
                console.log(`predmg: removed scratch ${f}`)
            }
        }
    } catch {
        // no prior bundle dir — nothing to clean
    }
}
