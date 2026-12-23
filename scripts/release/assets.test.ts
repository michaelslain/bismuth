import { describe, expect, it } from 'bun:test'
import {
    currentPlatform,
    PLATFORMS,
    downloadUrl,
    isVersion,
    releaseAssetNames,
    sigName,
    versionOfAssets,
} from './assets'

describe('asset names', () => {
    it('are the names the plan fixes', () => {
        const names = releaseAssetNames('0.2.0')
        expect(names).toEqual([
            'Bismuth_0.2.0_macos_arm64.dmg',
            'Bismuth_0.2.0_macos_arm64.app.tar.gz',
            'Bismuth_0.2.0_macos_arm64.app.tar.gz.sig',
            'Bismuth_0.2.0_macos_intel.dmg',
            'Bismuth_0.2.0_macos_intel.app.tar.gz',
            'Bismuth_0.2.0_macos_intel.app.tar.gz.sig',
            'Bismuth_0.2.0_linux_x64.AppImage',
            'Bismuth_0.2.0_linux_x64.deb',
            'Bismuth_0.2.0_linux_x64.AppImage.sig',
            'Bismuth_0.2.0_windows_x64_setup.exe',
            'Bismuth_0.2.0_windows_x64_setup.exe.sig',
            'SHA256SUMS',
            'latest.json',
        ])
    })

    it('are unique, and every platform key is one Tauri knows', () => {
        const names = releaseAssetNames('1.2.3')
        expect(new Set(names).size).toBe(names.length)
        expect(PLATFORMS.map(p => p.key)).toEqual([
            'darwin-aarch64',
            'darwin-x86_64',
            'linux-x86_64',
            'windows-x86_64',
        ])
    })

    it('puts the version into the download url', () => {
        expect(downloadUrl('0.2.0', 'a b.zip')).toBe(
            'https://github.com/michaelslain/bismuth/releases/download/v0.2.0/a b.zip',
        )
        expect(sigName('x')).toBe('x.sig')
    })
})

describe('versionOfAssets', () => {
    it('reads the shared version from the update files', () => {
        expect(
            versionOfAssets([
                'SHA256SUMS',
                'Bismuth_0.2.0_macos_arm64.app.tar.gz',
                'Bismuth_0.2.0_linux_x64.AppImage',
            ]),
        ).toBe('0.2.0')
    })

    it('throws on none, and on mixed versions', () => {
        expect(() => versionOfAssets(['Bismuth_0.2.0_macos_arm64.dmg'])).toThrow(
            /no update file/,
        )
        expect(() =>
            versionOfAssets([
                'Bismuth_0.2.0_macos_arm64.app.tar.gz',
                'Bismuth_0.3.0_linux_x64.AppImage',
            ]),
        ).toThrow(/different versions/)
    })

    it('isVersion rejects tags and prereleases', () => {
        expect(isVersion('0.2.0')).toBe(true)
        expect(isVersion('v0.2.0')).toBe(false)
        expect(isVersion('0.2')).toBe(false)
    })
})

describe('currentPlatform', () => {
    it('names the entry of each OS and arch the release builds', () => {
        expect(currentPlatform('darwin', 'arm64').key).toBe('darwin-aarch64')
        expect(currentPlatform('darwin', 'x64').key).toBe('darwin-x86_64')
        expect(currentPlatform('linux', 'x64').key).toBe('linux-x86_64')
        expect(currentPlatform('win32', 'x64').key).toBe('windows-x86_64')
    })
})
