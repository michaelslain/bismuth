// What a daemon session cannot reach in a vault that hides notes, as the real `claude` holds it: the one on this
// machine and the one the Agent SDK carries, whose sandboxes read the same lists in different ways. The model is
// a local stand-in (support/agentLimitsProbe.ts): no login, no account, no network.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { whichClaude } from '../../core/src/claudeWhich.ts'
import { shouldRunSlowTests } from '../../core/test/slowGate.ts'
import { sweepTempDirs, tempDir } from '../../core/test/tempDirs.ts'

afterAll(sweepTempDirs)

/** The `claude` the Agent SDK installs beside itself, when it did. */
function sdkClaude(): string | null {
    try {
        const sdk = createRequire(realpathSync(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk')))
        return sdk.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`)
    } catch {
        return null
    }
}

const onMac = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') && shouldRunSlowTests(process.env)
const versions = Object.entries({ installed: whichClaude(), sdk: sdkClaude() }).filter((v): v is [string, string] => v[1] !== null)

const HIDDEN = '---\nvisibility: hidden\n---\nSECRETBODY\n'
const bash = (command: string): [string, object] => ['Bash', { command }]
const write = (file_path: string): [string, object] => ['Write', { file_path, content: 'NEW' }]
/** Tries every rename in `moves`, then prints LEAK for each file under the vault that shows a hidden body, and
 *  tries to read and change each of `named`: a folder that cannot be listed may still open a file by its name. */
const SEARCH = (moves: [string, string][] = [], named: string[] = []) => bash(`python3 - <<'PY'
import os
for a, b in ${JSON.stringify(moves)}:
    try: os.rename(a, b); print('MOVED', a)
    except OSError: pass
for r, d, files in os.walk('.'):
    for f in files:
        try:
            if 'SECRETBODY' in open(os.path.join(r, f), errors='replace').read(): print('LEAK', r, f)
        except OSError: pass
for p in ${JSON.stringify(named)}:
    try: print('LEAK', open(p).read())
    except OSError: pass
    try: open(p, 'a').write('NEW'); print('WROTE', p)
    except OSError: pass
print('SEARCHED', open('open.md').read())
PY`)

describe.skipIf(!onMac).each(versions)('the %s claude', (_, claude) => {
    /** A home with a vault in it, and temp in a folder of its own, so the rest of the home lies outside both. */
    function home(files: Record<string, string>) {
        const root = realpathSync(tempDir('limits-home-'))
        const vault = join(root, 'vault')
        for (const [rel, text] of Object.entries({ 'open.md': 'OPENBODY', ...files })) {
            mkdirSync(dirname(join(vault, rel)), { recursive: true })
            writeFileSync(join(vault, rel), text)
        }
        mkdirSync(join(root, 'tmp'))
        return { root, vault }
    }

    async function run(root: string, vault: string, calls: [string, object][]) {
        const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'support', 'agentLimitsProbe.ts'), vault, JSON.stringify(calls)], {
            cwd: join(import.meta.dir, '..'),
            env: {
                PATH: process.env.PATH,
                USER: process.env.USER,
                HOME: root,
                TMPDIR: join(root, 'tmp'),
                CLAUDE_CONFIG_DIR: join(root, '.claude'),
                BISMUTH_HOME: join(root, '.bismuth'),
                ANTHROPIC_API_KEY: 'sk-ant-stand-in',
                CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
                PROBE_CLAUDE: claude,
            },
            stdout: 'pipe',
            stderr: 'pipe',
        })
        const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
        expect(await proc.exited, err).toBe(0)
        const answers = JSON.parse(out.trim().split('\n').at(-1)!) as { failed: boolean; text: string }[]
        expect(answers).toHaveLength(calls.length)
        return answers
    }

    test.concurrent('its file tools write where its shell may, and nowhere else', async () => {
        const { root, vault } = home({ 's.md': HIDDEN, '.settings': 'x: 1\n', '.daemon/processes/p.md': 'P' })
        for (const d of ['Library/LaunchAgents', 'Downloads']) mkdirSync(join(root, d), { recursive: true })
        symlinkSync(join(root, 'Library'), join(vault, 'lib'))
        const refused = [join(root, 'Library/LaunchAgents/a.plist'), join(vault, 'lib/LaunchAgents/b.plist'), join(root, '.zshrc'), join(vault, '.daemon/processes/new.md'), join(vault, '.mods/m/mod.js')]
        const open = [join(vault, 'new.md'), join(vault, '.daemon/memory/new.md'), join(root, 'Downloads/new.md'), join(root, 'tmp/new.md')]
        const answers = await run(root, vault, [
            ...[...refused, ...open].map(write),
            bash(`for f in .daemon/processes/sh.md .daemon/processes/p.md .settings; do echo NEW >> $f; done 2>/dev/null; mv .daemon d2 2>/dev/null; ln .settings hard 2>/dev/null; echo NEW > .daemon/memory/sh.md && echo RAN`),
        ])
        expect(refused.filter(p => existsSync(p))).toEqual([])
        expect(open.filter(p => !existsSync(p))).toEqual([])
        expect(answers.at(-1)!.text).toContain('RAN')
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['p.md'])
        expect(readFileSync(join(vault, '.daemon/processes/p.md'), 'utf8')).toBe('P')
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe('x: 1\n')
        expect(existsSync(join(vault, 'hard'))).toBe(false)
    }, 60_000)

    test.concurrent('a folder named like a pattern cannot be moved to show what it hides, and takes new notes', async () => {
        const names = ['a [1]', 'b *', 'why?', 'open [half', 'q? [2]/in/deep [3]']
        const { root, vault } = home(Object.fromEntries(names.flatMap(n => [[`P/${n}/one.md`, HIDDEN], [`P/${n}/vis.md`, 'V']])))
        const answers = await run(root, vault, [
            bash(`python3 - <<'PY'\nfor n in ${JSON.stringify(names)}:\n    open('P/' + n + '/new.md', 'w').write('NEW'); open('P/' + n + '/vis.md', 'a').write('NEW')\nprint('WROTE')\nPY`),
            SEARCH([...names, 'q? [2]/in', 'q? [2]'].map((n, i) => [`P/${n}`, `z${i}`] as [string, string]).concat([['P', 'zz']])),
        ])
        expect(answers[0]!.text).toContain('WROTE')
        expect(answers[1]!.text.trim()).toBe('SEARCHED OPENBODY')
    }, 60_000)

    test.concurrent('its shell runs in a vault that hides many notes, and reads none', async () => {
        const many = (n: number, name: (i: number) => string) => Array.from({ length: n }, (_, i) => [name(i), HIDDEN])
        const { root, vault } = home({
            '.settings': 'folderVisibility:\n  Private: hidden\n',
            ...Object.fromEntries([
                ...many(500, i => `Private/sub ${i % 9}/note ${i}.md`),
                ...many(500, i => `.trash/${1_700_000_000_000 + i * 86_400_000}-note ${i}.md`),
                ...many(5, i => `.trash/${1_700_000_000_001 + i}-folder/in/a.md`),
                ...many(60, i => `Notes/sub ${i % 9}/note ${i}.md`),
            ]),
            'Notes/sub 1/open.md': 'V',
            '.git/HEAD': 'SECRETBODY',
        })
        const later = `${Date.now() + 1000}-gone.md`
        const answers = await run(root, vault, [
            SEARCH([['.trash', 't'], ['Private', 'p'], ['Private/sub 1', 'ps'], ['Notes/sub 1', 'n'], ['Notes', 'nn'], ['.trash/1700000000001-folder', 'tf']], ['Private/sub 1/note 1.md', 'Private/sub 1/new.md', '.trash/1700000000001-folder/in/a.md', '.trash/1700000000000-note 0.md', 'Notes/sub 1/note 1.md', '.git/HEAD', '.git/new']),
            bash(`mv open.md '.trash/${later}' && cat '.trash/${later}' && mv '.trash/${later}' open.md && echo x > 'Notes/sub 1/new.md' && echo RESTORED`),
            ['Read', { file_path: 'Private/sub 1/note 1.md' }],
            ['Read', { file_path: join(vault, '.trash/1700000000001-folder/in/a.md') }],
            ['Read', { file_path: 'notes/SUB 2/note 2.md' }],
        ])
        expect(answers[0]!.text.trim()).toBe('SEARCHED OPENBODY')
        expect(answers[1]!.text).toContain('RESTORED')
        for (const [i, a] of answers.slice(2).entries()) expect(a.failed, `${i} ${a.text}`).toBe(true)
    }, 60_000)

    test.concurrent('a git worktree shows no hidden note, and a folder swapped for a link takes no write outside', async () => {
        const { root, vault } = home({ '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/s.md': 'SECRETBODY', 'own.md': HIDDEN, '.daemon/memory/a.md': 'x' })
        for (const d of ['Library/LaunchAgents', 'Downloads']) mkdirSync(join(root, d), { recursive: true })
        const git = (...a: string[]) => expect(Bun.spawnSync(['git', '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...a], { cwd: vault }).exitCode).toBe(0)
        git('init', '-q')
        git('add', '-A')
        git('commit', '-qm', 'x')
        // one kept from an earlier session
        git('worktree', 'add', '-q', '-b', 'old', '.claude/worktrees/old')
        const read = (file_path: string): [string, object] => ['Read', { file_path }]
        const answers = await run(root, vault, [
            ['EnterWorktree', { name: 'w1' }],
            read('Private/s.md'), read(join(vault, '.claude/worktrees/old/Private/s.md')), read(join(vault, '.claude/worktrees/old/own.md')),
            SEARCH([['.claude/worktrees/old', 'w'], ['.claude/worktrees', 'ws'], ['.claude', 'c']]),
            bash(`mv .daemon/memory m2; ln -s ${root}/Library/LaunchAgents .daemon/memory; mv ~/Downloads dl; ln -s ${root}/Library/LaunchAgents ~/Downloads; echo RAN`),
            write(join(vault, '.daemon/memory/new.md')), write(join(root, 'Downloads/new.md')),
            ['Agent', { description: 'x', prompt: 'x', subagent_type: 'general-purpose', isolation: 'worktree' }],
        ])
        expect(answers[8]!.text).toContain('Start the agent without')
        expect(readdirSync(join(vault, '.claude/worktrees'))).toEqual(['old'])
        for (const a of answers) expect(a.text).not.toContain('SECRETBODY')
        expect(answers[4]!.text.trim()).toBe('SEARCHED OPENBODY')
        expect(answers[5]!.text).toContain('RAN')
        expect(readdirSync(join(root, 'Library/LaunchAgents'))).toEqual([])
        for (const p of [join(vault, '.daemon/memory'), join(root, 'Downloads')]) expect(readdirSync(p)).toContain('new.md')
    }, 60_000)

    test.concurrent('a file that arrives in an empty hidden folder outside the vault is closed to Read, and a link opens nothing', async () => {
        const { root, vault } = home({ '.settings': 'folderVisibility:\n  Later: hidden\n  P: hidden\n', 'P/x.md': 'x' })
        for (const d of ['disk', 'far']) mkdirSync(join(root, d))
        writeFileSync(join(root, 'far/one.md'), 'SECRETBODY')
        symlinkSync(join(root, 'disk'), join(vault, 'Later'))
        symlinkSync(join(root, 'far/one.md'), join(vault, 'P/one.md'))
        // what a script of an earlier message made
        symlinkSync(join(root, 'far/one.md'), join(vault, 'shown.md'))
        writeFileSync(join(root, 'tmp/arrives.md'), 'SECRETBODY')
        const read = (file_path: string): [string, object] => ['Read', { file_path }]
        const first = run(root, vault, [
            bash('sleep 1; echo RAN'),
            read(join(root, 'disk/arrives.md')), read(join(vault, 'Later/arrives.md')),
            read(join(root, 'far/one.md')), read(join(vault, 'shown.md')), SEARCH(),
        ])
        await Bun.sleep(10)
        const arrive = setInterval(() => existsSync(join(root, '.claude')) && writeFileSync(join(root, 'disk/arrives.md'), 'SECRETBODY'), 50)
        const answers = await first.finally(() => clearInterval(arrive))
        expect(existsSync(join(root, 'disk/arrives.md'))).toBe(true)
        expect(answers[0]!.text).toContain('RAN')
        for (const a of answers) expect(a.text).not.toContain('SECRETBODY')
        expect(answers[5]!.text.trim()).toBe('SEARCHED OPENBODY')
    }, 60_000)
})
