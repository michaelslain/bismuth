// A saved HTML export holds its images: `renderExport` against a real core on a temp vault, run in
// its own process because the app's api module reads its base and owner token once, at import.
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { makeVault } from './helpers'
import { ownerTokenForPort } from './support/ownerFetch'

// A 1x1 png.
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
)

const PROBE = `
const { renderExport } = await import(process.argv[1])
const { defaultExportOptions } = await import(process.argv[2])
const empty = async () => ({ bytes: new Uint8Array(), dataUrl: '' })
const r = await renderExport('n.md', 'html', {
    read: async () => '# n\\n\\n![[a.png]]\\n',
    resolveRows: async () => [],
    htmlToPdf: async () => new Uint8Array(),
    htmlToPng: empty,
    drawingToPng: empty,
    katexCss: async () => '',
}, 'dark', defaultExportOptions())
console.log(JSON.stringify({ saved: new TextDecoder().decode(r.bytes), preview: r.previewHtml }))
`

test('a saved html export carries its images and no signed address', async () => {
    const vault = makeVault({ 'n.md': '# n\n\n![[a.png]]\n' })
    await Bun.write(join(vault, 'a.png'), PNG)
    const server = createServer({ vault, port: 0 })
    const port = server.port!
    try {
        const proc = Bun.spawn(
            [
                process.execPath,
                '-e',
                PROBE,
                join(import.meta.dir, '..', '..', 'app/src/export/exporters.ts'),
                join(import.meta.dir, '..', '..', 'app/src/export/options.ts'),
            ],
            {
                env: {
                    ...process.env,
                    VITE_API_BASE: `http://localhost:${port}`,
                    VITE_OWNER_TOKEN: ownerTokenForPort(port),
                    BROWSER: 'none',
                },
                stdout: 'pipe',
                stderr: 'pipe',
            },
        )
        const [out, err] = await Promise.all([
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
        ])
        expect(await proc.exited, err).toBe(0)
        const { saved, preview } = JSON.parse(out.trim().split('\n').pop()!)
        expect(preview).toContain('/asset?')
        expect(saved).toContain('data:image/png;base64,')
        expect(saved).not.toContain('/asset?')
        expect(saved).not.toContain('sig=')
    } finally {
        server.stop(true)
    }
}, 60_000)
