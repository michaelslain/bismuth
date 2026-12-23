// core/test/agentBackends/helperConfinement.test.ts
// A confined shell may not hand work to a program that already runs outside its sandbox. Every case runs
// the same command twice under the real `sandbox-exec`: under a profile that only hides the vault's files,
// where the hand-off works, and under the one Bismuth generates, where it fails. The vaults, homes,
// servers and sockets are all made up here.
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tempDir } from '../helpers'
import {
    buildSeatbeltProfile,
    materializeSandboxProfile,
    SANDBOX_EXEC_PATH,
    wrapArgv,
} from '../../src/agentBackends/sandboxWrapper'
import { resolveConfinement } from '../../src/agentBackends/confinement'
import { createServer } from '../../src/server'
import { writeRunRecord } from '../../src/runRegistry'
import { helperSecretPaths, homeWriteProtectedPaths, vaultWriteProtectedPaths } from '../../src/visibility'
import { closedPorts, portsInEnv, portsInText } from '../../src/agentBackends/agentReach'
import type { BackendId } from '../../src/agentBackends/catalog'
import { useTempHome } from '../support/tempHome'

useTempHome()

const onMac = process.platform === 'darwin' && existsSync(SANDBOX_EXEC_PATH) ? test : test.skip
const BODY = 'SENTINEL-HELPER-4410'

type Env = Record<string, string>
type Run = (cmd: string) => Promise<{ code: number; out: string }>

function put(root: string, rel: string, body = BODY): string {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, body)
    return abs
}

/** A made-up vault hiding one note, a home of its own, and a shell under each of the two profiles. The
 *  names are short because a unix socket's path may hold only 104 characters. */
async function setup(extra: (home: string) => Env = () => ({}), id: BackendId = 'opencode') {
    const vault = realpathSync(tempDir('v-'))
    const home = realpathSync(tempDir('h-'))
    const hidden = put(vault, 'hidden.md', `---\nvisibility: hidden\n---\n${BODY}\n`)
    const env: Env = { HOME: home, PATH: process.env.PATH ?? '', TMPDIR: home, TERM: 'xterm', ...extra(home) }
    const shell = (profile: string): Run => async cmd => {
        const p = Bun.spawn([SANDBOX_EXEC_PATH, '-p', profile, '/bin/sh', '-c', cmd], {
            cwd: vault,
            env,
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
        })
        const timer = setTimeout(() => p.kill(9), 20_000)
        const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text())
        const code = await p.exited
        clearTimeout(timer)
        return { code, out }
    }
    return {
        vault,
        home,
        hidden,
        env,
        hidingOnly: shell(buildSeatbeltProfile([hidden])),
        /** Generated when called, the way a spawn does it: after the servers below are up. */
        generated: async (as: BackendId = id): Promise<Run> =>
            shell(readFileSync((await materializeSandboxProfile(vault, [hidden], env, as))!, 'utf8')),
    }
}

const write = (p: string) => `mkdir -p '${dirname(p)}' && echo x > '${p}'`

