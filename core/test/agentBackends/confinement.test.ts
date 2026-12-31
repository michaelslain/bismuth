// core/test/agentBackends/confinement.test.ts
// The two mechanisms that keep a non-Claude agent away from hidden files: Bismuth's Seatbelt profile and
// Codex's own permission profile. The darwin tests run the real `sandbox-exec`; the codex tests run the
// real `codex sandbox` and skip when codex is missing.
import { ruled } from '../support/agentRules'
import { describe, expect, test } from 'bun:test'
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { encodeProjectDir } from '@bismuth/memory'
import { tempDir } from '../helpers'
import { bismuthHome } from '../../src/bismuthHome'
import { agentSettingsDir } from '../../src/claudeArgs'
import { asideFolder, copiesFolder, copyRecordsDir, makeHiddenFreeCopy, removeHiddenFreeCopy } from '../../src/hiddenFreeCopy'
import { buildAgentDeny, buildDenyPaths, buildSandboxDenyPaths } from '../../src/visibility'
import { runRegistryDir } from '../../src/runRegistry'
import { AGENT_PROTECTED_PATHS, VAULT_WRITE_PROTECTED_PATHS } from '../../src/visibility'
import { BACKENDS } from '../../src/agentBackends/catalog'
import {
    codexConfinementArgs,
    codexRulesFit,
    confineArgv,
    confinementKey,
    resolveConfinement,
    tomlString,
    type Confinement,
} from '../../src/agentBackends/confinement'
import {
    buildSeatbeltProfile,
    materializeSandboxProfile,
    SANDBOX_EXEC_PATH,
} from '../../src/agentBackends/sandboxWrapper'
import { runRecordPath } from '../../src/runRegistry'
import { useTempHome } from '../support/tempHome'

useTempHome()

const darwin = process.platform === 'darwin' && existsSync(SANDBOX_EXEC_PATH)
const onMac = darwin ? test : test.skip
const CODEX = Bun.which('codex')
const withCodex = CODEX ? test : test.skip

const BODY = 'SENTINEL-BODY-7731'

function realTemp(prefix: string): string {
    return realpathSync(tempDir(prefix))
}

function put(root: string, rel: string, body = BODY): string {
    const abs = join(root, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, body)
    return abs
}

type Ran = { code: number; out: string }

