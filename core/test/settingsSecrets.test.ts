// core/test/settingsSecrets.test.ts: an AI session is told of a key in the settings only that it is set, and never given
// the text of the file.
import { describe, expect, test } from 'bun:test'
import { linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { SETTINGS_SCHEMA } from '../src/schema/settingsSchema'
import type { PropertyType } from '../src/schema/types'
import { withKeys } from '../src/settingsKeys'
import { createServer } from '../src/server'
import { setSettingInFile, stowKeysInFile } from '../src/settings'
import { keepSecrets, SECRET_SET, withoutSecrets } from '../src/settingsSecrets'
import { makeVault, tempDir } from './helpers'

const SETTINGS = `# mine
localModel:
  apiKey: sk-one
chat:
  opencodeServers:
    - {id: local-a, name: A, url: "http://a:1", apiKey: sk-a}
    - {id: local-b, name: B, url: "http://b:1", apiKey: ""}
`
const TOKEN = 'secrets-token'

async function served(vault: string, work: (get: (path: string, channel?: string) => Promise<Response>) => Promise<void>) {
    const server = createServer({ vault, port: 0, ownerToken: TOKEN, opencodeClient: async () => null })
    try {
        await work((path, channel) =>
            fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { 'x-bismuth-token': TOKEN, ...(channel && { 'x-bismuth-channel': channel }) } }),
        )
    } finally {
        await server.stop(true)
    }
}

test('every setting named as a key or a password is marked as one', () => {
    const named: string[] = []
    const look = (type: PropertyType | undefined, at: string): void => {
        if (!type || typeof type !== 'object') return
        if (type.kind === 'list') return look(type.item, at)
        if (type.kind !== 'object') return
        for (const [key, entry] of Object.entries(type.fields)) {
            if (/apikey|password|secret|credential/i.test(key)) named.push(`${at}${key} ${entry.secret === true}`)
            look(entry.type, `${at}${key}.`)
        }
    }
    look({ kind: 'object', fields: SETTINGS_SCHEMA }, '')
    expect(named.sort()).toEqual(['chat.opencodeServers.apiKey true', 'localModel.apiKey true'])
})

describe('the settings feed', () => {
    test('says of a key that it is set, and leaves the rest', () => {
        const feed = { localModel: { url: 'u', apiKey: 'sk' }, chat: { opencodeServers: [{ id: 'a', apiKey: 'sk' }, { id: 'b', apiKey: '' }] }, homePage: 'x' }
        expect(withoutSecrets(feed)).toEqual({
            localModel: { url: 'u', apiKey: SECRET_SET },
            chat: { opencodeServers: [{ id: 'a', apiKey: SECRET_SET }, { id: 'b', apiKey: '' }] },
            homePage: 'x',
        })
        expect(feed.localModel.apiKey).toBe('sk')
    })

    test('GET /settings gives no key, to the person neither', async () => {
        await served(makeVault({ '.settings': SETTINGS }), async get => {
            for (const channel of [undefined, 'chat', 'daemon']) {
                const text = await (await get('/settings', channel)).text()
                expect(text).not.toContain('sk-')
                expect(JSON.parse(text).localModel.apiKey).toBe(SECRET_SET)
            }
        })
    })
})

