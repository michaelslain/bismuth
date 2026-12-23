// app/.storybook/preview.test.ts
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Vite's HMR client keeps one dispose callback per module: a second `dispose` call replaces the
// first, and that cleanup never runs on a hot reload.
test('preview.ts registers one hot dispose callback', () => {
    const source = readFileSync(join(import.meta.dir, 'preview.ts'), 'utf8')
    expect(source.match(/import\.meta\.hot\?\.dispose\(/g)).toHaveLength(1)
})
