// app/scripts/open-installer.ts
// After `tauri build`, open the built .dmg so the user can drag Bismuth → Applications.
// `tauri build` does NOT auto-open an installer, so this is the "one command → ready to
// install" convenience used by the `installer` package.json script (and root `build:app`).
// macOS: opens the dmg (mounts it, Finder shows the drag window). Elsewhere: just prints
// where the artifacts are.
import { readdirSync, statSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

/** Newest .dmg under the bundle dir (handles versioned filenames). */
function newestDmg(dmgDir: string): string | null {
    if (!existsSync(dmgDir)) return null
    const dmgs = readdirSync(dmgDir)
        .filter(f => f.endsWith('.dmg'))
        .map(f => join(dmgDir, f))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    return dmgs[0] ?? null
}

/** Opens or points at what was built under `bundle`; the exit code. */
export function openInstaller(
    bundle: string,
    platform: string = process.platform,
    open: (dmg: string) => void = dmg => void spawnSync('open', [dmg], { stdio: 'inherit' }),
): number {
    if (platform !== 'darwin') {
        console.log(`\n✓ Built. The installers are under:\n  ${bundle}\n`)
        return 0
    }
    const appPath = join(bundle, 'macos', 'Bismuth.app')
    const dmg = newestDmg(join(bundle, 'dmg'))
    if (dmg) {
        console.log(`\n✓ Built. Opening the installer:\n  ${dmg}`)
        console.log('→ Drag Bismuth into Applications, then eject the volume.\n')
        open(dmg)
        return 0
    }
    if (!existsSync(appPath)) {
        console.error(`\nNo .dmg or .app found under ${bundle} — did 'tauri build' succeed?\n`)
        return 1
    }
    // The staged .app is removed by postbuild-clean.ts once a dmg exists, so it is only ever
    // mentioned here when the bundler produced no dmg and it IS the artifact.
    console.log(`\n✓ Built. Install it by dragging into /Applications:\n  app: ${appPath}\n`)
    return 0
}

if (import.meta.main)
    process.exit(openInstaller(join(import.meta.dir, '..', 'src-tauri', 'target', 'release', 'bundle')))
