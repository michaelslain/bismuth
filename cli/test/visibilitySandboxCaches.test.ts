// The read commands run inside the sandbox of an agent's shell in a vault that hides notes, where the
// stores under the machine directory cannot be opened: each still answers, or refuses in one line.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { encodeProjectDir } from '../../memory/src'
import { confineArgv, resolveConfinement } from '../../core/src/agentBackends/confinement'
import { materializeSandboxProfile, SANDBOX_EXEC_PATH } from '../../core/src/agentBackends/sandboxWrapper'
import { bismuthHome, vaultCacheKey } from '../../core/src/bismuthHome'
import { gcalDir } from '../../core/src/gcal/manifest'
import { summariesFile } from '../../core/src/noteSummaryStore'
import { buildDenyPaths, buildSandboxDenyPaths } from '../../core/src/visibility'
import { useTempHome } from '../../core/test/support/tempHome'
import { makeLeakVault, TOKENS } from './visibilityLeak'
import { isolateCliEnv } from './cliHarness'

isolateCliEnv()
useTempHome()

const onMac = process.platform === 'darwin' && existsSync(SANDBOX_EXEC_PATH) ? test : test.skip
const CLI = join(import.meta.dir, '..', 'src', 'index.ts')

const put = (file: string, text: string) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    return file
}

/** One file in each store, each holding the hidden token. */
function fillStores(vault: string): string[] {
    const line = JSON.stringify({ path: 'open.md', hash: 'x', summary: TOKENS.secret, points: [] })
    return [
        put(summariesFile(vault), `${line}\n`),
        put(bismuthHome('cache', 'pdf-text', vaultCacheKey(vault), 'a.json'), TOKENS.secret),
        put(join(process.env.BISMUTH_LAYOUT_CACHE_DIR!, 'sealed.json'), TOKENS.secret),
        put(join(gcalDir(), 'sync.json'), JSON.stringify({ bases: {}, note: TOKENS.secret })),
        put(bismuthHome('doctor-backups', 'a.tar.gz'), TOKENS.secret),
        put(bismuthHome('logs', 'app-errors.jsonl'), `${JSON.stringify({ ts: '2026-12-01T00:00:00Z', kind: 'server', message: TOKENS.secret })}\n`),
        put(join(process.env.BISMUTH_RUN_DIR!, 'sealed.json'), JSON.stringify({ port: 1, vault, pid: 1, token: TOKENS.secret })),
    ]
}

