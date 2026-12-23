// A `gen:*` script rewrites a committed file from an installed package. One that names a path that
// is not there writes a stray file, or an empty one, and still exits 0.
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..')

const scripts: Record<string, string> = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts

/** The repo paths a script's source names in a string literal. */
const repoPaths = (source: string) =>
    [...source.matchAll(/'((?:app|core|cli|mcp|memory|daemon|relay)\/[^'\n]*)'/g)].map(m => m[1]!)

describe('gen:* scripts', () => {
    const generators = Object.entries(scripts).filter(([name]) => name.startsWith('gen:'))

    test('there is at least one', () => {
        expect(generators.length).toBeGreaterThan(0)
    })

    for (const [name, command] of generators)
        test(`${name} names only paths that exist`, () => {
            const file = command.split(' ').at(-1)!
            const missing = repoPaths(readFileSync(join(ROOT, file), 'utf8')).filter(p => !existsSync(join(ROOT, p)))
            expect(missing).toEqual([])
        })
})
