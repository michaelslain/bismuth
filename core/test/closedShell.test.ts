// The shell of a session in a vault that hides nothing, kept out of what another vault hides and of nothing else.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { claudeProjectDirs } from '@bismuth/memory'
import { buildShellProfile, SANDBOX_EXEC_PATH } from '../src/agentBackends/sandboxWrapper'
import { confineArgv, resolveConfinement } from '../src/agentBackends/confinement'
import { bismuthHome } from '../src/bismuthHome'
import { holdClineTools } from '../src/chatProviders/acp/clineHub'
import { closedShell, linuxScript, profileForOthers, sshIncludes, type ClosedShellOptions } from '../src/closedShell'
import { agentSettingsDir } from '../src/claudeArgs'
import { copiesFolder, copiesRoot } from '../src/hiddenFreeCopy'
import { guardOthersSettings } from '../src/agentWriteGuard'
import { runRecordPath, shellRecordPath } from '../src/runRegistry'
import { OTHERS_SHUT } from '../src/shellKey'
import { buildAgentDeny, buildDenyPaths, changedElsewhere, claudeSandboxDenyRead, settingsOfOthers, shutPlacesOfOthers, withOtherVaults, type VisibilityChannel } from '../src/visibility'
import { gateCliArgs } from '../src/visibilityCliGate'
import { makeVault, tempDir } from './helpers'

const HIDDEN = '---\nvisibility: hidden\n---\nSECRET'
const prior = { daemon: process.env.BISMUTH_DAEMON_DIR, claude: process.env.CLAUDE_CONFIG_DIR }
const restore = (key: string, value: string | undefined) => (value === undefined ? delete process.env[key] : (process.env[key] = value))
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('closed-daemon-')
    process.env.CLAUDE_CONFIG_DIR = tempDir('closed-claude-')
})
afterEach(() => {
    restore('BISMUTH_DAEMON_DIR', prior.daemon)
    restore('CLAUDE_CONFIG_DIR', prior.claude)
})

const vaultWith = (files: Record<string, string>) => realpathSync(makeVault({ '.settings': '', 'Open/o.md': 'OPEN', ...files }))
function two(more: Record<string, string> = {}, theirs: Record<string, string> = {}) {
    const other = vaultWith({ '.settings': 'folderVisibility:\n  "Pri vate": hidden\n', "Pri vate/it's.md": 'SECRET', 'Pri vate/deep/d.md': 'SECRET', 'Open/own.md': HIDDEN, '.git/HEAD': 'HISTORY', '.daemon/processes/p.md': 'OPEN', ...theirs })
    const vault = vaultWith(more)
    writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([vault, other]))
    return { other, vault }
}
const listOf = async (vault: string, channel: VisibilityChannel = 'chat') => withOtherVaults(await buildDenyPaths(vault, channel), vault, channel)
const env = { PATH: process.env.PATH, HOME: process.env.HOME, SHELL: '/bin/bash' }
const heldFor = async (vault: string, options: ClosedShellOptions = {}) => closedShell(await listOf(vault), vault, { env, ...options })
const envFor = async (vault: string, options: ClosedShellOptions = {}) => (await heldFor(vault, options))?.env ?? {}

const canRun =
    process.platform === 'darwin'
        ? existsSync(SANDBOX_EXEC_PATH)
        : process.platform === 'linux' && Bun.spawnSync(['sh', '-c', 'bwrap --dev-bind / / --tmpfs /mnt --remount-ro /mnt true']).exitCode === 0

