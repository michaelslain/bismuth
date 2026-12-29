// The preload's stand-in for React's JSX runtime (jsxRuntime.ts): a test can import a module that reaches a `.tsx`.
import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'

test('a .tsx module loads where React is not installed, and draws nothing', async () => {
    // one of its own: a component of the app, once loaded this way, stays so for every later test of the run
    const file = join(tempDir('jsx-'), 'Part.tsx')
    writeFileSync(file, 'export default () => <b>x</b>\n')
    expect((await import(file)).default()).toEqual({})
    for (const name of ['react/jsx-dev-runtime', 'react/jsx-runtime']) {
        const runtime = await import(name)
        expect(runtime.jsxDEV('div', { children: 'x' })).toEqual({})
        expect(runtime.jsx('div', {})).toEqual({})
    }
})
