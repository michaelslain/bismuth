import { test, expect, describe } from 'bun:test'
import { createServer } from '../src/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault, tempDir } from './helpers'
import { ownerFetch } from './support/ownerFetch'

describe('search + replace endpoints', () => {
    test('POST /search returns ranked grouped results', async () => {
        const vault = makeVault({
            'search.md': '# Search\nbody',
            'a.md': 'has search inside',
        })
        const memory = tempDir('search-mem-')
        const s = createServer({ vault, memory, port: 0 })
        const base = `http://localhost:${s.port}`
        try {
            const res = await ownerFetch(`${base}/search`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: 'search',
                    opts: {
                        caseSensitive: false,
                        wholeWord: false,
                        regex: false,
                    },
                }),
            })
            expect(res.status).toBe(200)
            const body = await res.json()
            expect(Array.isArray(body)).toBe(true)
            expect(body[0].path).toBe('search.md')
        } finally {
            s.stop(true)
        }
    })

    test('POST /search honors snippetLimit in the body', async () => {
        const vault = makeVault({
            'many.md': Array.from({ length: 10 }, () => 'zeta').join('\n'),
        })
        const memory = tempDir('search-mem-')
        const s = createServer({ vault, memory, port: 0 })
        const base = `http://localhost:${s.port}`
        try {
            const res = await ownerFetch(`${base}/search`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: 'zeta',
                    opts: {
                        caseSensitive: false,
                        wholeWord: false,
                        regex: false,
                    },
                    snippetLimit: 3,
                }),
            })
            expect(res.status).toBe(200)
            const body = await res.json()
            const many = body.find((r: { path: string }) => r.path === 'many.md')
            expect(many.snippets.length).toBe(3)
            expect(many.matchCount).toBe(10)
        } finally {
            s.stop(true)
        }
    })

    test('POST /search with a path matches that one note only', async () => {
        const vault = makeVault({
            'many.md': Array.from({ length: 10 }, () => 'zeta').join('\n'),
            'other.md': 'zeta here too',
            'typo.md': 'zetta once',
        })
        const memory = tempDir('search-mem-')
        const s = createServer({ vault, memory, port: 0 })
        const base = `http://localhost:${s.port}`
        try {
            const res = await ownerFetch(`${base}/search`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: 'zeta',
                    opts: {
                        caseSensitive: false,
                        wholeWord: false,
                        regex: false,
                    },
                    snippetLimit: 200,
                    path: 'many.md',
                }),
            })
            expect(res.status).toBe(200)
            const body = await res.json()
            expect(body.map((r: { path: string }) => r.path)).toEqual(['many.md'])
            expect(body[0].snippets.length).toBe(10)
        } finally {
            s.stop(true)
        }
    })

    test('POST /replace rewrites matched files', async () => {
        const vault = makeVault({ 'a.md': 'brown', 'b.md': 'brown brown' })
        const memory = tempDir('search-mem-')
        const s = createServer({ vault, memory, port: 0 })
        const base = `http://localhost:${s.port}`
        try {
            const res = await ownerFetch(`${base}/replace`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: 'brown',
                    replacement: 'red',
                    opts: {
                        caseSensitive: false,
                        wholeWord: false,
                        regex: false,
                    },
                    scope: 'vault',
                }),
            })
            expect(res.status).toBe(200)
            const body = await res.json()
            expect(body.replaced).toBe(3)
            expect(readFileSync(join(vault, 'a.md'), 'utf8')).toBe('red')
        } finally {
            s.stop(true)
        }
    })
})
