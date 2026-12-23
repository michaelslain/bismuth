// POST /ask with a stand-in for the ai turn: whose rules the documents pass, and what the turn is held to.
import { expect, test } from 'bun:test'
import { askRoute } from '../src/askRoute'
import type { askVault } from '../src/askVault'
import type { RequestChannel } from '../src/ownerToken'
import { buildDenyPaths } from '../src/visibility'
import { makeVault } from './helpers'

type Req = Parameters<typeof askVault>[0]

const VAULT = {
    'open.md': 'the river OPEN\n',
    'chatty.md': '---\nvisibility: chat-only\n---\nthe river CHATTY\n',
    'Private/a.md': 'the river SECRET\n',
    '.settings': 'folderVisibility:\n  Private: hidden\n',
}

async function ask(vault: string, channel: RequestChannel, body: Record<string, unknown>) {
    let asked: Req | undefined
    const res = await askRoute(
        new Request('http://localhost/ask', { method: 'POST', body: JSON.stringify(body) }),
        {
            vault,
            channel,
            deny: channel === 'owner' ? [] : await buildDenyPaths(vault, channel),
            sameVault: v => v === vault,
        },
        {
            ask: async req => {
                asked = req
                return { answer: 'a', sources: [], backend: 'x', read: [] }
            },
        },
    )
    return { res, asked }
}

test('an agent asks over what its channel may read, held to its rules', async () => {
    const vault = makeVault(VAULT)
    for (const channel of ['chat', 'daemon'] as const) {
        const { res, asked } = await ask(vault, channel, { question: 'river', vault, model: 'm' })
        expect(await res.json()).toEqual({ answer: 'a', sources: [], backend: 'x', read: [], summariesBuilt: false })
        expect(asked).toMatchObject({ vault, question: 'river', model: 'm', hold: { vaults: [vault], channel } })
        expect(asked!.docs.map(d => d.path).sort()).toEqual(channel === 'chat' ? ['chatty.md', 'open.md'] : ['open.md'])
    }
})

test('the owner is not held, and a note hidden from ai is still not sent', async () => {
    const vault = makeVault(VAULT)
    const { asked } = await ask(vault, 'owner', { question: 'river' })
    expect(asked!.hold).toBeUndefined()
    expect(asked!.docs.map(d => d.path).sort()).toEqual(['chatty.md', 'open.md'])
})

test('another vault and an empty question are refused before anything is read', async () => {
    const vault = makeVault(VAULT)
    expect((await ask(vault, 'chat', { question: 'river', vault: '/other' })).res.status).toBe(409)
    expect((await ask(vault, 'chat', { question: ' ' })).res.status).toBe(400)
})
