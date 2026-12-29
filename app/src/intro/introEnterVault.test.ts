import { describe, expect, it } from 'bun:test'
import {
    FIRST_RUN_AGENT_KEY,
    FIRST_RUN_CONVERT_KEY,
    FIRST_RUN_POWERUPS_KEY,
    FIRST_RUN_PRIVACY_KEY,
    THEME_VARS_KEY,
} from '../storageKeys'
import {
    convertSourceMissing,
    enterVault,
    type EnterVaultDeps,
} from './introEnterVault'
import { introThemeVars } from './introTheme'
import { DEFAULT_PRIVACY, applyLevel, privacyWrites } from './introPrivacy'

const choice = { theme: 'paper' as const, powerups: ['cli', 'daemon', 'x'], agent: 'free-agent' }

function rig(over: Partial<EnterVaultDeps> & { ok?: boolean } = {}) {
    const calls = {
        invoke: [] as unknown[],
        set: [] as [string, string][],
        removed: [] as string[],
        errors: [] as string[],
        nav: [] as string[],
        info: [] as unknown[][],
        error: [] as unknown[][],
    }
    const deps: EnterVaultDeps = {
        dev: false,
        tauri: true,
        invoke: async (cmd, args) => {
            calls.invoke.push([cmd, args])
            return over.ok ?? true
        },
        storage: {
            setItem: (k, v) => void calls.set.push([k, v]),
            removeItem: k => void calls.removed.push(k),
        },
        onError: m => void calls.errors.push(m),
        navigate: href => void calls.nav.push(href),
        log: {
            info: (...a) => void calls.info.push(a),
            error: (...a) => void calls.error.push(a),
        },
        ...over,
    }
    return { calls, deps }
}

describe('convertSourceMissing', () => {
    it('from obsidian with no vault picked waits for one', () => {
        expect(convertSourceMissing(['cli'], 'obsidian', '')).toBe(true)
        expect(convertSourceMissing(['cli'], 'obsidian', '   ')).toBe(true)
    })
    it('a picked vault, new vault, or cli + mcp off never waits', () => {
        expect(convertSourceMissing(['cli'], 'obsidian', '/a/Notes')).toBe(false)
        expect(convertSourceMissing(['cli'], 'new', '')).toBe(false)
        expect(convertSourceMissing([], 'obsidian', '')).toBe(false)
    })
})