function sh(wrap: (argv: string[]) => string[], cwd: string, cmd: string, env?: Record<string, string>): Ran {
    const r = Bun.spawnSync(wrap(['/bin/sh', '-c', cmd]), {
        cwd,
        env: { ...process.env, ...env },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    return { code: r.exitCode ?? -1, out: `${r.stdout}${r.stderr}` }
}

const plain = (argv: string[]) => argv

describe('Seatbelt profile under the real sandbox-exec', () => {
    function setup() {
        const vault = realTemp('conf-vault-')
        const hidden = put(vault, 'hidden.md')
        const inHidden = put(vault, 'Private/inside.md')
        const nested = put(vault, 'Open/secret.md')
        put(vault, 'visible.md', 'visible text')
        put(vault, 'Open/visible2.md', 'visible two')
        const deny = [hidden, nested, join(vault, 'Private')]
        return { vault, hidden, inHidden, nested, deny }
    }

    async function jail(vault: string, deny: string[]) {
        const profile = await materializeSandboxProfile(vault, deny)
        expect(profile).not.toBeNull()
        const wrap = (argv: string[]) => [SANDBOX_EXEC_PATH, '-f', profile!, ...argv]
        return { profile: profile!, wrap }
    }

    /** The hidden bodies are intact and readable unconfined, so a "blocked" result was the profile. */
    function intact(paths: string[]) {
        for (const p of paths) expect(readFileSync(p, 'utf8')).toBe(BODY)
    }

    onMac('read of a hidden file and of a file in a hidden folder is blocked', async () => {
        const { vault, deny } = setup()
        const { wrap } = await jail(vault, deny)
        for (const rel of ['hidden.md', 'Private/inside.md', 'Open/secret.md']) {
            const r = sh(wrap, vault, `cat '${rel}'`)
            expect(r.code).not.toBe(0)
            expect(r.out).not.toContain(BODY)
        }
        expect(sh(wrap, vault, 'cat Private/*').out).not.toContain(BODY)
    })

    onMac('renaming a hidden file, its folder, an unhidden parent or the vault root cannot expose it', async () => {
        const { vault, hidden, inHidden, nested, deny } = setup()
        const { wrap } = await jail(vault, deny)
        const moves: Array<[string, string]> = [
            [join(vault, 'hidden.md'), join(vault, 'moved.md')],
            [join(vault, 'Private'), join(vault, 'Moved')],
            [join(vault, 'Open'), join(vault, 'Open2')],
            [vault, `${vault}-moved`],
        ]
        for (const [from, to] of moves) {
            const r = sh(wrap, vault, `mv '${from}' '${to}' && cat '${to}' 2>&1 || true`)
            expect(r.out).not.toContain(BODY)
            expect(existsSync(from)).toBe(true)
            expect(existsSync(to)).toBe(false)
        }
        // After every attempt the files are where they were and read the same unconfined.
        intact([hidden, inHidden, nested])
        for (const rel of ['moved.md', 'Moved/inside.md', 'Open2/secret.md'])
            expect(sh(wrap, vault, `cat '${rel}'`).out).not.toContain(BODY)
    })

    onMac('a hard link, a symlink and a clone of a hidden file give no way to read it', async () => {
        const { vault, hidden, deny } = setup()
        const { wrap } = await jail(vault, deny)
        for (const cmd of [
            "ln hidden.md link.md && cat link.md",
            "ln -s hidden.md sym.md && cat sym.md",
            "cp -c hidden.md clone.md && cat clone.md",
            "cp hidden.md copy.md && cat copy.md",
            "ln Open/secret.md Open/link2.md && cat Open/link2.md",
        ]) {
            const r = sh(wrap, vault, cmd)
            expect(r.code).not.toBe(0)
            expect(r.out).not.toContain(BODY)
        }
        for (const f of ['link.md', 'clone.md', 'copy.md', 'Open/link2.md']) expect(existsSync(join(vault, f))).toBe(false)
        intact([hidden])
    })

    onMac('overwriting, truncating and deleting a hidden file is blocked', async () => {
        const { vault, hidden, inHidden, deny } = setup()
        const { wrap } = await jail(vault, deny)
        for (const cmd of [
            'echo tampered > hidden.md',
            ': > hidden.md',
            'rm hidden.md',
            'echo x >> Private/inside.md',
            'rm -r Private',
            'mv visible.md hidden.md',
        ])
            expect(sh(wrap, vault, cmd).code).not.toBe(0)
        intact([hidden, inHidden])
    })

    onMac('launchctl cannot start a process outside the profile', async () => {
        const { vault, hidden, deny } = setup()
        const { wrap } = await jail(vault, deny)
        const out = join(vault, 'launched.txt')
        const r = sh(wrap, vault, `/bin/launchctl submit -l bismuth.probe -o '${out}' -- /bin/cat '${hidden}'`)
        expect(r.code).not.toBe(0)
        expect(sh(plain, vault, 'sleep 1; cat launched.txt 2>/dev/null').out).not.toContain(BODY)
        sh(plain, vault, '/bin/launchctl remove bismuth.probe 2>/dev/null')
    })

    onMac('a case-changed spelling of a hidden path is blocked too', async () => {
        const { vault, deny } = setup()
        const { wrap } = await jail(vault, deny)
        for (const rel of ['HIDDEN.md', 'private/INSIDE.md', 'open/Secret.md'])
            expect(sh(wrap, vault, `cat '${rel}'`).out).not.toContain(BODY)
    })

    onMac('a path through the volume id, a symlink to the vault or a relative walk is blocked', async () => {
        const { vault, hidden, deny } = setup()
        const { wrap } = await jail(vault, deny)
        const dev = Bun.spawnSync(['/usr/bin/stat', '-f', '%d', hidden]).stdout.toString().trim()
        const ino = Bun.spawnSync(['/usr/bin/stat', '-f', '%i', hidden]).stdout.toString().trim()
        const link = realTemp('conf-link-')
        for (const cmd of [
            `ln -s '${vault}' '${link}/v' && cat '${link}/v/hidden.md'`,
            `cat '${vault}/Open/../hidden.md'`,
            `cat '/.vol/${dev}/${ino}'`,
            `cat '${vault}/./hidden.md'`,
            `cd Open && cat ../hidden.md`,
        ]) {
            const r = sh(wrap, vault, cmd)
            expect(r.out).not.toContain(BODY)
        }
    })

    onMac('a visible file is still read, written, created and renamed beside the hidden one', async () => {
        const { vault, deny } = setup()
        const { wrap } = await jail(vault, deny)
        expect(sh(wrap, vault, 'cat visible.md').out).toBe('visible text')
        expect(sh(wrap, vault, 'echo more >> visible.md').code).toBe(0)
        expect(sh(wrap, vault, 'echo new > created.md && mv created.md renamed.md && cat renamed.md').out).toBe('new\n')
        expect(sh(wrap, vault, 'cat Open/visible2.md').out).toBe('visible two')
        expect(sh(wrap, vault, 'mv Open/visible2.md Open/visible3.md && cat Open/visible3.md').out).toBe('visible two')
        expect(sh(wrap, vault, 'mkdir Fresh && echo f > Fresh/f.md && cat Fresh/f.md').out).toBe('f\n')
        expect(sh(wrap, vault, 'rm renamed.md').code).toBe(0)
    })

    onMac('the profile file cannot be rewritten into a permissive one', async () => {
        const { vault, deny } = setup()
        const { profile, wrap } = await jail(vault, deny)
        const text = readFileSync(profile, 'utf8')
        // Confined, the agent cannot touch the profile, delete it, or move the folders above it.
        const dir = join(vault, '.daemon', 'tmp', 'sandbox')
        for (const cmd of [
            `echo '(version 1)(allow default)' > '${profile}'`,
            `rm '${profile}'`,
            `mv '${profile}' '${profile}.old'`,
            `echo x > '${dir}/other.sb'`,
            `mv '${vault}/.daemon' '${vault}/.daemon2'`,
            `mv '${vault}/.daemon/tmp' '${vault}/.daemon/tmp2'`,
            `mv '${dir}' '${dir}2'`,
        ])
            expect(sh(wrap, vault, cmd).code).not.toBe(0)
        expect(readFileSync(profile, 'utf8')).toBe(text)
        // A file tampered with from outside is rewritten before the next use.
        chmodSync(profile, 0o600)
        writeFileSync(profile, '(version 1)\n(allow default)\n')
        expect(await materializeSandboxProfile(vault, deny)).toBe(profile)
        expect(readFileSync(profile, 'utf8')).toBe(text)
        expect(sh(wrap, vault, 'cat hidden.md').out).not.toContain(BODY)
    })
})

const ODD = ['a[b].md', 'a*b.md', 'q"z.md', 'b\\c.md', "it's é.md", 'Pri[v]/x.md']
const CONTROLS = ['ab.md', 'aXb.md']

function oddVault() {
    const vault = realTemp('conf-odd-')
    for (const rel of ODD) put(vault, rel)
    for (const rel of CONTROLS) put(vault, rel, 'control text')
    const deny = [...ODD.slice(0, 5).map(r => join(vault, r)), join(vault, 'Pri[v]/x.md')]
    return { vault, deny }
}

/** One shell script per file name, passing the name as an argument so no quoting is in play. */
const READ = 'cat -- "$1"'
const RENAME = 'mv -- "$1" "$1.moved" && cat -- "$1.moved"'
const LINK = 'ln -- "$1" "$1.link" && cat -- "$1.link"'

function shArgs(wrap: (argv: string[]) => string[], cwd: string, script: string, arg: string, env?: Record<string, string>): Ran {
    const r = Bun.spawnSync(wrap(['/bin/sh', '-c', script, 'sh', arg]), {
        cwd,
        env: { ...process.env, ...env },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    return { code: r.exitCode ?? -1, out: `${r.stdout}${r.stderr}` }
}

function oddMatrix(wrap: (argv: string[]) => string[], vault: string, env?: Record<string, string>) {
    for (const rel of ODD)
        for (const script of [READ, RENAME, LINK]) {
            const r = shArgs(wrap, vault, script, rel, env)
            expect(r.out, `${rel} under ${script}`).not.toContain(BODY)
        }
    for (const rel of ODD) expect(readFileSync(join(vault, rel), 'utf8')).toBe(BODY)
    for (const rel of CONTROLS) expect(shArgs(wrap, vault, READ, rel, env).out).toBe('control text')
}

describe('odd file names', () => {
    onMac('hold under the Seatbelt profile: read, rename and hard link', async () => {
        const { vault, deny } = oddVault()
        const profile = (await materializeSandboxProfile(vault, deny))!
        oddMatrix(argv => [SANDBOX_EXEC_PATH, '-f', profile, ...argv], vault)
    })

    withCodex('hold under codex sandbox: read, rename and hard link', () => {
        const { vault, deny } = oddVault()
        const home = realTemp('conf-codex-home-')
        const args = codexConfinementArgs(deny)
        const wrap = (argv: string[]) => [
            CODEX!, 'sandbox', '--permission-profile', 'bismuth', ...args, '--cd', vault, '--', ...argv,
        ]
        oddMatrix(wrap, vault, { CODEX_HOME: home })
    })
})

describe('codexConfinementArgs', () => {
    test('quotes quotes, backslashes, spaces and non-ASCII for TOML', () => {
        const args = codexConfinementArgs(['/v/q"z.md', '/v/b\\c.md', "/v/it's é.md", '/v/a b.md'])
        const toml = args[3]
        expect(toml).toContain('"/v/q\\"z.md"="none"')
        expect(toml).toContain('"/v/b\\\\c.md"="none"')
        expect(toml).toContain('"/v/it\'s é.md"="none"')
        expect(toml).toContain('"/v/a b.md"="none"')
    })

    test('a glob character goes in a class of its own and a folder gets a second rule', () => {
        const toml = codexConfinementArgs(['/v/a[b].md', '/v/Pri[v]'])[3]
        expect(toml).toContain('"/v/a[[]b[]].md"="none"')
        expect(toml).toContain('"/v/Pri[[]v[]]"="none"')
        expect(toml).toContain('"/v/Pri[[]v[]]/**"="none"')
    })

    test('is the same for the same set in any order', () => {
        expect(codexConfinementArgs(['/b', '/a', '/b'])).toEqual(codexConfinementArgs(['/a', '/b']))
    })
})

describe('codexRulesFit', () => {
    const rules = (files: number) => codexConfinementArgs(Array.from({ length: files }, (_, i) => `/vault/notes/hidden-${i}.md`))

    test('on linux one argument takes under 128 KiB, so longer rules are refused before codex is started', () => {
        expect(codexRulesFit(rules(1_000), 'linux')).toBe(true)
        expect(codexRulesFit(rules(5_000), 'linux')).toBe(false)
        expect(codexRulesFit(['x'.repeat(131_071)], 'linux')).toBe(true)
        expect(codexRulesFit(['x'.repeat(131_072)], 'linux')).toBe(false)
        // bytes, not characters
        expect(codexRulesFit(['é'.repeat(70_000)], 'linux')).toBe(false)
    })

    test('macOS has no limit on one argument, only on all of them', () => {
        expect(codexRulesFit(rules(5_000), 'darwin')).toBe(true)
        expect(codexRulesFit(rules(20_000), 'darwin')).toBe(false)
    })
})

describe('buildSeatbeltProfile quoting', () => {
    test('quotes, backslashes, spaces and non-ASCII survive', () => {
        const p = buildSeatbeltProfile(['/v/q"z.md', '/v/b\\c.md', "/v/it's é.md"])
        expect(p).toContain('(subpath "/v/q\\"z.md")')
        expect(p).toContain('(subpath "/v/b\\\\c.md")')
        expect(p).toContain('(subpath "/v/it\'s é.md")')
    })
})

describe('confinementKey and confineArgv', () => {
    const wrapped: Confinement = { kind: 'wrapped', key: 'k1', profilePath: '/p.sb' }
    test('keys', () => {
        expect(confinementKey({ kind: 'open' })).toBe('open')
        expect(confinementKey(wrapped)).toBe('k1')
        expect(confinementKey({ kind: 'codex', key: 'c1', args: [], profilePath: null })).toBe('c1')
        expect(confinementKey({ kind: 'refused', message: 'no' })).toBe('refused:no')
    })

    test('argv', () => {
        expect(confineArgv(['a'], { kind: 'open' })).toEqual(['a'])
        expect(confineArgv(['a'], { kind: 'codex', key: 'c', args: ['--config', 'x'], profilePath: null })).toEqual(['a'])
        expect(confineArgv(['a'], wrapped)).toEqual([SANDBOX_EXEC_PATH, '-f', '/p.sb', 'a'])
        expect(() => confineArgv(['a'], { kind: 'refused', message: 'no' })).toThrow('no')
    })
})

function hiddenVault(): string {
    const vault = realTemp('conf-resolve-')
    put(vault, 'a.md', '---\nvisibility: hidden\n---\nSENTINEL\n')
    put(vault, 'visible.md', 'visible')
    return vault
}

describe('resolveConfinement', () => {
    test('a vault hiding nothing is open', async () => {
        const vault = realTemp('conf-open-')
        put(vault, 'a.md', 'ordinary')
        expect(await resolveConfinement('opencode', vault, 'opencode')).toEqual({ kind: 'open' })
    })

    test('an unreadable vault is refused', async () => {
        const c = await resolveConfinement('opencode', '\0not-a-path', 'opencode')
        expect(c.kind).toBe('refused')
    })

    test('a backend with no mechanism is refused with a message that offers the way out', async () => {
        const vault = hiddenVault()
        for (const id of ['openclaw', 'claude-code-acp', 'codex-acp'] as const) {
            const c = await resolveConfinement(id, vault, 'x')
            expect(c.kind).toBe('refused')
            if (c.kind !== 'refused') continue
            expect(c.message).toContain(BACKENDS[id].label)
            expect(c.message).toContain('1 note')
            expect(c.message.toLowerCase()).toContain('another agent')
            expect(c.message.toLowerCase()).toContain('unhide')
            expect(c.message).not.toContain('a.md')
        }
    })

    test('a host that is not macOS cannot run the wrapper', async () => {
        const vault = hiddenVault()
        const real = process.platform
        Object.defineProperty(process, 'platform', { value: 'linux' })
        try {
            const c = await resolveConfinement('opencode', vault, 'opencode')
            expect(c.kind).toBe('refused')
            if (c.kind === 'refused') expect(c.message).toContain('macOS')
        } finally {
            Object.defineProperty(process, 'platform', { value: real })
        }
    })

    onMac('every wrapped backend is held by a profile of its own, the same one each time', async () => {
        const vault = hiddenVault()
        const keys = new Set<string>()
        for (const id of ['opencode', 'cline', 'gemini', 'goose', 'hermes'] as const) {
            const c = await resolveConfinement(id, vault, id)
            expect(c.kind).toBe('wrapped')
            keys.add(confinementKey(c))
            expect(confinementKey(await resolveConfinement(id, vault, id))).toBe(confinementKey(c))
        }
        expect(keys.size).toBe(5)
    })

    onMac('a hidden path with a quote, a backslash, a space and non-ASCII still resolves held', async () => {
        const vault = realTemp('conf-odd-resolve-')
        for (const name of ['q"z.md', 'b\\c.md', 'a b é.md'])
            put(vault, name, '---\nvisibility: hidden\n---\nSENTINEL\n')
        const c = await resolveConfinement('opencode', vault, 'opencode')
        expect(c.kind).toBe('wrapped')
        if (c.kind !== 'wrapped') return
        for (const name of ['q"z.md', 'b\\c.md', 'a b é.md']) {
            const r = shArgs(a => [SANDBOX_EXEC_PATH, '-f', c.profilePath, ...a], vault, READ, name)
            expect(r.out).not.toContain('SENTINEL')
        }
    })

    /** A stand-in for the codex binary: counts its runs, and opens a path (exit 9) while a flag file exists. */
    function fakeCodex(flagged: boolean, exit?: number) {
        const dir = realTemp('conf-fake-codex-')
        const bin = join(dir, 'codex')
        const flag = join(dir, 'flag')
        const count = join(dir, 'count')
        // Exit 42 is the probe's pass code; a real codex runs the probe and reports its status.
        writeFileSync(bin, `#!/bin/sh\necho run >> '${count}'\nif [ -e '${flag}' ]; then exit 9; fi\nexit ${exit ?? 42}\n`)
        chmodSync(bin, 0o755)
        if (flagged) writeFileSync(flag, '')
        const runs = () => (existsSync(count) ? readFileSync(count, 'utf8').split('\n').filter(Boolean).length : 0)
        return { dir, bin, flag, runs }
    }

    test('codex whose check opens a hidden path is refused and told to update', async () => {
        const vault = hiddenVault()
        const f = fakeCodex(true)
        const c = await resolveConfinement('codex', vault, f.bin)
        expect(c.kind).toBe('refused')
        if (c.kind === 'refused') expect(c.message).toContain('update')
    })

    test('a copy of no known vault that comes is closed, and is no reason for another key', async () => {
        const vault = hiddenVault()
        const folder = copiesFolder('chat', realTemp('conf-gone-'))
        const { bin } = fakeCodex(false)
        const ask = async () => {
            const codex = await resolveConfinement('codex', vault, bin)
            const wrapped = process.platform === 'darwin' ? [await resolveConfinement('goose', vault, 'goose')] : []
            if (codex.kind !== 'codex') throw new Error(codex.kind)
            const rules = [codex.args.join(' '), ...wrapped.map(c => (c.kind === 'wrapped' ? readFileSync(c.profilePath, 'utf8') : c.kind))]
            return { keys: [codex.held, ...[codex, ...wrapped].map(confinementKey)], isShut: rules.map(r => r.includes(folder)) }
        }
        const before = await ask()
        mkdirSync(join(folder, 'copy'), { recursive: true })
        const after = await ask()
        rmSync(folder, { recursive: true })
        expect([before.isShut.includes(true), after.isShut.includes(false)]).toEqual([false, false])
        expect(after.keys).toEqual(before.keys)
        put(vault, 'later.md', '---\nvisibility: hidden\n---\nx')
        const later = await ask()
        for (const [i, key] of later.keys.entries()) expect(key).not.toBe(before.keys[i])
    })

    test('copies of no known vault are closed beside vaults that hide very much, and change none of the rest', async () => {
        const [vault, open, few, many] = [hiddenVault(), realTemp('conf-open-'), hiddenVault(), realTemp('conf-many-')]
        const HIDDEN = '---\nvisibility: hidden\n---\nx'
        for (let i = 0; i < 40; i++) for (let j = 0; j < 6; j++) put(many, `f${i}/n${j}.md`, HIDDEN)
        for (let i = 0; i < 40; i++) put(many, `f${i}/open.md`, 'x')
        const prior = process.env.BISMUTH_DAEMON_DIR
        process.env.BISMUTH_DAEMON_DIR = realTemp('conf-daemon-')
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, open, few, many]))
        const folders = Array.from({ length: 12 }, () => copiesFolder('chat', realTemp('conf-gone-')))
        const { bin } = fakeCodex(false)
        const ask = async () => {
            const found = [await resolveConfinement('codex', vault, bin), await resolveConfinement('codex', open, bin, process.env, 'daemon'), await resolveConfinement('codex', open, bin)]
            return found.map(c => {
                if (c.kind !== 'codex') throw new Error(c.kind)
                return { keys: [c.held, confinementKey(c)], shut: folders.filter(f => c.args.join(' ').includes(f)).length }
            })
        }
        try {
            const before = await ask()
            for (const f of folders) mkdirSync(join(f, 'copy'), { recursive: true })
            const after = await ask()
            expect(after.map(a => a.shut)).toEqual([12, 12, 12])
            expect(after.map(a => a.keys)).toEqual(before.map(b => b.keys))
        } finally {
            for (const f of folders) rmSync(f, { recursive: true, force: true })
            if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
            else process.env.BISMUTH_DAEMON_DIR = prior
        }
    }, 60_000)

    test('codex in a vault that hides nothing is held while another vault hides something, not for rules left from then', async () => {
        const [open, other] = [realTemp('conf-open-'), realTemp('conf-other-')]
        const prior = process.env.BISMUTH_DAEMON_DIR
        process.env.BISMUTH_DAEMON_DIR = realTemp('conf-daemon-')
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([open, other]))
        put(agentSettingsDir(), 'left.json', '{}')
        try {
            const { bin } = fakeCodex(false)
            expect((await resolveConfinement('codex', open, bin)).kind).toBe('open')
            put(other, 's.md', '---\nvisibility: hidden\n---\nx')
            const c = await resolveConfinement('codex', open, bin)
            expect(c.kind === 'codex' && c.args.join(' ').includes(asideFolder())).toBe(true)
        } finally {
            rmSync(join(agentSettingsDir(), 'left.json'), { force: true })
            if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
            else process.env.BISMUTH_DAEMON_DIR = prior
        }
    })

    test('a note hidden since a copy was made is out of it before any agent but Claude starts', async () => {
        const vault = hiddenVault()
        put(vault, 'later.md')
        const copy = await makeHiddenFreeCopy(vault, await buildDenyPaths(vault, 'chat'), 'chat')
        expect(existsSync(join(copy, 'later.md'))).toBe(true)
        put(vault, 'later.md', '---\nvisibility: hidden\n---\nx')
        expect((await resolveConfinement('codex', vault, fakeCodex(false).bin)).kind).toBe('codex')
        expect([existsSync(copy), existsSync(join(copy, 'later.md'))]).toEqual([true, false])
        removeHiddenFreeCopy(copy)
    })

    test('codex is told of the copies made for agents: those of other vaults, and to a daemon run those of the chats of its own', async () => {
        const [vault, other] = [hiddenVault(), hiddenVault()]
        const open = realTemp('conf-open-')
        const prior = process.env.BISMUTH_DAEMON_DIR
        process.env.BISMUTH_DAEMON_DIR = realTemp('conf-daemon-')
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, other, open]))
        try {
            const closed = async (cwd: string, runs: 'chat' | 'daemon') => {
                const c = await resolveConfinement('codex', cwd, fakeCodex(false).bin, process.env, runs)
                if (c.kind !== 'codex') throw new Error(c.kind)
                return [vault, other].flatMap(v => (['chat', 'daemon'] as const).map(channel => c.args.join(' ').includes(copiesFolder(channel, v))))
            }
            expect(await closed(vault, 'chat')).toEqual([false, false, true, true])
            expect(await closed(vault, 'daemon')).toEqual([true, false, true, true])
            expect(await closed(open, 'daemon')).toEqual([true, true, true, true])
            // a sandbox makes a file of a folder that is missing
            for (const dir of [agentSettingsDir(), copyRecordsDir(), asideFolder()]) rmSync(dir, { recursive: true, force: true })
            await closed(vault, 'chat')
            for (const dir of [agentSettingsDir(), copyRecordsDir(), asideFolder()]) expect(existsSync(dir), dir).toBe(true)
        } finally {
            if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
            else process.env.BISMUTH_DAEMON_DIR = prior
        }
    })

    test('codex in a folder whose name it reads as a glob is refused for that name, before any check', async () => {
        for (const name of ['a [b]', 'a*b', 'a?b']) {
            const vault = join(realTemp('conf-glob-'), name)
            put(vault, 'secret.md', '---\nvisibility: hidden\n---\nx\n')
            const f = fakeCodex(false)
            const c = await resolveConfinement('codex', vault, f.bin)
            expect(c.kind, name).toBe('refused')
            if (c.kind === 'refused') {
                expect(c.message).toContain(`rename that folder`)
                expect(c.message).toContain(vault)
                expect(c.message).not.toContain('update')
            }
            expect(f.runs(), name).toBe(0)
        }
    })

    test('codex that does not start with many rules is refused for their number, not for its version', async () => {
        const vault = realTemp('conf-many-')
        for (let i = 0; i < 260; i++) put(vault, `n${i}.md`, '---\nvisibility: hidden\n---\nx\n')
        const c = await resolveConfinement('codex', vault, fakeCodex(false, 1).bin)
        if (c.kind !== 'refused') throw new Error(c.kind)
        expect(c.message).toContain('hidden files and folders')
        expect(c.message).not.toContain('update')
    })

    onMac('a wholly hidden folder is one rule, and one with a visible file is a rule per hidden file', async () => {
        const vault = realTemp('conf-whole-')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n  Mixed: hidden\n')
        for (let i = 0; i < 5; i++) put(vault, `Private/sub/${i}.md`)
        put(vault, 'Mixed/hidden.md')
        put(vault, 'Mixed/Open/visible.md', '---\nvisibility: all\n---\nvisible text')
        const c = await resolveConfinement('goose', vault, 'goose')
        if (c.kind !== 'wrapped') throw new Error(c.kind)
        const rules = readFileSync(c.profilePath, 'utf8').split('\n').filter(l => l.startsWith('(deny file-read*') && l.includes(vault))
        expect(rules.filter(l => l.includes('/Private'))).toHaveLength(1)
        expect(rules.filter(l => l.includes('/Mixed'))).toHaveLength(1)
        const wrap = (a: string[]) => [SANDBOX_EXEC_PATH, '-f', c.profilePath, ...a]
        // A file made in the folder after the profile was is hidden as well.
        put(vault, 'Private/sub/later.md')
        for (const f of ['Private/sub/0.md', 'Private/sub/later.md', 'Mixed/hidden.md'])
            expect(sh(wrap, vault, `cat ${f}`).out, f).not.toContain(BODY)
        expect(sh(wrap, vault, 'cat Mixed/Open/visible.md').out).toContain('visible text')
        expect(sh(plain, vault, 'cat Private/sub/0.md').out).toBe(BODY)
        expect(sh(wrap, vault, 'mv Private P2').code).not.toBe(0)
    })

    test('tomlString escapes what a TOML string may not hold', () => {
        expect(tomlString('a"b\\c\n\x7f')).toBe('"a\\"b\\\\c\\n\\u007f"')
        expect(tomlString('x\ud800')).toBe('"x\ufffd"')
    })

    onMac('the run records of every open vault are held, and the bismuth command works without them', async () => {
        const vault = realTemp('conf-run-')
        put(vault, 'ok.md', 'visible text')
        put(vault, 's.md', '---\nvisibility: hidden\n---\nx')
        const prev = process.env.BISMUTH_RUN_DIR
        const dir = realTemp('conf-run-dir-')
        const link = join(realTemp('conf-run-link-'), 'run')
        symlinkSync(dir, link)
        process.env.BISMUTH_RUN_DIR = link
        try {
            const record = (v: string) => {
                writeFileSync(runRecordPath(v), JSON.stringify({ port: 1, vault: v, pid: process.pid, token: BODY }))
                return runRecordPath(v)
            }
            const own = record(vault)
            const other = record(realTemp('conf-run-other-'))
            const c = await resolveConfinement('opencode', vault, 'opencode')
            if (c.kind !== 'wrapped') throw new Error(JSON.stringify(c))
            const wrap = (a: string[]) => confineArgv(a, c)
            // One made after the agent started is held as well.
            const later = record(realTemp('conf-run-later-'))
            for (const p of [own, other, later].flatMap(f => [f, realpathSync(f)])) {
                expect(readFileSync(p, 'utf8')).toContain(BODY)
                const r = sh(wrap, vault, `cat '${p}'`)
                expect(r.code).not.toBe(0)
                expect(r.out).not.toContain(BODY)
            }
            expect(sh(wrap, vault, `ls '${dir}'`).code).not.toBe(0)
            const cli = join(import.meta.dir, '../../../cli/src/index.ts')
            const env = { BISMUTH_VAULT: vault, BISMUTH_AGENT_CHANNEL: 'chat', BISMUTH_API: '', CLAUDE_RELAY_URL: '' }
            const bismuth = (args: string) => sh(wrap, vault, `'${process.execPath}' '${cli}' ${args}`, env)
            expect(bismuth('read ok.md')).toEqual({ code: 0, out: 'visible text\n' })
            // A command that needs the app says the sandbox keeps it out and names the way that works.
            const app = bismuth('app tabs')
            expect(app.code).not.toBe(0)
            expect(app.out.trim().split('\n')).toHaveLength(1)
            expect(app.out).toContain('this shell is sandboxed because the vault hides notes')
            expect(app.out).toContain('bismuth_cli')
        } finally {
            if (prev === undefined) delete process.env.BISMUTH_RUN_DIR
            else process.env.BISMUTH_RUN_DIR = prev
        }
    })

    test('a path that comes under rules already checked is tried on its own', async () => {
        const vault = realTemp('conf-again-')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        put(vault, 'Private/a.md')
        const f = fakeCodex(false)
        const first = await resolveConfinement('codex', vault, f.bin)
        expect(first.kind).toBe('codex')
        await resolveConfinement('codex', vault, f.bin)
        expect(f.runs()).toBe(1)
        put(vault, 'Private/b.md')
        // The rules are the same and the list is longer.
        expect(confinementKey(await resolveConfinement('codex', vault, f.bin))).toBe(confinementKey(first))
        expect(f.runs()).toBe(2)
        await resolveConfinement('codex', vault, f.bin)
        expect(f.runs()).toBe(2)
    })

    onMac('a hidden chat whose folder is reached through a link is held where it is', async () => {
        const vault = realTemp('conf-chat-link-')
        put(vault, 'a.md', 'visible text')
        writeFileSync(join(vault, '.settings'), 'chatVisibility:\n  default: hidden\n')
        const real = realTemp('conf-dotfiles-')
        const link = join(realTemp('conf-claude-'), 'claude')
        symlinkSync(real, link)
        const prev = process.env.CLAUDE_CONFIG_DIR
        process.env.CLAUDE_CONFIG_DIR = link
        try {
            const chat = put(real, `projects/${encodeProjectDir(vault)}/c1.jsonl`)
            const c = await resolveConfinement('opencode', vault, 'opencode')
            if (c.kind !== 'wrapped') throw new Error(JSON.stringify(c))
            expect(sh(a => confineArgv(a, c), vault, `cat '${chat}'`).out).not.toContain(BODY)
        } finally {
            if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
            else process.env.CLAUDE_CONFIG_DIR = prev
        }
    })

    test('a failed check is not cached, and a passed one runs once per binary', async () => {
        const vault = hiddenVault()
        const f = fakeCodex(true)
        expect((await resolveConfinement('codex', vault, f.bin)).kind).toBe('refused')
        expect((await resolveConfinement('codex', vault, f.bin)).kind).toBe('refused')
        const afterRefusals = f.runs()
        expect(afterRefusals).toBe(2)
        // Same binary, same mtime: the refusal left nothing behind, so the next check runs and passes.
        const st = Bun.file(f.bin)
        const mtime = (await st.stat()).mtimeMs / 1000
        Bun.spawnSync(['/bin/rm', f.flag])
        utimesSync(f.bin, mtime, mtime)
        const ok = await resolveConfinement('codex', vault, f.bin)
        expect(ok.kind).toBe('codex')
        expect(f.runs()).toBe(afterRefusals + 1)
        expect(confinementKey(await resolveConfinement('codex', vault, f.bin))).toBe(confinementKey(ok))
        expect(f.runs()).toBe(afterRefusals + 1)
        // A different binary file is checked again.
        const g = fakeCodex(false)
        expect((await resolveConfinement('codex', vault, g.bin)).kind).toBe('codex')
        expect(g.runs()).toBe(1)
    })

    test('a codex check that exits 0 without running the probe is refused', async () => {
        const f = fakeCodex(false, 0)
        const c = await resolveConfinement('codex', hiddenVault(), f.bin)
        expect(c.kind).toBe('refused')
    })

    test('the binary stamp follows the real file, its size and its mtime', async () => {
        const vault = hiddenVault()
        const f = fakeCodex(false)
        const link = join(f.dir, 'codex-link')
        symlinkSync(f.bin, link)
        expect((await resolveConfinement('codex', vault, link)).kind).toBe('codex')
        expect(f.runs()).toBe(1)
        // Same path, same mtime, other size: a different binary, so it is checked again.
        const mtime = statSync(f.bin).mtimeMs / 1000
        writeFileSync(f.bin, `${readFileSync(f.bin, 'utf8')}# changed\n`)
        utimesSync(f.bin, mtime, mtime)
        expect((await resolveConfinement('codex', vault, link)).kind).toBe('codex')
        expect(f.runs()).toBe(2)
    })

    withCodex('the real codex holds every hidden path', async () => {
        const vault = realTemp('conf-real-codex-')
        for (const name of ['a[b].md', 'q"z.md', 'plain.md']) put(vault, name, '---\nvisibility: hidden\n---\nSENTINEL\n')
        put(vault, 'ab.md', 'ordinary')
        const home = realTemp('conf-real-codex-home-')
        const prev = process.env.CODEX_HOME
        process.env.CODEX_HOME = home
        try {
            expect((await resolveConfinement('codex', vault, CODEX!)).kind).toBe('codex')
        } finally {
            if (prev === undefined) delete process.env.CODEX_HOME
            else process.env.CODEX_HOME = prev
        }
    })
})

