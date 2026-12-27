import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MIN_BUN, tooOldBun } from './bunVersion'

const root = join(import.meta.dir, '../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

test('a Bun older than the minimum is refused, naming both versions, its path and the fix', () => {
    for (const old of ['1.0.0', '1.3.14', '0.8.1', '1.4.2']) {
        const message = tooOldBun(old, '/opt/homebrew/bin/bun')
        expect(message).toContain(`Bun ${old} (/opt/homebrew/bin/bun)`)
        expect(message).toContain(`needs Bun ${MIN_BUN} or newer`)
        expect(message).toContain('bun upgrade')
    }
})

test('the minimum and anything newer pass, compared as numbers', () => {
    for (const ok of [MIN_BUN, '1.4.5', '1.10.0', '2.0.0', Bun.version])
        expect(tooOldBun(ok, 'bun')).toBeNull()
})

test('the install page and the first-build steps name the minimum', () => {
    expect(read('docs/overview/install.md')).toContain(`| Bun | ${MIN_BUN} |`)
    expect(read('docs/README.md')).toContain(`${MIN_BUN} or newer`)
})

test('CI builds with a Bun that passes', () => {
    for (const flow of ['gate.yml', 'release.yml']) {
        const versions = [...read(`.github/workflows/${flow}`).matchAll(/bun-version: (\S+)/g)]
        expect(versions.length).toBeGreaterThan(0)
        for (const [, version] of versions) expect(tooOldBun(version, 'bun')).toBeNull()
    }
})

test('the build, the backend compile and the dev run each check before it does anything else', () => {
    for (const script of ['tauri.ts', 'build-core-sidecar.ts', 'dev.ts']) {
        const body = read(`app/scripts/${script}`)
            .replace(/^import[\s\S]*?from '.*'$/gm, '')
            .split('\n')
            .filter(line => line.trim() && !line.startsWith('//'))
        expect(body[0]).toBe('requireBun()')
    }
})
