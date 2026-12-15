// Tests for the one PURE function in core/src/chatProviders/opencodeServer.ts —
// opencodeServerEventSessionId, which routes each event off the shared server's global event stream
// to the right chat session. Everything else in that module is effectful (spawns `opencode serve`,
// opens a real HTTP+SSE connection) and untested directly here, matching the codebase's existing
// convention for this kind of driver (chatProviders/acp/driver.ts has no direct tests either — only
// its pure protocol.ts does; chatProviders/opencode.ts itself is likewise untested beyond its pure
// opencodeTranslate.ts). Fixtures below mirror shapes captured live against opencode 1.18.4.
import { describe, expect, spyOn, test } from 'bun:test'
import {
    opencodeServerEventSessionId,
    stopAllOpencodeServers,
} from '../../src/chatProviders/opencode/opencodeServer'
import { useSpawnBudget } from '../spawnBudget'

useSpawnBudget()

const SID = 'ses_05009a939ffetx8dxiZyL3yO6d'

describe('opencodeServerEventSessionId', () => {
    test('message.part.delta carries sessionID directly on properties', () => {
        expect(
            opencodeServerEventSessionId({
                type: 'message.part.delta',
                properties: {
                    sessionID: SID,
                    messageID: 'm',
                    partID: 'p',
                    field: 'text',
                    delta: 'x',
                },
            }),
        ).toBe(SID)
    })

    test("message.part.updated falls back to the nested part's sessionID", () => {
        expect(
            opencodeServerEventSessionId({
                type: 'message.part.updated',
                properties: {
                    part: {
                        id: 'prt_1',
                        sessionID: SID,
                        messageID: 'm',
                        type: 'text',
                        text: '',
                    },
                },
            }),
        ).toBe(SID)
    })

    test("message.updated falls back to the nested info's sessionID", () => {
        expect(
            opencodeServerEventSessionId({
                type: 'message.updated',
                properties: {
                    info: { id: 'msg_1', sessionID: SID, role: 'assistant' },
                },
            }),
        ).toBe(SID)
    })

    test("session.created/.updated/.deleted use info.id (the SESSION's own id, not a sessionID field)", () => {
        expect(
            opencodeServerEventSessionId({
                type: 'session.created',
                properties: { info: { id: SID, title: 'x' } },
            }),
        ).toBe(SID)
        expect(
            opencodeServerEventSessionId({
                type: 'session.updated',
                properties: { info: { id: SID, title: 'x' } },
            }),
        ).toBe(SID)
        expect(
            opencodeServerEventSessionId({
                type: 'session.deleted',
                properties: { info: { id: SID, title: 'x' } },
            }),
        ).toBe(SID)
    })

    test("a session.* event's bare info.id is NOT used for other event kinds (that'd be a coincidence, not a session id)", () => {
        expect(
            opencodeServerEventSessionId({
                type: 'some.other.event',
                properties: { info: { id: SID } },
            }),
        ).toBeNull()
    })

    test('permission.asked (the LIVE shape, not the SDK-declared permission.updated) carries sessionID directly', () => {
        expect(
            opencodeServerEventSessionId({
                type: 'permission.asked',
                properties: {
                    id: 'per_1',
                    sessionID: SID,
                    permission: 'bash',
                    patterns: ['echo hi'],
                    metadata: {},
                    tool: { messageID: 'm', callID: 'c' },
                },
            }),
        ).toBe(SID)
    })

    test('no sessionID anywhere, or malformed input, yields null', () => {
        expect(
            opencodeServerEventSessionId({
                type: 'server.connected',
                properties: {},
            }),
        ).toBeNull()
        expect(
            opencodeServerEventSessionId({
                type: 'server.heartbeat',
                properties: {},
            }),
        ).toBeNull()
        expect(opencodeServerEventSessionId(null)).toBeNull()
        expect(opencodeServerEventSessionId('garbage')).toBeNull()
        expect(opencodeServerEventSessionId({})).toBeNull()
    })
})

test('opencode 2 events carry the session in data.sessionID', () => {
    expect(
        opencodeServerEventSessionId({
            id: 'evt_1',
            type: 'session.text.delta',
            data: {
                sessionID: 'ses_v2',
                assistantMessageID: 'msg_1',
                ordinal: 0,
                delta: 'hi',
            },
        }),
    ).toBe('ses_v2')
    expect(
        opencodeServerEventSessionId({
            id: 'evt_0',
            type: 'server.connected',
            data: {},
        }),
    ).toBeNull()
})

