import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Inside a compiled binary on Windows `import.meta.main` is always false, so an entry that asks it
// before starting exits at once with status 0 and no output.
const root = join(import.meta.dir, '..', '..')
const code = (rel: string) =>
    readFileSync(join(root, rel), 'utf8')
        .split('\n')
        .filter(l => !l.trim().startsWith('//'))
        .join('\n')

for (const [entry, builder] of [
    ['core/src/sidecar.ts', 'app/scripts/build-core-sidecar.ts'],
    ['mcp/src/compiled.ts', 'app/scripts/build-bismuth-tools.ts'],
    ['cli/src/index.ts', 'app/scripts/build-bismuth-tools.ts'],
]) {
    test(`${entry} is what ${builder} compiles, and starts without import.meta.main`, () => {
        const spelled = entry!.split('/').map(p => `'${p}'`).join(', ')
        expect(code(builder!)).toContain(spelled)
        expect(code(entry!)).not.toContain('import.meta.main')
    })
}
