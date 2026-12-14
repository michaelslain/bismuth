import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { collectOriginals, repairTree } from './repairAppImage'

const dirs: string[] = []
afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function put(root: string, rel: string, text: string): void {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
}

function fixture() {
    const repo = mkdtempSync(join(tmpdir(), 'repo-'))
    const appDir = mkdtempSync(join(tmpdir(), 'appdir-'))
    dirs.push(repo, appDir)
    const t = 'app/src-tauri'
    put(repo, `${t}/binaries/bismuth-core-x86_64-unknown-linux-gnu`, 'CORE')
    put(repo, `${t}/binaries/bismuth-notify-x86_64-unknown-linux-gnu`, 'NOTIFY')
    put(repo, `${t}/resources/daemon/bin/bismuth-daemon`, 'DAEMON')
    put(repo, `${t}/resources/ort/libonnxruntime.so.1`, 'ORT')
    put(repo, `${t}/resources/relay/hook.js`, 'not a binary')
    return { repo, appDir }
}

describe('collectOriginals', () => {
    it('lists externalBins without their triple and resource binaries, not other resources', () => {
        const { repo } = fixture()
        const o = collectOriginals(repo)
        expect(o.map(x => x.suffix).sort()).toEqual([
            '/bismuth-core',
            '/bismuth-notify',
            '/daemon/bin/bismuth-daemon',
            '/ort/libonnxruntime.so.1',
        ])
        expect(o.filter(x => x.required).map(x => x.suffix)).toEqual(['/bismuth-core'])
    })
})

describe('repairTree', () => {
    it('restores a corrupted binary, leaves intact ones, and keeps the mode', () => {
        const { repo, appDir } = fixture()
        put(appDir, 'usr/bin/bismuth-core', 'CORRUPT')
        put(appDir, 'usr/bin/bismuth-notify', 'NOTIFY')
        put(appDir, 'usr/lib/Bismuth/resources/daemon/bin/bismuth-daemon', 'DAEMON')
        put(appDir, 'usr/lib/Bismuth/resources/ort/libonnxruntime.so.1', 'ORT')
        const r = repairTree(appDir, collectOriginals(repo))
        expect(r.restored).toEqual(['binaries/bismuth-core-x86_64-unknown-linux-gnu'])
        expect(r.stillDiffering).toEqual([])
        expect(r.missing).toEqual([])
        expect(r.checked).toHaveLength(4)
        expect(readFileSync(join(appDir, 'usr/bin/bismuth-core'), 'utf8')).toBe('CORE')
    })

    it('restores nothing when every binary is intact', () => {
        const { repo, appDir } = fixture()
        put(appDir, 'usr/bin/bismuth-core', 'CORE')
        const r = repairTree(appDir, collectOriginals(repo))
        expect(r.restored).toEqual([])
    })

    it('reports a missing bismuth-core, but not a missing optional file', () => {
        const { repo, appDir } = fixture()
        put(appDir, 'usr/bin/bismuth-notify', 'NOTIFY')
        const r = repairTree(appDir, collectOriginals(repo))
        expect(r.missing).toEqual(['binaries/bismuth-core-x86_64-unknown-linux-gnu'])
        expect(r.checked).toEqual(['binaries/bismuth-notify-x86_64-unknown-linux-gnu'])
    })
})
