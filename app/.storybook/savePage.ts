// Lets a story save a real web page while Storybook's dev server runs: `POST /__save-page {url}`
// runs `bismuth clip` into a throwaway vault and answers with the note it wrote. A built Storybook
// has no server, so it has no such route.
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Plugin } from 'vite'

const CLI = join(__dirname, '..', '..', 'cli', 'src', 'index.ts')
const MAX_BODY = 10_000

async function bodyOf(req: IncomingMessage): Promise<string> {
    let text = ''
    for await (const chunk of req) {
        text += chunk
        if (text.length > MAX_BODY) throw new Error('that link is too long.')
    }
    return text
}

function clip(url: string, vault: string): Promise<string> {
    return new Promise((resolve, reject) => {
        // A link that starts with a dash would be read as a flag.
        if (url.startsWith('-')) return reject(new Error('that is not a web address.'))
        const child = spawn('bun', [CLI, 'clip', url, '--vault', vault], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 40_000 })
        let out = ''
        let err = ''
        child.stdout.on('data', d => (out += d))
        child.stderr.on('data', d => (err += d))
        child.on('error', reject)
        child.on('close', code => {
            if (code === 0) return resolve(out)
            const why = /^error: (.*)$/m.exec(err)?.[1]
            reject(new Error(why ?? 'the page could not be saved.'))
        })
    })
}

export const savePage: Plugin = {
    name: 'bismuth-story-save-page',
    configureServer(server) {
        server.middlewares.use('/__save-page', async (req, res) => {
            const answer = (status: number, body: unknown) => {
                res.statusCode = status
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify(body))
            }
            // Only the story's own page may ask: another site can send neither header.
            if (req.method !== 'POST' || req.headers['x-story'] !== 'save-page' || req.headers['sec-fetch-site'] !== 'same-origin')
                return answer(403, { error: 'forbidden' })
            const vault = await mkdtemp(join(tmpdir(), 'bismuth-story-clip-'))
            try {
                const { url } = JSON.parse(await bodyOf(req)) as { url?: unknown }
                const saved = JSON.parse(await clip(String(url ?? ''), vault)) as { path: string }
                answer(200, { ...saved, text: await readFile(join(vault, saved.path), 'utf8') })
            } catch (e) {
                answer(422, { error: e instanceof Error ? e.message : String(e) })
            } finally {
                await rm(vault, { recursive: true, force: true })
            }
        })
    },
}
