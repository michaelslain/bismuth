// core/test/brokenSettings.test.ts
// A `.settings` that takes no key is left byte for byte as the person has it, and whoever wanted to change it is told:
// a folder reported as hidden with no rule behind it would be read by agents.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { readChatVisibility } from '@bismuth/memory'
import { readFolderVisibilityResult } from '../src/folderVisibility'
import { moveEntrySynced } from '../src/gcal/moveSynced'
import { resolveDenyPlan } from '../src/visibility'
import { createServer } from '../src/server'
import { setChatVisibility } from '../src/chatLogs'
import {
    reconcileSettings,
    setFolderIcon,
    setFolderVisibility,
    setSettingInFile,
    setSettingsInFile,
    unsetSettingInFile,
} from '../src/settings'
import { tempDir } from './helpers'
import { ownerFetch } from './support/ownerFetch'

const BROKEN = {
    'a quote that never closes': 'appearance:\n  theme: "pap\n',
    'the same key twice': 'ui:\n  a: 1\nui:\n  b: 2\n',
    'an alias to nothing': 'homePage: *gone\n',
    'a list': '# mine\n- folderVisibility:\n    Secret: hidden\n- homePage: graph\n',
    'a single value': 'homePage graph\n',
    'blanks, as a power cut leaves': ' \n\0\0',
}

const vaultWith = (settings: string) => {
    const vault = tempDir('broken-settings-')
    writeFileSync(join(vault, '.settings'), settings)
    return { vault, now: () => readFileSync(join(vault, '.settings'), 'utf8') }
}

describe.each(Object.entries(BROKEN))('%s', (_, text) => {
    test.each([
        ['folder visibility', (v: string) => setFolderVisibility(v, 'Secret', 'hidden')],
        ['clearing folder visibility', (v: string) => setFolderVisibility(v, 'Secret', null)],
        ['folder icon', (v: string) => setFolderIcon(v, 'Secret', 'Book')],
        ['a setting', (v: string) => setSettingInFile(v, ['editor', 'vimMode'], true)],
        ['removing a setting', (v: string) => unsetSettingInFile(v, ['homePage'])],
        ['several settings', (v: string) => setSettingsInFile(v, [{ path: ['homePage'], value: 'graph' }], [], () => () => {})],
        ['chat visibility', (v: string) => setChatVisibility(v, { default: true }, 'hidden')],
    ] as const)('%s is refused and the file stays', async (_name, write) => {
        const { vault, now } = vaultWith(text)
        await expect(write(vault)).rejects.toMatchObject({
            code: 'SETTINGS_BROKEN',
            statusCode: 409,
            message: expect.stringMatching(/^nothing was saved: .*Fix \.settings, then try again$/),
        })
        expect(now()).toBe(text)
    })
})

test('the refusal names the line, and quotes nothing of the file', async () => {
    const { vault } = vaultWith('folderVisibility:\n  Divorce: hidden\n  Divorce: hidden\n')
    const e = (await setFolderIcon(vault, 'a', 'Book').catch(e => e)) as Error
    expect(e.message).toContain('YAML error at or before line 3')
    expect(e.message).not.toContain('Divorce')
    const open = vaultWith(BROKEN['a quote that never closes'])
    await expect(setFolderIcon(open.vault, 'a', 'Book')).rejects.toThrow('at or before line 2.')
})

test('a section that holds a list is not replaced', async () => {
    const text = 'folderVisibility:\n  - Secret: hidden\nappearance:\n  - theme: ink\n'
    const { vault, now } = vaultWith(text)
    await expect(setFolderVisibility(vault, 'Other', 'hidden')).rejects.toThrow('"folderVisibility" in .settings')
    await expect(setSettingInFile(vault, ['appearance', 'theme'], 'paper')).rejects.toThrow('"appearance" in .settings')
    expect(now()).toBe(text)
})

test('a section that is an alias keeps what it stands for', async () => {
    const { vault, now } = vaultWith('mine: &rules\n  Secret: hidden\nfolderVisibility: *rules\n')
    await setFolderVisibility(vault, 'Other', 'chat-only')
    expect(parse(now())).toEqual({ mine: { Secret: 'hidden' }, folderVisibility: { Secret: 'hidden', Other: 'chat-only' } })
})

test.each(['', '# only a comment\n', '---\n', 'folderVisibility:\n', 'folderVisibility: {}\n'])('%j still takes a rule', async text => {
    const { vault, now } = vaultWith(text)
    await setFolderVisibility(vault, 'Secret', 'hidden')
    expect(parse(now())).toEqual({ folderVisibility: { Secret: 'hidden' } })
    if (text.startsWith('#')) expect(now()).toContain('# only a comment')
})

