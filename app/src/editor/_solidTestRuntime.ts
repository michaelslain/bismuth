// app/src/editor/_solidTestRuntime.ts
//
// What a `bun test` file needs before it can mount a real Solid component. Two gaps, both closed by
// one Bun runtime plugin:
//   - `solid-js`, `solid-js/web` and `solid-js/store` resolve to their SERVER builds under Bun's
//     default `node` condition, where `createEffect` is a no-op and `render` throws. They are
//     pointed at the browser builds.
//   - `.tsx` files are compiled by Bun as React JSX when the run starts at the repo root. They go
//     through the same babel preset the Vite build uses (babel-preset-solid), reached by way of
//     vite-plugin-solid, which is the declared dependency that brings it.
// A stylesheet import resolves to a proxy that answers each class name with itself, so a module's
// `styles['x']` reads as `x`.
//
// Import this file first, then reach the component with a dynamic `import()`: a static import of a
// `.tsx` module would be compiled before the plugin exists.

import { createRequire } from 'node:module'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SOURCE = /\/app\/src\/.*\.tsx$/
let installed = false

export function installSolidRuntime(): void {
    if (installed) return
    installed = true
    const here = createRequire(import.meta.url)
    // babel and its Solid preset sit beside vite-plugin-solid, not in app/'s own dependencies.
    const viaVite = createRequire(realpathSync(here.resolve('vite-plugin-solid/package.json')))
    const babel = viaVite('@babel/core') as {
        transformAsync(code: string, options: object): Promise<{ code?: string | null } | null>
    }
    const solidPreset = viaVite('babel-preset-solid')
    const solidDir = dirname(realpathSync(here.resolve('solid-js/package.json')))
    const browserBuild = new Map([
        [join(solidDir, 'dist/server.js'), join(solidDir, 'dist/solid.js')],
        [join(solidDir, 'web/dist/server.js'), join(solidDir, 'web/dist/web.js')],
        [join(solidDir, 'store/dist/server.js'), join(solidDir, 'store/dist/store.js')],
    ])
    const strip = new Bun.Transpiler({ loader: 'ts', trimUnusedImports: true })

    Bun.plugin({
        name: 'solid-test-runtime',
        setup(build) {
            // The server build of each package is replaced by a re-export of its browser build, so
            // every importer (the packages among themselves included) shares one instance.
            build.onLoad({ filter: /\/solid-js\/(web\/|store\/)?dist\/server\.js$/ }, args => ({
                contents: `export * from ${JSON.stringify(browserBuild.get(args.path))}`,
                loader: 'js',
            }))
            build.onLoad({ filter: SOURCE }, async args => {
                const compiled = await babel.transformAsync(readFileSync(args.path, 'utf8'), {
                    filename: args.path,
                    babelrc: false,
                    configFile: false,
                    presets: [[solidPreset, { generate: 'dom', hydratable: false }]],
                    parserOpts: { plugins: ['jsx', 'typescript'] },
                })
                return { contents: strip.transformSync(compiled!.code!), loader: 'js' }
            })
            build.onLoad({ filter: /\.css$/ }, () => ({
                contents: 'export default new Proxy({}, { get: (_, key) => String(key) })',
                loader: 'js',
            }))
        },
    })
}