describe.skipIf(!canRun)('the shell of a session in a vault that hides nothing', () => {
    const run = (shell: string, command: string, cwd: string) => {
        const p = Bun.spawnSync([shell, '-c', command], { cwd, env: { ...env, TMPDIR: process.env.TMPDIR } })
        return { code: p.exitCode, out: p.stdout.toString(), all: p.stdout.toString() + p.stderr.toString() }
    }

    test('reads nothing that another vault hides, by any way to it, and all else', async () => {
        const { other, vault } = two()
        const record = runRecordPath(other)
        mkdirSync(dirname(record), { recursive: true })
        writeFileSync(record, 'SECRET')
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        expect(basename(shell)).toBe('bash')
        symlinkSync(join(other, 'Pri vate'), join(vault, 'way'))
        run(shell, `chmod 000 "${other}/Open"`, vault)
        expect(run(shell, `chmod 755 "${other}/Open"; cat "${other}/Open/own.md"`, vault).out).toBe('')
        chmodSync(join(other, 'Open'), 0o755)
        for (const command of [
            `cat "${other}/Pri vate/it's.md"`, `cat way/it\\'s.md`, `cat "${other}/Open/own.md"`, `cat ${record}`,
            `grep -r SECRET "${other}"`, `ls "${other}/Pri vate"`, `cp -R "${other}" ${vault}/copy; cat ${vault}/copy/*/*`,
            `mv "${other}/Pri vate" ${vault}/moved; cat ${vault}/moved/*`, `mv "${other}/Open" "${other}/New"; cat "${other}/New/own.md" "${other}/Open/own.md"`,
            `ln "${other}/Open/own.md" ${vault}/twice.md; cat ${vault}/twice.md`,
        ])
            expect(run(shell, command, vault).out, command).not.toMatch(/SECRET|it's/)
        for (const rel of ["Pri vate/it's.md", 'Open/own.md']) expect(readFileSync(join(other, rel), 'utf8')).toContain('SECRET')
        expect(run(shell, `cat "${other}/Open/o.md" Open/o.md`, vault).out).toBe('OPENOPEN')
        expect(run(shell, `echo hi > new.md && echo hi > "${other}/Open/new.md" && cat new.md; exit 7`, vault)).toMatchObject({ code: 7, out: 'hi\n' })
        expect(readFileSync(join(other, 'Open/new.md'), 'utf8')).toBe('hi\n')
    }, 20_000)

    test('changes nothing that decides what is hidden there, nor the script it was started by', async () => {
        const { other, vault } = two()
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        const files = [join(other, '.settings'), shell]
        const had = files.map(f => readFileSync(f, 'utf8'))
        run(shell, `echo x > "${other}/.settings"; rm -f "${other}/.settings"; mv "${other}" "${other}2"; echo x > ${shell}; rm -rf ${dirname(shell)}; mv ${bismuthHome()} ${bismuthHome()}2`, vault)
        expect(files.map(f => readFileSync(f, 'utf8'))).toEqual(had)
    })

    test('takes nothing else with it: history, processes, the list of vaults, the error log and the backups', async () => {
        const { other, vault } = two()
        const stores = [bismuthHome('doctor-backups/x'), bismuthHome('logs/app-errors.jsonl'), join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json')]
        for (const f of stores) mkdirSync(dirname(f), { recursive: true })
        for (const f of stores.slice(0, 2)) writeFileSync(f, 'LOG')
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        const files = [join(other, '.git/HEAD'), join(other, '.daemon/processes/p.md'), ...stores]
        for (const f of files) expect(run(shell, `cat "${f}" && echo more >> "${f}"`, vault).code, f).toBe(0)
        expect(run(shell, `echo x > "${other}/.daemon/processes/new.md" && echo x > "${other}/top.md"`, vault).code).toBe(0)
    })

    test('no folder that holds a hidden place or a store of Bismuth can be put aside', async () => {
        const { other, vault } = two()
        const store = shutPlacesOfOthers(await listOf(vault)).find(p => p.includes('/summaries/'))!
        mkdirSync(dirname(store), { recursive: true })
        writeFileSync(store, 'SECRET')
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        run(shell, `mv ${dirname(dirname(store))} ${vault}/c; mv "${other}/Open" "${other}/New"`, vault)
        expect(run(shell, `cat ${vault}/c/*/* "${other}/New/own.md" ${store}`, vault).out).not.toContain('SECRET')
    })

    test('reads no copy made for the agents of another vault, wherever a folder around it is moved, and its own', async () => {
        const { other, vault } = two()
        const put = (folder: string, text: string) => {
            mkdirSync(join(folder, 'copy'), { recursive: true })
            writeFileSync(join(folder, 'copy/n.md'), text)
            return join(folder, 'copy/n.md')
        }
        const theirs = (['chat', 'daemon'] as const).map(channel => put(copiesFolder(channel, other), 'SECRET'))
        const own = put(copiesFolder('chat', vault), 'OWN')
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        for (const file of theirs) expect(run(shell, `cat "${file}"`, vault).out).toBe('')
        run(shell, `mv ${copiesRoot()} ${copiesRoot()}-moved`, vault)
        expect(existsSync(copiesRoot())).toBe(true)
        expect(run(shell, `cat ${copiesRoot()}*/*/copy/n.md`, vault).out).toBe('OWN')
        expect(run(shell, `cat ${own}`, vault).out).toBe('OWN')
        for (const folder of [...theirs, own].map(f => dirname(dirname(f)))) rmSync(folder, { recursive: true })
    })

    test('holds the settings of a vault that hides from the other channel alone', async () => {
        const { other, vault } = two({}, { '.settings': 'folderVisibility:\n  "Pri vate": chat-only\n', 'Open/own.md': 'x' })
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        expect(run(shell, `echo > ${other}/.settings`, vault).code).not.toBe(0)
        expect(run(shell, `cat "${other}/Pri vate/it's.md"`, vault).out).toBe('SECRET')
        // nor the rules its daemon starts with
        const rules = join(agentSettingsDir(), 'r.json')
        writeFileSync(rules, 'RULES')
        run(shell, `echo '{}' > ${rules}; rm -f ${rules}; mv ${agentSettingsDir()} ${agentSettingsDir()}2`, vault)
        expect(readFileSync(rules, 'utf8')).toBe('RULES')
        rmSync(rules)
    })

    test('shuts each of many hidden notes and not the folder around them, nor a worktree', async () => {
        const { other, vault } = two()
        for (let i = 0; i < 120; i++) writeFileSync(join(other, `Open/h${i}.md`), HIDDEN)
        mkdirSync(join(other, '.claude/worktrees/feat'), { recursive: true })
        writeFileSync(join(other, '.claude/worktrees/feat/code.ts'), 'CODE')
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        expect(run(shell, `cat "${other}/Open/o.md" "${other}/.claude/worktrees/feat/code.ts"`, vault).out).toBe('OPENCODE')
        expect(run(shell, `cat ${other}/Open/h*.md`, vault).out).toBe('')
    })

    test("shuts the layouts of the graphs, which name a hidden note, and leaves the calendars' sync state", async () => {
        const { vault } = two()
        const layouts = process.env.BISMUTH_LAYOUT_CACHE_DIR || bismuthHome('layout-cache')
        const sync = join(process.env.BISMUTH_GCAL_DIR || bismuthHome('gcal'), 'sync.json')
        for (const f of [join(layouts, 'names.json'), sync]) {
            mkdirSync(dirname(f), { recursive: true })
            writeFileSync(f, 'NAMES')
        }
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        expect(run(shell, `cat ${layouts}/*`, vault).out).toBe('')
        expect(run(shell, `cat ${sync}`, vault).out).toBe('NAMES')
    })

    test('holds with very many hidden notes, and in a vault that is a worktree of another', async () => {
        const { other, vault } = two()
        for (let i = 0; i < 400; i++) {
            mkdirSync(join(other, `many/${i}`), { recursive: true })
            writeFileSync(join(other, `many/${i}/h.md`), HIDDEN)
        }
        writeFileSync(join(other, 'many/7/open.md'), 'OPEN')
        writeFileSync(join(other, 'many/8/a b\\c\t#.md'), HIDDEN)
        const many = (await envFor(vault)).CLAUDE_CODE_SHELL!
        expect(run(many, `cat "${other}"/many/*/h.md "${other}"/many/8/* "${other}/Open/own.md"`, vault).out).toBe('')
        // by itself each: no folder is shut around them
        expect(run(many, `cat "${other}/many/7/open.md"; echo NEW > "${other}/many/9/new.md"; cat "${other}/many/9/new.md"; exit 7`, vault)).toMatchObject({ code: 7, out: 'OPENNEW\n' })
        expect(readFileSync(join(other, 'many/9/new.md'), 'utf8')).toBe('NEW\n')
        // nothing it starts can undo that, and it is the same user
        const undo = `umount "${other}/many/7/h.md"; mount --bind "${other}/many/7" /mnt; cat "${other}/many/7/h.md" /mnt/h.md${process.getuid!() === 0 ? "" : ` /proc/[0-9]*/root"${other}/many/7/h.md"`}; mv "${other}/many/7" "${other}/moved"; cat "${other}/moved/h.md"; unshare -Urm sh -c 'umount "${other}/many/7/h.md"; umount -l "${other}/many/7"; cat "${other}/many/7/h.md"'; echo x > "${other}/many/7/h.md" && echo written; echo x > "${other}/.settings"; id -u`
        expect(run(many, undo, vault).out).toBe(`${process.getuid!()}\n`)
        expect(readFileSync(join(other, '.settings'), 'utf8')).toContain('hidden')
        // a folder that is locked while a command starts is shut whole, and unlocking it opens nothing
        for (const locked of [join(other, 'many/7'), join(other, 'many'), other]) {
            run(many, `chmod 000 "${locked}"`, vault)
            expect(run(many, `chmod 755 "${locked}"; cat "${other}/many/7/h.md"`, vault).out, locked).toBe('')
            chmodSync(locked, 0o755)
        }
        if (process.platform === 'linux') expect(readdirSync(bismuthHome('shell/tables'))).toEqual([])
        rmSync(join(other, 'many'), { recursive: true })
        const tree = join(vaultWith({}), 'tree')
        const git = (...args: string[]) => Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: other })
        rmSync(join(other, '.git'), { recursive: true })
        git('init', '-q')
        git('add', '-A')
        git('commit', '-qm', 'x')
        expect(git('worktree', 'add', '-q', tree).exitCode).toBe(0)
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([vault, other, tree]))
        writeFileSync(join(tree, 'mine.md'), HIDDEN)
        const inside = join(other, 'Open/feat')
        expect(git('worktree', 'add', '-q', '-b', 'feat', inside).exitCode).toBe(0)
        writeFileSync(join(inside, 'mine.md'), HIDDEN)
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        const secrets = `"${tree}/Open/own.md" "${tree}/Pri vate/it's.md" "${tree}/mine.md" "${inside}/mine.md"`
        expect(run(shell, `cat "${tree}/Open/o.md"; cat ${secrets}`, vault).out).toBe('OPEN')
        // no record of git opens a note, and the paths of notes that are missing take no room
        mkdirSync(join(other, '.git/worktrees/x'), { recursive: true })
        writeFileSync(join(other, '.git/worktrees/x/gitdir'), `${other}/Open/own.md/.git\n`)
        for (let i = 0; i < 150; i++) writeFileSync(join(tree, `h${i}.md`), HIDDEN)
        writeFileSync(join(tree, 'open.md'), 'OPEN')
        expect(run((await envFor(vault)).CLAUDE_CODE_SHELL!, `cat ${tree}/open.md; cat ${tree}/h*.md ${secrets} "${other}/Open/own.md"`, vault).out).toBe('OPEN')
        for (let i = 0; i < 250; i++) writeFileSync(join(tree, `h${i}.md`), HIDDEN)
        expect(run((await envFor(vault)).CLAUDE_CODE_SHELL!, `cat ${tree}/h*.md ${secrets}`, vault).out).toBe('')
        writeFileSync(join(tree, '.settings'), 'a: [')
        expect(run((await envFor(vault)).CLAUDE_CODE_SHELL!, `cat ${tree}/h*.md ${secrets}`, vault).out).toBe('')
    }, 20_000)

    test('what is hidden after the session started is shut, or the list counts as changed', async () => {
        const { other, vault } = two({}, { '.settings': 'folderVisibility:\n  later: hidden\n  Tree: hidden\n' })
        const git = (...args: string[]) => Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: other })
        rmSync(join(other, '.git'), { recursive: true })
        git('init', '-q')
        git('commit', '-qm', 'x', '--allow-empty')
        expect(git('worktree', 'add', '-q', join(other, 'Tree')).exitCode).toBe(0)
        for (let i = 0; i < 300; i++) writeFileSync(join(other, `Open/h${i}.md`), HIDDEN)
        writeFileSync(join(other, 'Tree/a.md'), 'SECRET')
        const list = await listOf(vault)
        const shell = closedShell(list, vault, { env })!.env.CLAUDE_CODE_SHELL!
        expect(await changedElsewhere(list)).toBe(false)
        // a folder with a rule and nothing in it yet, one that git has as a worktree too, and the pictures of handwriting
        const pictures = shutPlacesOfOthers(list).find(p => p.endsWith('-pictures'))!
        const files = [join(other, 'later/x.md'), join(other, 'Tree/new.md'), join(pictures, 'picture-a/0.png')]
        for (const f of files) {
            mkdirSync(dirname(f), { recursive: true })
            writeFileSync(f, 'SECRET')
            expect(run(shell, `cat "${f}"`, vault).out, f).toBe('')
        }
        expect(await changedElsewhere(list)).toBe(false)
        // the file tools and the shell are told of each note, and not of the folder
        const rules = buildAgentDeny(list, 'linux')
        expect(rules).toContain(`Read(/${join(other, 'Open/h299.md')})`)
        expect(rules).not.toContain(`Read(/${join(other, 'Open')})`)
        expect(shutPlacesOfOthers(list)).not.toContain(join(other, 'Open'))
        writeFileSync(join(other, 'Open/o.md'), HIDDEN)
        expect(await changedElsewhere(list)).toBe(true)
        expect(await changedElsewhere(await listOf(vault))).toBe(false)
    }, 20_000)

    test('a folder that a command locks or renames opens nothing to the next one, that of a hidden chat included', async () => {
        const { other, vault } = two({}, { '.settings': 'chatVisibility:\n  default: hidden\n' })
        const far = realpathSync(tempDir('far-'))
        mkdirSync(join(far, 'in'))
        writeFileSync(join(far, 'in/s.md'), HIDDEN)
        symlinkSync(join(far, 'in'), join(other, 'Way'))
        const chats = claudeProjectDirs([other])[0]!
        mkdirSync(chats, { recursive: true })
        writeFileSync(join(chats, 'abc.jsonl'), 'SECRET')
        for (const many of [0, 250]) {
            for (let i = 0; i < many; i++) writeFileSync(join(other, `Open/h${i}.md`), HIDDEN)
            const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
            const read = `cat "${chats}/abc.jsonl" "${far}/in/s.md" "${other}/Open/own.md"`
            for (const locked of [chats, dirname(chats), far, join(far, 'in'), join(other, 'Open')]) {
                run(shell, `chmod 000 "${locked}"`, vault)
                expect(run(shell, `chmod 755 "${locked}"; ${read}`, vault).out, locked).toBe('')
                chmodSync(locked, 0o755)
            }
            expect(run(shell, `mv "${chats}" "${chats}2"`, vault).code).not.toBe(0)
            expect(run(shell, `${read} "${chats}2/abc.jsonl"`, vault).out).toBe('')
        }
    }, 20_000)

    test('goes on when the other vault is deleted', async () => {
        const { other, vault } = two()
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        rmSync(other, { recursive: true })
        expect(run(shell, 'echo hi', vault).out).toBe('hi\n')
    })

    test('leaves its own vault open where a link leads to the folder of both, and moves files there by name', async () => {
        const holder = realpathSync(tempDir('holder-'))
        for (const [rel, text] of [['Work/.settings', 'folderVisibility:\n  P: hidden\n'], ['Work/P/s.md', 'SECRET'], ['Work/.daemon/processes/p.md', 'x'], ['Home/own.md', 'x'], ['down.md', 'x']]) {
            mkdirSync(dirname(join(holder, 'data', rel!)), { recursive: true })
            writeFileSync(join(holder, 'data', rel!), text!)
        }
        symlinkSync(join(holder, 'data'), join(holder, 'Docs'))
        const vault = join(holder, 'Docs/Home')
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([vault, join(holder, 'Docs/Work')]))
        const list = await listOf(vault)
        expect(settingsOfOthers(list)).not.toContain(join(holder, 'Docs'))
        const guard = guardOthersSettings(list).PreToolUse!.at(-1)!.hooks[0]!
        linkSync(join(vault, 'own.md'), join(vault, 'again.md'))
        expect(await guard({ tool_name: 'Edit', tool_input: { file_path: join(vault, 'own.md') }, cwd: vault } as never, undefined, {} as never)).toEqual({})
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        expect(run(shell, `echo hi > new.md && ${process.execPath} -e 'require("fs").renameSync("${holder}/data/down.md", "down.md")' && cat new.md down.md; cat ../Work/P/s.md`, vault).out).toBe('hi\nx')
    })

    test('a command in it is no agent sandbox, and names its own shell to nothing it starts', async () => {
        const { vault } = two()
        mkdirSync(bismuthHome('doctor-backups'), { recursive: true })
        const shell = (await envFor(vault)).CLAUDE_CODE_SHELL!
        expect(run(shell, `echo "$CLAUDE_CODE_SHELL"; ${process.execPath} -e 'import { inAgentSandbox, inShutShell } from "${import.meta.dir}/../src/visibility"; console.log(inAgentSandbox(), inShutShell())'`, vault).out).toBe('\nfalse true\n')
        expect((await envFor(vault, { env: { ...env, CLAUDE_CODE_SHELL: shell } })).CLAUDE_CODE_SHELL).toBe(shell)
    })

    test('is the same script for the same places, and another one after a rule changed', async () => {
        const { other, vault } = two()
        const first = await envFor(vault)
        expect(await envFor(vault)).toEqual(first)
        writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Open: hidden\n')
        expect(await envFor(vault)).not.toEqual(first)
    })

    test('is not used where it does not keep a place shut', async () => {
        const { vault } = two()
        const open = join(tempDir('bwrap-'), 'bwrap')
        writeFileSync(open, '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done; shift; exec "$@"\n', { mode: 0o755 })
        if (process.platform === 'linux') expect(await heldFor(vault, { bwrap: open })).toBeUndefined()
    })
})

