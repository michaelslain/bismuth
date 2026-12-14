import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { useSpawnBudget } from './spawnBudget'
import { tempDir } from './tempDirs'

useSpawnBudget()

// Bun's own process.stdout/stderr poll a duplicate of fd 1/2, so one that exists shows up as a second
// descriptor on the same pipe. `node:assert` reads process.stderr by itself when it loads.
const TOUCHES_STDIO = `
import { expect, test } from 'bun:test'
import assert from 'node:assert'
import { fstatSync, readdirSync } from 'node:fs'
const id = (fd: number) => {
    try {
        const s = fstatSync(fd)
        return s.dev + ':' + s.ino
    } catch {
        return ''
    }
}
const polled = () => readdirSync('/dev/fd').filter(f => +f > 2 && [id(1), id(2)].includes(id(+f)))
test('touching stdio creates no polled descriptor', () => {
    expect(polled()).toEqual([])
    expect(() => assert.equal(1, 2)).toThrow()
    process.stdout.write('to stdout ')
    process.stderr.write('to stderr ')
    expect(polled()).toEqual([])
})
`

test('a test file never creates the stdio streams that can hang a later spawnSync', async () => {
    const dir = tempDir('plain-stdio-')
    for (const name of ['a', 'b', 'c'])
        writeFileSync(join(dir, `${name}.test.ts`), TOUCHES_STDIO)
    const preload = join(import.meta.dir, 'setup.ts')
    const proc = Bun.spawn([process.execPath, 'test', '--isolate', '--preload', preload], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    expect(err).toContain('3 pass')
    expect(out).toContain('to stdout')
    expect(err).toContain('to stderr')
    expect(code).toBe(0)
})
