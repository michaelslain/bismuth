import { describe, expect, mock, test } from 'bun:test'

const calls: string[] = []
let full = false
mock.module('@tauri-apps/plugin-fs', () => ({
    readTextFile: async () => '',
    writeTextFile: async (p: string) => {
        if (full) throw new Error('No space left on device')
        calls.push(`write ${p.replace(/\d+-\d+\.tmp$/, 'T.tmp')}`)
    },
    readFile: async () => new Uint8Array(),
    writeFile: async (p: string) => void calls.push(`write ${p.replace(/\d+-\d+\.tmp$/, 'T.tmp')}`),
    rename: async (_a: string, b: string) => void calls.push(`rename ${b}`),
    remove: async (p: string) => void calls.push(`remove ${p.replace(/\d+-\d+\.tmp$/, 'T.tmp')}`),
    mkdir: async (p: string, o: { recursive?: boolean }) => void calls.push(`mkdir ${p} ${o.recursive}`),
    readDir: async () => [],
    stat: async () => ({}),
}))

describe('tauriFileAccess writeBinary', () => {
    test('creates the parent folder before the temp file', async () => {
        const { tauriFileAccess } = await import('./tauriFileAccess')
        await tauriFileAccess().writeBinary('/v', '.daemon/link-fixes.jsonl', new Uint8Array([1]))
        expect(calls).toEqual([
            'mkdir /v/.daemon true',
            'write /v/.daemon/T.tmp',
            'rename /v/.daemon/link-fixes.jsonl',
        ])
    })
    test('a file at the vault root needs no folder', async () => {
        calls.length = 0
        const { tauriFileAccess } = await import('./tauriFileAccess')
        await tauriFileAccess().writeBinary('/v', 'a.pdf', new Uint8Array([1]))
        expect(calls[0]).toBe('write /v/T.tmp')
    })
})

describe('tauriFileAccess writeNote', () => {
    test('writes a temp file and renames it over the note', async () => {
        calls.length = 0
        const { tauriFileAccess } = await import('./tauriFileAccess')
        await tauriFileAccess().writeNote('/v', 'a.md', 'text')
        expect(calls).toEqual(['write /v/T.tmp', 'rename /v/a.md'])
    })
    test('a full disk leaves the note alone and clears the temp file', async () => {
        calls.length = 0
        full = true
        const { tauriFileAccess } = await import('./tauriFileAccess')
        await expect(tauriFileAccess().writeNote('/v', 'a.md', 'text')).rejects.toThrow('No space')
        full = false
        expect(calls).toEqual(['remove /v/T.tmp'])
    })
    test('a name as long as a name can be gets a short temp name beside it', async () => {
        calls.length = 0
        const { tauriFileAccess } = await import('./tauriFileAccess')
        const name = `${'é'.repeat(126)}.md`
        await tauriFileAccess().writeNote('/v', `sub/${name}`, 'text')
        expect(calls).toEqual(['mkdir /v/sub true', 'write /v/sub/T.tmp', `rename /v/sub/${name}`])
    })
})