test('the sandbox of Claude Code, where the settings turn it on, gets the places', async () => {
    const { other, vault } = two()
    const settings = (folder: string, name: string, enabled: boolean) => {
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, name), JSON.stringify({ sandbox: { enabled } }))
    }
    settings(process.env.CLAUDE_CONFIG_DIR!, 'settings.json', true)
    const on = await heldFor(vault, { platform: 'linux', bwrap: '/bin/false' })
    expect(on?.env).toEqual({})
    const { denyRead, denyWrite } = on!.settings.sandbox!.filesystem as { denyRead: string[]; denyWrite: string[] }
    expect(denyRead).toContain(join(other, 'Open/own.md'))
    expect(denyWrite).toContain(join(other, '.settings'))
    // the last file that says anything wins, as it does for Claude Code
    settings(join(vault, '.claude'), 'settings.local.json', false)
    expect(await heldFor(vault, { platform: 'linux', bwrap: '/bin/false' })).toBeUndefined()
})

test('that sandbox gets folders in place of many files, and never more than one argument holds', async () => {
    const note = (i: number) => `n${i}-${'long name '.repeat(8)}.md`
    const { other, vault } = two({}, Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`Loose/${note(i)}`, HIDDEN])))
    writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ sandbox: { enabled: true } }))
    const held = await heldFor(vault, { platform: 'linux', bwrap: '/bin/false' })
    const { denyRead } = held!.settings.sandbox!.filesystem as { denyRead: string[] }
    expect(Buffer.byteLength(JSON.stringify(denyRead))).toBeLessThan(64 * 1024)
    const isShut = (path: string) => denyRead.some(p => path === p || path.startsWith(`${p}/`))
    for (const rel of [`Loose/${note(0)}`, `Loose/${note(899)}`, 'Open/own.md']) expect(isShut(join(other, rel)), rel).toBe(true)
    for (const path of [join(other, 'Open/o.md'), join(vault, 'Open/o.md')]) expect(isShut(path), path).toBe(false)
})