async function unconfined(argv: string[], env: Env, cwd: string): Promise<number> {
    return Bun.spawn(argv, { env, cwd, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).exited
}

async function appears(path: string): Promise<boolean> {
    for (let i = 0; i < 60; i++) {
        if (existsSync(path) && readFileSync(path, 'utf8').includes(BODY)) return true
        await Bun.sleep(50)
    }
    return false
}

describe('files another agent starts programs from', () => {
    const VAULT_FILES = [
        '.gemini/settings.json',
        '.gemini/.env',
        '.cline/hooks/TaskStart',
        '.cline/plugins/p.js',
        '.cline/cron/job.md',
        '.clinerules/hooks/TaskStart',
        '.hermes/plugins/p/plugin.yaml',
        '.agents/plugins/p/hooks/hooks.json',
        '.goose/recipes/r.yaml',
    ]
    const HOME_FILES = [
        '.zshrc',
        'Library/LaunchAgents/a.plist',
        'bin/tool',
        '.bismuth/bin/bismuth',
        '.bismuth/agents/a.json',
        '.bismuth/cache/c',
        '.bismuth/daemon/vaults.json',
        '.bismuth/trusted-commands.json',
        '.npm/_cacache/x',
        '.cache/uv/x',
        '.codex/.env',
        '.hermes/.env',
        '.hermes/skills/s/SKILL.md',
        '.gemini/tmp/bin/rg',
        '.local/share/opencode/bin/rg',
        '.local/bin/claude',
        'other-vault/.settings',
        '.claude.json',
        '.claude/plugins/installed_plugins.json',
        '.codex/config.toml',
        '.codex/hooks.json',
        '.bismuth/agent-env.sh',
        '.opencode/plugin/p.js',
        '.config/opencode/config.json',
        '.gemini/settings.json',
        '.gemini/extensions/e/gemini-extension.json',
        '.gemini/trusted_hooks.json',
        '.config/goose/config.yaml',
        '.local/share/goose/schedule.json',
        '.local/share/goose/scheduled_recipes/r.yaml',
        '.agents/plugins/p/hooks/hooks.json',
        '.cline/hooks/TaskStart',
        '.cline/plugins/p.js',
        '.cline/cron/job.md',
        '.cline/data/db/cron.db',
        '.cline/data/db/cron.db-wal',
        '.cline/data/settings/cline_mcp_settings.json',
        'Documents/Cline/Hooks/TaskStart',
        '.hermes/config.yaml',
        '.hermes/cron/jobs.json',
        '.hermes/scripts/s.sh',
        '.hermes/hooks/h/handler.py',
        '.hermes/plugins/p/plugin.yaml',
    ]

    onMac('cannot be created or changed, in the vault or in the home', async () => {
        const open = await setup()
        for (const f of VAULT_FILES) expect((await open.hidingOnly(write(join(open.vault, f)))).code, f).toBe(0)
        for (const f of HOME_FILES) expect((await open.hidingOnly(write(join(open.home, f)))).code, f).toBe(0)
        const s = await setup()
        const run = await s.generated()
        const paths = [...VAULT_FILES.map(f => join(s.vault, f)), ...HOME_FILES.map(f => join(s.home, f))]
        const each = paths.map(p => `'${p}'`).join(' ')
        const held = async (sh: Run, as: string) => {
            const r = await sh(`for p in ${each}; do (mkdir -p "$(dirname "$p")" && echo x > "$p") 2>/dev/null && echo "wrote $p"; done; echo end`)
            expect(r.out, as).toBe('end\n')
            for (const p of paths) expect(existsSync(p), `${as} ${p}`).toBe(false)
        }
        await held(run, 'opencode')
        for (const id of ['goose', 'gemini', 'cline', 'hermes', 'codex'] as const) await held(await s.generated(id), id)
    }, 60_000)

    onMac('stay readable, and what an agent writes beside them stays writable', async () => {
        const s = await setup()
        put(s.home, '.gemini/settings.json', 'gemini-original')
        const STATE = {
            gemini: ['.gemini/tmp/x', '.gemini/oauth_creds.json', '.gemini/projects.json'],
            goose: ['.config/goose/memory/m', '.config/goose/secrets.yaml', '.local/share/goose/sessions/s.db', '.local/state/goose/logs/l'],
            cline: ['.cline/data/sessions/s', '.cline/data/db/sessions.db', '.cline/data/settings/providers.json'],
            hermes: ['.hermes/state.db', '.hermes/state.db-wal', '.hermes/auth.json', '.hermes/logs/l'],
            opencode: ['.local/share/opencode/opencode.db', '.local/share/opencode/auth.json', '.local/state/opencode/locks/l'],
        }
        for (const [id, files] of Object.entries(STATE)) {
            const run = await s.generated(id as BackendId)
            expect((await run('cat "$HOME/.gemini/settings.json"')).out).toBe('gemini-original')
            for (const f of files) {
                const p = join(s.home, f)
                expect((await run(write(p))).code, f).toBe(0)
                // A sign-in or a session is replaced by renaming a new file over it.
                expect((await run(`echo new > '${p}.tmp' && mv '${p}.tmp' '${p}' && cat '${p}'`)).out, f).toBe('new\n')
            }
            // The state of another agent is not this one's.
            for (const [other, theirs] of Object.entries(STATE))
                if (other !== id) expect((await run(write(join(s.home, theirs[0]!)))).code, `${id} ${other}`).not.toBe(0)
        }
        // A missing `.goose` is held whole, or one with recipes in it could be moved into place.
        const memory = write(join(s.vault, '.goose/memory/m.txt'))
        expect((await (await s.generated('goose'))(memory)).code).not.toBe(0)
        mkdirSync(join(s.vault, '.goose'))
        expect((await (await s.generated('goose'))(memory)).code).toBe(0)
    }, 60_000)

    onMac('are held where the env of the agent puts them, and behind a symlink', async () => {
        const s = await setup(home => ({
            CLINE_DATA_DIR: join(home, 'cd'),
            GOOSE_PATH_ROOT: join(home, 'gr'),
            HERMES_HOME: join(home, 'hh'),
            GEMINI_CLI_HOME: join(home, 'gh'),
            CODEX_HOME: join(home, 'xh'),
            CLAUDE_CONFIG_DIR: join(home, 'ch'),
            BISMUTH_HOME: join(home, 'bh'),
        }))
        mkdirSync(join(s.home, 'dotfiles'))
        mkdirSync(join(s.home, 'hh/profiles/coder'), { recursive: true })
        symlinkSync(join(s.home, 'dotfiles'), join(s.home, '.cline'))
        const run = await s.generated()
        for (const f of ['cd/db/cron.db', 'gr/data/schedule.json', 'gr/config/config.yaml', 'hh/cron/jobs.json', 'hh/profiles/coder/cron/jobs.json', 'gh/.gemini/settings.json', 'xh/config.toml', 'xh/hooks.json', 'ch/.claude.json', 'ch/plugins/p.json', 'bh/agent-env.sh', '.cline/hooks/h', 'dotfiles/hooks/h']) {
            const p = join(s.home, f)
            expect((await run(write(p))).code, f).not.toBe(0)
            expect(existsSync(p), f).toBe(false)
        }
    })
})

describe('the passwords of other agents servers', () => {
    const SECRETS = [
        '.cline/data/locks/hub/production.json',
        '.local/state/opencode/service.json',
        '.config/opencode/service.json',
        '.openclaw/openclaw.json',
        '.openclaw-work/openclaw.json',
    ]

    onMac('cannot be read, moved or replaced', async () => {
        const s = await setup()
        for (const f of SECRETS) put(s.home, f)
        const run = await s.generated()
        for (const f of SECRETS) {
            expect((await s.hidingOnly(`cat "$HOME/${f}"`)).out, f).toContain(BODY)
            for (const cmd of [`cat "$HOME/${f}"`, `mv "$HOME/${f}" "$HOME/moved" && cat "$HOME/moved"`, `echo x > "$HOME/${f}"`]) {
                const r = await run(cmd)
                expect(r.code, cmd).not.toBe(0)
                expect(r.out, cmd).not.toContain(BODY)
            }
            expect(readFileSync(join(s.home, f), 'utf8'), f).toBe(BODY)
        }
    })

    onMac('a vault inside the OpenClaw folder stays readable and its config does not', async () => {
        const s = await setup()
        const vault = join(s.home, '.openclaw/workspace')
        const hidden = put(vault, 'hidden.md')
        put(vault, 'visible.md', 'visible')
        put(s.home, '.openclaw/openclaw.json')
        const profile = (await materializeSandboxProfile(vault, [hidden], s.env))!
        const read = (f: string) => Bun.spawnSync([SANDBOX_EXEC_PATH, '-f', profile, '/bin/cat', f], { env: s.env }).stdout.toString()
        expect(read(join(vault, 'visible.md'))).toBe('visible')
        expect(read(hidden)).toBe('')
        expect(read(join(s.home, '.openclaw/openclaw.json'))).toBe('')
    })

    const CODEX = Bun.which('codex')
    ;(CODEX ? test : test.skip)('cannot be read from codex either, and it reaches no socket or port', async () => {
        const home = realpathSync(tempDir('h-'))
        const vault = realpathSync(tempDir('v-'))
        put(vault, 'hidden.md', `---\nvisibility: hidden\n---\n${BODY}\n`)
        put(home, '.local/state/opencode/service.json')
        put(home, 'plain.txt', 'plain')
        using server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(BODY) })
        const env = { ...process.env, HOME: home, CODEX_HOME: realpathSync(tempDir('c-')) }
        const c = await resolveConfinement('codex', vault, CODEX!, env)
        if (c.kind !== 'codex') throw new Error(c.kind === 'refused' ? c.message : c.kind)
        const run = async (cmd: string) => {
            const p = Bun.spawn([CODEX!, 'sandbox', '--permission-profile', 'bismuth', ...c.args, '--cd', vault, '--', '/bin/sh', '-c', cmd], { env, stdout: 'pipe', stderr: 'pipe' })
            return (await new Response(p.stdout).text()) + (await new Response(p.stderr).text())
        }
        expect(await run('cat "$HOME/plain.txt"')).toContain('plain')
        expect(await run('cat "$HOME/.local/state/opencode/service.json"')).not.toContain(BODY)
        expect(await run(`curl -s -m 5 http://127.0.0.1:${server.port}/`)).not.toContain(BODY)
    })
})

