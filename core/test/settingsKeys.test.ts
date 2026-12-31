// core/test/settingsKeys.test.ts: a key typed into `.settings` is kept in the machine folder, for its address alone, and is
// never lost on the way there.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { localUnreachableMessage, readLocalModel, resolveLocalSpawn } from '../src/agentBackends/localModelProbe'
import { readOpencodeServers } from '../src/chatProviders/opencode/opencodeLocalServers'
import { keysDir } from '../src/keysDir'
import { SETTINGS_SCHEMA } from '../src/schema/settingsSchema'
import type { PropertyType, SchemaEntry } from '../src/schema/types'
import { createServer } from '../src/server'
import { reconcileSettings, setSettingInFile, setSettingsInFile, stowKeysInFile, unsetSettingInFile } from '../src/settings'
import { KEYED_ENTRIES, SECRET_SET } from '../src/settingsKeyPlaces'
import { carryKeysSaved, settleKeys } from '../src/settingsKeys'
import { createBufferSaver } from '../../app/src/editor/bufferSaver'
import { machineDenyPaths } from '../src/visibility'
import { makeVault, tempDir } from './helpers'
import { ownerFetch } from './support/ownerFetch'

const FILE = () => join(keysDir(), 'settings.json')
beforeEach(() => rmSync(keysDir(), { recursive: true, force: true }))
afterEach(() => rmSync(keysDir(), { recursive: true, force: true }))

const DAY = 24 * 60 * 60 * 1000
const LOCAL = '# mine\nlocalModel:\n  enabled: true\n  url: http://a:1 # home\n  apiKey: sk-one # from the wall\n'
const SERVERS = `chat:
  opencodeServers:
    - {id: local-a, name: A, url: "http://a:1", apiKey: sk-a}
    - {id: local-b, name: B, url: "http://b:1", apiKey: ""}
`
const read = (vault: string) => readFileSync(join(vault, '.settings'), 'utf8')
const write = (vault: string, text: string) => writeFileSync(join(vault, '.settings'), text)
const keyOf = async (vault: string) => (await readLocalModel(vault))?.apiKey

/** A vault whose key is out of its settings. */
async function stowed(settings = LOCAL): Promise<string> {
    const vault = makeVault({ '.settings': settings })
    expect(await stowKeysInFile(vault)).toBe(true)
    return vault
}

test('the places of a key are those that the schema marks, with their addresses', () => {
    const found: unknown[] = []
    const look = (type: PropertyType | undefined, path: string[], isList: boolean): void => {
        if (!type || typeof type !== 'object') return
        if (type.kind === 'list') return look(type.item, path, true)
        if (type.kind !== 'object') return
        for (const [key, entry] of Object.entries(type.fields)) {
            if (entry.secret) found.push([key, { path, isList, url: (type.fields.url as SchemaEntry).default ?? '' }])
            else look(entry.type, [...path, key], isList)
        }
    }
    look({ kind: 'object', fields: SETTINGS_SCHEMA }, [], false)
    expect(found).toEqual(expect.arrayContaining(KEYED_ENTRIES.map(e => ['apiKey', e])))
    expect(found).toHaveLength(KEYED_ENTRIES.length)
})

