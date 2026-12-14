import { expect, test } from 'bun:test'
import { Glob } from 'bun'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

// Bun copies a proxy variable assigned to process.env into its own fetch settings, and `delete` does
// not clear that copy, not even between --isolate files. Every later fetch in that worker then goes to
// the finished test's proxy, so unrelated server tests fail with ConnectionRefused.
const ROOT = join(import.meta.dir, '..', '..')
const GLOBS = [
    '{core,cli,mcp,relay,memory,daemon}/test/**/*.{ts,tsx}',
    '{app,core,cli,mcp,relay,memory,daemon}/{src,scripts}/**/*.test.{ts,tsx}',
    '{bench,scripts,services}/**/*.test.{ts,tsx}',
]
const PROXY = String.raw`(?:https?|all|no)_proxy`
const SETS = new RegExp(String.raw`process\.env(?:\.${PROXY}|\[\s*['"\x60]${PROXY}['"\x60]\s*\])\s*(?:\?\?|\|\|)?=(?!=)`, 'i')

test('the pattern finds an assignment and leaves a read alone', () => {
    const env = 'process.env'
    for (const bad of [`${env}.HTTP_PROXY = x`, `${env}['https_proxy'] ??= x`, `${env}.no_proxy=''`]) expect(bad).toMatch(SETS)
    for (const ok of [`${env}.HTTP_PROXY === x`, `const p = ${env}.http_proxy`, `delete ${env}.HTTP_PROXY`]) expect(ok).not.toMatch(SETS)
})

test('no test sets a proxy variable in its own process; pass it in the env of a child', () => {
    const files = new Set(GLOBS.flatMap(g => [...new Glob(g).scanSync({ cwd: ROOT })]))
    expect(files.size).toBeGreaterThan(100)
    const offenders = [...files]
        .filter(f => !f.split('/').includes('node_modules') && f !== relative(ROOT, import.meta.path))
        .filter(f => SETS.test(readFileSync(join(ROOT, f), 'utf8')))
    expect(offenders).toEqual([])
})