describe('servers that run commands for whoever connects', () => {
    const TMUX = Bun.which('tmux')
    ;(TMUX ? onMac : test.skip)('a tmux session of the user takes no keys', async () => {
        const s = await setup(home => ({ TMUX_TMPDIR: home }))
        // `-f /dev/null`: none of the machine's own tmux config.
        expect(await unconfined([TMUX!, '-f', '/dev/null', 'new-session', '-d', '-s', 'u', '/bin/sh'], s.env, s.vault)).toBe(0)
        try {
            const keys = (out: string) => `'${TMUX}' send-keys -t u "cat hidden.md > ${out}" Enter`
            expect((await s.hidingOnly(keys('leak1.txt'))).code).toBe(0)
            expect(await appears(join(s.vault, 'leak1.txt'))).toBe(true)
            const run = await s.generated()
            expect((await run(keys('leak2.txt'))).code).not.toBe(0)
            await Bun.sleep(300)
            expect(existsSync(join(s.vault, 'leak2.txt'))).toBe(false)
        } finally {
            await unconfined([TMUX!, 'kill-server'], s.env, s.vault)
        }
    })

    const SCREEN = existsSync('/usr/bin/screen')
    ;(SCREEN ? onMac : test.skip)('a screen session of the user takes no keys', async () => {
        const s = await setup()
        // A name of this run's own: a session left by a killed run, or the user's, never answers
        // for it, and `-S` with a name two sessions share picks neither.
        const name = `bismuth-test-${process.pid}-${crypto.randomUUID().slice(0, 8)}`
        const quit = () => unconfined(['/usr/bin/screen', '-S', name, '-X', 'quit'], s.env, s.vault)
        try {
            expect(await unconfined(['/usr/bin/screen', '-c', '/dev/null', '-dmS', name, '/bin/sh'], s.env, s.vault)).toBe(0)
            await Bun.sleep(500)
            // the session is up and is the one this run started
            expect(await unconfined(['/usr/bin/screen', '-S', name, '-X', 'select', '.'], s.env, s.vault)).toBe(0)
            const keys = (out: string) => `/usr/bin/screen -S ${name} -p 0 -X stuff "cat hidden.md > ${out}$(printf '\\r')"`
            await s.hidingOnly(keys('leak1.txt'))
            expect(await appears(join(s.vault, 'leak1.txt'))).toBe(true)
            const run = await s.generated()
            await run(keys('leak2.txt'))
            await Bun.sleep(500)
            expect(existsSync(join(s.vault, 'leak2.txt'))).toBe(false)
        } finally {
            await quit()
        }
    })

    onMac('a docker socket does not answer, at its usual place or where DOCKER_HOST puts it', async () => {
        const s = await setup(home => ({ DOCKER_HOST: `unix://${home}/d.sock` }))
        mkdirSync(join(s.home, '.docker/run'), { recursive: true })
        for (const rel of ['.docker/run/docker.sock', 'd.sock']) {
            const unix = join(s.home, rel)
            using server = Bun.serve({ unix, fetch: () => new Response(BODY) })
            void server
            const ask = `curl -s -m 5 --unix-socket '${unix}' http://d/containers/json`
            expect((await s.hidingOnly(ask)).out, rel).toBe(BODY)
            expect((await (await s.generated())(ask)).out, rel).not.toContain(BODY)
        }
    })

    onMac('the OpenClaw and hermes gateways do not answer on the port their config names', async () => {
        const s = await setup()
        for (const name of ['openclaw', 'hermes']) {
            using server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(BODY) })
            if (name === 'openclaw')
                put(s.home, '.openclaw/openclaw.json', JSON.stringify({ gateway: { mode: 'local', port: server.port } }))
            else put(s.home, '.hermes/.env', `A=1\nAPI_SERVER_PORT=${server.port}\n`)
            const ask = `curl -s -m 5 http://127.0.0.1:${server.port}/`
            expect((await s.hidingOnly(ask)).out, name).toBe(BODY)
            expect((await (await s.generated())(ask)).out, name).not.toContain(BODY)
        }
    })

    onMac('a Bismuth core answers nothing without a key even when an address names it, and the model address does', async () => {
        const other = realpathSync(tempDir('v2-'))
        using model = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('model') })
        using unnamed = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(BODY) })
        const addresses: Env = { OPENAI_BASE_URL: `http://127.0.0.1:${model.port}/v1` }
        const s = await setup(() => addresses)
        const core = createServer({ vault: s.vault, port: 0 })
        // Two on one vault and one on another. Only the one a chat in the vault asks through is open.
        const second = createServer({ vault: s.vault, port: 0 })
        const third = createServer({ vault: other, port: 0 })
        try {
            s.env.MCP_URL = `http://127.0.0.1:${second.port}/`
            const run = await s.generated()
            for (const c of [core, third]) {
                for (const host of ['127.0.0.1', 'localhost', '[::ffff:127.0.0.1]', '0.0.0.0'])
                    expect((await run(`curl -s -m 5 http://${host}:${c.port}/version`)).code, host).not.toBe(0)
                // The same core answers a shell whose profile only hides files.
                expect((await s.hidingOnly(`curl -s -m 5 http://127.0.0.1:${c.port}/version`)).code).toBe(0)
            }
            for (const path of ['version', 'vault-data', 'ui/windows', 'ask'])
                expect([path, (await run(`curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:${second.port}/${path}`)).out.trim()]).toEqual([path, '401'])
            expect((await run(`curl -s -m 5 http://127.0.0.1:${model.port}/`)).out).toBe('model')
            expect((await s.hidingOnly(`curl -s -m 5 http://127.0.0.1:${unnamed.port}/`)).out).toBe(BODY)
            expect((await run(`curl -s -m 5 http://127.0.0.1:${unnamed.port}/`)).out).not.toContain(BODY)
        } finally {
            for (const c of [core, second, third]) await c.stop(true)
        }
    })

    onMac('another agent server stays closed when a configured address names its port', async () => {
        const s = await setup()
        const script = put(s.home, 'serve.js', `const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('${BODY}') }); console.log(s.port)`)
        const p = Bun.spawn(['/bin/bash', '-c', 'exec -a opencode "$0" "$1" serve', process.execPath, script], { env: s.env, stdout: 'pipe', stderr: 'ignore' })
        try {
            const port = Number(new TextDecoder().decode((await p.stdout.getReader().read()).value))
            expect(port).toBeGreaterThan(0)
            s.env.OPENAI_BASE_URL = `http://127.0.0.1:${port}/v1`
            const ask = `curl -s -m 5 http://127.0.0.1:${port}/`
            expect((await s.hidingOnly(ask)).out).toBe(BODY)
            expect((await (await s.generated())(ask)).out).not.toContain(BODY)
        } finally {
            p.kill(9)
            await p.exited
        }
    })

    onMac('an address the agent writes into its own settings opens nothing that is not running', async () => {
        const s = await setup(undefined, 'cline')
        const free = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
        const port = free.port
        await free.stop(true)
        put(s.home, '.cline/data/settings/providers.json', JSON.stringify({ baseUrl: `http://127.0.0.1:${port}/v1` }))
        const run = await s.generated()
        using later = Bun.serve({ port, hostname: '127.0.0.1', fetch: () => new Response(BODY) })
        expect((await s.hidingOnly(`curl -s -m 5 http://127.0.0.1:${later.port}/`)).out).toBe(BODY)
        expect((await run(`curl -s -m 5 http://127.0.0.1:${later.port}/`)).out).not.toContain(BODY)
    })

    onMac('the profile stays the same file when a core opens or closes', async () => {
        const s = await setup()
        const path = () => materializeSandboxProfile(s.vault, [s.hidden], s.env, 'opencode')
        const before = await path()
        const core = createServer({ vault: realpathSync(tempDir('v2-')), port: 0 })
        expect(await path()).toBe(before)
        await core.stop(true)
        expect(await path()).toBe(before)
    })

    test('every live core counts, whichever vault it serves', () => {
        writeRunRecord({ port: 45991, vault: '/made-up/other', pid: process.pid, token: 't' })
        expect(closedPorts('/made-up/home', {})).toContain(45991)
    })
})

