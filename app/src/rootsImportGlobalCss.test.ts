// Every root index.tsx can mount loads the global layer (tokens, reset, fonts) itself: index.tsx
// lazily picks one, so a root that leaves it to App.tsx renders with every token undefined.
// Storybook's preview imports global.css for every story, so no story can catch this.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = import.meta.dir
const index = readFileSync(join(src, 'index.tsx'), 'utf8')
const roots = [...index.matchAll(/import\('(\.\/[^']+)'\)/g)]
    .map(m => m[1])
    .filter(p => /\/[A-Z][A-Za-z]+$/.test(p))

describe('every root index.tsx mounts imports global.css', () => {
    test('index.tsx names its roots', () => {
        const known = ['./App', './jot/JotWindow', './intro/VaultIntro']
        expect(roots).toEqual(expect.arrayContaining(known))
    })
    for (const root of roots) {
        test(root, () => {
            const file = join(src, `${root}.tsx`)
            const text = readFileSync(file, 'utf8')
            const depth = root.split('/').length - 2
            const wanted = depth === 0 ? './global.css' : `${'../'.repeat(depth)}global.css`
            expect(text).toMatch(new RegExp(`^import '${wanted.replace(/\./g, '\\.')}'$`, 'm'))
        })
    }
})
