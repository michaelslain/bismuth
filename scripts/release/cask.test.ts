import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { latestDmgName } from './assets'

// The Homebrew cask (Casks/bismuth.rb in michaelslain/homebrew-tap) never changes per release: it
// downloads `releases/latest/download/<latestDmgName>`, the version-less dmg copies the release job
// uploads. This test keeps the release job and the names in step.
const ROOT = join(import.meta.dir, '..', '..')
const RELEASE = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8')

test('the version-less names are the ones the tap cask downloads', () => {
    expect(latestDmgName('arm64')).toBe('Bismuth_macos_arm64.dmg')
    expect(latestDmgName('intel')).toBe('Bismuth_macos_intel.dmg')
})

describe('the release job uploads what the cask downloads', () => {
    test('copies each Mac dmg under its version-less name before creating the release', () => {
        const copy = /for arch in ([\w ]+); do cp "release\/Bismuth_\$\{version\}_macos_\$\{arch\}\.dmg" "release\/([^"]+)"; done/.exec(RELEASE)
        expect(copy).not.toBeNull()
        const archs = copy![1]!.trim().split(/\s+/)
        expect(archs).toEqual(['arm64', 'intel'])
        for (const a of archs) expect(copy![2]!.replace('${arch}', a)).toBe(latestDmgName(a as 'arm64' | 'intel'))
        expect(RELEASE.indexOf(copy![0])).toBeLessThan(RELEASE.indexOf('gh release create'))
    })
})