// ---- profile slots, against a fake `opencode serve` (test/support/fakeOpencodeServe.ts) ----------
import { chmodSync, writeFileSync } from 'node:fs'
import { tempDir } from '../tempDirs'
import { join } from 'node:path'
import {
    ensureOpencodeServer,
    OPENCODE_STREAM_CLOSED,
    opencodeSlotKey,
    reapIdleServers,
    registerOpencodeServerListener,
    runningOpencodeServerPids,
} from '../../src/chatProviders/opencode/opencodeServer'
import { confinementKey, type Confinement } from '../../src/agentBackends/confinement'

const fakeDir = tempDir('fake-opencode-')
const fakeBin = join(fakeDir, 'opencode')
writeFileSync(
    fakeBin,
    `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, '../support/fakeOpencodeServe.ts')}" "$@"\n`,
)
chmodSync(fakeBin, 0o755)

const cfg = (n: string) => ({ env: { OPENCODE_CONFIG_CONTENT: n } })
const whoami = async (url: string) =>
    (await (await fetch(url + '/whoami')).json()) as {
        config: string | null
        pid: number
    }

describe('profile slots', () => {
    test('two profiles hold two live servers with different configs', async () => {
        const a = await ensureOpencodeServer(fakeBin, cfg('A'), 'default')
        const b = await ensureOpencodeServer(fakeBin, cfg('B'), 'compact')
        expect(a && b).toBeTruthy()
        expect(a!.url).not.toBe(b!.url)
        expect((await whoami(a!.url)).config).toBe('A')
        expect((await whoami(b!.url)).config).toBe('B')
    })

    test('a config change on one profile leaves the other running', async () => {
        const b0 = await ensureOpencodeServer(fakeBin, undefined, 'compact')
        const a1 = await ensureOpencodeServer(fakeBin, cfg('A2'), 'default')
        expect((await whoami(a1!.url)).config).toBe('A2')
        const b1 = await ensureOpencodeServer(fakeBin, undefined, 'compact')
        expect(b1!.url).toBe(b0!.url)
        expect((await whoami(b1!.url)).config).toBe('B')
    })

    test('a turn on compact does not delay replacing default', async () => {
        const unregister = registerOpencodeServerListener(
            'ses_c',
            () => {},
            'compact',
        )
        try {
            const a = await Promise.race([
                ensureOpencodeServer(fakeBin, cfg('A3'), 'default'),
                new Promise<'late'>(r => setTimeout(() => r('late'), 5000)),
            ])
            expect(a).not.toBe('late')
            expect((await whoami((a as { url: string }).url)).config).toBe('A3')
        } finally {
            unregister()
        }
    })

    test('a stream close on one slot reaches only its listeners', async () => {
        const got: Record<string, unknown[]> = { d: [], c: [] }
        const un1 = registerOpencodeServerListener(
            'ses_d',
            ev => got.d.push(ev),
            'default',
        )
        const un2 = registerOpencodeServerListener(
            'ses_c2',
            ev => got.c.push(ev),
            'compact',
        )
        try {
            const b = await ensureOpencodeServer(fakeBin, undefined, 'compact')
            await fetch(b!.url + '/end-stream')
            const until = Date.now() + 3000
            while (!got.c.length && Date.now() < until)
                await new Promise(r => setTimeout(r, 25))
            expect(got.c).toEqual([{ type: OPENCODE_STREAM_CLOSED }])
            expect(got.d).toEqual([])
        } finally {
            un1()
            un2()
        }
    })
})

describe('stopAllOpencodeServers', () => {
    test('with no server started it is a no-op, and safe to call twice', () => {
        expect(() => {
            stopAllOpencodeServers()
            stopAllOpencodeServers()
        }).not.toThrow()
    })
})

// ---- confined slots: one server per (profile, hidden set) ----------------------------------------
const hidden = (key: string): Confinement => ({ kind: 'codex', key, args: [], profilePath: null })
const alive = (pid: number) => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}
const gone = async (pid: number) => {
    const until = Date.now() + 3000
    while (alive(pid) && Date.now() < until)
        await new Promise(r => setTimeout(r, 25))
    return !alive(pid)
}