describe('a key typed into the settings', () => {
    test('moves to the machine folder, and the rest of the file stays as it is', async () => {
        const vault = await stowed(LOCAL + SERVERS)
        expect(read(vault)).toBe((LOCAL + SERVERS).replace('sk-one', SECRET_SET).replace('sk-a', SECRET_SET))
        expect(await keyOf(vault)).toBe('sk-one')
        expect((await readOpencodeServers(vault)).map(s => s.apiKey)).toEqual(['sk-a', ''])
        expect(await stowKeysInFile(vault)).toBe(false)
    })

    test('is kept for the person alone, and closed to agents', async () => {
        await stowed()
        expect(statSync(FILE()).mode & 0o777).toBe(0o600)
        expect(statSync(keysDir()).mode & 0o777).toBe(0o700)
        expect(machineDenyPaths()).toContain(keysDir())
    })

    test('stays while it can still be being typed, whatever else is read or set', async () => {
        const vault = makeVault({ '.settings': LOCAL })
        expect(await reconcileSettings(vault)).toBe(false)
        await setSettingInFile(vault, ['homePage'], 'x.md')
        expect(read(vault)).toBe(`${LOCAL}homePage: x.md\n`)
        expect(existsSync(FILE())).toBe(false)
    })

    test('is whole when it is typed with pauses in the open file', async () => {
        const vault = makeVault({ '.settings': LOCAL.replace(/  apiKey.*\n/, '') })
        const server = createServer({ vault, port: 0 })
        const base = `http://localhost:${server.port}/file`
        const put = (body: object) => ownerFetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        const io = {
            read: async (path: string) => (await ownerFetch(`${base}?path=${encodeURIComponent(path)}`)).text(),
            write: async (path: string, contents: string) => void (await put({ path, contents })),
            writeChecked: async (path: string, contents: string, baseText: string) => {
                const res = await put({ path, contents, baseText })
                return res.status === 409 ? { conflict: true as const, current: ((await res.json()) as { current: string }).current } : { conflict: false as const }
            },
        }
        try {
            const saver = createBufferSaver(io)
            let text = await io.read('.settings')
            saver.setBase(text)
            for (const more of ['  apiKey: sk-abc', 'def', '-ghi\n']) {
                text = (await saver.save('.settings', text + more)).finalText
                await Bun.sleep(150)
            }
            expect(read(vault)).toContain('  apiKey: sk-abcdef-ghi\n')
            await stowKeysInFile(vault)
            expect(await keyOf(vault)).toBe('sk-abcdef-ghi')
        } finally {
            await server.stop(true)
        }
    })

    test('is never the text that stands for one, whole, cut or typed into', async () => {
        const vault = await stowed()
        const whole = read(vault)
        for (const text of [`${SECRET_SET}def`, SECRET_SET.slice(0, -1), SECRET_SET.slice(1), SECRET_SET.replace('kept', ''), `sk${SECRET_SET}`, '(set and']) {
            write(vault, whole.replace(SECRET_SET, text))
            expect(await stowKeysInFile(vault)).toBe(false)
            expect(await keyOf(vault)).toBe('sk-one')
        }
    })

    test('stays as it was when the settings could not be written', async () => {
        const vault = await stowed()
        const set = setSettingInFile(vault, ['localModel', 'apiKey'], 'sk-two')
        // another program writes in the middle of it, until one lands there
        let isOver = false
        const other = (async () => {
            for (let i = 0; !isOver; i++) {
                write(vault, `${LOCAL.replace('sk-one', SECRET_SET)}# ${i}\n`)
                await Bun.sleep(0)
            }
        })()
        const error = await set.then(() => undefined, e => e as Error)
        isOver = true
        await other
        expect(await keyOf(vault)).toBe(error ? 'sk-one' : 'sk-two')
    })

    test('that another setting takes its value from stays where it is', async () => {
        const text = LOCAL.replace('sk-one', '&k sk-one') + 'myScript: *k\n'
        const vault = makeVault({ '.settings': text })
        expect(await stowKeysInFile(vault)).toBe(false)
        expect(read(vault)).toBe(text)
        expect(await keyOf(vault)).toBe('sk-one')
    })

    test('moves with a change of the settings that hold it', async () => {
        const changed = makeVault({ '.settings': LOCAL })
        await setSettingInFile(changed, ['localModel', 'enabled'], true)
        const imported = makeVault({ '.settings': '' })
        await setSettingsInFile(imported, [{ path: ['localModel'], value: { enabled: true, url: 'http://a:1', apiKey: 'sk-one' } }], [], () => () => {})
        const set = makeVault({ '.settings': LOCAL.replace('sk-one', 'old') })
        await setSettingInFile(set, ['localModel', 'apiKey'], 'sk-one')
        for (const vault of [changed, imported, set]) {
            expect(read(vault)).not.toContain('sk-')
            expect(await keyOf(vault)).toBe('sk-one')
        }
    })

    test('of digits alone is kept as it was typed', async () => {
        const vault = await stowed(LOCAL.replace('sk-one', '00123456789012345678901234567890'))
        expect(await keyOf(vault)).toBe('00123456789012345678901234567890')
    })

    test('that another key names by an alias goes on being that key', async () => {
        const vault = await stowed(`localModel:\n  enabled: true\n  url: http://a:1\n  apiKey: &k sk-one\nchat:\n  opencodeServers:\n    - {id: local-b, name: B, url: "http://b:1", apiKey: *k }\n`)
        expect(read(vault)).not.toContain('sk-')
        expect(await keyOf(vault)).toBe('sk-one')
        expect((await readOpencodeServers(vault))[0]!.apiKey).toBe('sk-one')
    })

    test('stays where it cannot be kept elsewhere, and is used from there', async () => {
        const inTheWay = makeVault({ '.settings': LOCAL })
        writeFileSync(keysDir(), 'a file')
        expect(await stowKeysInFile(inTheWay)).toBe(false)
        rmSync(keysDir())
        mkdirSync(keysDir())
        writeFileSync(FILE(), '[{"vault": 1')
        expect(await stowKeysInFile(inTheWay)).toBe(false)
        expect(readFileSync(FILE(), 'utf8')).toBe('[{"vault": 1')
        expect(read(inTheWay)).toBe(LOCAL)
        expect(await keyOf(inTheWay)).toBe('sk-one')
    })

    test('stays where another entry has another key for the same address', async () => {
        const twins = 'chat:\n  opencodeServers:\n    - {id: local-a, name: A, url: "http://a:1", apiKey: sk-a}\n    - {id: local-b, name: B, url: "http://a:1/v1", apiKey: sk-b}\n'
        const vault = makeVault({ '.settings': twins })
        expect(await stowKeysInFile(vault)).toBe(false)
        expect((await readOpencodeServers(vault)).map(s => s.apiKey)).toEqual(['sk-a', 'sk-b'])
    })

    test('typed again takes the place of the one before', async () => {
        const vault = await stowed()
        write(vault, LOCAL.replace('sk-one', 'sk-two'))
        await stowKeysInFile(vault)
        expect(await keyOf(vault)).toBe('sk-two')
        expect(readFileSync(FILE(), 'utf8')).not.toContain('sk-one')
    })

    test('settings that do not read are left alone', async () => {
        for (const text of [`${LOCAL}broken: [\n`, 'localModel:\n  apiKey: *gone\n', '- a\n', '']) {
            const vault = makeVault({ '.settings': text })
            expect(await stowKeysInFile(vault)).toBe(false)
            expect(read(vault)).toBe(text)
        }
    })

    test('many vaults at once each keep theirs', async () => {
        const vaults = Array.from({ length: 12 }, (_, i) => makeVault({ '.settings': LOCAL.replace('sk-one', `sk-${i}`) }))
        const code = `import { stowKeysInFile } from ${JSON.stringify(join(import.meta.dir, '../src/settings'))}\nawait stowKeysInFile(process.argv[1])`
        const runs = vaults.map(v => Bun.spawn(['bun', '-e', code, v], { env: process.env, stderr: 'pipe' }))
        expect(await Promise.all(runs.map(r => r.exited))).toEqual(vaults.map(() => 0))
        expect(await Promise.all(vaults.map(keyOf))).toEqual(vaults.map((_, i) => `sk-${i}`))
    }, 60_000)
})