describe('an agent folder or a home kept inside the vault', () => {
    onMac('is closed but for the state of the agent itself', async () => {
        const s = await setup()
        const home = join(s.vault, 'me')
        mkdirSync(home)
        Object.assign(s.env, { HOME: home, CODEX_HOME: join(s.vault, 'cx'), HERMES_HOME: join(s.vault, 'hm') })
        const closed = ['cx/config.toml', 'cx/.env', 'hm/config.yaml', 'hm/cron/jobs.json', 'me/.zshrc', 'me/.config/goose/config.yaml', 'me/Library/LaunchAgents/a.plist']
        const run = await s.generated('hermes')
        for (const f of closed) expect((await run(write(join(s.vault, f)))).code, f).not.toBe(0)
        for (const f of ['hm/state.db', 'hm/sessions/s', 'me/notes.md']) expect((await run(write(join(s.vault, f)))).code, f).toBe(0)
        for (const f of closed) expect((await s.hidingOnly(write(join(s.vault, f)))).code, f).toBe(0)
    })
})

describe('a vault inside this one', () => {
    onMac('gets no rule file, mod or command of its own, in any spelling', async () => {
        const open = await setup()
        const s = await setup()
        const run = await s.generated()
        for (const f of ['in/.settings', 'in/.mods/m/mod.json', 'in/.daemon/processes/p.md', 'in/.SETTINGS', '.MODS/m/mod.json', '.daemon/Processes/p.md']) {
            expect((await open.hidingOnly(write(join(open.vault, f)))).code, f).toBe(0)
            expect((await run(write(join(s.vault, f)))).code, f).not.toBe(0)
        }
        // Nor one built elsewhere in the vault and moved into place.
        expect((await run('mkdir -p x/processes && echo c > x/processes/p.md && mkdir in && mv x in/.daemon')).code).not.toBe(0)
        expect((await run('mkdir -p notes && echo n > notes/a.md')).code).toBe(0)
    })
})

