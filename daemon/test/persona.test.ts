import { test, expect } from 'bun:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    buildDaemonPersona,
    DAEMON_BRAIN_WAIT_MS,
    DAEMON_PERSONA_CHANNELS,
    DEFAULT_DAEMON_IDENTITY,
} from '../src/daemon/persona.ts'
import type { VaultContext } from '../src/lib/config.ts'
import { BACKEND_LIST } from '../../core/src/agentBackends/catalog.ts'
import { AGENT_CLI_NOTE } from '../../core/src/agentCliNote.ts'

async function withIdentity(
    content: string | null,
    run: (ctx: VaultContext) => Promise<void>,
) {
    const dir = await mkdtemp(join(tmpdir(), 'persona-'))
    try {
        const identityFile = join(dir, 'identity.md')
        if (content !== null) await writeFile(identityFile, content)
        await run({ name: 'Atlas', identityFile } as unknown as VaultContext)
    } finally {
        await rm(dir, { recursive: true, force: true })
    }
}

test('persona uses the identity.md body under a You are <name> prefix', async () => {
    await withIdentity('---\nname: Atlas\n---\nBe terse.\n', async ctx => {
        expect(await buildDaemonPersona(ctx, [])).toBe(
            `You are Atlas.\n\nBe terse.\n\n${AGENT_CLI_NOTE}`,
        )
    })
})

test('persona falls back to the default identity when identity.md is absent or empty', async () => {
    const want = `You are Atlas.\n\n${DEFAULT_DAEMON_IDENTITY}\n\n${AGENT_CLI_NOTE}`
    await withIdentity(null, async ctx => {
        expect(await buildDaemonPersona(ctx, [])).toBe(want)
    })
    await withIdentity('---\nname: Atlas\n---\n\n', async ctx => {
        expect(await buildDaemonPersona(ctx, [])).toBe(want)
    })
})

test('persona tells the session the bismuth CLI is its way into Bismuth, right after the identity', async () => {
    await withIdentity('Be terse.\n', async ctx => {
        const out = await buildDaemonPersona(ctx, [], async () => null)
        expect(out).toContain('`bismuth --help`')
        expect(out.indexOf('Be terse.')).toBeLessThan(out.indexOf(AGENT_CLI_NOTE))
    })
})

test('persona says that notes are closed only when some are, and never which', async () => {
    await withIdentity(null, async ctx => {
        const none = await buildDaemonPersona(ctx, [])
        expect(none).not.toContain('visibility settings')
        const some = await buildDaemonPersona(ctx, [
            { rel: 'secret/a.md' },
            { rel: 'b.md' },
        ] as never)
        expect(some).toContain('visibility settings')
        for (const name of ['secret', 'a.md', 'b.md', '2']) expect(some.slice(none.length)).not.toContain(name)
    })
})

test('every daemon-capable catalog backend declares a persona channel', () => {
    const daemonIds = BACKEND_LIST.filter(b => b.capabilities.daemon).map(
        b => b.id,
    )
    expect(daemonIds.length).toBeGreaterThan(0)
    for (const id of daemonIds) {
        expect(DAEMON_PERSONA_CHANNELS[id]).toBeDefined()
    }
})

test('persona appends the daemon brain after identity and the line on closed notes', async () => {
    await withIdentity('Be terse.\n', async ctx => {
        const calls: unknown[] = []
        const c = { ...ctx, root: '/v', memoryDir: '/v/.daemon/memory' } as VaultContext
        const out = await buildDaemonPersona(c, [{ rel: 'secret.md' } as never], async o => {
            calls.push(o)
            return 'BRAIN BLOCK'
        })
        expect(out.endsWith('\n\nBRAIN BLOCK')).toBe(true)
        expect(out).not.toContain('secret.md')
        expect(out.indexOf('visibility settings')).toBeLessThan(out.indexOf('BRAIN BLOCK'))
        expect(calls).toEqual([{ vaultDir: '/v', memoryDir: '/v/.daemon/memory', channel: 'daemon', waitMs: DAEMON_BRAIN_WAIT_MS }])
    })
})

test('a brain that throws or returns null leaves the persona exactly as before', async () => {
    await withIdentity('Be terse.\n', async ctx => {
        const want = `You are Atlas.\n\nBe terse.\n\n${AGENT_CLI_NOTE}`
        expect(await buildDaemonPersona(ctx, [], async () => null)).toBe(want)
        const orig = console.error
        console.error = () => {}
        try {
            expect(await buildDaemonPersona(ctx, [], async () => { throw new Error('boom') })).toBe(want)
        } finally {
            console.error = orig
        }
    })
})

test('persona tells the daemon a note opens without a heading repeating its title', async () => {
    await withIdentity('Be terse.\n', async ctx => {
        const out = await buildDaemonPersona(ctx, [])
        expect(out).toContain('does not open with a `#` heading repeating that title')
    })
})