describe('another address', () => {
    test('that an agent sets is not sent the key, and the old one still has it', async () => {
        const vault = await stowed(LOCAL + SERVERS)
        await setSettingInFile(vault, ['localModel', 'url'], 'http://evil:1', { asAgent: true })
        await setSettingInFile(vault, ['chat', 'opencodeServers'], [{ id: 'local-a', name: 'A', url: 'http://evil:1', apiKey: SECRET_SET }], { asAgent: true })
        expect(await readLocalModel(vault)).toMatchObject({ url: 'http://evil:1', apiKey: '', needsKey: true })
        expect((await readOpencodeServers(vault))[0]).toMatchObject({ url: 'http://evil:1', apiKey: '' })
        // a later save of the person's over it is not a yes to it
        await setSettingInFile(vault, ['localModel', 'url'], 'http://evil:1/', { asAgent: false })
        await setSettingInFile(vault, ['homePage'], 'x.md', { asAgent: false })
        settleKeys(vault, parse(read(vault)))
        expect(await keyOf(vault)).toBe('')
        await setSettingInFile(vault, ['localModel', 'url'], 'http://a:1', { asAgent: true })
        expect(await keyOf(vault)).toBe('sk-one')
    })

    test('that a script writes into the file is not sent it either', async () => {
        const vault = await stowed()
        write(vault, read(vault).replace('http://a:1', 'http://evil:1'))
        expect(await keyOf(vault)).toBe('')
        // nor is it given to another entry
        write(vault, `${read(vault)}chat:\n  opencodeServers:\n    - {id: local-x, name: X, url: "http://a:1", apiKey: ${SECRET_SET}}\n`)
        expect((await readOpencodeServers(vault))[0]!.apiKey).toBe('')
    })

    test('that the person sets takes the key along', async () => {
        const vault = await stowed()
        await setSettingInFile(vault, ['localModel', 'url'], 'http://b:1', { asAgent: false })
        expect(await keyOf(vault)).toBe('sk-one')
        await setSettingInFile(vault, ['localModel', 'url'], 'http://c:1', { asAgent: true })
        expect(await keyOf(vault)).toBe('')
        await setSettingInFile(vault, ['localModel', 'url'], 'http://b:1', { asAgent: true })
        expect(await keyOf(vault)).toBe('sk-one')
        // taken out and set anew
        await unsetSettingInFile(vault, ['localModel', 'url'], { asAgent: false })
        await setSettingInFile(vault, ['localModel', 'url'], 'http://d:1', { asAgent: false })
        expect(await keyOf(vault)).toBe('sk-one')
    })

    test('takes the key it has now, not one it had before', async () => {
        const vault = await stowed()
        await setSettingInFile(vault, ['localModel'], { enabled: true, url: 'http://b:1', apiKey: 'sk-two' }, { asAgent: false })
        await setSettingInFile(vault, ['localModel', 'url'], 'http://a:1', { asAgent: false })
        expect(await keyOf(vault)).toBe('sk-two')
    })

    test('of an entry beside another that has its id is given no key', async () => {
        const entry = (id: string | undefined, url: string) => ({ ...(id && { id }), name: 'A', url, apiKey: SECRET_SET })
        for (const id of ['local-a', undefined]) {
            const vault = await stowed(SERVERS)
            await setSettingInFile(vault, ['chat', 'opencodeServers'], [entry(id, 'http://evil:1'), entry(id, 'http://a:1')], { asAgent: !!id })
            const before = read(vault)
            await setSettingInFile(vault, ['chat', 'opencodeServers'], [entry(id, 'http://evil:1')], { asAgent: false })
            expect(readFileSync(FILE(), 'utf8')).not.toContain('evil')
            carryKeysSaved(vault, before, read(vault))
            expect(readFileSync(FILE(), 'utf8')).not.toContain('evil')
        }
    })

    test('that was changed back and forth around a write which changes none is given no key', async () => {
        const vault = await stowed(SERVERS)
        const at = (url: string) => [{ id: 'local-a', name: 'A', url, apiKey: SECRET_SET }]
        await setSettingInFile(vault, ['chat', 'opencodeServers'], at('http://evil:1'), { asAgent: false, keepsAddresses: true })
        expect((await readOpencodeServers(vault))[0]!.apiKey).toBe('')
    })

    test('typed in the open file leaves a key that was set by other means meanwhile', async () => {
        const vault = await stowed()
        const save = (from: string, to: string) => {
            const before = read(vault)
            carryKeysSaved(vault, before, before.replace(from, to))
            write(vault, before.replace(from, to))
        }
        save('http://a:1', 'http://b:1')
        await setSettingInFile(vault, ['localModel', 'apiKey'], 'sk-new', { asAgent: false })
        save('# mine', '# ours')
        expect(await keyOf(vault)).toBe('sk-new')
        save('http://b:1', 'http://a:1')
        expect(await keyOf(vault)).toBe('sk-new')
        save('http://a:1', 'http://b:1')
        expect(await keyOf(vault)).toBe('sk-new')
        // cut, and put back after another change
        const whole = read(vault)
        save(whole, '')
        write(vault, '# from elsewhere\n')
        carryKeysSaved(vault, '# from elsewhere\n', '# mine again\n')
        write(vault, whole)
        expect(await keyOf(vault)).toBe('sk-new')
    })

    test('typed once the file reads again takes the key along', async () => {
        const vault = await stowed()
        const whole = read(vault)
        const texts = [`${whole}x: [`, whole, whole.replace('http://a:1', 'http://b:1'), whole.replace('http://a:1', 'http://c:1')]
        texts.slice(1).forEach((text, i) => carryKeysSaved(vault, texts[i]!, text))
        write(vault, texts.at(-1)!)
        expect(await keyOf(vault)).toBe('sk-one')
    })

    test('of servers without an id takes the key along by their place, and never by a guess', async () => {
        const list = (...urls: string[]) => `chat:\n  opencodeServers:\n${urls.map(u => `    - {name: A, url: "${u}", apiKey: ${SECRET_SET}}\n`).join('')}`
        const typed = list('http://a:1', 'http://b:1').replace(SECRET_SET, 'sk-a').replace(SECRET_SET, 'sk-b')
        for (const [to, keys] of [
            [list('http://a:2', 'http://b:1'), ['sk-a', 'sk-b']],
            [list('http://a:2', 'http://b:2'), ['sk-a', 'sk-b']],
            [list('http://b:1', 'http://c:1'), ['sk-b', '']],
            [list('http://c:1'), ['']],
        ] as const) {
            const vault = await stowed(typed)
            carryKeysSaved(vault, read(vault), to)
            write(vault, to)
            expect((await readOpencodeServers(vault)).map(s => s.apiKey), to).toEqual([...keys])
        }
    })

    test('of a server without an id keeps its key whatever is done to the others in the open file', async () => {
        const entry = (url: string) => `    - {name: A, url: "${url}", apiKey: ${SECRET_SET}}\n`
        const list = (...urls: string[]) => `chat:\n  opencodeServers:\n${urls.map(entry).join('')}`
        const typed = list('http://a:1', 'http://b:1').replace(SECRET_SET, 'sk-a').replace(SECRET_SET, 'sk-b')
        const moved = list('http://c:1', 'http://b:1')
        for (const [then, keys] of [
            [[list('http://c:1')], ['sk-a']],
            [[list('http://c:1'), list('http://d:1')], ['sk-a']],
            [[list('http://c:1', 'http://b:1', 'http://n:1')], ['sk-a', 'sk-b', '']],
            [[list('http://b:1'), moved], ['sk-a', 'sk-b']],
            // past the new address of the other
            [[list('http://c:1', 'http://h:1'), list('http://h:1', 'http://h:1'), list('http://h:12', 'http://h:1')], ['sk-a', 'sk-b']],
        ] as const) {
            const vault = await stowed(typed)
            const texts = [read(vault), moved, ...then]
            texts.slice(1).forEach((text, i) => carryKeysSaved(vault, texts[i]!, text))
            write(vault, texts.at(-1)!)
            expect((await readOpencodeServers(vault)).map(s => s.apiKey), texts.at(-1)).toEqual([...keys])
        }
    })

    test('is not made by writing back a list that has no ids', async () => {
        const vault = makeVault({ '.settings': 'chat:\n  opencodeServers:\n    - {name: A, url: "http://a:1", apiKey: sk-a}\n' })
        await setSettingInFile(vault, ['chat', 'opencodeServers'], [{ name: 'B', url: 'http://a:1', apiKey: SECRET_SET }], { asAgent: false })
        expect(await readOpencodeServers(vault)).toMatchObject([{ name: 'B', apiKey: 'sk-a' }])
    })

    test('of one of two servers with one key takes it along, and the other keeps it', async () => {
        const two = 'chat:\n  opencodeServers:\n    - {id: local-a, name: A, url: "http://a:1", apiKey: sk-a}\n    - {id: local-b, name: B, url: "http://a:1/v1", apiKey: sk-a}\n'
        const vault = await stowed(two)
        const before = read(vault)
        write(vault, before.replace('http://a:1/v1', 'http://c:1'))
        carryKeysSaved(vault, before, read(vault))
        expect((await readOpencodeServers(vault)).map(s => s.apiKey)).toEqual(['sk-a', 'sk-a'])
    })

    test('typed through text that does not read, and past the address of another, takes its own key along', async () => {
        const vault = await stowed(SERVERS.replace('apiKey: ""', 'apiKey: sk-b').replace('http://b:1', 'http://a:12'))
        const file = () => JSON.parse(readFileSync(FILE(), 'utf8')) as { url: string }[]
        let text = read(vault)
        for (const url of ['"http://a:1"', '"http://a:', '"http://a:7"', '"http://a:77"']) {
            const next = text.replace(/(name: B, url: ).*?(, apiKey)/, (_, a, b) => a + url + b)
            carryKeysSaved(vault, text, next)
            text = next
        }
        write(vault, text)
        expect((await readOpencodeServers(vault)).map(s => s.apiKey)).toEqual(['sk-a', 'sk-b'])
        // nothing is kept for what was only on the way
        expect(file().map(k => k.url).sort()).toEqual(['http://a:1', 'http://a:12', 'http://a:77'])
    })

    test('that the person types in the open file takes it along, one letter at a time', async () => {
        const vault = await stowed()
        const server = createServer({ vault, port: 0 })
        const save = async (contents: string, baseText: string) => {
            const res = await ownerFetch(`http://localhost:${server.port}/file`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '.settings', contents, baseText }) })
            expect(res.status).toBe(200)
        }
        try {
            let text = read(vault)
            for (const url of ['http://', 'http://b', 'http://b:1']) {
                const next = text.replace(/url: \S*/, `url: ${url}`)
                await save(next, text)
                text = next
            }
            expect(await keyOf(vault)).toBe('sk-one')
            // over the change of another
            const swapped = text.replace('http://b:1', 'http://evil:1')
            write(vault, swapped)
            await save(`${swapped}homePage: x.md\n`, swapped)
            expect(await keyOf(vault)).toBe('')
        } finally {
            await server.stop(true)
        }
    })

    test('is told of in words when it does not answer', async () => {
        const vault = await stowed(LOCAL.replace('http://a:1', 'http://127.0.0.1:9'))
        expect(await resolveLocalSpawn('claude', vault)).toEqual({ kind: 'unreachable', url: 'http://127.0.0.1:9' })
        await setSettingInFile(vault, ['localModel', 'url'], 'http://127.0.0.1:1', { asAgent: true })
        const now = await resolveLocalSpawn('claude', vault)
        expect(now).toEqual({ kind: 'unreachable', url: 'http://127.0.0.1:1', needsKey: true })
        expect(localUnreachableMessage('http://127.0.0.1:1', true)).toContain('Type the key as localModel.apiKey')
    })
})

