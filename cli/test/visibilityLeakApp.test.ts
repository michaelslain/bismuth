// An agent's CLI that holds the owner token is answered by the app as the owner, so the CLI itself leaves
// out the panes that show a file the agent may not see.
import { describe, expect } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { makeVault } from '../../core/test/helpers'
import { runRecordPath } from '../../core/src/runRegistry'
import { isolateCliEnv, spawnCli, test } from './cliHarness'

isolateCliEnv()

const leaf = (leafId: string, content: string) => ({ leafId, content, label: content })
const TABS = { activeTabId: 't1', tabs: [{ tabId: 't1', label: 'Private/secret.md', leaves: [leaf('a', 'Private/secret.md'), leaf('b', 'open.md')] }] }

function app() {
    const server = Bun.serve({
        port: 0,
        fetch: req =>
            Response.json(
                new URL(req.url).pathname === '/ui/windows'
                    ? [{ id: 'w1', label: 'Private/secret.md' }]
                    : { ok: true, result: TABS },
            ),
    })
    return server
}

const vaultWith = (settings: string) =>
    makeVault({ 'open.md': 'x', 'Private/secret.md': '---\nvisibility: hidden\n---\n', '.settings': settings })

async function run(vault: string, args: string[], channel?: string, record = true) {
    const server = app()
    if (record) writeFileSync(runRecordPath(vault), JSON.stringify({ port: server.port, vault, pid: process.pid, token: 't' }))
    try {
        return await spawnCli([...args, '--vault', vault, '--api', `http://localhost:${server.port}`], {
            ...process.env,
            BISMUTH_AGENT_CHANNEL: channel,
            BISMUTH_MCP_CHANNEL: undefined,
            BISMUTH_AGENT_KEY: undefined,
        })
    } finally {
        server.stop(true)
    }
}

describe('app replies for an ai session', () => {
    for (const args of [['app', 'tabs'], ['app', 'windows']])
        test(`${args.join(' ')} names no hidden file to an agent, and all of them to the owner`, async () => {
            const vault = vaultWith('templates:\n  folder: t\n')
            for (const channel of ['chat', 'daemon']) {
                const r = await run(vault, args, channel)
                expect(r.code, r.err).toBe(0)
                expect(r.out).not.toContain('secret')
            }
            expect((await run(vault, args)).out).toContain('secret')
        })

    test('rules that cannot be read, or a vault that cannot be told, refuse', async () => {
        for (const r of [
            await run(vaultWith('folderVisibility: [\n'), ['app', 'tabs'], 'daemon'),
            await run(vaultWith(''), ['app', 'tabs'], 'daemon', false),
        ]) {
            expect(r.code).not.toBe(0)
            expect(r.out).not.toContain('secret')
        }
    })
})
