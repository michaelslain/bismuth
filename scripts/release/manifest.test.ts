import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLATFORMS, sigName } from './assets'
import { buildManifest, checksums } from './manifest'
import { plan } from './collect'

const dirs: string[] = []
afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function assets(skip: (file: string) => boolean = () => false): string {
    const dir = mkdtempSync(join(tmpdir(), 'manifest-'))
    dirs.push(dir)
    for (const p of PLATFORMS) {
        const f = p.update('0.2.0')
        writeFileSync(join(dir, f), `bytes of ${f}`)
        if (!skip(sigName(f))) writeFileSync(join(dir, sigName(f)), `sig of ${f}\n`)
    }
    writeFileSync(join(dir, 'Bismuth_0.2.0_linux_x64.deb'), 'deb')
    return dir
}

describe('buildManifest', () => {
    it('lists every platform with the whole .sig content and the release url', () => {
        const m = buildManifest(assets(), '2026-12-14T00:00:00Z')
        expect(m.version).toBe('0.2.0')
        expect(m.notes).toBe('')
        expect(m.pub_date).toBe('2026-12-14T00:00:00Z')
        expect(Object.keys(m.platforms)).toEqual([
            'darwin-aarch64',
            'darwin-x86_64',
            'linux-x86_64',
            'windows-x86_64',
        ])
        expect(m.platforms['darwin-aarch64']).toEqual({
            signature: 'sig of Bismuth_0.2.0_macos_arm64.app.tar.gz',
            url: 'https://github.com/michaelslain/bismuth/releases/download/v0.2.0/Bismuth_0.2.0_macos_arm64.app.tar.gz',
        })
    })

    it('fails when an update file has no .sig, naming it', () => {
        const dir = assets(s => s.endsWith('.AppImage.sig'))
        expect(() => buildManifest(dir, 'x')).toThrow(/linux-x86_64: .*AppImage\.sig is missing/)
    })

    it('fails when a platform is missing', () => {
        const dir = assets()
        rmSync(join(dir, 'Bismuth_0.2.0_windows_x64_setup.exe'))
        expect(() => buildManifest(dir, 'x')).toThrow(/windows-x86_64: .*setup\.exe is missing/)
    })
})

describe('checksums', () => {
    it('hashes every file but itself and latest.json, sorted, in sha256sum format', () => {
        const dir = assets()
        writeFileSync(join(dir, 'latest.json'), '{}')
        writeFileSync(join(dir, 'SHA256SUMS'), 'old')
        const lines = checksums(dir).trim().split('\n')
        expect(lines.some(l => l.includes('latest.json') || l.includes('SHA256SUMS'))).toBe(false)
        const deb = lines.find(l => l.endsWith('  Bismuth_0.2.0_linux_x64.deb'))!
        expect(deb).toBe(`${createHash('sha256').update('deb').digest('hex')}  Bismuth_0.2.0_linux_x64.deb`)
        expect(lines).toEqual([...lines].sort((a, b) => a.slice(66).localeCompare(b.slice(66))))
    })
})

describe('manifest.ts cli', () => {
    it('writes latest.json and SHA256SUMS, and exits 1 on a missing sig', () => {
        const script = join(import.meta.dir, 'manifest.ts')
        const dir = assets()
        const ok = spawnSync('bun', [script, '--dir', dir], { encoding: 'utf8' })
        expect(ok.status).toBe(0)
        expect(JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8')).version).toBe('0.2.0')
        expect(readFileSync(join(dir, 'SHA256SUMS'), 'utf8')).toContain('Bismuth_0.2.0_macos_arm64.app.tar.gz')
        rmSync(join(dir, 'Bismuth_0.2.0_macos_arm64.app.tar.gz.sig'))
        const bad = spawnSync('bun', [script, '--dir', dir], { encoding: 'utf8' })
        expect(bad.status).toBe(1)
        expect(bad.stderr).toContain('tauri signer sign')
    })
})

describe('collect plan', () => {
    it('names the macOS installer and archive by arch, and reports what is missing', () => {
        const dir = mkdtempSync(join(tmpdir(), 'collect-'))
        dirs.push(dir)
        const r = plan(dir, '0.2.0', 'darwin', 'x64')
        expect(r.app?.archive).toBe('Bismuth_0.2.0_macos_intel.app.tar.gz')
        expect(r.missing).toHaveLength(1)
        expect(r.absent).toHaveLength(1)
        expect(plan(dir, '0.2.0', 'darwin', 'arm64').app?.archive).toBe('Bismuth_0.2.0_macos_arm64.app.tar.gz')
        expect(() => plan(dir, '0.2.0', 'freebsd', 'x64')).toThrow()
    })

    it('takes only the files of the asked version, never a higher-sorting old one', () => {
        const dir = mkdtempSync(join(tmpdir(), 'collect-'))
        dirs.push(dir)
        for (const [sub, names] of [
            ['appimage', ['Bismuth_0.9.0_amd64.AppImage', 'Bismuth_0.10.0_amd64.AppImage']],
            ['nsis', ['Bismuth_0.9.0_x64-setup.exe', 'Bismuth_0.10.0_x64-setup.exe']],
        ] as const) {
            mkdirSync(join(dir, sub))
            for (const n of names) writeFileSync(join(dir, sub, n), n)
        }
        const linux = plan(dir, '0.10.0', 'linux', 'x64')
        expect(linux.files.map(f => f.from)).toEqual([join(dir, 'appimage', 'Bismuth_0.10.0_amd64.AppImage')])
        const win = plan(dir, '0.10.0', 'win32', 'x64')
        expect(win.files.map(f => f.from)).toEqual([join(dir, 'nsis', 'Bismuth_0.10.0_x64-setup.exe')])
        expect(plan(dir, '0.11.0', 'linux', 'x64').missing).toHaveLength(1)
    })
})