describe('confined slots', () => {
    test('each hidden set has its own server, equal sets share one, open is separate', async () => {
        const [a, b, open, a2] = await Promise.all([
            ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-a')),
            ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-b')),
            ensureOpencodeServer(fakeBin, undefined, 'default', { kind: 'open' }),
            ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-a')),
        ])
        const pids = await Promise.all(
            [a, b, open].map(async h => (await whoami(h!.url)).pid),
        )
        expect(new Set(pids).size).toBe(3)
        expect(a2!.url).toBe(a!.url)
        const bare = await ensureOpencodeServer(fakeBin, undefined, 'default')
        expect(bare!.url).toBe(open!.url)
    })

    test('a turn running on one hidden set never delays or captures another vault', async () => {
        const un = registerOpencodeServerListener(
            'ses_vault_a',
            () => {},
            'default',
            'k-turn-a',
        )
        try {
            const first = await ensureOpencodeServer(
                fakeBin,
                cfg('same'),
                'default',
                hidden('k-turn-a'),
            )
            const other = await Promise.race([
                ensureOpencodeServer(fakeBin, cfg('same'), 'default', hidden('k-turn-b')),
                new Promise<'late'>(r => setTimeout(() => r('late'), 5000)),
            ])
            expect(other).not.toBe('late')
            expect((other as { url: string }).url).not.toBe(first!.url)
            const again = await ensureOpencodeServer(fakeBin, cfg('same'), 'default', hidden('k-turn-a'))
            expect(again!.url).toBe(first!.url)
            expect((await whoami(again!.url)).pid).toBe((await whoami(first!.url)).pid)
        } finally {
            un()
        }
    })

    test('an idle confined server is stopped, one with a turn is kept', async () => {
        const busy = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-busy'))
        const idle = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-idle'))
        const [busyPid, idlePid] = await Promise.all(
            [busy, idle].map(async h => (await whoami(h!.url)).pid),
        )
        const un = registerOpencodeServerListener('ses_busy', () => {}, 'default', 'k-busy')
        try {
            expect(reapIdleServers(Date.now() + 1, 1_000_000)).toBe(0)
            expect(reapIdleServers(Date.now() + 1_000_000, 1_000)).toBeGreaterThanOrEqual(1)
            expect(await gone(idlePid)).toBe(true)
            expect(alive(busyPid)).toBe(true)
            const back = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-idle'))
            expect((await whoami(back!.url)).pid).not.toBe(idlePid)
        } finally {
            un()
        }
    })

    test('an idle open server of a vault is stopped, one with a turn is kept, and each restarts on the next call', async () => {
        const vaultA = '/made-up/reap-vault-a'
        const vaultB = '/made-up/reap-vault-b'
        const open = { kind: 'open' } as const
        const a = await ensureOpencodeServer(fakeBin, undefined, 'default', open, undefined, vaultA)
        const b = await ensureOpencodeServer(fakeBin, undefined, 'default', open, undefined, vaultB)
        const bare = await ensureOpencodeServer(fakeBin, cfg('bare-reap'), 'compact')
        const [aPid, bPid, barePid] = await Promise.all(
            [a, b, bare].map(async h => (await whoami(h!.url)).pid),
        )
        const un = registerOpencodeServerListener('ses_open_busy', () => {}, 'default', opencodeSlotKey(open, vaultB))
        try {
            expect(reapIdleServers(Date.now() + 1, 1_000_000)).toBe(0)
            expect(reapIdleServers(Date.now() + 1_000_000, 1_000)).toBeGreaterThanOrEqual(2)
            expect(await gone(aPid)).toBe(true)
            expect(await gone(barePid)).toBe(true)
            expect(alive(bPid)).toBe(true)
            const back = await ensureOpencodeServer(fakeBin, undefined, 'default', open, undefined, vaultA)
            expect((await whoami(back!.url)).pid).not.toBe(aPid)
            const backBare = await ensureOpencodeServer(fakeBin, cfg('bare-reap'), 'compact')
            expect((await whoami(backBare!.url)).pid).not.toBe(barePid)
        } finally {
            un()
        }
    })

    test('a refused confinement rejects and starts nothing', async () => {
        const refused: Confinement = { kind: 'refused', message: 'no' }
        await expect(
            ensureOpencodeServer(fakeBin, undefined, 'default', refused),
        ).rejects.toThrow('no')
        expect(confinementKey(refused)).toBe('refused:no')
    })

    test('a stream close reaches only the listeners of its own hidden set', async () => {
        const got: Record<string, unknown[]> = { a: [], o: [] }
        const un1 = registerOpencodeServerListener('ses_x', ev => got.a.push(ev), 'default', 'k-stream')
        const un2 = registerOpencodeServerListener('ses_y', ev => got.o.push(ev), 'default')
        try {
            const h = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-stream'))
            await fetch(h!.url + '/end-stream')
            const until = Date.now() + 3000
            while (!got.a.length && Date.now() < until)
                await new Promise(r => setTimeout(r, 25))
            expect(got.a).toEqual([{ type: OPENCODE_STREAM_CLOSED }])
            expect(got.o).toEqual([])
        } finally {
            un1()
            un2()
        }
    })
})