describe('inside the sandbox of an agent shell', () => {
    // a run record left behind reads as a running app to the next file's commands
    afterAll(() => rmSync(join(process.env.BISMUTH_RUN_DIR!, 'sealed.json'), { force: true }))

    onMac('the stores stay closed, and the read commands answer or refuse in one line', async () => {
        const { vault } = makeLeakVault()
        const files = fillStores(vault)
        const said = { type: 'user', cwd: realpathSync(vault), timestamp: new Date().toISOString(), message: { role: 'user', content: TOKENS.open } }
        put(join(process.env.HOME!, '.claude', 'projects', encodeProjectDir(realpathSync(vault)), 'c1.jsonl'), `${JSON.stringify(said)}\n`)
        // the list claude's sandbox is given: hidden files one by one, so folders still list
        const deny = buildSandboxDenyPaths(await buildDenyPaths(vault, 'daemon'), vault)
        const profile = await materializeSandboxProfile(vault, deny)
        const run = async (argv: string[]) => {
            const proc = Bun.spawn([SANDBOX_EXEC_PATH, '-f', profile!, ...argv], {
                cwd: vault,
                env: { ...process.env, BISMUTH_AGENT_CHANNEL: 'daemon', BISMUTH_MCP_CHANNEL: undefined, BISMUTH_VAULT: vault },
                stdout: 'pipe',
                stderr: 'pipe',
            })
            const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
            return { code, stdout, stderr }
        }
        for (const file of files) expect((await run(['/bin/cat', file])).stdout, file).toBe('')

        const cli = async (...args: string[]) => {
            const r = await run([process.execPath, 'run', CLI, ...args])
            const said = r.stdout + r.stderr
            expect(said, args.join(' ')).not.toContain(TOKENS.secret)
            expect(said, args.join(' ')).not.toMatch(/\n\s+at |SyncLocked/)
            return r
        }
        const search = await cli('search', TOKENS.open)
        expect(search.code, search.stderr).toBe(0)
        expect(search.stdout).toContain('open.md')
        const map = await cli('map')
        expect(map.code, map.stderr).toBe(0)
        // a literal hit needs no ai turn, which this shell cannot start
        expect((await cli('find', 'open.md', TOKENS.open)).code).toBe(0)
        for (const [args, why] of [
            [['find', 'open.md', 'no such words'], 'bismuth_cli'],
            [['ask', 'what is open'], 'bismuth_cli'],
            [['errors'], 'bismuth_cli'],
            [['errors', 'clear'], 'bismuth_cli'],
            [['summary', 'show', 'open.md'], 'bismuth_cli'],
            [['summary', 'show', 'Private/secret.md'], 'Refused:'],
            [['history'], 'bismuth_cli'],
            [['gcal', 'health'], 'bismuth_cli'],
            [['gcal', 'forget', 'Cal.md'], 'bismuth_cli'],
            // moved without its sync links, a calendar would be copied again on google
            [['base', 'migrate', 'Cal.md'], 'bismuth_cli'],
        ] as const) {
            const r = await cli(...args)
            expect(r.code, args.join(' ')).not.toBe(0)
            expect(r.stderr, args.join(' ')).toContain(why)
        }
        expect(existsSync(join(vault, 'Cal.md'))).toBe(true)
    }, 120_000)

    onMac('a wholly hidden folder that is shut as one leaves the read commands working', async () => {
        const { vault } = makeLeakVault()
        put(join(vault, 'Vault Hidden', 'deep', 'more.md'), TOKENS.folder)
        const c = await resolveConfinement('opencode', realpathSync(vault), 'opencode')
        expect(c.kind).toBe('wrapped')
        const run = async (env: Record<string, string>, ...args: string[]) => {
            const proc = Bun.spawn(confineArgv([process.execPath, 'run', CLI, ...args], c), {
                cwd: vault,
                env: { ...process.env, BISMUTH_AGENT_CHANNEL: undefined, BISMUTH_MCP_CHANNEL: undefined, BISMUTH_VAULT: vault, ...env },
                stdout: 'pipe',
                stderr: 'pipe',
            })
            const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
            return { code, stdout, stderr, said: stdout + stderr }
        }
        // the folder really cannot be listed here
        const ls = Bun.spawnSync(confineArgv(['/bin/ls', join(vault, 'Vault Hidden')], c))
        expect(ls.exitCode).not.toBe(0)

        const shell = { BISMUTH_AGENT_CHANNEL: 'chat' }
        const bridge = { BISMUTH_MCP_CHANNEL: 'chat' }
        for (const env of [shell, bridge])
            for (const args of [
                ['read', 'open.md'], ['search', TOKENS.open], ['tree'], ['rows'], ['task', 'list'], ['map'], ['graph'],
                ['base', 'render', 'All Notes.md'], ['card', 'all'], ['prop', 'check'], ['settings', 'deny-list'],
            ]) {
                const r = await run(env, ...args)
                expect(r.code, `${args.join(' ')}: ${r.stderr}`).toBe(0)
                expect(r.said, args.join(' ')).not.toMatch(/SECRETTOKEN|FOLDERTOKEN/)
                if (args[0] !== 'settings') expect(r.said, args.join(' ')).not.toContain('Vault Hidden')
            }
        for (const args of [['read', 'Vault Hidden/inner.md'], ['write', 'Vault Hidden/new.md', '--content', 'x'], ['move', 'Vault Hidden', 'Open']]) {
            const r = await run(bridge, ...args)
            expect(r.code, args.join(' ')).not.toBe(0)
            expect(r.stderr, args.join(' ')).toContain('Refused:')
        }
    }, 120_000)
})
