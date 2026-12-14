import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appBuild, buildFromOrigin, buildLabel } from '../src/appBuild'
import { tempDir } from './helpers'

test('a bundle stamps the commit and build time its build baked in', () => {
    const dir = tempDir('app-build-')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
        join(dir, 'build-origin.json'),
        JSON.stringify({
            repoRoot: '/r',
            sha: '63d24c5b22fd1470041f0841cd0a54e918b49036',
            builtAt: '2026-12-05T09:12:44.000Z',
        }),
    )
    const b = appBuild({ BISMUTH_INSTALL_SRC: dir })
    expect(b).toEqual({
        version: expect.any(String),
        sha: '63d24c5b22fd',
        builtAt: '2026-12-05T09:12:44.000Z',
    })
    expect(buildLabel(b)).toBe(`${b.version}+63d24c5b22fd`)
})

test('a run from source stamps the checkout HEAD and its commit time', () => {
    const b = appBuild({})
    expect(b.sha).toMatch(/^[0-9a-f]{12}$/)
    expect(Number.isNaN(Date.parse(b.builtAt ?? ''))).toBe(false)
})

test('an origin file without a commit falls back; a version alone labels plainly', () => {
    expect(buildFromOrigin('{"repoRoot":"/r","sha":""}', '0.1.0')).toBeNull()
    expect(buildFromOrigin('not json', '0.1.0')).toBeNull()
    expect(buildFromOrigin('{"sha":"abc"}', '0.1.0')).toEqual({ version: '0.1.0', sha: 'abc' })
    expect(buildLabel({ version: '0.1.0' })).toBe('0.1.0')
})

test('a release build is named by the version it was released as', () => {
    const text = JSON.stringify({ kind: 'release', version: '0.2.0', sha: '63d24c5b22fd1470041f0841cd0a54e918b49036', builtAt: '2026-12-14T00:00:00Z' })
    expect(buildFromOrigin(text, '0.1.0')).toEqual({ version: '0.2.0', sha: '63d24c5b22fd', builtAt: '2026-12-14T00:00:00Z' })
    expect(buildLabel(buildFromOrigin(text, '0.1.0')!)).toBe('0.2.0+63d24c5b22fd')
    // a source origin keeps the package version, whatever a stray `version` key says
    expect(buildFromOrigin('{"repoRoot":"/r","sha":"abc","version":"9.9.9"}', '0.1.0')).toEqual({ version: '0.1.0', sha: 'abc' })
})

test('appBuild reads a release origin from the bundle', () => {
    const dir = tempDir('app-build-rel-')
    writeFileSync(join(dir, 'build-origin.json'), JSON.stringify({ kind: 'release', version: '0.2.0', sha: 'abcdef123456789', builtAt: 't' }))
    expect(appBuild({ BISMUTH_INSTALL_SRC: dir })).toEqual({ version: '0.2.0', sha: 'abcdef123456', builtAt: 't' })
})
