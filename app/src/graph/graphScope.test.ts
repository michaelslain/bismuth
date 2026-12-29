import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('auto in a small group that the slider divides can be undone', () => {
    const r = Bun.spawnSync([process.execPath, '--conditions=browser', join(import.meta.dir, '_graphScope.ts')])
    expect(r.stderr.toString()).toBe('')
    expect(JSON.parse(r.stdout.toString())).toEqual([[2, false], [0, 'none', true], true, [2, false]])
})