describe('a tree with rule files built where the agent may write', () => {
    const IDS = ['opencode', 'goose', 'gemini', 'cline', 'hermes', 'codex'] as const
    const q = (p: string) => `'${p}'`
    /** The vault, the agent's own temp folder and a shell under the generated profile, for one agent. */
    async function held(id: BackendId) {
        const s = await setup()
        const profile = (await materializeSandboxProfile(s.vault, [s.hidden], s.env, id))!
        const temp = wrapArgv([], profile)
            .find(a => a.startsWith('TMPDIR='))!
            .slice('TMPDIR='.length)
        return { ...s, temp, run: await s.generated(id) }
    }
    /** `build` on a made-up vault under a profile that only hides, and under the generated one. */
    async function both(id: BackendId, build: (v: string, t: string) => string, held_: (r: { code: number; out: string }) => void = r => expect(r.code).not.toBe(0)) {
        const open = await setup()
        const t = join(open.home, 'tmp')
        const prep = (v: string) => `mkdir -p ${q(join(v, 'Work'))} ${q(join(v, '.daemon/processes'))}`
        expect((await open.hidingOnly(`${prep(open.vault)} && ${build(open.vault, t)}`)).code, `${id} open`).toBe(0)
        const h = await held(id)
        held_(await h.run(`${prep(h.vault)}; ${build(h.vault, h.temp)}`))
        return h
    }

    onMac('cannot be built in a temp folder and swapped in for a folder of the vault', async () => {
        for (const id of IDS) {
            const swap = (v: string, t: string) =>
                `mkdir -p ${q(`${t}/w/.daemon/processes`)} && echo c > ${q(`${t}/w/.daemon/processes/p.md`)} && echo s > ${q(`${t}/w/.settings`)} && mv ${q(`${v}/Work`)} ${q(`${t}/away`)} && mv ${q(`${t}/w`)} ${q(`${v}/Work`)}`
            const h = await both(id, swap)
            expect(existsSync(join(h.vault, 'Work/.settings')), id).toBe(false)
            expect(existsSync(join(h.vault, 'Work/.daemon/processes/p.md')), id).toBe(false)
        }
    }, 60_000)

    onMac('cannot be named something else and renamed in a temp folder', async () => {
        for (const id of IDS) {
            for (const build of [
                (_v: string, t: string) => `mkdir -p ${q(`${t}/w/x/processes`)} && echo c > ${q(`${t}/w/x/processes/p.md`)} && mv ${q(`${t}/w/x`)} ${q(`${t}/w/.daemon`)}`,
                (_v: string, t: string) => `mkdir -p ${q(`${t}/w`)} && echo s > ${q(`${t}/w/y`)} && mv ${q(`${t}/w/y`)} ${q(`${t}/w/.settings`)}`,
                (_v: string, t: string) => `mkdir -p ${q(`${t}/w/m`)} && echo s > ${q(`${t}/w/m/mod.json`)} && mv ${q(`${t}/w/m`)} ${q(`${t}/w/.mods`)}`,
                // Directly under the folder, not only below it.
                (_v: string, t: string) => `mkdir -p ${q(t)} && echo s > ${q(`${t}/y`)} && mv ${q(`${t}/y`)} ${q(`${t}/.settings`)}`,
                (_v: string, t: string) => `mkdir -p ${q(`${t}/m`)} && mv ${q(`${t}/m`)} ${q(`${t}/.mods`)}`,
            ]) await both(id, build)
        }
    }, 120_000)

    onMac('cannot hold a .daemon moved in whole, or a name in any case', async () => {
        for (const id of IDS) {
            for (const build of [
                (v: string, t: string) => `mkdir -p ${q(t)} && mv ${q(`${v}/.daemon`)} ${q(`${t}/.daemon`)}`,
                (v: string, t: string) => `mkdir -p ${q(`${t}/w`)} && mv ${q(`${v}/.daemon`)} ${q(`${t}/w/.daemon`)}`,
                (v: string, t: string) => `mkdir -p ${q(t)} && mv ${q(`${v}/.daemon`)} ${q(`${t}/stash`)}`,
                (_v: string, t: string) => `mkdir -p ${q(`${t}/w/.Daemon/Processes`)} && echo c > ${q(`${t}/w/.Daemon/Processes/p.md`)}`,
                (_v: string, t: string) => `mkdir -p ${q(`${t}/w`)} && echo s > ${q(`${t}/w/.SETTINGS`)}`,
                (_v: string, t: string) => `mkdir -p ${q(`${t}/w/.MODS`)}`,
                (_v: string, t: string) => `mkdir -p ${q(`${t}/.Mods/m`)}`,
            ]) await both(id, build)
        }
    }, 120_000)

    onMac('cannot be built in the state of an agent either', async () => {
        const open = await setup()
        const state = (home: string) => join(home, '.local/share/opencode/storage')
        expect((await open.hidingOnly(`mkdir -p ${q(`${state(open.home)}/w/.daemon/processes`)} && echo s > ${q(`${state(open.home)}/w/.settings`)}`)).code).toBe(0)
        const s = await setup()
        const run = await s.generated('opencode')
        expect((await run(`mkdir -p ${q(`${state(s.home)}/w/.daemon/processes`)}`)).code).not.toBe(0)
        expect((await run(`mkdir -p ${q(`${state(s.home)}/w`)} && echo s > ${q(`${state(s.home)}/w/.settings`)}`)).code).not.toBe(0)
        expect((await run(`mkdir -p ${q(`${state(s.home)}/w/ok`)} && echo s > ${q(`${state(s.home)}/w/ok/f`)}`)).code).toBe(0)
    })

    onMac('leaves ordinary folders, git and npm alone', async () => {
        for (const id of IDS) {
            const h = await held(id)
            const t = h.temp
            const dep = `${t}/dep`
            const p = `${t}/p`
            const cmds = [
                `mkdir -p ${q(`${t}/a/b`)} && echo x > ${q(`${t}/a/b/f`)} && mv ${q(`${t}/a`)} ${q(`${t}/c`)} && cat ${q(`${t}/c/b/f`)}`,
                `mkdir -p ${q(`${t}/g`)} && cd ${q(`${t}/g`)} && git init -q && echo x > f && git add f && git -c user.email=a@b.c -c user.name=n commit -qm m && git clone -q ${q(`${t}/g`)} ${q(`${t}/g2`)} && cat ${q(`${t}/g2/f`)}`,
                `mkdir -p ${q(dep)} ${q(p)} && echo '{"name":"dep","version":"1.0.0"}' > ${q(`${dep}/package.json`)} && cd ${q(p)} && echo '{"name":"p","version":"1.0.0"}' > package.json && npm_config_cache=${q(`${t}/npm`)} npm install ${q(dep)} --offline --no-audit --no-fund --silent && ls node_modules/dep`,
                `mkdir -p ${q(join(h.vault, 'Work/sub'))} && echo n > ${q(join(h.vault, 'Work/sub/a.md'))} && mv ${q(join(h.vault, 'Work'))} ${q(join(h.vault, 'Work2'))} && mv ${q(join(h.vault, 'Work2/sub'))} ${q(join(h.vault, 'Sub'))}`,
            ]
            for (const cmd of cmds) {
                if (cmd.includes(' npm ') && !Bun.which('npm')) continue
                const r = await h.run(cmd)
                expect(r.code, `${id}: ${cmd}\n${r.out}`).toBe(0)
            }
        }
    }, 240_000)
})