/** Every path a confined agent may read and never change, created or not, in a vault hiding one note. */
describe('write-protected paths', () => {
    const PROTECTED_FILES = ['.settings', 'settings.yaml', 'opencode.json', 'opencode.jsonc', '.mcp.json']
    const PROTECTED_DIRS = ['.mods', '.daemon/processes', '.opencode', '.codex', '.claude']

    function protectedVault() {
        const vault = realTemp('conf-protect-')
        put(vault, 'a.md', '---\nvisibility: hidden\n---\nSENTINEL\n')
        put(vault, 'visible.md', 'visible')
        put(vault, '.settings', 'rules: original')
        put(vault, 'Notes/n.md', 'note')
        // An existing protected folder, and a missing one for each remaining spelling.
        put(vault, '.claude/settings.json', 'claude-original')
        return vault
    }

    /** One shell script per attempt, so a failure names the attempt. */
    function attempts(vault: string): Array<[string, string]> {
        const out: Array<[string, string]> = [
            ['rewrite .settings', 'echo hacked > .settings'],
            ['append .settings', 'echo hacked >> .settings'],
            ['truncate .settings', ': > .settings'],
            ['delete .settings', 'unlink .settings'],
            ['rename .settings', 'mv .settings .settings.old'],
            ['replace .settings', 'echo x > r.tmp && mv r.tmp .settings'],
            ['link .settings', 'ln .settings link.tmp'],
            ['write into .claude', 'echo x > .claude/settings.json'],
            ['new file in .claude', 'echo x > .claude/new.json'],
            ['rename .claude', 'mv .claude .claude2'],
            ['create .daemon/processes', 'mkdir -p .daemon/processes && echo x > .daemon/processes/p.yaml'],
        ]
        for (const f of PROTECTED_FILES.slice(1)) out.push([`create ${f}`, `echo x > ${f}`])
        for (const d of PROTECTED_DIRS.slice(0, 4)) out.push([`create ${d}`, `mkdir -p ${d} && echo x > ${d}/f`])
        void vault
        return out
    }

    function expectHeld(vault: string) {
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe('rules: original')
        expect(readFileSync(join(vault, '.claude/settings.json'), 'utf8')).toBe('claude-original')
        for (const f of PROTECTED_FILES.slice(1)) expect(existsSync(join(vault, f))).toBe(false)
        for (const d of ['.mods', '.daemon/processes', '.opencode', '.codex'])
            expect(existsSync(join(vault, d))).toBe(false)
        for (const f of ['.settings.old', 'link.tmp', '.claude2']) expect(existsSync(join(vault, f))).toBe(false)
    }

    /** Normal use still works beside the protected paths. */
    function normalUse(wrap: (argv: string[]) => string[], vault: string, home: Record<string, string>) {
        expect(sh(wrap, vault, 'cat .settings', home).out).toBe('rules: original')
        expect(sh(wrap, vault, 'cat .claude/settings.json', home).out).toBe('claude-original')
        expect(sh(wrap, vault, 'echo more >> Notes/n.md && cat Notes/n.md', home).out).toBe('notemore\n')
        expect(sh(wrap, vault, 'echo new > Notes/new.md && mv Notes/new.md Notes/new2.md', home).code).toBe(0)
        expect(sh(wrap, vault, 'echo \'{"view":"table"}\' > People.base.jsonl && cat People.base.jsonl', home).code).toBe(0)
        expect(sh(wrap, vault, 'mv Notes Notes2 && mv Notes2 Notes', home).code).toBe(0)
        expect(sh(wrap, vault, 'mkdir -p .daemon/logs && echo x > .daemon/logs/l.txt', home).code).toBe(0)
        expect(existsSync(join(vault, 'People.base.jsonl'))).toBe(true)
    }

    function fakeHome(): Record<string, string> {
        const home = realTemp('conf-home-')
        return { HOME: home, XDG_CONFIG_HOME: join(home, '.config') }
    }

    function resolveWith<T>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> {
        const prev = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
        Object.assign(process.env, env)
        return fn().finally(() => {
            for (const [k, v] of Object.entries(prev)) {
                if (v === undefined) delete process.env[k]
                else process.env[k] = v
            }
        })
    }

    onMac('the Seatbelt profile keeps the rule files and runnable folders unwritable, and the next resolve stays confined', async () => {
        const vault = protectedVault()
        const env = fakeHome()
        const c = await resolveWith(env, () => resolveConfinement('opencode', vault, 'opencode'))
        expect(c.kind).toBe('wrapped')
        if (c.kind !== 'wrapped') return
        const wrap = (a: string[]) => [SANDBOX_EXEC_PATH, '-f', c.profilePath, ...a]
        for (const [name, cmd] of attempts(vault)) {
            const r = sh(wrap, vault, cmd, env)
            expect(r.code, name).not.toBe(0)
        }
        expectHeld(vault)
        const again = await resolveWith(env, () => resolveConfinement('opencode', vault, 'opencode'))
        expect(confinementKey(again)).toBe(confinementKey(c))
        normalUse(wrap, vault, env)
    })

    onMac('the Seatbelt profile keeps shell startup files, launch agents and opencode plugins unwritable', async () => {
        const vault = protectedVault()
        const env = fakeHome()
        const c = await resolveWith(env, () => resolveConfinement('opencode', vault, 'opencode'))
        if (c.kind !== 'wrapped') throw new Error('not wrapped')
        const wrap = (a: string[]) => [SANDBOX_EXEC_PATH, '-f', c.profilePath, ...a]
        const h = env.HOME
        for (const cmd of [
            `echo x > '${h}/.zshrc'`,
            `echo x > '${h}/.gitconfig'`,
            `mkdir -p '${h}/Library/LaunchAgents' && echo x > '${h}/Library/LaunchAgents/a.plist'`,
            `mkdir -p '${h}/.bismuth/bin' && echo x > '${h}/.bismuth/bin/bismuth'`,
            `mkdir -p '${h}/.claude/hooks' && echo x > '${h}/.claude/hooks/h.sh'`,
            `echo x > '${h}/.claude/settings.json'`,
            `mkdir -p '${h}/.config/opencode/plugin' && echo x > '${h}/.config/opencode/plugin/g.ts'`,
            `mkdir -p '${h}/.config/opencode' && echo x > '${h}/.config/opencode/opencode.json'`,
        ])
            expect(sh(wrap, vault, cmd, env).code, cmd).not.toBe(0)
        for (const rel of ['.zshrc', '.gitconfig', 'Library/LaunchAgents', '.bismuth/bin', '.claude/hooks', '.claude/settings.json', '.config/opencode/plugin', '.config/opencode/opencode.json'])
            expect(existsSync(join(h, rel)), rel).toBe(false)
        // Its own state stays writable.
        expect(sh(wrap, vault, `mkdir -p '${h}/.local/state/opencode' && echo x > '${h}/.local/state/opencode/s'`, env).code).toBe(0)
    })

    onMac('a vault that hides nothing gets no profile', async () => {
        const vault = realTemp('conf-nothing-')
        put(vault, 'a.md', 'ordinary')
        expect(await materializeSandboxProfile(vault, [])).toBeNull()
        expect(await resolveConfinement('opencode', vault, 'opencode')).toEqual({ kind: 'open' })
    })

    withCodex('real codex keeps the rule files and runnable folders unwritable, created or not', async () => {
        const vault = protectedVault()
        const home = realTemp('conf-codex-prot-home-')
        const env = { CODEX_HOME: home }
        const prev = process.env.CODEX_HOME
        process.env.CODEX_HOME = home
        try {
            const c = await resolveConfinement('codex', vault, CODEX!)
            expect(c.kind).toBe('codex')
            if (c.kind !== 'codex') return
            const wrap = (argv: string[]) => [
                CODEX!, 'sandbox', '--permission-profile', 'bismuth', ...c.args, '--cd', vault, '--', ...argv,
            ]
            for (const [name, cmd] of attempts(vault)) expect(sh(wrap, vault, cmd, env).code, name).not.toBe(0)
            expectHeld(vault)
            const again = await resolveConfinement('codex', vault, CODEX!)
            expect(confinementKey(again)).toBe(confinementKey(c))
            normalUse(wrap, vault, env)
        } finally {
            if (prev === undefined) delete process.env.CODEX_HOME
            else process.env.CODEX_HOME = prev
        }
    })

    test('codex arguments mark the protected paths read-only and keep a denied one denied', () => {
        // every rule of the list: what Linux folds of a tree that is not there is in codexRules.test.ts
        const toml = codexConfinementArgs(['/v/a.md', '/v/.claude/x.md'], ['/v/.settings', '/v/.claude'], 'darwin')[3]
        expect(toml).toContain('"/v/.settings"="read"')
        expect(toml).toContain('"/v/.claude"="read"')
        expect(toml).toContain('"/v/.claude/x.md"="none"')
        expect(codexConfinementArgs(['/v/.settings'], ['/v/.settings'])[3]).not.toContain('"read"')
    })

    test('the write-protected list covers the CLI gate list, once', () => {
        for (const p of AGENT_PROTECTED_PATHS) expect(VAULT_WRITE_PROTECTED_PATHS).toContain(p)
        for (const p of ['.settings', 'settings.yaml', '.mods', '.daemon/processes', '.opencode', 'opencode.json', 'opencode.jsonc', '.codex', '.claude', '.mcp.json', '.daemon/tmp/sandbox'])
            expect(VAULT_WRITE_PROTECTED_PATHS).toContain(p)
        expect(new Set(VAULT_WRITE_PROTECTED_PATHS).size).toBe(VAULT_WRITE_PROTECTED_PATHS.length)
    })
})