describe('the routes', () => {
    const { vault, now } = vaultWith(BROKEN['a list'])
    let server: ReturnType<typeof createServer>
    beforeAll(() => void (server = createServer({ vault, port: 0 })))
    afterAll(() => {
        server.stop(true)
        // the server put it on the list of vaults, where a vault with rules that cannot be read is closed to the others
        rmSync(vault, { recursive: true, force: true })
    })

    test.each([
        ['/set-setting', { path: ['editor', 'vimMode'], value: true }],
        ['/folder-icon', { path: 'Secret', icon: 'Book' }],
        ['/file-theme', { path: 'a.sheet', theme: 'riso' }],
        ['/folder-visibility', { path: 'Secret', visibility: 'hidden' }],
        ['/chat/visibility', { default: 'hidden' }],
    ])('POST %s answers 409 and says to fix .settings', async (path, body) => {
        for (const text of [BROKEN['a list'], BROKEN['a quote that never closes']]) {
            writeFileSync(join(vault, '.settings'), text)
            const res = await ownerFetch(`http://localhost:${server.port}${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            })
            expect(res.status).toBe(409)
            expect(await res.text()).toContain('Fix .settings')
            expect(now()).toBe(text)
        }
    })
})

test('a list under `mods:` is not replaced, and an alias there keeps its entries', async () => {
    const list = vaultWith('mods:\n  - first\n')
    await expect(setSettingInFile(list.vault, ['mods', 'x'], true)).rejects.toThrow('"mods" in .settings')
    expect(list.now()).toBe('mods:\n  - first\n')
    const alias = vaultWith('mine: &m\n  first: true\nmods: *m\n')
    await setSettingInFile(alias.vault, ['mods', 'x'], true)
    expect(parse(alias.now())).toEqual({ mine: { first: true }, mods: { first: true, x: true } })
})

test('a key that moves to a section holding a list leaves the file alone', async () => {
    const text = 'appearance:\n  - keep: me\nterminal:\n  cursorWidth: 3\n'
    const { vault, now } = vaultWith(text)
    expect(await reconcileSettings(vault)).toBe(false)
    await expect(setSettingInFile(vault, ['appearance', 'theme'], 'ink')).rejects.toThrow('nothing was saved')
    expect(now()).toBe(text)
})

test('changing the rule of one folder leaves another that shares it by an alias', async () => {
    const { vault, now } = vaultWith('folderVisibility:\n  A: &h hidden\n  B: *h\n')
    await setFolderVisibility(vault, 'A', 'chat-only')
    expect(parse(now())).toEqual({ folderVisibility: { A: 'chat-only', B: 'hidden' } })
})

test('the rule of a folder named as a number is changed and cleared', async () => {
    const { vault, now } = vaultWith('folderVisibility:\n  2024: hidden\n  Other: hidden\n')
    await setFolderVisibility(vault, '2024', 'chat-only')
    expect(parse(now())).toEqual({ folderVisibility: { '2024': 'chat-only', Other: 'hidden' } })
    await setFolderVisibility(vault, '2024', null)
    expect(parse(now())).toEqual({ folderVisibility: { Other: 'hidden' } })
})

test.each(Object.entries(BROKEN))('what %s hides cannot be told, and no reason quotes it', async (_, text) => {
    const { vault } = vaultWith(text)
    for (const res of [await readFolderVisibilityResult(vault), await readChatVisibility(vault)]) {
        expect(res.ok).toBe(false)
        expect(JSON.stringify(res)).not.toMatch(/Secret|homePage|pap|gone/)
    }
    for (const channel of ['chat', 'daemon'] as const) expect((await resolveDenyPlan(vault, channel)).determined).toBe(false)
})

test('a folder does not move while its rule is in settings that are a list', async () => {
    const { vault } = vaultWith(BROKEN['a list'])
    mkdirSync(join(vault, 'Secret'))
    await expect(moveEntrySynced(vault, 'Secret', 'Open')).rejects.toMatchObject({ code: 'RULE_NOT_MOVED' })
    expect(existsSync(join(vault, 'Secret'))).toBe(true)
})

test.each(['folderVisibility:\n  2024: hidden\n  "2024": hidden\n', 'folderVisibility:\n  "2024": chat-only\n  2024: hidden\n'])(
    'a folder written both as a number and as a name stays one rule: %j',
    async text => {
        const other = vaultWith(text)
        await setFolderVisibility(other.vault, 'Other', 'hidden')
        expect(parse(other.now())).toEqual({ folderVisibility: { '2024': 'hidden', Other: 'hidden' } })
        const set = vaultWith(text)
        await setFolderVisibility(set.vault, '2024', 'chat-only')
        expect(parse(set.now())).toEqual({ folderVisibility: { '2024': 'chat-only' } })
        await setFolderVisibility(set.vault, '2024', null)
        expect(set.now()).not.toContain('2024')
    },
)

test('a rule that another section points at is not changed under it', async () => {
    const text = 'folderVisibility:\n  A: &h hidden\nchatVisibility:\n  default: *h\n'
    const { vault, now } = vaultWith(text)
    await expect(setFolderVisibility(vault, 'A', 'chat-only')).rejects.toThrow('another key points at this one')
    expect(now()).toBe(text)
})

test('a rule is not changed under a key that would then point at an older value of the same name', async () => {
    const text = 'x: &h all\nfolderVisibility:\n  A: &h hidden # why\nchatVisibility:\n  default: *h\n'
    const { vault, now } = vaultWith(text)
    for (const level of ['chat-only', null] as const)
        await expect(setFolderVisibility(vault, 'A', level)).rejects.toThrow('another key points at this one')
    expect(now()).toBe(text)
    await setFolderVisibility(vault, 'A', 'hidden')
    expect(now()).toBe(text)
})
