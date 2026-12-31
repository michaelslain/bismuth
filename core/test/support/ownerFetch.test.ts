import { expect, test } from 'bun:test'
import { utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runRegistryDir } from '../../src/runRegistry'
import { tempDir } from '../helpers'
import { ownerTokenForPort } from './ownerFetch'

test('of two records naming one port, the one written last gives the token', () => {
    const was = process.env.BISMUTH_RUN_DIR
    process.env.BISMUTH_RUN_DIR = tempDir('bismuth-owner-fetch-')
    try {
        // both ways round, so the order the folder lists them in cannot decide
        for (const [older, newer] of [['a', 'b'], ['b', 'a']]) {
            for (const [name, at] of [[older, 1], [newer, 2]] as const) {
                const file = join(runRegistryDir(), `${name}.json`)
                writeFileSync(file, JSON.stringify({ port: 5, pid: process.pid, token: `${name}-token` }))
                utimesSync(file, at, at)
            }
            expect(ownerTokenForPort(5)).toBe(`${newer}-token`)
        }
    } finally {
        process.env.BISMUTH_RUN_DIR = was
    }
})