describe('a new confined server starts with the caller seed', () => {
    const SEED = cfg('seeded-config')

    test('after an idle reap a turn call (no local) starts the new server with the seed', async () => {
        const first = await ensureOpencodeServer(fakeBin, SEED, 'default', hidden('k-seed-reap'))
        const firstPid = (await whoami(first!.url)).pid
        expect(reapIdleServers(Date.now() + 1_000_000, 1_000)).toBeGreaterThanOrEqual(1)
        expect(await gone(firstPid)).toBe(true)
        // Control: without the seed the new server is bare, the defect.
        const bare = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-seed-reap'))
        expect((await whoami(bare!.url)).config).toBeNull()
        reapIdleServers(Date.now() + 1_000_000, 1_000)
        const back = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-seed-reap'), SEED)
        const seen = await whoami(back!.url)
        expect(seen.pid).not.toBe(firstPid)
        expect(seen.config).toBe('seeded-config')
    })

    test('a new hidden set starts with the seed, and a slot that has its own config keeps it', async () => {
        const own = await ensureOpencodeServer(fakeBin, cfg('own-config'), 'default', hidden('k-seed-own'))
        const again = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-seed-own'), SEED)
        expect(again!.url).toBe(own!.url)
        expect((await whoami(again!.url)).config).toBe('own-config')
        const other = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-seed-new'), SEED)
        expect((await whoami(other!.url)).config).toBe('seeded-config')
    })
})

describe('a server that does not start', () => {
    const BROKEN = `#!/bin/sh
case "$1" in --version) echo "opencode v2.0.32"; exit 0;; esac
echo starting >&2
echo "Error: EPERM: operation not permitted, mkdir '/x/opencode'" >&2
exit 1
`
    const logged = () => {
        const warn = spyOn(console, 'warn').mockImplementation(() => {})
        const lines = () => warn.mock.calls.map(c => String(c[0])).filter(l => l.startsWith('[opencode]'))
        return { lines, stop: () => warn.mockRestore() }
    }
    const brokenBin = (name: string) => {
        const bin = join(tempDir('broken-opencode-'), name)
        writeFileSync(bin, BROKEN)
        chmodSync(bin, 0o755)
        return bin
    }

    test('an open one is remembered as failed, and the reaper keeps that memory', async () => {
        const bin = brokenBin('opencode')
        const log = logged()
        const vault = '/made-up/broken-open-vault'
        const open = { kind: 'open' } as const
        try {
            expect(await ensureOpencodeServer(bin, undefined, 'default', open, undefined, vault)).toBeNull()
            const until = Date.now() + 3000
            while (!log.lines().length && Date.now() < until) await Bun.sleep(25)
            expect(log.lines().length).toBe(1)
            reapIdleServers(Date.now() + 1_000_000, 1_000)
            // Not tried again: a working binary is not started for the remembered failure.
            expect(await ensureOpencodeServer(fakeBin, undefined, 'default', open, undefined, vault)).toBeNull()
        } finally {
            log.stop()
            stopAllOpencodeServers()
        }
    })

    test('leaves its reason in the log, and a confined one is tried again', async () => {
        const bin = brokenBin('opencode')
        const log = logged()
        try {
            expect(await ensureOpencodeServer(bin, undefined, 'default', hidden('k-broken'))).toBeNull()
            const until = Date.now() + 3000
            while (!log.lines().length && Date.now() < until) await Bun.sleep(25)
            expect(log.lines()).toEqual([
                "[opencode] the server of a vault that hides files did not start: exit 1, Error: EPERM: operation not permitted, mkdir '/x/opencode'",
            ])
        } finally {
            log.stop()
        }
        const back = await ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-broken'))
        expect((await whoami(back!.url)).pid).toBeGreaterThan(0)
    })
})

describe('stopAllOpencodeServers reaches every server', () => {
    test('open and confined servers are gone, by their pids', async () => {
        const hs = await Promise.all([
            ensureOpencodeServer(fakeBin, undefined, 'default', hidden('k-stop-a')),
            ensureOpencodeServer(fakeBin, undefined, 'default', { kind: 'open' }),
        ])
        const pids = await Promise.all(hs.map(async h => (await whoami(h!.url)).pid))
        expect(runningOpencodeServerPids().length).toBeGreaterThanOrEqual(2)
        stopAllOpencodeServers()
        for (const pid of pids) expect(await gone(pid)).toBe(true)
        const until = Date.now() + 3000
        while (runningOpencodeServerPids().length && Date.now() < until)
            await new Promise(r => setTimeout(r, 25))
        expect(runningOpencodeServerPids()).toEqual([])
    })
})
