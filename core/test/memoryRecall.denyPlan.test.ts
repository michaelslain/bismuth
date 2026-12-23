import { test, expect, mock, afterAll } from 'bun:test'
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './tempDirs'

const chatHit = { kind: 'chat', id: 'c1', score: 0.9, excerpt: 'you: x claude: y', title: 'chat', hash: 'h' }
const realChatEmbed = { ...(await import('../src/chatEmbed')) }
let deny: string[] = []
mock.module('../src/chatEmbed', () => ({
    ...realChatEmbed,
    chatSourceHits: async (_: string, q: { deny: { rel: string }[] }) => {
        deny = q.deny.map(e => e.rel)
        return [chatHit]
    },
}))
afterAll(() => {
    mock.module('../src/chatEmbed', () => realChatEmbed)
})

const { sourcesFor, invalidateRecallDenyPlans } = await import('../src/memoryRecall')

const vaultWith = (frontmatter: string | null) => {
    const v = realpathSync(tempDir('recall-deny-'))
    mkdirSync(join(v, 'notes'))
    writeFileSync(join(v, 'notes', 'a.md'), frontmatter ? `---\nvisibility: ${frontmatter}\n---\nbody\n` : 'body\n')
    return v
}
const q = {
    vec: new Float32Array(2),
    k: 5,
    channel: 'chat' as const,
    switches: { files: false, chats: true, docs: false },
}

test('a vault that hides a note hands it to the past chat search to check against', async () => {
    const v = vaultWith('hidden')
    await sourcesFor(v, q as any)
    expect(deny).toEqual(['notes/a.md'])
})

test('a vault that cannot say what it hides recalls no past chats', async () => {
    const v = vaultWith(null)
    writeFileSync(join(v, '.settings'), 'folderVisibility: [broken\n')
    expect(await sourcesFor(v, q as any)).toEqual([])
})

test('a vault that restricts nothing recalls past chats', async () => {
    const v = vaultWith(null)
    expect((await sourcesFor(v, q as any)).map(h => h.id)).toEqual(['c1'])
})

test('invalidateRecallDenyPlans makes the next call re-resolve', async () => {
    const v = vaultWith(null)
    await sourcesFor(v, q as any)
    writeFileSync(join(v, 'notes', 'a.md'), '---\nvisibility: hidden\n---\nbody\n')
    await sourcesFor(v, q as any)
    expect(deny).toEqual([]) // cached plan
    invalidateRecallDenyPlans(v)
    await sourcesFor(v, q as any)
    expect(deny).toEqual(['notes/a.md'])
})
