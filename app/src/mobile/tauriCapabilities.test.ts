import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('the fs scope never opens a whole .daemon folder', async () => {
    const file = join(import.meta.dir, '../../src-tauri/capabilities/default.json')
    const text = await Bun.file(file).text()
    const paths = [...text.matchAll(/"path":\s*"([^"]+)"/g)].map(m => m[1])
    expect(paths.filter(p => /\.daemon\/\*\*/.test(p))).toEqual([])
    expect(paths).toContain('$HOME/**/.daemon/link-fixes.jsonl*')
})
