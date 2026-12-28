import { beforeEach, expect, test } from 'bun:test'
import {
    isNewer,
    planUpdate,
    providerStatus,
    resetProviderUpdates,
    updateProvider,
    versionNumber,
    type UpdatesIO,
} from '../../src/agentBackends/providerUpdates'

beforeEach(resetProviderUpdates)

const okRun = { code: 0, stdout: '', stderr: '', timedOut: false }
/** A computer with one binary at `/bin/x`, whose real path, version and registry the test sets. */
function machine(o: { real?: string; version?: string; latest?: string; over?: Partial<UpdatesIO> } = {}) {
    const m = { version: o.version ?? '1.0.0', ran: [] as string[][], asked: [] as string[] }
    const io: UpdatesIO = {
        which: n => `/bin/${n}`,
        realpath: () => o.real ?? '/home/me/.local/bin/x',
        exists: () => true,
        version: async () => ({ version: m.version }),
        run: async argv => {
            m.ran.push(argv)
            m.version = o.latest ?? m.version
            return okRun
        },
        fetch: async url => {
            m.asked.push(url)
            return Response.json({ version: o.latest ?? '1.0.0', tag_name: `v${o.latest ?? '1.0.0'}` })
        },
        reinstallManaged: async () => null,
        readText: async () => null,
        now: () => 0,
        platform: 'darwin',
        managedDir: '/home/me/.bismuth/agents/bin',
        ...o.over,
    }
    return { io, m }
}

test('the version is read out of each way a CLI prints it', () => {
    expect(versionNumber('2.1.316 (Claude Code)')).toBe('2.1.316')
    expect(versionNumber('codex-cli 0.180.0')).toBe('0.180.0')
    expect(versionNumber('Hermes Agent v0.19.0 (2026.7.20)')).toBe('0.19.0')
    expect(versionNumber('OpenClaw 2026.9.2 (3928bad)')).toBe('2026.9.2')
    expect(versionNumber('installed')).toBeNull()
})

test('versions compare as numbers, and a prerelease is older than its release', () => {
    expect(isNewer('1.10.0', '1.9.9')).toBe(true)
    expect(isNewer('1.9.9', '1.10.0')).toBe(false)
    expect(isNewer('1.2.0', '1.2.0')).toBe(false)
    expect(isNewer('1.2.0', '1.2.0-beta.1')).toBe(true)
    expect(isNewer('1.2.0-beta.1', '1.2.0')).toBe(false)
    expect(isNewer(null, '1.2.0')).toBe(false)
})

test('an update runs what installed the binary', () => {
    const plan = (id: Parameters<typeof planUpdate>[0], real: string, over?: Partial<UpdatesIO>, path = '/bin/x') =>
        planUpdate(id, path, machine({ real, over }).io)
    expect(plan('gemini', '/opt/homebrew/Cellar/gemini-cli/0.7/libexec/lib/node_modules/@google/gemini-cli/x.js')).toEqual({
        run: ['/opt/homebrew/bin/brew', 'upgrade', 'gemini-cli'],
    })
    expect(plan('claude', '/opt/homebrew/Caskroom/claude-code/2.1.0/claude')).toEqual({
        run: ['/opt/homebrew/bin/brew', 'upgrade', '--cask', 'claude-code'],
    })
    expect(plan('codex', '/home/me/.nvm/versions/node/v22/lib/node_modules/@openai/codex/bin/codex.js')).toEqual({
        run: ['/home/me/.nvm/versions/node/v22/bin/npm', 'install', '-g', '--prefix', '/home/me/.nvm/versions/node/v22', '@openai/codex@latest'],
    })
    expect(plan('cline', '/home/me/.bun/install/global/node_modules/cline/bin/cline')).toEqual({
        run: ['/bin/bun', 'add', '-g', 'cline@latest'],
    })
    expect(plan('claude', '/home/me/.local/share/claude/versions/2.1.0')).toEqual({ run: ['/bin/x', 'update'] })
    expect(plan('hermes', '/home/me/.hermes/hermes-agent/venv/bin/hermes')).toEqual({ run: ['/bin/x', 'update', '--yes'] })
    expect(plan('opencode', '', {}, '/home/me/.bismuth/agents/bin/opencode')).toEqual({ managed: true })
    expect(plan('codex', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex')).toEqual({
        fixed: 'comes with the ChatGPT app, which updates it',
        byApp: true,
    })
    expect(
        plan('claude', '/Users/me/Library/Application Support/Claude/claude-code/2/a/claude.app/Contents/MacOS/claude'),
    ).toEqual({ fixed: 'comes with the Claude app, which updates it', byApp: true })
    expect(plan('gemini', '/usr/local/bin/gemini')).toHaveProperty('fixed')
})

test('nothing is asked of the network until the newest version is wanted', async () => {
    const { io, m } = machine({ latest: '1.1.0' })
    expect(await providerStatus('claude', {}, io)).toMatchObject({ version: '1.0.0', latest: null, newer: false })
    expect(m.asked).toEqual([])
    expect(await providerStatus('claude', { latest: true }, io)).toMatchObject({ latest: '1.1.0', newer: true })
    await providerStatus('claude', { latest: true }, io)
    expect(m.asked).toEqual(['https://registry.npmjs.org/@anthropic-ai/claude-code/latest'])
})