describe('enterVault', () => {
    // The hand-off object Rust writes to disk before the relaunch, for a given choice.
    const handoffOf = (args: unknown) =>
        JSON.parse((args as { handoff: string }).handoff) as Record<string, string>
    const argsOf = (calls: { invoke: unknown[] }) =>
        (calls.invoke[0] as [string, Record<string, unknown>])[1]

    it('prod + picked: hands the four keys to Rust, mirrors them to storage, opened', async () => {
        const { calls, deps } = rig()
        expect(await enterVault(choice, deps)).toBe('opened')
        const expected = {
            [FIRST_RUN_POWERUPS_KEY]: JSON.stringify(['daemon-setup', 'bismuth-install']),
            [FIRST_RUN_AGENT_KEY]: 'free-agent',
            [THEME_VARS_KEY]: JSON.stringify(introThemeVars('paper')),
            [FIRST_RUN_PRIVACY_KEY]: JSON.stringify(privacyWrites(DEFAULT_PRIVACY, true)),
        }
        const args = argsOf(calls)
        expect(args.theme).toBe('paper')
        // the icon follows the app's default, so a vault never pins the one of the day it was made
        expect(args).not.toHaveProperty('icon')
        expect(args.convertFrom).toBeUndefined()
        expect(handoffOf(args)).toEqual(expected)
        expect(Object.fromEntries(calls.set)).toEqual(expected)
        expect(calls.nav).toEqual([])
    })

    it('prod: clears privacy and conversion keys left by an earlier attempt', async () => {
        const { calls, deps } = rig()
        await enterVault(choice, deps)
        expect(calls.removed).toEqual([
            FIRST_RUN_PRIVACY_KEY,
            FIRST_RUN_CONVERT_KEY,
        ])
    })

    it('prod: hands over the Obsidian source for Rust to resolve', async () => {
        const { calls, deps } = rig()
        await enterVault({ ...choice, obsidianSource: '/v/Notes/' }, deps)
        const args = argsOf(calls)
        // Rust resolves the source and adds the conversion job; the app never writes it.
        expect(args.convertFrom).toBe('/v/Notes')
        expect(handoffOf(args)[FIRST_RUN_CONVERT_KEY]).toBeUndefined()
    })

    it('prod: hands over the daemon privacy writes only with the daemon power-up on', async () => {
        const privacy = applyLevel('assist')
        const { calls, deps } = rig()
        await enterVault({ ...choice, privacy }, deps)
        const raw = handoffOf(argsOf(calls))[FIRST_RUN_PRIVACY_KEY]
        expect(JSON.parse(raw)).toEqual(privacyWrites(privacy))
        expect(JSON.parse(raw)).toHaveLength(8)
        for (const powerups of [['cli'], []]) {
            const r = rig()
            await enterVault({ ...choice, powerups, privacy }, r.deps)
            expect(JSON.parse(handoffOf(argsOf(r.calls))[FIRST_RUN_PRIVACY_KEY])).toEqual([
                { path: ['editor', 'findAsksAi'], value: true },
            ])
        }
    })

    it('prod: an Obsidian source is dropped once cli + mcp is cleared', async () => {
        const { calls, deps } = rig()
        await enterVault({ ...choice, powerups: [], obsidianSource: '/v/Notes' }, deps)
        // Without cli + mcp there is no conversion, so the picker opens as usual.
        expect(argsOf(calls).convertFrom).toBeUndefined()
    })

    it('a refused source path is reported in words and fails', async () => {
        const { calls, deps } = rig({
            invoke: async () => {
                throw 'no folder at /v/Nope'
            },
        })
        expect(await enterVault({ ...choice, obsidianSource: '/v/Nope' }, deps)).toBe('failed')
        expect(calls.errors).toEqual(['no folder at /v/Nope'])
    })

    it('dev: never converts, so no folder is made beside the real Obsidian vault', async () => {
        const { calls, deps } = rig({ dev: true })
        await enterVault({ ...choice, obsidianSource: '/v/Notes' }, deps)
        expect(calls.invoke).toEqual([
            ['choose_first_vault', { theme: 'paper' }],
        ])
    })

    it('prod: the sample vault is asked for by name only, with the same hand-off', async () => {
        const { calls, deps } = rig()
        expect(await enterVault({ ...choice, sample: true }, deps)).toBe('opened')
        const args = argsOf(calls)
        expect(args.sample).toBe(true)
        expect(args.theme).toBe('paper')
        expect(handoffOf(args)[FIRST_RUN_AGENT_KEY]).toBe('free-agent')
        const own = rig()
        await enterVault({ ...choice, sample: false }, own.deps)
        expect(argsOf(own.calls)).not.toHaveProperty('sample')
    })

    it('prod: a conversion wins over the sample vault', async () => {
        const { calls, deps } = rig()
        await enterVault({ ...choice, obsidianSource: '/v/Notes', sample: true }, deps)
        expect(argsOf(calls).convertFrom).toBe('/v/Notes')
        expect(argsOf(calls)).not.toHaveProperty('sample')
    })

    it('dev: the sample vault opens no picker and makes no folder', async () => {
        const { calls, deps } = rig({ dev: true })
        expect(await enterVault({ ...choice, sample: true }, deps)).toBe('opened')
        expect(calls.invoke).toEqual([])
        expect(calls.nav).toEqual(['/'])
    })

    it('prod + picker dismissed: cancelled', async () => {
        const { deps } = rig({ ok: false })
        expect(await enterVault(choice, deps)).toBe('cancelled')
    })

    it('dev + picked: navigates home, opened, and writes no storage', async () => {
        const { calls, deps } = rig({ dev: true })
        expect(await enterVault(choice, deps)).toBe('opened')
        expect(calls.nav).toEqual(['/'])
        expect(calls.set).toEqual([])
    })

    it('dev + dismissed: cancelled, no navigation, no storage', async () => {
        const { calls, deps } = rig({ dev: true, ok: false })
        expect(await enterVault(choice, deps)).toBe('cancelled')
        expect(calls.nav).toEqual([])
        expect(calls.set).toEqual([])
    })

    it('invoke throwing: logs and fails, without navigating', async () => {
        const boom = new Error('boom')
        const { calls, deps } = rig({
            dev: true,
            invoke: async () => {
                throw boom
            },
        })
        expect(await enterVault(choice, deps)).toBe('failed')
        expect(calls.error).toEqual([['enter vault failed', boom]])
        expect(calls.nav).toEqual([])
    })

    it('not tauri: logs the browser notice and never invokes', async () => {
        const { calls, deps } = rig({ tauri: false })
        expect(await enterVault(choice, deps)).toBe('browser')
        expect(calls.info).toEqual([
            ['[intro] Enter your vault — native folder picker is available in the desktop app.'],
        ])
        expect(calls.invoke).toEqual([])
        expect(calls.set).toEqual([])
    })

    it('a setItem that throws still reaches invoke, and every later write is still tried', async () => {
        const attempted: string[] = []
        const { calls, deps } = rig({
            storage: {
                setItem: k => {
                    attempted.push(k)
                    throw new Error('quota')
                },
                removeItem: () => {},
            },
        })
        expect(await enterVault(choice, deps)).toBe('opened')
        expect(attempted).toEqual([
            FIRST_RUN_POWERUPS_KEY,
            FIRST_RUN_AGENT_KEY,
            THEME_VARS_KEY,
            FIRST_RUN_PRIVACY_KEY,
        ])
        expect(calls.invoke.length).toBe(1)
    })

    it('a missing storage still reaches invoke', async () => {
        const { calls, deps } = rig({ storage: undefined })
        expect(await enterVault(choice, deps)).toBe('opened')
        expect(calls.invoke.length).toBe(1)
    })
})
