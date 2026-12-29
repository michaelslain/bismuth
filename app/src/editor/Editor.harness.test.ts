// app/src/editor/Editor.harness.test.ts
//
// Runs the cases of `_editorHarnessCases.ts` (the real Editor mounted over a fake backend) in a child
// `bun test`. The cases need the browser builds of `solid-js`, and a process that already loaded
// the server build keeps it whatever a plugin says later; plain `bun test` loads every file into
// one process, so the cases get a process of their own, with the runtime plugin preloaded. Name
// the cases file in a `bun test` argument to run them directly, with `--preload` of
// `_harnessPreload.ts`.
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

const CASES = join(import.meta.dir, '_editorHarnessCases.ts')
const PRELOAD = join(import.meta.dir, '_harnessPreload.ts')

describe('editor harness cases', () => {
    test('save, reload, recovery, settings rebuild and in-flight write cases pass', async () => {
        const child = Bun.spawn([process.execPath, 'test', '--timeout', '30000', '--preload', PRELOAD, CASES], {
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
        expect(output).toMatch(/\b0 fail\b/)
    }, 90_000)
})