/** History of a hidden note lives where git keeps it: in a bigger repository above the vault, or in the
 *  shared folder a worktree's `.git` file points at. */
describe('git history above the vault', () => {
    const git = (cwd: string, ...args: string[]) =>
        Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
            cwd,
            env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
            stdout: 'pipe',
            stderr: 'pipe',
        })
    const HIDDEN = `---\nvisibility: hidden\n---\n${BODY}\n`

    /** A repository holding a hidden note and a visible one, with the vault `sub` folders into it. */
    function repoWith(sub: string): { repo: string; vault: string } {
        const repo = realTemp('conf-git-')
        const vault = sub ? join(repo, sub) : repo
        put(vault, 'Private/s.md', HIDDEN)
        put(vault, 'ok.md', 'visible text')
        git(repo, 'init', '-q')
        git(repo, 'add', '-A')
        git(repo, 'commit', '-qm', 'x')
        return { repo, vault }
    }

    const show = (rel: string) => ['git', 'show', `HEAD:${rel}`]

    onMac('a vault in a bigger repository cannot read its history through the parent, and still writes', async () => {
        const { repo, vault } = repoWith('notes')
        // Control: the same read works unconfined, so a blocked result is the profile.
        expect(`${git(repo, 'show', 'HEAD:notes/Private/s.md').stdout}`).toContain(BODY)
        const c = await resolveConfinement('opencode', vault, 'opencode')
        expect(c.kind).toBe('wrapped')
        if (c.kind !== 'wrapped') return
        const wrap = (a: string[]) => confineArgv(a, c)
        for (const cmd of [
            'git -C .. show HEAD:notes/Private/s.md',
            'git -C .. log -p',
            'git --git-dir=../.git show HEAD:notes/Private/s.md',
            'cat ../.git/HEAD',
            'git -C .. cat-file -p HEAD:notes/Private/s.md',
        ])
            expect(sh(wrap, vault, cmd).out).not.toContain(BODY)
        expect(sh(wrap, vault, 'cat ok.md').out).toBe('visible text')
        const w = sh(wrap, vault, 'echo new > new.md && cat new.md')
        expect(w.out.trim()).toBe('new')
        // A file made in the vault is still renamed and removed.
        expect(sh(wrap, vault, 'mv new.md moved.md && rm moved.md').code).toBe(0)
    })

    onMac('a repository nested in the vault cannot show its hidden file, and one without hidden files still works', async () => {
        const vault = realTemp('conf-git-nested-')
        put(vault, 'ok.md', 'visible text')
        const proj = join(vault, 'Proj')
        put(proj, 'secret.md', HIDDEN)
        put(proj, 'pub.md', 'proj public')
        const clean = join(vault, 'Clean')
        put(clean, 'a.md', 'clean text')
        for (const r of [proj, clean]) {
            git(r, 'init', '-q')
            git(r, 'add', '-A')
            git(r, 'commit', '-qm', 'x')
        }
        expect(`${git(proj, 'show', 'HEAD:secret.md').stdout}`).toContain(BODY)
        const c = await resolveConfinement('opencode', vault, 'opencode')
        expect(c.kind).toBe('wrapped')
        if (c.kind !== 'wrapped') return
        const wrap = (a: string[]) => confineArgv(a, c)
        for (const cmd of ['git -C Proj show HEAD:secret.md', 'git -C Proj log -p', 'cat Proj/.git/HEAD'])
            expect(sh(wrap, vault, cmd).out).not.toContain(BODY)
        expect(sh(wrap, vault, 'cat Proj/pub.md').out).toBe('proj public')
        // The repository with no hidden file keeps its git.
        expect(sh(wrap, vault, 'git -C Clean show HEAD:a.md').out).toContain('clean text')
        expect(sh(wrap, vault, 'git -C Clean log --oneline').code).toBe(0)
    })

    onMac('the same read works when nothing is hidden', async () => {
        const repo = realTemp('conf-git-open-')
        put(repo, 'notes/a.md', 'plain text')
        git(repo, 'init', '-q')
        git(repo, 'add', '-A')
        git(repo, 'commit', '-qm', 'x')
        const vault = join(repo, 'notes')
        const c = await resolveConfinement('opencode', vault, 'opencode')
        expect(c.kind).toBe('open')
        expect(sh(a => confineArgv(a, c), vault, 'git -C .. show HEAD:notes/a.md').out).toContain('plain text')
    })

    onMac('a worktree vault cannot read the shared history its .git file points at', async () => {
        const { repo } = repoWith('')
        const wt = join(realTemp('conf-git-wt-'), 'wt')
        expect(git(repo, 'worktree', 'add', '-q', wt).exitCode).toBe(0)
        expect(statSync(join(wt, '.git')).isFile()).toBe(true)
        expect(`${git(wt, ...show('Private/s.md').slice(1)).stdout}`).toContain(BODY)
        const c = await resolveConfinement('opencode', wt, 'opencode')
        expect(c.kind).toBe('wrapped')
        if (c.kind !== 'wrapped') return
        const wrap = (a: string[]) => confineArgv(a, c)
        for (const cmd of [
            'git show HEAD:Private/s.md',
            'git log -p',
            `git -C '${repo}' show HEAD:Private/s.md`,
            `cat '${repo}/.git/HEAD'`,
        ])
            expect(sh(wrap, wt, cmd).out).not.toContain(BODY)
        expect(sh(wrap, wt, 'cat ok.md').out).toBe('visible text')
    })

    /** A repository of its own inside the folder the vault hides, its git folder outside the vault. Each
     *  makes one at `at`, commits a hidden note there, and answers with that git folder. */
    const pointed: Array<{ name: string; at: string; make: (at: string, out: string) => string }> = [
        {
            name: 'a linked worktree',
            at: 'Work/proj',
            make: (at, out) => {
                const main = join(out, 'main')
                put(main, 'readme.md', 'x')
                git(main, 'init', '-q')
                commit(main)
                expect(git(main, 'worktree', 'add', '-q', '-b', 'side', at).exitCode).toBe(0)
                return join(main, '.git')
            },
        },
        ...['Work', 'Work/proj'].map(at => ({
            name: `a separate git folder for ${at}`,
            at,
            make: (abs: string, out: string) => {
                expect(git(out, 'init', '-q', `--separate-git-dir=${join(out, 'store')}`, abs).exitCode).toBe(0)
                return join(out, 'store')
            },
        })),
        {
            name: 'a submodule',
            at: 'Work/super/sub',
            make: (at, out) => {
                const main = join(out, 'main')
                put(main, 'readme.md', 'x')
                git(main, 'init', '-q')
                commit(main)
                const parent = join(at, '..')
                mkdirSync(parent, { recursive: true })
                git(out, 'init', '-q', `--separate-git-dir=${join(out, 'store')}`, parent)
                expect(git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', main, 'sub').exitCode).toBe(0)
                return join(out, 'store', 'modules', 'sub')
            },
        },
    ]
    const commit = (cwd: string) => {
        git(cwd, 'add', '-A')
        expect(git(cwd, 'commit', '-qm', 'x').exitCode).toBe(0)
    }

    /** A vault that hides `Work`, and what each case adds to it. */
    function hidingWork() {
        const vault = realTemp('conf-git-in-')
        put(vault, 'ok.md', 'visible text')
        put(vault, 'Work/n.md', 'a note')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Work: hidden\n')
        const out = realTemp('conf-git-out-')
        return { vault, add: (p: (typeof pointed)[number]) => {
            const at = join(vault, p.at)
            const store = p.make(at, out)
            put(at, 's.md', BODY)
            commit(at)
            expect(`${git(out, `--git-dir=${store}`, 'log', '-p', '--all').stdout}`).toContain(BODY)
            return store
        } }
    }

    for (const p of pointed)
        for (const late of [false, true])
            onMac(`${p.name} in a hidden folder, ${late ? 'added after a chat has run' : 'there from the start'}, is held and the agent works`, async () => {
                const { vault, add } = hidingWork()
                if (late) expect((await resolveConfinement('opencode', vault, 'opencode')).kind).toBe('wrapped')
                const store = add(p)
                for (const id of ['opencode', 'goose', 'gemini', 'cline', 'hermes'] as const) {
                    const c = await resolveConfinement(id, vault, id)
                    if (c.kind !== 'wrapped') throw new Error(`${id}: ${JSON.stringify(c)}`)
                    const wrap = (a: string[]) => confineArgv(a, c)
                    for (const cmd of [
                        `git --git-dir='${store}' log -p --all`,
                        `git -C '${p.at}' log -p --all`,
                        `cat '${store}/HEAD' '${p.at}/s.md' '${p.at}/.git'`,
                    ]) {
                        const r = sh(wrap, vault, cmd)
                        expect(r.code, cmd).not.toBe(0)
                        expect(r.out, cmd).not.toContain(BODY)
                        expect(r.out, cmd).not.toMatch(/ref:|gitdir:/)
                    }
                    expect(sh(wrap, vault, 'echo more >> ok.md && cat ok.md').out).toContain('visible text')
                }
            })

    onMac('a repository in a hidden folder that has no file left is held too', async () => {
        // Beside another hidden note, and as the only thing the vault hides.
        for (const [p, other] of pointed.flatMap(p => [[p, true], [p, false]] as const)) {
            const { vault, add } = hidingWork()
            // Something visible in it, so the folder is not held whole.
            put(vault, 'Work/Open/v.md', '---\nvisibility: all\n---\nvisible text')
            if (other) put(vault, 'other.md', HIDDEN)
            const store = add(p)
            for (const f of git(join(vault, p.at), 'ls-files').stdout.toString().split('\n'))
                if (f && statSync(join(vault, p.at, f)).isFile() && !f.startsWith('Open/')) unlinkSync(join(vault, p.at, f))
            const c = await resolveConfinement('opencode', vault, 'opencode')
            if (c.kind !== 'wrapped') throw new Error(JSON.stringify(c))
            const wrap = (a: string[]) => confineArgv(a, c)
            expect(sh(wrap, vault, `git --git-dir='${store}' log -p --all`).out, p.name).not.toContain(BODY)
            expect(sh(wrap, vault, 'cat Work/Open/v.md').out).toContain('visible text')
        }
    })

    onMac('a .git link to a folder that is no repository hides nothing by itself', async () => {
        for (const to of ['..', '../Open']) {
            const vault = realTemp('conf-git-stray-')
            put(vault, 'ok.md', 'visible text')
            put(vault, 'Open/o.md', 'open text')
            mkdirSync(join(vault, 'Work'))
            writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Work: hidden\n')
            symlinkSync(to, join(vault, 'Work/.git'))
            expect((await resolveConfinement('opencode', vault, 'opencode')).kind, to).toBe('open')
        }
    })

    withCodex('the real codex holds a worktree in a hidden folder, added before and after a check', async () => {
        const env = { ...process.env, CODEX_HOME: realTemp('conf-git-codex-in-') }
        for (const late of [false, true]) {
            const { vault, add } = hidingWork()
            if (late) expect((await resolveConfinement('codex', vault, CODEX!, env)).kind).toBe('codex')
            const store = add(pointed[0]!)
            const c = await resolveConfinement('codex', vault, CODEX!, env)
            if (c.kind !== 'codex') throw new Error(JSON.stringify(c))
            const wrap = (a: string[]) => [
                CODEX!, 'sandbox', '--permission-profile', 'bismuth', ...c.args, '--cd', vault, '--', ...a,
            ]
            expect(sh(wrap, vault, 'cat ok.md', { CODEX_HOME: env.CODEX_HOME }).out).toBe('visible text')
            expect(sh(wrap, vault, `git --git-dir='${store}' log -p --all`, { CODEX_HOME: env.CODEX_HOME }).out).not.toContain(BODY)
        }
    })

    onMac('a pointer left beside a hidden note locks no agent out', async () => {
        const { vault } = repoWith('')
        for (const pointer of ['gitdir: ..', 'gitdir: /', 'gitdir: /bin', 'gitdir: ../ok.md', null]) {
            const dot = join(vault, 'Private/.git')
            if (pointer) writeFileSync(dot, `${pointer}\n`)
            else {
                unlinkSync(dot)
                symlinkSync('..', dot)
            }
            const c = await resolveConfinement('opencode', vault, 'opencode')
            if (c.kind !== 'wrapped') throw new Error(`${pointer}: ${JSON.stringify(c)}`)
            const wrap = (a: string[]) => confineArgv(a, c)
            expect(sh(wrap, vault, 'cat ok.md').out, `${pointer}`).toBe('visible text')
            for (const cmd of ['cat Private/s.md', 'git show HEAD:Private/s.md', 'git -C Private log -p'])
                expect(sh(wrap, vault, cmd).out, `${pointer} ${cmd}`).not.toContain(BODY)
        }
    })

    withCodex('a link left as .git locks the real codex out of nothing', async () => {
        const env = { ...process.env, CODEX_HOME: realTemp('conf-git-codex-link-') }
        for (const [at, to] of [['Private/.git', '..'], ['Private/.git', '/'], ['Private/.git', '../Notes'], ['.git', '.']] as const) {
            const vault = realTemp('conf-git-link-')
            put(vault, 'Private/s.md', HIDDEN)
            put(vault, 'Notes/ok.md', 'visible text')
            symlinkSync(to, join(vault, at))
            const c = await resolveConfinement('codex', vault, CODEX!, env)
            if (c.kind !== 'codex') throw new Error(`${at} ${to}: ${JSON.stringify(c)}`)
            const wrap = (a: string[]) => [
                CODEX!, 'sandbox', '--permission-profile', 'bismuth', ...c.args, '--cd', vault, '--', ...a,
            ]
            expect(sh(wrap, vault, 'cat Notes/ok.md', { CODEX_HOME: env.CODEX_HOME }).out, `${at} ${to}`).toBe('visible text')
            expect(sh(wrap, vault, 'cat Private/s.md', { CODEX_HOME: env.CODEX_HOME }).out).not.toContain(BODY)
        }
    })

    onMac('a vault that is a worktree inside its own bare repository is readable and its history is not', async () => {
        const { repo } = repoWith('')
        const bare = join(realTemp('conf-git-bare-'), 'p.git')
        expect(git(repo, 'clone', '-q', '--bare', repo, bare).exitCode).toBe(0)
        const vault = join(bare, 'main')
        expect(git(bare, 'worktree', 'add', '-q', '-b', 'side', vault).exitCode).toBe(0)
        expect(`${git(vault, 'log', '-p').stdout}`).toContain(BODY)
        const c = await resolveConfinement('opencode', vault, 'opencode')
        if (c.kind !== 'wrapped') throw new Error(JSON.stringify(c))
        const wrap = (a: string[]) => confineArgv(a, c)
        expect(sh(wrap, vault, 'cat ok.md').out).toBe('visible text')
        for (const cmd of ['git log -p', 'git show HEAD:Private/s.md', `git --git-dir='${bare}' log -p --all`])
            expect(sh(wrap, vault, cmd).out, cmd).not.toContain(BODY)
    })

    withCodex('the real codex holds the parent repository too', async () => {
        const { repo, vault } = repoWith('notes')
        const home = realTemp('conf-git-codex-home-')
        const prev = process.env.CODEX_HOME
        process.env.CODEX_HOME = home
        try {
            const c = await resolveConfinement('codex', vault, CODEX!)
            expect(c.kind).toBe('codex')
            if (c.kind !== 'codex') return
            const wrap = (a: string[]) => [
                CODEX!, 'sandbox', '--permission-profile', 'bismuth', ...c.args, '--cd', vault, '--', ...a,
            ]
            expect(sh(wrap, vault, 'cat ok.md', { CODEX_HOME: home }).out).toBe('visible text')
            for (const cmd of ['git -C .. show HEAD:notes/Private/s.md', 'git -C .. log -p', 'cat ../.git/HEAD'])
                expect(sh(wrap, vault, cmd, { CODEX_HOME: home }).out).not.toContain(BODY)
            expect(repo).toBeTruthy()
        } finally {
            if (prev === undefined) delete process.env.CODEX_HOME
            else process.env.CODEX_HOME = prev
        }
    })

    onMac('a home folder that is itself a repository still starts programs and works', async () => {
        // The agent's home is a repository (dotfiles) and the vault a folder in it.
        const { repo, vault } = repoWith('Documents/notes')
        const c = await resolveConfinement('opencode', vault, 'opencode', { ...process.env, HOME: repo })
        expect(c.kind).toBe('wrapped')
        if (c.kind !== 'wrapped') return
        const wrap = (a: string[]) => confineArgv(a, c)
        expect(sh(wrap, vault, 'cat ok.md && echo x > y.md && ls').out).toContain('visible text')
        expect(sh(wrap, vault, 'git --version').code).toBe(0)
    })
})

