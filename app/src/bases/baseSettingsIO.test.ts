import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { api } from '../api'
import { runOps, writeConfig } from './baseSettingsIO'

const FILE = '---\ntype: base\nview: table\nlimit: 3\n---\n'
let disk = FILE
let log: string[] = []
let conflict = false
let refuse = false
const write = (line: string) => {
    if (refuse) throw new Error('backend restarting')
    log.push(line)
}

const spies = [
    spyOn(api, 'read').mockImplementation(async () => disk),
    spyOn(api, 'writeChecked').mockImplementation(async (_p, contents, _was) => {
        if (conflict) return { conflict: true as const, current: disk }
        write('file')
        disk = contents
        return { conflict: false as const }
    }),
    spyOn(api, 'setProperty').mockImplementation(async (_p, key) => (write(`set ${key}`), new Response())),
    spyOn(api, 'deleteProperty').mockImplementation(async (_p, key) => (write(`delete ${key}`), new Response())),
]
afterAll(() => spies.forEach(s => s.mockRestore()))
beforeEach(() => {
    disk = FILE
    log = []
    conflict = false
    refuse = false
})

describe('runOps', () => {
    test('several ops are one write of the file', async () => {
        await runOps('b.md', [
            { op: 'set', key: 'view', value: 'cards' },
            { op: 'delete', key: 'limit' },
        ])
        expect(log).toEqual(['file'])
        expect(disk).toBe('---\ntype: base\nview: cards\n---\n')
    })
    test('a file that changed since it was read is left alone', async () => {
        conflict = true
        const run = runOps('b.md', [
            { op: 'set', key: 'view', value: 'cards' },
            { op: 'delete', key: 'limit' },
        ])
        await expect(run).rejects.toThrow('the file changed while saving')
        expect(disk).toBe(FILE)
    })
    test('one op goes through its own route', async () => {
        await runOps('b.md', [{ op: 'set', key: 'limit', value: 5 }])
        expect(log).toEqual(['set limit'])
    })
})

describe('writeConfig', () => {
    test('writes or removes the key, then refetches', async () => {
        const refetch = () => void log.push('refetch')
        await writeConfig('b.md', 'bookFlow', 'flip', refetch)
        await writeConfig('b.md', 'bookLayout', undefined, refetch)
        expect(log).toEqual(['set bookFlow', 'refetch', 'delete bookLayout', 'refetch'])
    })
    test('a refused write is said, not thrown, and nothing is refetched', async () => {
        refuse = true
        await writeConfig('b.md', 'order', [], () => void log.push('refetch'))
        expect(log).toEqual([])
    })
})
