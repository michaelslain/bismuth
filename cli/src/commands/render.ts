// `bismuth render pdf` — an HTML page to PDF in headless Chrome, the way a script would run
// `chrome --print-to-pdf`. In a chat's sandboxed shell, where Chrome cannot start, the app renders it
// (POST /render/pdf); anywhere else it renders here. Either way the page loads only the files beside
// it that the shell could read (renderAssets.ts) and public web addresses (core/src/render/renderPdf.ts).
// An agent's page brings no file its vault's visibility hides from that agent.
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, fail, flag, out, positionals } from '../args'
import { call, resolveCore, usesAgentKey } from '../http'
import { collectAssets, visibleToAgent } from '../renderAssets'
import { runRegistryBlocked } from '../../../core/src/runRegistry'
import { checkOutsideWrite } from '../../../core/src/outsideWrite'
import { renderHtmlToPdf } from '../../../core/src/render/renderPdf'

/** Reads a file beside the page from where it really is, and notes that place in `real`, so the
 *  visibility check judges the very file that was read. */
function readBeside(dir: string, real: Map<string, string>): (rel: string) => Uint8Array | undefined {
    return rel => {
        try {
            const abs = realpathSync(join(dir, rel))
            if (!statSync(abs).isFile()) return undefined
            real.set(rel, abs)
            return new Uint8Array(readFileSync(abs))
        } catch {
            return undefined
        }
    }
}

export const commands: CommandMap = {
    'render pdf': {
        summary:
            'Print an HTML page to PDF in headless Chrome, with the files beside it that it loads (works from a sandboxed chat shell, where Chrome cannot start)',
        usage: '<page.html> [--out <file.pdf>]',
        args: {
            positionals: ['path'],
            flags: { out: 'value', api: 'value', vault: 'value', pretty: 'bool' },
        },
        run: async args => {
            const [file] = positionals(args, BOOLEAN_FLAGS)
            if (!file) fail(`usage: render pdf ${commands['render pdf'].usage}`)
            const named = resolve(file)
            let page: string
            let html: string
            try {
                page = realpathSync(named)
                html = readFileSync(page, 'utf8')
            } catch {
                return fail(`render pdf: cannot read ${file}`)
            }
            const visible = visibleToAgent()
            if (!(await visible(page)))
                return fail(`render pdf: ${file} is not a file of this vault that you may read`)
            const target = resolve(flag(args, 'out') ?? named.replace(/\.x?html?$/i, '') + '.pdf')
            const real = new Map<string, string>()
            const assets: Record<string, Uint8Array> = {}
            for (const [rel, bytes] of Object.entries(collectAssets(html, readBeside(dirname(named), real))))
                if (await visible(real.get(rel)!)) assets[rel] = bytes
            let pdf: Uint8Array
            // A shell that holds only the agent app key is sandboxed, and Chrome cannot start there.
            if (runRegistryBlocked() || (process.env.BISMUTH_AGENT_KEY && usesAgentKey(resolveCore(args)))) {
                const body = {
                    html,
                    assets: Object.fromEntries(
                        Object.entries(assets).map(([rel, b]) => [rel, Buffer.from(b).toString('base64')]),
                    ),
                }
                const reply = (await call(resolveCore(args), 'POST', '/render/pdf', body)) as { pdf?: string }
                if (typeof reply?.pdf !== 'string') return fail('render pdf: the app sent no PDF back')
                pdf = new Uint8Array(Buffer.from(reply.pdf, 'base64'))
            } else {
                pdf = await renderHtmlToPdf(html, assets)
            }
            checkOutsideWrite(target)
            writeFileSync(target, pdf)
            out({ ok: true, path: target, bytes: pdf.byteLength, files: Object.keys(assets).length }, args)
        },
    },
}
