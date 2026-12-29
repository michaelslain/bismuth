// app/src/drawing/_runCases.ts
// Runs a file of DOM cases in a child `bun test`: they need the browser builds of `solid-js`, which a
// process that already loaded the server build cannot switch to (editor/Editor.harness.test.ts).
import { expect } from 'bun:test'
import { join } from 'node:path'

const PRELOAD = join(import.meta.dir, '..', 'editor', '_harnessPreload.ts')

export async function runCases(cases: string): Promise<void> {
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '30000', '--preload', PRELOAD, cases], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, BISMUTH_FAST_TESTS: '' },
    })
    const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ])
    const output = `${out}\n${err}`
    if (code !== 0) console.log(output)
    expect(code).toBe(0)
    expect(output).toMatch(/\b\d+ pass\b/)
}
