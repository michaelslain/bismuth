import { test, expect, afterEach } from 'bun:test'
import { setFileAccess, type FileAccess } from '../src/fileAccess'
import { searchVault, invalidateSearchIndex } from '../src/search'

const opts = { caseSensitive: false, wholeWord: false, regex: false }

// A note listed but gone by the time it is read (the watcher fires constantly).
function vanishingAccess(vault: Record<string, string>, gone: string[]): FileAccess {
    return {
        listBases: async () => [],
        listFiles: async () => [],
        listMarkdown: async () => [...Object.keys(vault), ...gone],
        listTree: async () => [],
        readNote: async (_root, rel) => {
            if (gone.includes(rel)) throw new Error('ENOENT: ' + rel)
            return vault[rel] ?? ''
        },
        writeNote: async () => {},
        readBinary: async () => new Uint8Array(),
        removeFile: async () => {},
        writeBinary: async () => {},
        statNote: async () => null,
        listDir: async () => [],
        realPath: async p => p,
    }
}

afterEach(() => {
    invalidateSearchIndex()
    setFileAccess(undefined as unknown as FileAccess)
})

test('a note that vanishes between listing and read is skipped, the index still builds', async () => {
    const root = '/vanished-note-vault'
    invalidateSearchIndex(root)
    setFileAccess(
        vanishingAccess(
            { 'a.md': 'alpha needle here', 'b.md': 'beta needle too' },
            ['ghost.md'],
        ),
    )
    const results = await searchVault(root, 'needle', opts)
    expect(results.map(r => r.path).sort()).toEqual(['a.md', 'b.md'])
    const regex = await searchVault(root, 'needle', { ...opts, regex: true })
    expect(regex.map(r => r.path).sort()).toEqual(['a.md', 'b.md'])
})