test('claude is compared with, and updated from, the channel it follows', async () => {
    const stable = async () => '{"autoUpdatesChannel":"stable"}'
    const npm = '/n/lib/node_modules/@anthropic-ai/claude-code/bin/claude'
    const a = machine({ real: npm, latest: '1.1.0', over: { readText: stable } })
    await providerStatus('claude', { latest: true }, a.io)
    await updateProvider('claude', a.io)
    expect(a.m.asked[0]).toEndWith('/stable')
    expect(a.m.ran[0]!.at(-1)).toBe('@anthropic-ai/claude-code@stable')
    // Homebrew has a cask per channel, whatever the settings say
    for (const [cask, tag] of [['claude-code', 'stable'], ['claude-code@latest', 'latest']]) {
        resetProviderUpdates()
        const b = machine({ real: `/opt/homebrew/Caskroom/${cask}/1.0.0/claude` })
        await providerStatus('claude', { latest: true }, b.io)
        expect(b.m.asked[0]).toEndWith(`/${tag}`)
    }
})

test('a CLI that stops with an error has no version, before and after an update', async () => {
    const crash = { version: 'file:///home/me/.nvm/versions/node/v18.16.0/lib/x.js', problem: 'version probe exited 1' }
    const broken = machine({ over: { version: async () => crash } })
    expect(await providerStatus('gemini', {}, broken.io)).toMatchObject({
        version: null, problem: 'it does not start: version probe exited 1',
    })
    let ran = false
    const { io } = machine({
        over: {
            run: async () => ((ran = true), okRun),
            version: async () => (ran ? crash : { version: '1.0.0' }),
        },
    })
    expect(await updateProvider('claude', io)).toContain('does not start after the update')
})

test('a failure is forgotten once another version is installed', async () => {
    const { io, m } = machine({ over: { run: async () => ({ ...okRun, code: 1, stderr: 'EACCES' }) } })
    await updateProvider('claude', io)
    expect((await providerStatus('claude', {}, io)).problem).toBe('EACCES')
    m.version = '1.1.0'
    expect((await providerStatus('claude', {}, io)).problem).toBeUndefined()
})

test('hermes takes its version from the tagged release', async () => {
    const asked: string[] = []
    const { io } = machine({
        version: '0.18.0',
        over: {
            fetch: async url => {
                asked.push(url)
                return url.endsWith('.toml')
                    ? new Response('[project]\nname = "hermes-agent"\nversion = "0.19.0"\n')
                    : Response.json({ tag_name: 'v2026.7.20' })
            },
        },
    })
    expect(await providerStatus('hermes', { latest: true }, io)).toMatchObject({ latest: '0.19.0', newer: true })
    expect(asked[1]).toBe('https://raw.githubusercontent.com/NousResearch/hermes-agent/v2026.7.20/pyproject.toml')
})

test('offline, the installed version still shows', async () => {
    const { io } = machine({ over: { fetch: async () => Promise.reject(new Error('offline')) } })
    expect(await providerStatus('codex', { latest: true }, io)).toMatchObject({ version: '1.0.0', latest: null, newer: false })
})

test('an update ends with the new version and no problem', async () => {
    const { io, m } = machine({ latest: '1.1.0' })
    expect(await updateProvider('claude', io)).toBeNull()
    expect(m.ran).toEqual([['/bin/claude', 'update']])
    expect(await providerStatus('claude', { latest: true }, io)).toMatchObject({ version: '1.1.0', newer: false, updating: false })
})

test('a second press joins the update that is running', async () => {
    let finish = () => {}
    let runs = 0
    const { io } = machine({
        over: {
            run: () => {
                runs++
                return new Promise(r => (finish = () => r(okRun)))
            },
        },
    })
    const first = updateProvider('claude', io)
    const second = updateProvider('claude', io)
    await Bun.sleep(1)
    expect(await providerStatus('claude', {}, io)).toMatchObject({ updating: true, version: '1.0.0' })
    finish()
    expect(await Promise.all([first, second])).toEqual([null, null])
    expect(runs).toBe(1)
})

test('a failed update says why until the next one starts', async () => {
    const fail = { code: 243, stdout: 'npm notice\n', stderr: '\x1b[31mnpm error\x1b[0m EACCES: permission denied\nnpm log\n', timedOut: false }
    const { io } = machine({ over: { run: async () => fail } })
    expect(await updateProvider('claude', io)).toBe('npm error EACCES: permission denied')
    expect((await providerStatus('claude', {}, io)).problem).toContain('EACCES')
    await updateProvider('claude', { ...io, run: async () => okRun })
    expect((await providerStatus('claude', {}, io)).problem).toBeUndefined()
})

test('a success that changed nothing while a newer version is out is a problem', async () => {
    const { io } = machine({ latest: '1.1.0', over: { run: async () => ({ ...okRun, stdout: 'Already up to date' }) } })
    expect(await updateProvider('claude', io)).toBe('still 1.0.0 after updating. Already up to date')
})

test('a copy that belongs to an app is never updated', async () => {
    const { io, m } = machine({ real: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex' })
    expect(await updateProvider('codex', io)).toContain('ChatGPT app')
    expect(m.ran).toEqual([])
})