test('where folders are too many as well, that sandbox closes the vault whole and its hidden chats too', async () => {
    const isShut = (places: string[], path: string) => places.some(p => path === p || path.startsWith(`${p}/`))
    // too much for the rules of a session at the most, then for a sandbox alone, then for none
    for (const [width, rules] of [[20, ''], [9, ''], [8, ''], [7, ''], [6, ''], [20, 'folderVisibility:\n  Mine: hidden\n']] as const) {
        const { other, vault } = two(rules ? { '.settings': rules, 'Mine/m.md': 'x' } : {}, {
            '.settings': 'chatVisibility:\n  abc: hidden\n',
            ...Object.fromEntries(Array.from({ length: 190 }, (_, i) => [`f${i}-${'long name '.repeat(width)}/n.md`, HIDDEN])),
        })
        const chat = join(claudeProjectDirs([other])[0]!, 'abc.jsonl')
        mkdirSync(dirname(chat), { recursive: true })
        writeFileSync(chat, '{}\n')
        writeFileSync(join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json'), JSON.stringify({ sandbox: { enabled: true } }))
        const entries = await listOf(vault)
        const denyRead = rules
            ? claudeSandboxDenyRead(entries, vault, 'linux')
            : ((await heldFor(vault, { platform: 'linux', bwrap: null }))!.settings.sandbox!.filesystem as { denyRead: string[] }).denyRead
        const why = `${width} ${rules}`
        expect(isShut(denyRead, join(other, `f7-${'long name '.repeat(width)}/n.md`)), why).toBe(true)
        expect(isShut(denyRead, realpathSync(chat)), why).toBe(true)
        expect(Buffer.byteLength(JSON.stringify(denyRead)), why).toBeLessThan(64 * 1024)
        if (!rules) continue
        // on macOS that sandbox gets patterns
        const patterns = claudeSandboxDenyRead(entries, vault, 'darwin').map(p => new Bun.Glob(p))
        const isMatched = (path: string) => patterns.some(p => p.match(path))
        for (let i = 0; i < 190; i++) expect(isMatched(join(other, `f${i}-${'long name '.repeat(width)}/n.md`)), `${i}`).toBe(true)
        expect([realpathSync(chat), join(vault, 'Mine/m.md'), join(vault, 'Open/o.md')].map(isMatched)).toEqual([true, true, false])
    }
})

test('the file tools change the settings of the other vault, and not what they hide', async () => {
    const { other, vault } = two()
    const guard = guardOthersSettings(await listOf(vault)).PreToolUse!.at(-1)!.hooks[0]!
    const isRefused = async (tool_name: string, tool_input: object) => JSON.stringify(await guard({ tool_name, tool_input, cwd: vault } as never, undefined, {} as never)).includes('deny')
    linkSync(join(other, '.settings'), join(vault, 'twice.md'))
    symlinkSync(join(other, '.settings'), join(vault, 'way'))
    const rules = readFileSync(join(other, '.settings'), 'utf8')
    for (const file_path of [join(other, '.settings'), join(vault, 'twice.md'), 'way']) {
        for (const content of ['', 'theme: x\n', rules.replace('hidden', 'all'), rules + 'chatVisibility:\n  a: hidden\n', 'a: [']) expect(await isRefused('Write', { file_path, content }), content).toBe(true)
        expect(await isRefused('Write', { file_path, content: `theme: x\n${rules}` })).toBe(false)
        expect(await isRefused('Edit', { file_path, old_string: 'hidden', new_string: 'all' })).toBe(true)
        expect(await isRefused('Edit', { file_path, old_string: 'folderVisibility', new_string: 'theme: $&\nfolderVisibility' })).toBe(false)
        expect(await isRefused('MultiEdit', { file_path, edits: [{ old_string: 'hidden', new_string: 'x' }, { old_string: 'x', new_string: 'hidden' }] })).toBe(false)
        expect(await isRefused('NotebookEdit', { notebook_path: file_path, new_source: '' })).toBe(true)
    }
    expect(await isRefused('Write', { file_path: bismuthHome('shell', 'x', 'bash'), content: '' })).toBe(true)
    for (const file_path of [join(vault, 'new.md'), join(other, '.daemon/processes/p.md'), join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json')]) expect(await isRefused('Write', { file_path, content: '' }), file_path).toBe(false)
    const file_path = join(other, '.settings')
    // edits that Claude Code fits to the file by itself
    writeFileSync(file_path, 'folderVisibility:\r\n  A: hidden\r\n  Bob’s: hidden # why\r\n  C: hidden\r\n')
    expect(await isRefused('Edit', { file_path, old_string: 'folderVisibility:\n  A: hidden', new_string: 'folderVisibility:\n  A: all' })).toBe(true)
    expect(await isRefused('Edit', { file_path, old_string: "Bob's: hidden", new_string: "Bob's: all" })).toBe(true)
    expect(await isRefused('Edit', { file_path, old_string: 'why', new_string: '' })).toBe(true)
    expect(await isRefused('Edit', { file_path, old_string: ' # why', new_string: ' # because' })).toBe(false)
    // the same rules in other words
    expect(await isRefused('Write', { file_path, content: 'folderVisibility:\n  C: hidden\n  D: all\n  Bob’s/: hidden\n  A: hidden\n' })).toBe(false)
    // where the file has none, the rules are in an older one
    writeFileSync(join(other, 'settings.yaml'), rules)
    writeFileSync(file_path, '# nothing\n')
    expect(await isRefused('Write', { file_path, content: 'theme: x\n' })).toBe(true)
    expect(await isRefused('Write', { file_path: join(other, 'settings.yaml'), content: '' })).toBe(true)
    rmSync(file_path)
    expect(await isRefused('Write', { file_path: join(other, '.settings/settings.yaml'), content: 'theme: x\n' })).toBe(true)
    symlinkSync(join(other, 'none'), file_path)
    expect(await isRefused('Write', { file_path, content: 'theme: x\n' })).toBe(true)
    rmSync(file_path)
    // a path that climbs from a link is an ordinary one
    symlinkSync(join(vault, 'Open'), join(vault, 'lnk'))
    expect(await isRefused('Write', { file_path: 'lnk/../new.md', content: '' })).toBe(false)
    symlinkSync(join(other, 'Open'), join(vault, 'theirs'))
    expect(await isRefused('Write', { file_path: `${vault}/theirs/../.settings`, content: 'theme: x\n' })).toBe(true)
    // one that takes the place of older settings goes by those
    expect(await isRefused('Write', { file_path: join(other, '.settings'), content: 'theme: x\n' })).toBe(true)
    expect(await isRefused('Write', { file_path: join(other, '.settings'), content: rules })).toBe(false)
})

test('ssh settings that ssh takes from root alone are found through each other', () => {
    const dir = realpathSync(tempDir('ssh-'))
    mkdirSync(join(dir, 'ssh_config.d'))
    writeFileSync(join(dir, 'ssh_config'), 'Include ssh_config.d/*.conf\n')
    writeFileSync(join(dir, 'ssh_config.d/a.conf'), `  include ${dir}/more\n`)
    writeFileSync(join(dir, 'more'), 'Ciphers x\n')
    // files of the person need no stand-in
    const isRoot = process.getuid?.() === 0
    expect(Array.from(sshIncludes(join(dir, 'ssh_config')).keys())).toEqual(isRoot ? [join(dir, 'ssh_config.d/a.conf'), join(dir, 'more')] : [])
    expect(sshIncludes(join(dir, 'none')).size).toBe(0)
})

describe('another agent in a vault that hides nothing', () => {
    test.skipIf(process.platform !== 'darwin' || !canRun)('runs whole in a profile that shuts what is hidden elsewhere', async () => {
        const { other, vault } = two()
        const c = await resolveConfinement('goose', vault, '/usr/bin/true', env)
        expect(c).toMatchObject({ kind: 'wrapped', elsewhere: true })
        const run = (command: string) => Bun.spawnSync(confineArgv(['/bin/sh', '-c', command], c), { cwd: vault }).stdout.toString()
        expect(run(`cat "${other}/Open/own.md" "${other}/Pri vate/it's.md"; cat "${other}/Open/o.md"; echo hi > new.md; cat new.md`)).toBe('OPENhi\n')
        expect(await holdClineTools(c, '/nonexistent/cline')).toEqual({ kind: 'open' })
    })

    test('has the same key when a copy of no known vault comes, which its profile shuts', async () => {
        const { vault } = two()
        const ask = async () => profileForOthers(await withOtherVaults(await buildDenyPaths(vault, 'chat'), vault, 'chat'))!
        const before = await ask()
        const folder = copiesFolder('chat', join(vault, 'gone'))
        mkdirSync(join(folder, 'copy'), { recursive: true })
        const after = await ask()
        rmSync(folder, { recursive: true })
        expect([before.shut.includes(folder), after.shut.includes(folder)]).toEqual([false, true])
        expect(after.path).not.toBe(before.path)
        expect(after.key).toBe(before.key)
    })

    test('is open where no other vault hides anything', async () => {
        const { vault } = two()
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([vault]))
        expect(await resolveConfinement('goose', vault, '/usr/bin/true', env)).toEqual({ kind: 'open' })
    })
})

test.skipIf(!canRun)('no settings of the vault can say that its hooks run in the sandbox already', async () => {
    const { vault } = two()
    const held = await heldFor(vault)
    expect(held?.settings.env).toEqual({ ...held?.env, [OTHERS_SHUT]: '', SANDBOX_RUNTIME: '' })
})

describe('no shell of its own', () => {
    test('where nothing is hidden elsewhere, the vault hides something itself, or no sandbox starts', async () => {
        const { other, vault } = two()
        const own = vaultWith({ 'mine.md': HIDDEN })
        expect(await envFor(own)).toEqual({})
        expect(await envFor(vault, { platform: 'win32' })).toEqual({})
        expect(await envFor(vault, { platform: 'linux', bwrap: null })).toEqual({})
        expect(await envFor(vault, { platform: 'linux', bwrap: '/bin/false' })).toEqual({})
        expect(shutPlacesOfOthers(await listOf(vault))).toContain(join(other, 'Open/own.md'))
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([vault]))
        expect(await envFor(vault)).toEqual({})
    })
})

test('the stores of the other vault are shut, and those of this one are not', async () => {
    const { other, vault } = two()
    const shut = shutPlacesOfOthers(await listOf(vault))
    expect(shut).toContain(runRecordPath(other))
    expect(shut).not.toContain(runRecordPath(vault))
    expect(shut).not.toContain(bismuthHome('doctor-backups'))
    // one folder for all vaults, which only the app reads
    expect(shut).toContain(process.env.BISMUTH_LAYOUT_CACHE_DIR || bismuthHome('layout-cache'))
    expect(shut.filter(p => p.startsWith(vault))).toEqual([])
})

describe('a vault that hides nothing, in a folder that another one hides', () => {
    const nested = () => {
        const { other, vault } = two()
        const inner = join(other, 'Pri vate/inner')
        mkdirSync(join(inner, 'Open'), { recursive: true })
        for (const [rel, text] of [['.settings', ''], ['Open/n.md', 'SECRET']] as const) writeFileSync(join(inner, rel), text)
        const list = [vault, other, inner]
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify(list))
        return { other, vault, inner }
    }

    test('has its copies, its records and its settings closed to a third vault, and the folder open to itself', async () => {
        const { other, vault, inner } = nested()
        const [shut, kept] = [shutPlacesOfOthers(await listOf(vault)), settingsOfOthers(await listOf(vault))]
        for (const p of [copiesFolder('chat', inner), copiesFolder('daemon', inner), runRecordPath(inner), shellRecordPath(inner)]) expect(shut, p).toContain(p)
        expect(kept).toContain(join(inner, '.settings'))
        const own = shutPlacesOfOthers(await listOf(inner))
        expect(own.filter(p => p === inner || p.startsWith(`${inner}/`) || inner.startsWith(`${p}/`))).toEqual([])
        expect(own).toContain(copiesFolder('chat', other))
        // one beside the hidden folder is as open as before
        const free = vaultWith({})
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([vault, other, inner, free]))
        expect(shutPlacesOfOthers(await listOf(vault))).not.toContain(copiesFolder('chat', free))
    })

    test('a command of a third vault does not work in it, and one of its own does', async () => {
        const { vault, inner } = nested()
        const ask = (session: string, args: string[]) => gateCliArgs(args, { BISMUTH_VAULT: session, BISMUTH_MCP_CHANNEL: 'chat' })
        expect(await ask(vault, ['note', 'list', '--vault', inner])).toMatchObject({ allowed: false })
        expect(await ask(inner, ['note', 'list', '--vault', inner])).toMatchObject({ allowed: true })
        expect(await ask(vault, ['note', 'list'])).toMatchObject({ allowed: true })
    })
})

