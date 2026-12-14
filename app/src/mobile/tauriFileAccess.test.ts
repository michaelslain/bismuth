import { describe, expect, mock, test } from 'bun:test'

const calls: string[] = []
mock.module('@tauri-apps/plugin-fs', () => ({
    readTextFile: async () => '',
    writeTextFile: async () => {},
    readFile: async () => new Uint8Array(),
    writeFile: async (p: string) => void calls.push(`write ${p.replace(/\.\d+\.tmp$/, '.tmp')}`),
    rename: async (_a: string, b: string) => void calls.push(`rename ${b}`),
    remove: async () => {},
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
            'write /v/.daemon/link-fixes.jsonl.tmp',
            'rename /v/.daemon/link-fixes.jsonl',
        ])
    })
    test('a file at the vault root needs no folder', async () => {
        calls.length = 0
        const { tauriFileAccess } = await import('./tauriFileAccess')
        await tauriFileAccess().writeBinary('/v', 'a.pdf', new Uint8Array([1]))
        expect(calls[0]).toBe('write /v/a.tmp'.replace('a.tmp', 'a.pdf.tmp'))
    })
})
