import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    exeSuffix,
    helperIsStale,
    SWIFT_HELPERS,
    ortPackageDirOf,
    releaseBuildOrigin,
    tauriCommand,
} from './buildUtils'

describe('helperIsStale', () => {
    it('builds every helper that is missing or older than its main.swift, and leaves a fresh one', () => {
        const dir = mkdtempSync(join(tmpdir(), 'bismuth-helpers-'))
        try {
            const source = join(dir, 'main.swift')
            writeFileSync(source, '')
            expect(SWIFT_HELPERS.map(h => h.dir)).toEqual(['notifier', 'service', 'vision'])
            for (const { binName } of SWIFT_HELPERS) {
                expect(helperIsStale(dir, binName, source)).toBe(true)
                const bin = join(dir, `${binName}-aarch64-apple-darwin`)
                writeFileSync(bin, '')
                utimesSync(source, 100, 100)
                utimesSync(bin, 200, 200)
                expect(helperIsStale(dir, binName, source)).toBe(false)
                utimesSync(source, 300, 300)
                expect(helperIsStale(dir, binName, source)).toBe(true)
            }
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe('releaseBuildOrigin', () => {
    it('is null for a source build', () => {
        expect(releaseBuildOrigin({}, '0.2.0', 'abc', 't')).toBeNull()
        expect(
            releaseBuildOrigin({ BISMUTH_RELEASE_VERSION: ' ' }, '0.2.0', 'a', 't'),
        ).toBeNull()
    })

    it('is the release form, with no repoRoot, when the version matches', () => {
        const o = releaseBuildOrigin(
            { BISMUTH_RELEASE_VERSION: '0.2.0' },
            '0.2.0',
            'abc',
            '2026-12-14T00:00:00Z',
        )
        expect(o).toEqual({
            kind: 'release',
            version: '0.2.0',
            sha: 'abc',
            builtAt: '2026-12-14T00:00:00Z',
        })
        expect(Object.keys(o!)).not.toContain('repoRoot')
    })

    it('fails when the version is not the one the tree builds, naming the fix', () => {
        expect(() =>
            releaseBuildOrigin({ BISMUTH_RELEASE_VERSION: '0.3.0' }, '0.2.0', 'a', 't'),
        ).toThrow(/0\.3\.0.*0\.2\.0.*--set 0\.3\.0/)
    })
})

describe('exeSuffix', () => {
    it('is .exe on Windows only', () => {
        expect(exeSuffix('win32')).toBe('.exe')
        expect(exeSuffix('darwin')).toBe('')
        expect(exeSuffix('linux')).toBe('')
    })
})

describe('ortPackageDirOf', () => {
    it('finds the package under a POSIX path', () => {
        expect(
            ortPackageDirOf('/r/node_modules/.bun/x/node_modules/onnxruntime-node/dist/index.js'),
        ).toBe('/r/node_modules/.bun/x/node_modules/onnxruntime-node')
    })

    it('finds the package under a backslash path', () => {
        expect(
            ortPackageDirOf(
                'C:\\r\\node_modules\\.bun\\x\\node_modules\\onnxruntime-node\\dist\\index.js',
            ),
        ).toBe('C:\\r\\node_modules\\.bun\\x\\node_modules\\onnxruntime-node')
    })

    it('throws when the package is not in the path', () => {
        expect(() => ortPackageDirOf('/r/other/index.js')).toThrow()
    })
})

describe('tauriCommand', () => {
    it('is the bare name off Windows', () => {
        expect(tauriCommand('darwin', ['/b'], () => true)).toEqual({
            command: 'tauri',
            shell: false,
        })
    })

    it('prefers a tauri.exe shim on Windows and runs a .cmd shim through a shell', () => {
        const only = (p: string) => (path: string) => path === p
        expect(tauriCommand('win32', ['C:\\b'], only(join('C:\\b', 'tauri.exe')))).toEqual({
            command: join('C:\\b', 'tauri.exe'),
            shell: false,
        })
        expect(tauriCommand('win32', ['C:\\b'], only(join('C:\\b', 'tauri.cmd')))).toEqual({
            command: join('C:\\b', 'tauri.cmd'),
            shell: true,
        })
        expect(tauriCommand('win32', ['C:\\b'], () => false)).toEqual({
            command: 'tauri',
            shell: true,
        })
    })
})
