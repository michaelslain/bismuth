// core/test/mods/modConsent.test.ts: a mod that reads notes runs, in a vault that hides anything, only with the
// permissions the person agreed to by switching it on.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bismuthHome } from '../../src/bismuthHome'
import { agentAskKey, AGENT_KEY_HEADER } from '../../src/ownerToken'
import { readRunRecords } from '../../src/runRegistry'
import { createServer } from '../../src/server'
import { setSettingInFile } from '../../src/settings'
import { machineDenyPaths } from '../../src/visibility'
import { makeVault } from '../helpers'
import { ownerFetch } from '../support/ownerFetch'

const AGENT_ENV = ['BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL'] as const
let saved: (string | undefined)[] = []
beforeEach(() => {
    saved = AGENT_ENV.map(k => process.env[k])
    for (const k of AGENT_ENV) delete process.env[k]
})
afterEach(() => {
    AGENT_ENV.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k]
        else process.env[k] = saved[i]
    })
})

const HIDING = 'folderVisibility:\n  Secret: hidden\n'
const ON = `${HIDING}mods:\n  tally: true\n`

const manifest = (permissions: string[]) =>
    JSON.stringify({ id: 'tally', name: 'Tally', description: 'd', version: '1.0.0', entry: 'main.js', permissions, adds: {} })

const vaultWith = (settings: string, permissions?: string[]) =>
    makeVault({
        '.settings': settings,
        'Secret/s.md': 's',
        ...(permissions && { '.mods/tally/mod.json': manifest(permissions), '.mods/tally/main.js': 'x' }),
    })

const asks = (vault: string, permissions: string[]) => {
    mkdirSync(join(vault, '.mods/tally'), { recursive: true })
    writeFileSync(join(vault, '.mods/tally/mod.json'), manifest(permissions))
    writeFileSync(join(vault, '.mods/tally/main.js'), 'x')
}

type Told = { id: string; state: string; enabled: boolean; reason?: string }

async function served(
    vault: string,
    work: (app: { told: () => Promise<Told | undefined>; send: (method: string, path: string, body: object) => Promise<Response>; base: string }) => Promise<void>,
) {
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        await work({
            base,
            told: async () => ((await (await ownerFetch(`${base}/mods`)).json()) as Told[])[0],
            send: (method, path, body) => ownerFetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        })
    } finally {
        server.stop(true)
    }
}

describe('a mod that reads notes in a vault that hides some', () => {
    test('that runs when core first looks goes on running', async () => {
        await served(vaultWith(ON, ['notes:read']), async ({ told }) => {
            expect((await told())?.state).toBe('on')
        })
    })

    test('that asks for it only after the person switched it on is told as off until they switch it on again', async () => {
        const vault = vaultWith(ON, ['network'])
        await served(vault, async ({ told, send }) => {
            expect((await told())?.state).toBe('on')
            asks(vault, ['network', 'notes:read'])
            expect(await told()).toMatchObject({ state: 'off', enabled: false, reason: expect.stringContaining('switch it on yourself') })
            const switched = (await (await send('POST', '/mods/switch', { id: 'tally', on: true })).json()) as Told
            expect(switched.state).toBe('on')
            expect((await told())?.state).toBe('on')
        })
    })

    test('that was switched on before it was there is told as off', async () => {
        const vault = vaultWith(HIDING)
        await served(vault, async ({ told }) => {
            expect(await told()).toBeUndefined()
            writeFileSync(join(vault, '.settings'), ON)
            asks(vault, ['notes:read'])
            expect((await told())?.state).toBe('off')
        })
    })

    test('counts what was on before the first change an agent makes, not what that change turns on', async () => {
        const vault = vaultWith(HIDING)
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        await setSettingInFile(vault, ['mods', 'tally'], true)
        delete process.env.BISMUTH_AGENT_CHANNEL
        asks(vault, ['notes:read'])
        await served(vault, async ({ told }) => {
            expect((await told())?.state).toBe('off')
        })
    })

    for (const [way, on] of [
        ['a setting', (send: (m: string, p: string, b: object) => Promise<Response>) => send('POST', '/set-setting', { path: ['mods', 'tally'], value: true })],
        ['saving .settings', (send: (m: string, p: string, b: object) => Promise<Response>) => send('PUT', '/file', { path: '.settings', contents: ON, baseText: HIDING })],
    ] as const)
        test(`is agreed to by ${way} in the app`, async () => {
            const vault = vaultWith(HIDING, ['notes:read'])
            await served(vault, async ({ told, send }) => {
                expect((await told())?.state).toBe('off')
                expect((await on(send)).status).toBe(200)
                expect((await told())?.state).toBe('on')
            })
        })

    test('a mod that reads none, and a vault that hides nothing a mod can read, are as they were', async () => {
        for (const [settings, permissions] of [[HIDING, ['network']], ['editor:\n  lineHeight: 2\n', ['notes:read']]] as const) {
            const vault = vaultWith(settings)
            // a mod reaches no dot folder
            mkdirSync(join(vault, '.daemon/memory'), { recursive: true })
            writeFileSync(join(vault, '.daemon/memory/m.md'), '---\nvisibility: hidden\n---\nx')
            await served(vault, async ({ told }) => {
                await told()
                writeFileSync(join(vault, '.settings'), `${settings}mods:\n  tally: true\n`)
                asks(vault, [...permissions])
                expect((await told())?.state).toBe('on')
            })
        }
    })

    test('the record is the owner alone to read, and closed to agents', async () => {
        await served(vaultWith(ON, ['notes:read']), async ({ told }) => {
            await told()
        })
        const dir = bismuthHome('mods-agreed')
        const [file] = readdirSync(dir)
        expect(statSync(join(dir, file!)).mode & 0o777).toBe(0o600)
        expect(machineDenyPaths()).toContain(dir)
    })
})

describe('POST /agent/settings switching on a mod that reads notes', () => {
    const post = async (vault: string) => {
        let out = { status: 0, text: '' }
        await served(vault, async ({ base }) => {
            const token = readRunRecords().find(r => r.vault === vault)!.token!
            const r = await fetch(`${base}/agent/settings`, {
                method: 'POST',
                headers: { [AGENT_KEY_HEADER]: agentAskKey(token), 'Content-Type': 'application/json' },
                body: JSON.stringify({ vault, path: ['mods', 'tally'], value: true }),
            })
            out = { status: r.status, text: await r.text() }
        })
        return out
    }

    test('makes the check itself', async () => {
        expect((await post(vaultWith('editor:\n  lineHeight: 2\n', ['notes:read']))).status).toBe(200)
        const refused = await post(vaultWith(HIDING, ['notes:read']))
        expect(refused.status).toBe(403)
        expect(refused.text).toContain('only the person can switch it on')
        expect(refused.text).not.toContain('bismuth mod enable')
    })
})
