import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openInstaller } from './open-installer'

test('off macOS a finished build is not reported as failed, and nothing is opened', () => {
    const opened: string[] = []
    for (const platform of ['linux', 'win32'])
        expect(openInstaller('/no/bundle', platform, d => opened.push(d))).toBe(0)
    expect(opened).toEqual([])
})

test('on macOS the dmg is opened, and a build with no artifact fails', () => {
    const bundle = mkdtempSync(join(tmpdir(), 'bismuth-bundle-'))
    const opened: string[] = []
    try {
        expect(openInstaller(bundle, 'darwin', d => opened.push(d))).toBe(1)
        mkdirSync(join(bundle, 'dmg'))
        writeFileSync(join(bundle, 'dmg', 'Bismuth_1.0.0_aarch64.dmg'), '')
        expect(openInstaller(bundle, 'darwin', d => opened.push(d))).toBe(0)
        expect(opened).toEqual([join(bundle, 'dmg', 'Bismuth_1.0.0_aarch64.dmg')])
    } finally {
        rmSync(bundle, { recursive: true, force: true })
    }
})
