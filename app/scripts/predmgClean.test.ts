import { expect, test } from 'bun:test'
import { detachInstallers, type AttachedImage, type Run } from './predmg-clean'

const image = (path: string, ...mounts: string[]): AttachedImage => ({
    'image-path': path,
    'system-entities': [{}, ...mounts.map(m => ({ 'mount-point': m }))],
})

test('only disk images the bundler or a Bismuth installer mounted are detached', () => {
    const images = [
        image('/repo/app/src-tauri/target/release/bundle/macos/rw.1.Bismuth_1.0.0_aarch64.dmg', '/Volumes/dmg.a1b2'),
        image('/Users/x/Downloads/Bismuth_1.0.0_macos_arm64.dmg', '/Volumes/Bismuth'),
        image('/Users/x/Backups/Bismuth Vault.sparsebundle', '/Volumes/Bismuth Vault'),
        image('/Users/x/Downloads/Other.dmg', '/Volumes/dmg.other'),
        image('/repo/app/src-tauri/target-old/x.dmg', '/Volumes/Bismuth Backup'),
    ]
    const ran: string[][] = []
    const run: Run = (cmd, args) => {
        ran.push([cmd, ...args])
        return { status: 0, stdout: cmd === 'plutil' ? JSON.stringify({ images }) : '' }
    }
    expect(detachInstallers('/repo/app/src-tauri/target', run)).toEqual(['/Volumes/dmg.a1b2', '/Volumes/Bismuth'])
    expect(ran.filter(c => c[1] === 'detach').map(c => c.at(-1))).toEqual(['/Volumes/dmg.a1b2', '/Volumes/Bismuth'])
})

test('a listing that cannot be read detaches nothing', () => {
    const ran: string[] = []
    const run: Run = cmd => {
        ran.push(cmd)
        return { status: 1, stdout: '' }
    }
    expect(detachInstallers('/repo/target', run)).toEqual([])
    expect(ran).toEqual(['hdiutil'])
})