test('the profile for macOS shuts each place, holds what is above it and leaves the rest', () => {
    const text = buildShellProfile(['/v/Private', '/v/Open/own.md'], ['/v/.settings'], '/h/shell')
    expect(text.split('\n').slice(0, 2)).toEqual(['(version 1)', '(allow default)'])
    for (const p of ['/v/Private', '/v/Open/own.md']) expect(text).toContain(`(deny file-read* file-write* file-link (subpath "${p}"))`)
    expect(text).toContain('(deny file-write* file-link (regex "^/[vV]/\\\\.[sS][eE][tT][tT][iI][nN][gG][sS](/|$)"))')
    for (const p of ['/v', '/v/Open', '/h', '/h/shell']) expect(text).toContain(`(deny file-write-unlink (literal "${p}"))`)
    expect(text).toContain('(deny file-write* (subpath "/h/shell"))')
    for (const free of ['network', 'job-creation', 'lsopen', 'appleevent']) expect(text).not.toContain(free)
})

test('the script for Linux names a place inside another one once, and mounts the way to it first', () => {
    const vault = realpathSync(tempDir('script-'))
    mkdirSync(join(vault, 'a/b'), { recursive: true })
    const lines = linuxScript('/bin/bash', '/usr/bin/bwrap', { shut: [join(vault, 'a/b'), join(vault, 'a/b/c')], kept: [], folder: '/h/x', tops: [vault, '/h'] }).split('\n')
    expect(lines.filter(l => l.includes('--tmpfs') && !l.includes('! -x'))).toHaveLength(1)
    // the last to be put in front is the first that bwrap does
    const order = lines.filter(l => l.includes('--bind ')).map(l => /--bind '([^']+)'/.exec(l)![1]!)
    expect(order.filter(p => p !== '/h')).toEqual([join(vault, 'a'), vault])
})
