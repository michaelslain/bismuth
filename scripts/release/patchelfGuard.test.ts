import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const GUARD = join(import.meta.dir, 'patchelfGuard.sh')
const dirs: string[] = []
afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'guard-'))
    dirs.push(dir)
    const log = join(dir, 'calls')
    writeFileSync(join(dir, 'patchelf'), `#!/bin/sh\necho "$@" >> '${log}'\n`)
    chmodSync(join(dir, 'patchelf'), 0o755)
    const guard = (...args: string[]) =>
        spawnSync('sh', [GUARD, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } })
    const calls = () => {
        try {
            return readFileSync(log, 'utf8')
        } catch {
            return ''
        }
    }
    return { dir, guard, calls }
}

describe('patchelfGuard.sh', () => {
    it('skips a Bun-compiled file without printing or calling patchelf', () => {
        const { dir, guard, calls } = setup()
        const bun = join(dir, 'bismuth-core')
        writeFileSync(bun, 'ELF....\n---- Bun! ----\npayload')
        const r = guard('--set-rpath', '$ORIGIN', bun)
        expect(r.status).toBe(0)
        expect(r.stdout + r.stderr).toBe('')
        expect(calls()).toBe('')
    })
    it('passes an ordinary file through with every argument', () => {
        const { dir, guard, calls } = setup()
        const plain = join(dir, 'tool')
        writeFileSync(plain, 'ELF plain')
        expect(guard('--set-rpath', '$ORIGIN', plain).status).toBe(0)
        expect(calls().trim()).toBe(`--set-rpath $ORIGIN ${plain}`)
    })
})