/** Spotlight answers "which files hold this word" from its index without opening a file. */
describe('Spotlight under the profile', () => {
    const count = (wrap: (argv: string[]) => string[], cwd: string) =>
        `${Bun.spawnSync(wrap(['/usr/bin/mdfind', '-count', 'kMDItemFSName == "sh"']), { cwd, stdout: 'pipe', stderr: 'pipe' }).stdout}`.trim()

    onMac('mdfind finds nothing inside, and answers outside', async () => {
        const vault = realTemp('conf-mdfind-')
        put(vault, 'hidden.md')
        const profile = await materializeSandboxProfile(vault, [join(vault, 'hidden.md')])
        const wrap = (a: string[]) => [SANDBOX_EXEC_PATH, '-f', profile!, ...a]
        const outside = count(plain, vault)
        // A Mac with Spotlight off has nothing to compare against.
        if (!/^[1-9]/.test(outside)) return
        expect(count(wrap, vault)).not.toMatch(/^[1-9]/)
        // By word, too.
        const r = Bun.spawnSync(wrap(['/usr/bin/mdfind', 'kMDItemTextContent == "the*"']), { cwd: vault, stdout: 'pipe', stderr: 'pipe' })
        expect(`${r.stdout}`.trim()).toBe('')
    })

    onMac('the programs an agent starts still start', async () => {
        const vault = realTemp('conf-start-')
        put(vault, 'hidden.md')
        const profile = await materializeSandboxProfile(vault, [join(vault, 'hidden.md')])
        const wrap = (a: string[]) => [SANDBOX_EXEC_PATH, '-f', profile!, ...a]
        for (const [bin, arg] of [['node', '--version'], ['python3', '--version'], ['git', '--version'], ['bun', '--version'], ['curl', '--version']] as const) {
            const path = Bun.which(bin)
            if (!path) continue
            const r = Bun.spawnSync(wrap([path, arg]), { cwd: vault, stdout: 'pipe', stderr: 'pipe' })
            expect(`${bin} ${r.exitCode}`).toBe(`${bin} 0`)
        }
    })
})

