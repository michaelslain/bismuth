// The rules of Codex's permission profile as Bubblewrap can mount them, and who they are made for. The fake
// `codex` mounts nothing: it reads the rules off its command line and fails as Bubblewrap does when one rule
// sits under a name another rule has made a file of. No real codex, vault or home is touched.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../helpers'
import { codexConfinementArgs, resolveConfinement, type Confinement } from '../../src/agentBackends/confinement'
import { codexWorkspace } from '../../src/agentBackends/codexWorkspace'
import { useTempHome } from '../support/tempHome'

useTempHome()

const onLinux = test.skipIf(process.platform !== 'linux')

const saved = process.env.BISMUTH_DAEMON_DIR
let machine: string
beforeEach(() => {
    machine = realpathSync(tempDir('codex-machine-'))
    process.env.BISMUTH_DAEMON_DIR = machine
})
afterEach(() => {
    if (saved === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = saved
})

const HIDDEN = '---\nvisibility: hidden\n---\nSENTINEL\n'
const CHAT_ONLY = '---\nvisibility: chat-only\n---\nSENTINEL\n'

function vaultWith(files: Record<string, string>): string {
    const vault = realpathSync(tempDir('codex-rules-'))
    for (const [rel, body] of Object.entries(files)) {
        mkdirSync(join(vault, rel, '..'), { recursive: true })
        writeFileSync(join(vault, rel), body)
    }
    return vault
}

/** `sandbox` answers the probe from the rules alone: 42 when every path it is given lies under a `none` rule. */
function bwrapCodex(): string {
    const bin = join(realpathSync(tempDir('codex-rules-bin-')), 'codex')
    writeFileSync(
        bin,
        `#!${process.execPath}
const { existsSync, readFileSync, statSync } = require('node:fs')
const { dirname } = require('node:path')
const args = process.argv.slice(2)
const profile = args.find(a => a.startsWith('permissions.bismuth='))
const rules = [...profile.matchAll(/("(?:[^"\\\\\\\\]|\\\\\\\\.)*")="(none|read)"/g)].map(m => [JSON.parse(m[1]), m[2]])
const missing = p => (dirname(p) !== p && !existsSync(dirname(p)) ? missing(dirname(p)) : p)
const files = new Set()
for (const [p, rule] of rules) {
    if (existsSync(p)) { if (!statSync(p).isDirectory()) files.add(p) }
    else if (rule === 'read') files.add(missing(p))
    else if (missing(p) === p) files.add(p)
}
for (const [p] of rules)
    for (let d = dirname(p); d !== dirname(d); d = dirname(d))
        if (files.has(d)) { console.error("bwrap: Can't mkdir " + d + ': Not a directory'); process.exit(1) }
const shut = rules.filter(r => r[1] === 'none').map(r => r[0])
const covered = p => shut.some(s => p === s || p.startsWith(s + '/'))
const given = args.slice(args.indexOf('--') + 6)
const piped = readFileSync(0, 'utf8').split('\\n').slice(1).filter(Boolean)
process.exit([...given, ...piped].every(covered) ? 42 : 9)
`,
    )
    chmodSync(bin, 0o755)
    return bin
}

const rulesOf = (args: string[]) => args.find(a => a.startsWith('permissions.bismuth='))!
const rulesIn = (c: Confinement) => rulesOf(c.kind === 'codex' ? c.args : [])

describe('codexConfinementArgs on Linux', () => {
    const linux = (deny: string[], readOnly: string[]) => rulesOf(codexConfinementArgs(deny, readOnly, 'linux'))

    test('a missing name takes one rule, which stands for every rule under it', () => {
        const vault = vaultWith({})
        const rules = linux([join(vault, '.claude/worktrees'), join(vault, 'Archive'), join(vault, 'Archive/.git')], [join(vault, '.claude')])
        expect(rules).toContain(`"${join(vault, '.claude')}"="none"`)
        expect(rules).toContain(`"${join(vault, 'Archive')}"="none"`)
        expect(rules).not.toContain('.claude/')
        expect(rules).not.toContain('Archive/')
    })

    test('a write rule below a missing folder moves to the first missing name', () => {
        const vault = vaultWith({ '.daemon/x': '' })
        const rules = linux([], [join(vault, '.daemon/tmp/sandbox')])
        expect(rules).toContain(`"${join(vault, '.daemon/tmp')}"="read"`)
        expect(rules).not.toContain('sandbox')
    })

    test('a rule under a file moves to the file', () => {
        const vault = vaultWith({ '.git': 'gitdir: elsewhere' })
        const rules = linux([], [join(vault, '.git/hooks'), join(vault, '.git/config')])
        expect(rules).toContain(`"${join(vault, '.git')}"="read"`)
        expect(rules).not.toContain('.git/')
    })

    test('rules under folders that are there stay as they are', () => {
        const vault = vaultWith({ '.claude/settings.json': '{}', 'P/a.md': '' })
        const rules = linux([join(vault, '.claude/worktrees'), join(vault, 'P/a.md')], [join(vault, '.claude')])
        for (const p of ['.claude/worktrees', 'P/a.md']) expect(rules).toContain(`"${join(vault, p)}"="none"`)
        expect(rules).toContain(`"${join(vault, '.claude')}"="read"`)
    })

    test('macOS is given every rule', () => {
        const rules = rulesOf(codexConfinementArgs(['/no/such/.claude/worktrees'], ['/no/such/.claude'], 'darwin'))
        expect(rules).toContain('"/no/such/.claude/worktrees"="none"')
        expect(rules).toContain('"/no/such/.claude"="read"')
    })
})

describe('resolveConfinement for codex', () => {
    onLinux('a hiding vault with no .claude folder starts, and nothing is made in it', async () => {
        const vault = vaultWith({ 'h.md': HIDDEN, 'pub.md': 'x', '.settings': 'folderVisibility:\n  Archive: hidden\n' })
        const c = await resolveConfinement('codex', vault, bwrapCodex())
        expect(c.kind === 'refused' ? c.message : c.kind).toBe('codex')
        expect(rulesIn(c)).toContain(`"${join(vault, '.claude')}"="none"`)
        expect(existsSync(join(vault, '.claude'))).toBe(false)
        expect(existsSync(join(vault, 'Archive'))).toBe(false)
    })

    test('the fake refuses the rules as they are made without that', () => {
        const vault = vaultWith({})
        const args = codexConfinementArgs([join(vault, '.claude/worktrees')], [join(vault, '.claude')], 'darwin')
        const r = Bun.spawnSync([bwrapCodex(), 'sandbox', ...args, '--', 'sh'], { stdin: Buffer.from('0\n') })
        expect(r.exitCode).toBe(1)
        expect(r.stderr.toString()).toContain("Can't mkdir")
    })

    onLinux('the daemon is kept from chat-only notes, and the chat is not', async () => {
        const vault = vaultWith({ 'h.md': HIDDEN, 'c.md': CHAT_ONLY })
        const bin = bwrapCodex()
        const chat = await resolveConfinement('codex', vault, bin)
        const daemon = await resolveConfinement('codex', vault, bin, process.env, 'daemon')
        expect(rulesIn(chat)).not.toContain(join(vault, 'c.md'))
        expect(rulesIn(daemon)).toContain(`"${join(vault, 'c.md')}"="none"`)
        expect(rulesIn(daemon)).toContain(`"${join(vault, 'h.md')}"="none"`)
        expect(daemon.kind === 'codex' && daemon.held).not.toBe(chat.kind === 'codex' && chat.held)
    })

    onLinux('a daemon run of a vault that hides nothing is kept from what another vault hides, and from nothing else', async () => {
        const other = vaultWith({ 'theirs.md': HIDDEN, '.settings': 'folderVisibility:\n  Private: hidden\n' })
        const vault = vaultWith({ 'mine.md': 'x' })
        writeFileSync(join(machine, 'vaults.json'), JSON.stringify([vault, other]))
        const bin = bwrapCodex()
        const daemon = await resolveConfinement('codex', vault, bin, process.env, 'daemon')
        expect(rulesIn(daemon)).toContain(`"${join(other, 'theirs.md')}"="none"`)
        expect(rulesIn(daemon)).toContain(`"${join(other, '.settings')}"="read"`)
        // the vault itself is as open to it as where no vault hides anything
        expect(rulesIn(daemon)).not.toContain(`"${join(vault, '.settings')}"`)
        expect(daemon.kind === 'codex' && daemon.args.join(' ')).not.toMatch(/hooks|plugins|notify|mcp_servers/)
    })

    onLinux('a chat of a vault that hides nothing is kept from what another vault hides, and from nothing else', async () => {
        const other = vaultWith({ 'theirs.md': HIDDEN, 'open.md': 'x', '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/in.md': 'x' })
        const vault = vaultWith({ 'mine.md': 'x' })
        const more = realpathSync(tempDir('codex-more-'))
        writeFileSync(join(machine, 'vaults.json'), JSON.stringify([vault, other]))
        const home = realpathSync(tempDir('codex-home-'))
        writeFileSync(join(home, 'config.toml'), `[sandbox_workspace_write]\nnetwork_access = true\nexclude_slash_tmp = true\nwritable_roots = [${JSON.stringify(more)}, ${JSON.stringify(join(other, 'Private'))}]\n`)
        const c = await resolveConfinement('codex', vault, bwrapCodex(), { ...process.env, CODEX_HOME: home })
        expect(c.kind === 'codex' && c.elsewhere).toBe(true)
        const rules = rulesIn(c)
        expect(rules).toContain(`"${join(other, 'theirs.md')}"="none"`)
        expect(rules).toContain(`"${join(other, 'Private')}"="none"`)
        expect(rules).toContain(`"${join(other, '.settings')}"="read"`)
        expect(rules).not.toContain('open.md')
        // what the person set for the sandbox this one takes the place of
        expect(rules).toContain(`"${more}"="write"`)
        expect(rules).toContain('":slash_tmp"="read"')
        expect(rules).toContain('network={enabled=true}')
        expect(rules).not.toContain(`"${join(other, 'Private')}"="write"`)
        expect(existsSync(join(vault, '.daemon'))).toBe(false)
        expect(c.kind === 'codex' && c.args.join(' ')).not.toMatch(/hooks|plugins|notify|mcp_servers/)
    })

    onLinux('a folder that no rule can name leaves the rest closed', async () => {
        const other = vaultWith({ 'theirs.md': HIDDEN })
        const vault = vaultWith({ 'mine.md': 'x' })
        writeFileSync(join(machine, 'vaults.json'), JSON.stringify([vault, other]))
        const home = realpathSync(tempDir('codex-home-'))
        writeFileSync(join(home, 'config.toml'), `[sandbox_workspace_write]\nwritable_roots = ["/tmp/proj [old]", "/tmp"]\n`)
        const rules = rulesIn(await resolveConfinement('codex', vault, bwrapCodex(), { ...process.env, CODEX_HOME: home }))
        expect(rules).toContain(`"${join(other, 'theirs.md')}"="none"`)
        expect(rules).toContain('"/tmp"="write"')
        expect(rules).not.toContain('old')
    })

    onLinux('a name that codex takes no rule for leaves the rest closed', async () => {
        const other = vaultWith({ 'theirs.md': HIDDEN, 'q[1].md': HIDDEN })
        const vault = vaultWith({ 'mine.md': 'x' })
        writeFileSync(join(machine, 'vaults.json'), JSON.stringify([vault, other]))
        const bin = join(realpathSync(tempDir('codex-rules-bin-')), 'codex')
        writeFileSync(bin, `#!/bin/sh\ncase "$*" in *'[[]'*) exit 9;; esac\nexec '${bwrapCodex()}' "$@"\n`)
        chmodSync(bin, 0o755)
        const rules = rulesIn(await resolveConfinement('codex', vault, bin))
        expect(rules).toContain(`"${join(other, 'theirs.md')}"="none"`)
        expect(rules).not.toContain('q[')
    })

    onLinux('such a chat starts as it is where no other vault hides anything, or where the sandbox does not hold', async () => {
        const vault = vaultWith({ 'mine.md': 'x' })
        writeFileSync(join(machine, 'vaults.json'), JSON.stringify([vault, vaultWith({ 'open.md': 'x' })]))
        expect((await resolveConfinement('codex', vault, bwrapCodex())).kind).toBe('open')
        writeFileSync(join(machine, 'vaults.json'), JSON.stringify([vault, vaultWith({ 'theirs.md': HIDDEN })]))
        const bin = join(realpathSync(tempDir('codex-rules-bin-')), 'codex')
        writeFileSync(bin, '#!/bin/sh\nexit 9\n')
        chmodSync(bin, 0o755)
        expect((await resolveConfinement('codex', vault, bin)).kind).toBe('open')
    })

    onLinux("a daemon's refusal does not speak of a chat", async () => {
        const vault = vaultWith({ 'h.md': HIDDEN })
        const bin = join(realpathSync(tempDir('codex-rules-bin-')), 'codex')
        writeFileSync(bin, '#!/bin/sh\nexit 9\n')
        chmodSync(bin, 0o755)
        const c = await resolveConfinement('codex', vault, bin, process.env, 'daemon')
        expect(c.kind).toBe('refused')
        if (c.kind === 'refused') {
            expect(c.message).toContain('did not block every hidden file')
            expect(c.message).not.toContain('chat')
        }
        expect(readFileSync(join(vault, 'h.md'), 'utf8')).toBe(HIDDEN)
    })
})

describe('codexWorkspace', () => {
    test('takes the settings of a project only when the person trusts it', () => {
        const vault = vaultWith({ '.codex/config.toml': '[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = ["../out"]\n' })
        const home = realpathSync(tempDir('codex-home-'))
        const env = { CODEX_HOME: home, HOME: home }
        expect(codexWorkspace(vault, env, home)).toEqual({ network: false, writable: [], readOnlyTemp: [] })
        writeFileSync(join(home, 'config.toml'), `[projects.${JSON.stringify(vault)}]\ntrust_level = "trusted"\n[sandbox_workspace_write]\nexclude_tmpdir_env_var = true\n`)
        expect(codexWorkspace(vault, env, home)).toEqual({ network: true, writable: [join(vault, 'out')], readOnlyTemp: [':tmpdir'] })
    })
})
