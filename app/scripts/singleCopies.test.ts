import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEDUPE, SINGLE, lockedVersion, wrongCopies } from './singleCopies'

const root = join(import.meta.dir, '../..')
const at = (version: string, pkg: string, file = 'dist/index.js') =>
    `/repo/node_modules/.bun/${pkg.replace('/', '+')}@${version}/node_modules/${pkg}/${file}`
const lock = '{\n  "packages": {\n    "@codemirror/state": ["@codemirror/state@6.7.6", "", {}],\n\n    "@lezer/common": ["@lezer/common@1.5.2", ""],\n  }\n}'
const versionOf = (dir: string) => /@([\d.]+)[\\/]node_modules/.exec(dir)?.[1] ?? '1.5.2'
const wrong = (...ids: string[]) => wrongCopies(ids, lock, versionOf)

test('two versions of @codemirror/state are both named, with their folders', () => {
    const lines = wrong(at('6.6.0', '@codemirror/state'), at('6.7.6', '@codemirror/state'))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('@codemirror/state 6.6.0 (bun.lock: 6.7.6) from /repo/node_modules/.bun/')
})

test('one copy at an old version is wrong too', () => {
    expect(wrong(at('6.6.0', '@codemirror/state'))).toHaveLength(1)
})

test('the locked version in one folder twice over is right', () => {
    const id = at('6.7.6', '@codemirror/state')
    expect(wrong(id, at('6.7.6', '@codemirror/state', 'dist/other.js'), `${id}?v=1`)).toEqual([])
})

test('the same version from two folders is two copies, on Windows paths too', () => {
    expect(
        wrong(
            'C:\\r\\node_modules\\.bun\\a\\node_modules\\@lezer\\common\\dist\\index.js',
            'C:\\r\\node_modules\\.bun\\b\\node_modules\\@lezer\\common\\dist\\index.js',
        ),
    ).toHaveLength(2)
})

test('two versions of a package that may repeat are left alone', () => {
    expect(wrong(at('1.0.0', '@codemirror/lang-css'), at('2.0.0', '@codemirror/lang-css'))).toEqual([])
})

test("the repo's own bun.lock gives a version for every watched package", () => {
    const real = readFileSync(join(root, 'bun.lock'), 'utf8')
    for (const name of SINGLE) expect(lockedVersion(real, name)).toMatch(/^\d+\.\d+\.\d+/)
})

test('the app links every deduped package itself, which Vite needs to resolve it', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'app/package.json'), 'utf8'))
    for (const name of DEDUPE) expect(Object.keys(pkg.dependencies)).toContain(name)
})
