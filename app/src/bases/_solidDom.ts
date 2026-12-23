// Mounts Solid components in a `bun test` child process (`bun --conditions=browser`): happy-dom
// globals, Solid's JSX transform for .tsx and a stand-in for CSS modules. Import it first, then load
// components with `await import(…)`.
import { plugin } from 'bun'
import { dirname, join } from 'node:path'
import { GlobalWindow } from 'happy-dom'

const app = join(import.meta.dir, '..', '..')
const solidDir = dirname(Bun.resolveSync('vite-plugin-solid', app))
const babel = await import(Bun.resolveSync('@babel/core', solidDir))
const solidPreset = (await import(Bun.resolveSync('babel-preset-solid', solidDir))).default

plugin({
    name: 'solid-dom',
    setup(build) {
        build.onLoad({ filter: /\.(tsx|jsx)$/ }, async args => {
            const out = await babel.transformAsync(await Bun.file(args.path).text(), {
                filename: args.path,
                babelrc: false,
                configFile: false,
                parserOpts: { plugins: ['jsx', 'typescript'] },
                presets: [[solidPreset, { generate: 'dom' }]],
            })
            return { contents: out.code, loader: 'ts' }
        })
        build.onLoad({ filter: /\.css$/ }, () => ({
            contents: 'export default new Proxy({}, { get: (_, k) => String(k) })',
            loader: 'js',
        }))
    },
})

const win = new GlobalWindow({ url: 'http://localhost:1420/' }) as any
const g = globalThis as any
for (const k of Object.getOwnPropertyNames(win))
    if (!(k in g)) g[k] = win[k]
for (const k of ['window', 'document', 'navigator', 'localStorage', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'EventTarget'])
    g[k] = k === 'window' ? win : win[k]
g.addEventListener = win.addEventListener.bind(win)
g.removeEventListener = win.removeEventListener.bind(win)
g.dispatchEvent = win.dispatchEvent.bind(win)

export const settle = (ms = 40) => new Promise(r => setTimeout(r, ms))

export function host(tag = 'div', parent: any = document.body): HTMLElement {
    const el = document.createElement(tag)
    parent.appendChild(el)
    return el
}