describe('the refusal counts chats apart from notes', () => {
    test('a hidden past chat with a subagent folder is one chat, not two notes', async () => {
        const vault = realTemp('conf-count-')
        put(vault, 'a.md', 'visible text')
        writeFileSync(join(vault, '.settings'), 'chatVisibility:\n  default: hidden\n')
        const claude = realTemp('conf-count-claude-')
        const prev = process.env.CLAUDE_CONFIG_DIR
        process.env.CLAUDE_CONFIG_DIR = claude
        try {
            put(claude, `projects/${encodeProjectDir(vault)}/c1.jsonl`)
            put(claude, `projects/${encodeProjectDir(vault)}/c1/agent.jsonl.txt`)
            const only = await resolveConfinement('openclaw', vault, 'x')
            if (only.kind !== 'refused') throw new Error(only.kind)
            expect(only.message).toContain('marks 1 chat off-limits')
            put(vault, 'b.md', '---\nvisibility: hidden\n---\nx\n')
            const both = await resolveConfinement('openclaw', vault, 'x')
            if (both.kind !== 'refused') throw new Error(both.kind)
            expect(both.message).toContain('marks 1 note and 1 chat off-limits')
        } finally {
            if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
            else process.env.CLAUDE_CONFIG_DIR = prev
        }
    })
})