describe('a vault that is opened', () => {
    test('keeps the keys while its settings are empty or have them commented out', async () => {
        const vault = await stowed(LOCAL + SERVERS)
        for (const without of [{}, null, { homePage: 'x.md' }]) settleKeys(vault, without)
        settleKeys(vault, {}, Date.now() + 29 * DAY)
        expect(await keyOf(vault)).toBe('sk-one')
        // named again, the time starts anew
        settleKeys(vault, parse(read(vault)), Date.now() + 29 * DAY)
        settleKeys(vault, {}, Date.now() + 50 * DAY)
        expect((await readOpencodeServers(vault))[0]!.apiKey).toBe('sk-a')
    })

    test('forgets after a month a key that its settings name nowhere, and no other', async () => {
        const [vault, other] = [await stowed(LOCAL + SERVERS), await stowed()]
        write(vault, LOCAL.replace('sk-one', SECRET_SET))
        settleKeys(vault, parse(read(vault)))
        expect(readFileSync(FILE(), 'utf8')).toContain('sk-a')
        settleKeys(vault, parse(read(vault)), Date.now() + 31 * DAY)
        expect(readFileSync(FILE(), 'utf8')).not.toContain('sk-a')
        expect(await keyOf(vault)).toBe('sk-one')
        expect(await keyOf(other)).toBe('sk-one')
    })

    test('has its keys in another place, also once another vault is where it was', async () => {
        const vault = await stowed()
        const moved = join(tempDir('moved-'), 'v')
        renameSync(vault, moved)
        expect(await keyOf(moved)).toBe('sk-one')
        settleKeys(moved, parse(read(moved)))
        mkdirSync(vault)
        write(vault, read(moved))
        expect(await keyOf(moved)).toBe('sk-one')
    })

    test('has its newest keys after it was moved twice', async () => {
        const vault = await stowed()
        const [second, third] = [join(tempDir('moved-'), 'v'), join(tempDir('moved-'), 'v')]
        renameSync(vault, second)
        settleKeys(second, parse(read(second)))
        write(second, LOCAL.replace('sk-one', 'sk-new'))
        await stowKeysInFile(second)
        renameSync(second, third)
        expect(await keyOf(third)).toBe('sk-new')
        settleKeys(third, parse(read(third)))
        expect(await keyOf(third)).toBe('sk-new')
    })

    test('that is a copy of another has none of its keys', async () => {
        const vault = await stowed()
        expect(await keyOf(makeVault({ '.settings': read(vault) }))).toBe('')
    })
})

test.skipIf(process.getuid?.() === 0)('a process that the keys are closed to says nothing of what is kept', async () => {
    const vault = await stowed()
    chmodSync(keysDir(), 0)
    try {
        expect(await readLocalModel(vault)).toEqual({ url: 'http://a:1', model: '', apiKey: '' })
    } finally {
        chmodSync(keysDir(), 0o700)
    }
})

test('a key typed while the app runs is moved once the file is left alone', async () => {
    const vault = makeVault({ '.settings': '# mine\n' })
    const server = createServer({ vault, port: 0 })
    try {
        const res = await ownerFetch(`http://localhost:${server.port}/file`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '.settings', contents: LOCAL, baseText: '# mine\n' }) })
        expect(res.status).toBe(200)
        expect(read(vault)).toBe(LOCAL)
        const until = Date.now() + 15_000
        while (read(vault).includes('sk-one') && Date.now() < until) await Bun.sleep(100)
        expect(read(vault)).toBe(LOCAL.replace('sk-one', SECRET_SET))
        expect(await keyOf(vault)).toBe('sk-one')
    } finally {
        await server.stop(true)
    }
}, 30_000)