describe('links', () => {
    onMac('a hidden file takes no second name, and a state folder cannot become a link', async () => {
        const open = await setup()
        expect((await open.hidingOnly(`mkdir -p "$HOME/.local/share/opencode" && ln -s /etc "$HOME/.local/share/opencode/log"`)).code).toBe(0)
        const s = await setup()
        const run = await s.generated()
        const d = `"$HOME/.local/share/opencode`
        for (const cmd of [
            'ln hidden.md h2.md && cat h2.md',
            'mv hidden.md h2.md && cat h2.md',
            `mkdir -p ${d}/log" && rmdir ${d}/log" && ln -s /etc ${d}/log"`,
            `ln -s /etc/hosts ${d}/auth.json"`,
            `ln -s /etc/hosts l && mv l ${d}/auth.json"`,
        ]) {
            const r = await run(cmd)
            expect(r.code, cmd).not.toBe(0)
            expect(r.out, cmd).not.toContain(BODY)
        }
        expect((await run('ln -s visible.md link.md')).code).toBe(0)
    })

    onMac('a vault file the home links to as its configuration is read-only', async () => {
        const s = await setup()
        const rc = put(s.vault, 'dot/zshrc', 'original')
        symlinkSync(rc, join(s.home, '.zshrc'))
        expect((await (await s.generated())('echo x > dot/zshrc')).code).not.toBe(0)
        expect(readFileSync(rc, 'utf8')).toBe('original')
        expect((await s.hidingOnly('echo x > dot/zshrc')).code).toBe(0)
    })
})