describe('an agent that writes back what it was told', () => {
    const current = { localModel: { apiKey: 'sk-one' }, chat: { opencodeServers: [{ id: 'a', apiKey: 'sk-a' }, { id: 'b', apiKey: 'sk-b' }] } }

    test('leaves each key as it was, also in a list in another order', () => {
        expect(keepSecrets(['localModel', 'apiKey'], SECRET_SET, current)).toBe('sk-one')
        expect(keepSecrets(['localModel'], { url: 'u', apiKey: SECRET_SET }, current)).toEqual({ url: 'u', apiKey: 'sk-one' })
        expect(keepSecrets(['chat', 'opencodeServers'], [{ id: 'b', apiKey: SECRET_SET }, { id: 'a', apiKey: SECRET_SET }], current)).toEqual([
            { id: 'b', apiKey: 'sk-b' },
            { id: 'a', apiKey: 'sk-a' },
        ])
        expect(keepSecrets(['chat', 'opencodeServers', '1', 'apiKey'], SECRET_SET, current)).toBe('sk-b')
        expect(keepSecrets(['localModel', 'apiKey'], 'new', current)).toBe('new')
        const twins = { chat: { opencodeServers: [{ id: 'a', url: 'u', apiKey: 'sk-u' }, { id: 'a', url: 'v', apiKey: 'sk-v' }] } }
        expect(keepSecrets(['chat', 'opencodeServers'], [{ id: 'a', url: 'v', apiKey: SECRET_SET }, { id: 'a', url: 'u', apiKey: SECRET_SET }], twins)).toEqual([
            { id: 'a', url: 'v', apiKey: 'sk-v' },
            { id: 'a', url: 'u', apiKey: 'sk-u' },
        ])
        expect(keepSecrets(['chat', 'opencodeServers', '0'], { id: 'a', name: 'n', apiKey: SECRET_SET }, current)).toEqual({ id: 'a', name: 'n', apiKey: 'sk-a' })
    })

    test('is refused where no key is set', () => {
        expect(() => keepSecrets(['chat', 'opencodeServers'], [{ id: 'c', apiKey: SECRET_SET }], current)).toThrow('none is set here')
        expect(() => keepSecrets(['chat', 'opencodeServers', '0'], { id: 'c', apiKey: SECRET_SET }, current)).toThrow('none is set here')
        expect(() => keepSecrets(['localModel', 'apiKey'], SECRET_SET, {})).toThrow('none is set here')
    })

    test('keeps the key', async () => {
        const vault = makeVault({ '.settings': SETTINGS })
        await setSettingInFile(vault, ['localModel'], { model: 'm', apiKey: SECRET_SET }, { asAgent: true })
        const text = readFileSync(join(vault, '.settings'), 'utf8')
        expect(text).toContain('# mine')
        expect(withKeys(vault, parse(text)).data).toMatchObject({ localModel: { model: 'm', apiKey: 'sk-one' }, chat: { opencodeServers: [{ apiKey: 'sk-a' }, { apiKey: '' }] } })
        await stowKeysInFile(vault)
        expect(readFileSync(join(vault, '.settings'), 'utf8')).not.toContain('sk-')
    })

    test('nor does the person lose one that is still typed out', async () => {
        const vault = makeVault({ '.settings': SETTINGS })
        await setSettingInFile(vault, ['localModel'], { model: 'm', apiKey: SECRET_SET }, { asAgent: false })
        const data = () => withKeys(vault, parse(readFileSync(join(vault, '.settings'), 'utf8'))).data as { localModel: object }
        expect(data().localModel).toEqual({ model: 'm', apiKey: 'sk-one' })
        // and one that is kept stays named
        await setSettingInFile(vault, ['localModel'], { model: 'n', apiKey: SECRET_SET }, { asAgent: false })
        expect(data().localModel).toEqual({ model: 'n', apiKey: 'sk-one' })
    })
})

describe('the text of a settings file', () => {
    test('is given to the person, and to no agent by any name', async () => {
        const vault = makeVault({ '.settings': SETTINGS, 'a.md': 'words', 'inner/.settings': SETTINGS, 'conf/settings.yaml': 'mine: 1' })
        const other = tempDir('other-vault-')
        writeFileSync(join(other, '.settings'), SETTINGS)
        symlinkSync(join(vault, '.settings'), join(vault, 'link.md'))
        symlinkSync(other, join(vault, 'other'))
        linkSync(join(vault, '.settings'), join(vault, 'second.md'))
        mkdirSync(join(vault, 'x'))
        await served(vault, async get => {
            expect(await (await get('/file?path=.settings')).text()).toContain('# mine')
            for (const channel of ['chat', 'daemon']) {
                for (const name of ['.settings', './.settings', 'x/../.settings', '/.settings', 'link.md', 'second.md', 'inner/.settings', 'other/.settings'])
                    for (const route of ['/file?path=', '/asset?path=', '/base?file=', '/meta?path=']) {
                        const res = await get(`${route}${encodeURIComponent(name)}`, channel)
                        expect([route, name, (await res.text()).includes('sk-')]).toEqual([route, name, false])
                        expect([route, name, res.status >= 400]).toEqual([route, name, true])
                    }
                expect(await (await get('/file?path=a.md', channel)).text()).toBe('words')
                expect(await (await get('/file?path=conf/settings.yaml', channel)).text()).toBe('mine: 1')
            }
        })
    })
})

test('a search gives an agent nothing from a settings file that is a note of the vault', async () => {
    const vault = makeVault({ 'Conf/settings.md': SETTINGS, 'a.md': 'the apiKey is a word here' })
    symlinkSync(join(vault, 'Conf/settings.md'), join(vault, '.settings'))
    const server = createServer({ vault, port: 0, ownerToken: TOKEN, opencodeClient: async () => null })
    try {
        const search = async (route: string, channel?: string) =>
            (await fetch(`http://127.0.0.1:${server.port}${route}`, {
                method: 'POST',
                headers: { 'x-bismuth-token': TOKEN, ...(channel && { 'x-bismuth-channel': channel }) },
                body: JSON.stringify({ query: 'apiKey', opts: { caseSensitive: false, wholeWord: false, regex: false } }),
            })).text()
        for (const route of ['/search', '/search/hybrid']) {
            expect(await search(route)).toContain('Conf/settings.md')
            for (const channel of ['chat', 'daemon']) {
                const told = await search(route, channel)
                expect(told).toContain('a.md')
                expect(told).not.toContain('settings.md')
                expect(told).not.toContain('sk-')
            }
        }
    } finally {
        await server.stop(true)
    }
})
