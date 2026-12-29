import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../src/server'
import { makeVault, tempDir } from '../helpers'
import { ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-in-the-way-run-')

const WORDS = 'a folder is needed where the file "Projects" is. rename or move the file, or choose another folder'

test('a note whose folder became a file is answered in words, on reads and writes', async () => {
    const vault = makeVault({ Projects: 'mine' })
    const server = createServer({ vault, port: 0 })
    const url = `http://localhost:${server.port}`
    const send = (route: string, body: object, method = 'POST') =>
        ownerFetch(url + route, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    try {
        for (const path of ['Projects/a.md', 'Projects/deeper/a.md']) {
            const answers = [
                await ownerFetch(`${url}/file?path=${encodeURIComponent(path)}`),
                await send('/file', { path, contents: 'new', baseText: 'old' }, 'PUT'),
                await send('/set-property', { path, key: 'a', value: '1' }),
                await send('/tasks/toggle', { path, line: 0 }),
            ]
            for (const res of answers) {
                expect(res.status).toBe(409)
                expect(await res.text()).toBe(WORDS)
            }
        }
        expect(readFileSync(join(vault, 'Projects'), 'utf8')).toBe('mine')
    } finally {
        server.stop(true)
    }
})
