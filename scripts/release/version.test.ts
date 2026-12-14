import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { agreedVersion, readVersions, setVersions } from './version'

const REPO = join(import.meta.dir, '..', '..')
const FILES = [
    'app/package.json',
    'core/package.json',
    'app/src-tauri/tauri.conf.json',
    'app/src-tauri/Cargo.toml',
    'app/src-tauri/Cargo.lock',
    'bun.lock',
]
const SCRIPT = join(import.meta.dir, 'version.ts')

const roots: string[] = []
afterEach(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true })
})

// A scratch copy of the real files, so the test reads the real layouts and never edits the repo.
function scratch(): string {
    const root = mkdtempSync(join(tmpdir(), 'version-'))
    roots.push(root)
    for (const f of FILES) {
        mkdirSync(dirname(join(root, f)), { recursive: true })
        cpSync(join(REPO, f), join(root, f))
    }
    return root
}

const run = (root: string, ...args: string[]) =>
    spawnSync('bun', [SCRIPT, '--root', root, ...args], { encoding: 'utf8' })

describe('version places', () => {
    it('reads all seven places from the real files, and they agree', () => {
        const report = readVersions(REPO)
        expect(report).toHaveLength(7)
        expect(new Set(report.map(r => r.version)).size).toBe(1)
        expect(agreedVersion(REPO)).toMatch(/^\d+\.\d+\.\d+$/)
    })

    it('--set writes every place and changes nothing else', () => {
        const root = scratch()
        const before = agreedVersion(root)
        setVersions(root, '9.8.7')
        expect(agreedVersion(root)).toBe('9.8.7')
        setVersions(root, before)
        for (const f of FILES)
            expect(readFileSync(join(root, f), 'utf8')).toBe(
                readFileSync(join(REPO, f), 'utf8'),
            )
    })

    it('--set refuses a string that is not x.y.z', () => {
        const root = scratch()
        expect(() => setVersions(root, 'v1.0.0')).toThrow(/x\.y\.z/)
        expect(() => setVersions(root, '1.0')).toThrow()
    })

    it('exits 1 naming the file that disagrees', () => {
        const root = scratch()
        const p = join(root, 'app/src-tauri/Cargo.lock')
        writeFileSync(
            p,
            readFileSync(p, 'utf8').replace(
                /(name = "bismuth"\nversion = ")[^"]+/,
                '$10.0.1',
            ),
        )
        const r = run(root)
        expect(r.status).toBe(1)
        expect(r.stderr).toContain('Cargo.lock (bismuth)')
        expect(r.stderr).toContain('--set')
    })

    it('exits 1 when a bun.lock workspace disagrees', () => {
        const root = scratch()
        const p = join(root, 'bun.lock')
        writeFileSync(
            p,
            readFileSync(p, 'utf8').replace(
                /("name": "@bismuth\/core",\s*"version": ")[^"]+/,
                '$10.0.1',
            ),
        )
        const r = run(root)
        expect(r.status).toBe(1)
        expect(r.stderr).toContain('bun.lock (core workspace)')
    })

    it('--tag passes for v<version> and exits 1 otherwise', () => {
        const root = scratch()
        const v = agreedVersion(root)
        const ok = run(root, '--tag', `v${v}`)
        expect(ok.status).toBe(0)
        expect(ok.stdout.trim()).toBe(v)
        const bad = run(root, '--tag', 'v99.0.0')
        expect(bad.status).toBe(1)
        expect(bad.stderr).toContain(`expected v${v}`)
        expect(run(root, '--tag', v).status).toBe(1)
    })

    it('--set then --tag works in one call', () => {
        const root = scratch()
        const r = run(root, '--set', '3.4.5', '--tag', 'v3.4.5')
        expect(r.status).toBe(0)
        expect(r.stdout.trim()).toBe('3.4.5')
    })

    it('reads and writes CRLF copies of all seven places, keeping their line endings', () => {
        const root = scratch()
        for (const f of FILES) {
            const text = readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
            writeFileSync(join(root, f), text)
        }
        expect(readVersions(root)).toHaveLength(7)
        const before = agreedVersion(root)
        setVersions(root, '9.8.7')
        expect(agreedVersion(root)).toBe('9.8.7')
        for (const f of FILES) {
            const text = readFileSync(join(root, f), 'utf8')
            expect(text.replace(/\r\n/g, '')).not.toContain('\n')
        }
        const r = run(root, '--set', before)
        expect(r.status).toBe(0)
        expect(agreedVersion(root)).toBe(before)
    })
})
