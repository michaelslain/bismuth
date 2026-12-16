import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectAssets, visibleToAgent } from '../src/renderAssets'

const files: Record<string, string> = {
    'css/main.css': '@import "more.css"; body{background:url(../img/bg.png)}',
    'css/more.css': 'p{}',
    'img/bg.png': 'PNG',
    'img/logo.svg': '<svg/>',
    'fonts/a b.woff2': 'W',
}
const read = (rel: string) => (rel in files ? new TextEncoder().encode(files[rel]) : undefined)

test('srcset, poster, unquoted and root-absolute addresses are collected', () => {
    const files = new Set(['a.png', 'b.png', 'v.jpg', 'u.png', 'img/r.png'])
    const read = (rel: string) => (files.has(rel) ? new Uint8Array([1]) : undefined)
    const html = '<img srcset="a.png 1x, b.png 2x"><video poster="v.jpg"></video><img src=u.png><style>.x{background:url(/img/r.png)}</style>'
    expect(Object.keys(collectAssets(html, read)).sort()).toEqual(['a.png', 'b.png', 'img/r.png', 'u.png', 'v.jpg'])
})

test('collects the files a page loads, through its stylesheets', () => {
    const html = `<link href="css/main.css" rel=stylesheet><img src='./img/logo.svg'>
        <style>@font-face{src:url("fonts/a%20b.woff2")}</style>
        <img src="https://cdn.example/x.png"><a href="#top"></a><img src="data:image/png;base64,AA">
        <img src="../outside.png"><img src="missing.png"><img src="//cdn.example/y.png">`
    expect(Object.keys(collectAssets(html, read)).sort()).toEqual([
        'css/main.css',
        'css/more.css',
        'fonts/a b.woff2',
        'img/bg.png',
        'img/logo.svg',
    ])
})

test('an agent page brings no file its vault hides or that lies outside every vault, by any path; the owner\'s brings all', async () => {
    const root = mkdtempSync(join(tmpdir(), 'render-hidden-'))
    const vault = join(root, 'vault')
    mkdirSync(join(vault, 'Private'), { recursive: true })
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
    writeFileSync(join(vault, 'Private', 'secret.md'), 'the secret')
    writeFileSync(join(vault, 'open.css'), 'p{}')
    symlinkSync(join(vault, 'Private'), join(root, 'link'))
    // A file outside every vault, such as the run records that hold the owner token.
    writeFileSync(join(root, 'token.json'), '{"token":"t"}')
    symlinkSync(join(root, 'token.json'), join(vault, 'tok.html'))
    const html = '<link href="vault/open.css"><iframe src="vault/Private/secret.md"></iframe><iframe src="link/secret.md"></iframe><iframe src="vault/tok.html"></iframe>'
    const all = collectAssets(html, rel => new Uint8Array(readFileSync(join(root, rel))))
    expect(Object.keys(all).sort()).toEqual(['link/secret.md', 'vault/Private/secret.md', 'vault/open.css', 'vault/tok.html'])
    const kept = async (env: Record<string, string>) => {
        const visible = visibleToAgent(env)
        const out: string[] = []
        for (const rel of Object.keys(all).sort()) if (await visible(join(root, rel))) out.push(rel)
        return out
    }
    expect(await kept({ BISMUTH_AGENT_CHANNEL: 'chat' })).toEqual(['vault/open.css'])
    expect((await kept({})).length).toBe(4)
    expect(await visibleToAgent({ BISMUTH_AGENT_CHANNEL: 'chat' })(join(vault, 'tok.html'))).toBe(false)
    expect(await visibleToAgent({ BISMUTH_AGENT_CHANNEL: 'chat' })(join(vault, 'open.css'))).toBe(true)
})
