import { expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { isolateCliEnv, runCli, test } from './cliHarness'

isolateCliEnv()

// A `categories` given as one string used to be stored as a category named with its quotes
// (`"Work"`), reported ok, and matched no real category. The CLI refuses it and writes nothing.

test('`calendar add` and `move` refuse a categories string and leave the file untouched', async () => {
    const vault = makeVault({})
    const cal = 'Cal.base.jsonl'
    expect((await runCli(vault, 'calendar', 'create', cal)).code).toBe(0)
    const added = await runCli(
        vault,
        'calendar',
        'add',
        cal,
        '--date',
        '2026-12-01',
        '--title',
        'Run',
        '--json',
        '{"categories":["Health"]}',
    )
    expect(added.code).toBe(0)
    expect(added.json.event.categories).toEqual(['Health'])
    const id = added.json.event.id as string
    const before = readFileSync(join(vault, cal), 'utf-8')

    for (const bad of ['"Health"', '"[\\"Health\\"]"', '[1]']) {
        const add = await runCli(
            vault,
            'calendar',
            'add',
            cal,
            '--date',
            '2026-12-02',
            '--title',
            'X',
            '--json',
            `{"categories":${bad}}`,
        )
        expect(add.code).toBe(1)
        expect(add.err).toContain(
            'categories must be an array of category names',
        )
        const move = await runCli(
            vault,
            'calendar',
            'move',
            cal,
            id,
            '--json',
            `{"categories":${bad}}`,
        )
        expect(move.code).toBe(1)
        expect(move.err).toContain(
            'categories must be an array of category names',
        )
    }
    const wrongCategory = await runCli(
        vault,
        'calendar',
        'move',
        cal,
        id,
        '--json',
        '{"category":["Health"]}',
    )
    expect(wrongCategory.code).toBe(1)
    expect(wrongCategory.err).toContain('category must be a string')
    expect(readFileSync(join(vault, cal), 'utf-8')).toBe(before)
})