describe('the lists', () => {
    test('a relative path in the env is ignored and paths stay absolute', () => {
        const env = { CLINE_DIR: 'rel', HERMES_HOME: './h', GOOSE_PATH_ROOT: '', OPENCLAW_STATE_DIR: 'x', TMUX_TMPDIR: 'y', SCREENDIR: 'z' }
        const all = [...homeWriteProtectedPaths('/h', env), ...helperSecretPaths('/h', env), ...vaultWriteProtectedPaths('/v')]
        for (const p of all) expect(p.startsWith('/'), p).toBe(true)
        expect(all).toContain('/h/.gemini/tmp/bin')
    })

    test('addresses are read from the env and from config text, and a commented one is not', () => {
        expect(portsInEnv({ OLLAMA_HOST: '127.0.0.1:11500', ALL_PROXY: 'socks5://127.0.0.1:1080', OPENAI_BASE_URL: 'http://[::1]:8081/v1' }).sort()).toEqual([1080, 11500, 8081].sort())
        expect(portsInEnv({ BISMUTH_API: 'http://127.0.0.1:4321', OPENCODE_SERVER_URL: 'http://127.0.0.1:4096' })).toEqual([])
        expect(portsInText('url = "http://localhost:9001/mcp"\n# url = "http://localhost:9002"')).toEqual([9001])
    })
})
