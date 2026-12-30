import { test as bunTest, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'

const REPO_ROOT = join(import.meta.dir, '..', '..')
const test = (name: string, fn: Parameters<typeof bunTest>[1]) =>
    bunTest(name, fn, 30_000)

async function cli(vault: string, ...args: string[]) {
    const env: Record<string, string | undefined> = { ...process.env }
    delete env.BISMUTH_AGENT_CHANNEL
    delete env.BISMUTH_MCP_CHANNEL
    delete env.BISMUTH_VAULT
    env.BROWSER = 'none'
    const proc = Bun.spawn(
        [
            'bun',
            'run',
            join(REPO_ROOT, 'cli/src/index.ts'),
            ...args,
            '--vault',
            vault,
        ],
        { cwd: REPO_ROOT, env, stdout: 'pipe', stderr: 'pipe' },
    )
    const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
    ])
    return { stdout, stderr, code }
}

test('prop set / delete on a .base.jsonl rewrite only line 1', async () => {
    const rows = '{"title":"a","n":1}\n{"title":"b",  "n":2}\n'
    const vault = makeVault({
        'Cal.base.jsonl': `{"type":"base","view":"table"}\n${rows}`,
    })
    const file = join(vault, 'Cal.base.jsonl')
    const set = await cli(vault, 'prop', 'set', 'Cal.base.jsonl', 'icon', 'y')
    expect(set.code).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(
        `{"type":"base","view":"table","icon":"y"}\n${rows}`,
    )
    const del = await cli(vault, 'prop', 'delete', 'Cal.base.jsonl', 'icon')
    expect(del.code).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(
        `{"type":"base","view":"table"}\n${rows}`,
    )
})

test('prop set writes a large number with every digit, also over one that rounds to the same', async () => {
    const vault = makeVault({
        'n.md': 'body\n',
        'a.md': '---\nid: 9007199254740993 # mine\nhex: 0x20000000000001\ntagged: !!int 9007199254740995\nlist: [9007199254740993]\nkept: 9007199254740993\n---\nbody\n',
        'b.base.jsonl': '{"type":"base","view":"table","id":9007199254740993,"list":[9007199254740993],"kept":9007199254740993}\n{"title":"A"}\n',
    })
    const set = async (file: string, key: string, value: string) => expect([file, key, (await cli(vault, 'prop', 'set', file, key, value)).code]).toEqual([file, key, 0])
    await set('n.md', 'id', '9007199254740993')
    for (const [key, value] of [['id', '9007199254740992'], ['hex', '9007199254740993'], ['tagged', '9007199254740997'], ['list', '[9007199254740992]'], ['new', '-12345678901234567890']]) await set('a.md', key!, value!)
    for (const [key, value] of [['id', '9007199254740992'], ['list', '[9007199254740992]'], ['new', '{"n":12345678901234567890}']]) await set('b.base.jsonl', key!, value!)
    const read = (rel: string) => readFileSync(join(vault, rel), 'utf8')
    expect(read('n.md')).toBe('---\nid: 9007199254740993\n---\nbody\n')
    expect(read('a.md')).toBe('---\nid: 9007199254740992 # mine\nhex: 9007199254740993\ntagged: 9007199254740997\nlist:\n  - 9007199254740992\nkept: 9007199254740993\nnew: -12345678901234567890\n---\nbody\n')
    expect(read('b.base.jsonl')).toBe('{"type":"base","view":"table","id":9007199254740992,"list":[9007199254740992],"kept":9007199254740993,"new":{"n":12345678901234567890}}\n{"title":"A"}\n')
})

test('prop set writes a decimal as it is typed, keeps an anchor, and a run that ends keeps the digits', async () => {
    const vault = makeVault({
        'a.md': '---\ncommit: 3e4567\none: 1.00000000000000000001 # c\npi: 3 # mine\nid: &a 5\nsame: *a\nshort: 1.5\n---\nbody\n',
        'b.base.jsonl': '{"type":"base","view":"table","x":0.1}\n{"title":"A"}\n',
    })
    const set = async (file: string, key: string, value: string) => expect([file, key, (await cli(vault, 'prop', 'set', file, key, value)).code]).toEqual([file, key, 0])
    await set('a.md', 'pi', '3.14159265358979323846')
    await set('a.md', 'id', '9007199254740993')
    await set('a.md', 'short', '1.50')
    await set('a.md', 'one', '1')
    await set('b.base.jsonl', 'x', '0.10000000000000000001')
    expect(readFileSync(join(vault, 'a.md'), 'utf8')).toBe('---\ncommit: 3e4567\none: 1 # c\npi: 3.14159265358979323846 # mine\nid: &a 9007199254740993\nsame: *a\nshort: 1.50\n---\nbody\n')
    expect(readFileSync(join(vault, 'b.base.jsonl'), 'utf8')).toBe('{"type":"base","view":"table","x":0.10000000000000000001}\n{"title":"A"}\n')
    await set('b.base.jsonl', 'x', '0.1')
    expect(readFileSync(join(vault, 'b.base.jsonl'), 'utf8')).toContain('"x":0.1}')
})