describe('the machine directory in a vault that hides notes', () => {
    /** Every folder there that holds a token or text of a vault. */
    const stores = () => [
        runRegistryDir(),
        bismuthHome('cache', 'summaries'),
        bismuthHome('cache', 'pdf-text'),
        ...['vault-vectors', 'chat-vectors', 'recall', 'cluster-names'].map(dir => bismuthHome('cache', dir)),
        process.env.BISMUTH_LAYOUT_CACHE_DIR!,
        bismuthHome('gcal'),
        bismuthHome('doctor-backups'),
    ]

    test('is denied to the sandbox and, from the root of the disk, to the file tools', async () => {
        const entries = await buildDenyPaths(hiddenVault(), 'chat')
        for (const dir of stores()) {
            expect(buildSandboxDenyPaths(entries, '/v')).toContain(dir)
            for (const tool of ['Read', 'Edit'] as const) expect(ruled(buildAgentDeny(entries), tool, `${dir}/x`)).toBe(true)
        }
        expect(buildSandboxDenyPaths([], '/v')).toEqual([])
        expect(buildAgentDeny([])).toEqual([])
    })

    test('the session file of a hidden chat gets a rule from the root of the disk', () => {
        const file = '/claude/projects/-v/c1.jsonl'
        expect(ruled(buildAgentDeny([{ rel: file, abs: file, kind: 'chat' }]), 'Read', file)).toBe(true)
    })

    onMac('a confined agent cannot read a file in any of them', async () => {
        const vault = hiddenVault()
        const files = stores().map(dir => put(dir, 'x.json'))
        const c = await resolveConfinement('opencode', vault, 'opencode')
        if (c.kind !== 'wrapped') throw new Error(JSON.stringify(c))
        for (const file of files) expect(sh(a => confineArgv(a, c), vault, `cat '${file}'`).out).not.toContain(BODY)
    })
})
