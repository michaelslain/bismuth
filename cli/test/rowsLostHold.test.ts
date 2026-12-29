// A row command that stood still for over 10 s (the machine slept) while another program saved the base.
import { afterAll, expect, spyOn, test } from 'bun:test'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getFileAccess, setFileAccess } from '../../core/src/fileAccess'
import { lockFileName, NOTE_LOCK_DIR, noteLockName } from '../../core/src/noteWriteLock'
import * as files from '../../core/src/files'
import { commands } from '../src/commands/base'

const real = await getFileAccess()
const log = spyOn(console, 'log').mockImplementation(() => {})
afterAll(() => {
    setFileAccess(real)
    log.mockRestore()
})

const HEAD = '{"type":"base","view":"table"}\n'
const row = (t: string) => `{"id":"${t}"}\n`
/** Another program took every hold over and is done. */
function loseHolds(vault: string): void {
    const locks = join(vault, '.daemon/locks')
    for (const name of readdirSync(locks).filter(n => n.endsWith('.lock'))) unlinkSync(join(locks, name))
}

/** Once a command has read its note, another program takes the hold over, saves, and is done. Tells how often it read. */
function takeOverOnFirstRead(vault: string, save: () => void): () => number {
    let reads = 0
    setFileAccess({
        ...real,
        readNote: async (root, rel) => {
            const text = await real.readNote(root, rel)
            if (++reads > 1) return text
            loseHolds(vault)
            save()
            return text
        },
    })
    return () => reads
}

const RUNS: [command: string, args: string[], after: string][] = [
    ['row set', ['--match', 'id=b', '--json', '{"id":"B"}'], row('a') + row('B') + row('c') + row('theirs')],
    ['row add', ['--json', '{"id":"d"}'], row('a') + row('b') + row('c') + row('theirs') + row('d')],
    ['row update', ['1', '--json', '{"id":"B"}'], row('a') + row('B') + row('c') + row('theirs')],
    ['row delete', ['1'], row('a') + row('c') + row('theirs')],
    ['row reorder', ['0', '1'], row('b') + row('a') + row('c') + row('theirs')],
]
for (const [command, args, after] of RUNS)
    test(`${command} keeps a save made while it was stopped`, async () => {
        const vault = mkdtempSync(join(tmpdir(), 'bismuth-lost-hold-'))
        const file = join(vault, 'r.base.jsonl')
        writeFileSync(file, HEAD + row('a') + row('b') + row('c'))
        const reads = takeOverOnFirstRead(vault, () => appendFileSync(file, row('theirs')))
        await commands[command].run(['r', ...args, '--vault', vault])
        expect(reads()).toBe(2)
        expect(readFileSync(file, 'utf8')).toBe(HEAD + after)
    })

const SHIFTED: [command: string, args: string[], after: string][] = [
    ['row update', ['1', '--json', '{"id":"B"}'], row('theirs') + row('a') + row('B') + row('c')],
    ['row delete', ['1'], row('theirs') + row('a') + row('c')],
    ['row reorder', ['1', '2'], row('theirs') + row('a') + row('c') + row('b')],
]
for (const [command, args, after] of SHIFTED)
    test(`${command} keeps to the row it read when the rows moved while it was stopped`, async () => {
        const vault = mkdtempSync(join(tmpdir(), 'bismuth-lost-hold-'))
        const file = join(vault, 'r.base.jsonl')
        writeFileSync(file, HEAD + row('a') + row('b') + row('c'))
        takeOverOnFirstRead(vault, () => writeFileSync(file, HEAD + row('theirs') + row('a') + row('b') + row('c')))
        await commands[command].run(['r', ...args, '--vault', vault])
        expect(readFileSync(file, 'utf8')).toBe(HEAD + after)
    })

for (const [when, call] of [['before the new file is written', 'createEntry'], ['before the old one is trashed', 'writeNote']] as const)
    test(`base migrate leaves a base another program saved ${when} as it is`, async () => {
        const vault = mkdtempSync(join(tmpdir(), 'bismuth-lost-hold-'))
        const file = join(vault, 'm.md')
        const md = '---\ntype: base\nview: table\n---\n- id: a\n'
        writeFileSync(file, md)
        const theirs = () => {
            unlinkSync(join(vault, NOTE_LOCK_DIR, `.${lockFileName(noteLockName('m.md'))}.lock`))
            appendFileSync(file, '- id: theirs\n')
        }
        const does = files[call] as (...args: unknown[]) => unknown
        const watched = spyOn(files, call).mockImplementation((async (...args: unknown[]) => {
            if (call === 'createEntry') theirs()
            const result = await does(...args)
            if (call === 'writeNote') theirs()
            return result
        }) as never)
        try {
            await expect(commands['base migrate'].run(['m.md', '--vault', vault])).rejects.toThrow('changed by another writer')
        } finally {
            watched.mockRestore()
        }
        expect(readFileSync(file, 'utf8')).toBe(`${md}- id: theirs\n`)
        expect(existsSync(join(vault, 'm.base.jsonl'))).toBe(false)
    })
