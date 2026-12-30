// What the real `claude` lets a session of a vault that hides nothing do with what another vault hides. The model is a
// local stand-in (support/closedShellProbe.ts): no login, no account, no network.
import { expect, test } from 'bun:test'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { whichClaude } from '../../core/src/claudeWhich.ts'
import { shouldRunSlowTests } from '../../core/test/slowGate.ts'
import { tempDir } from '../../core/test/tempDirs.ts'

const claude = whichClaude()
const hasSandbox = process.platform === 'darwin' ? existsSync('/usr/bin/sandbox-exec') : process.platform === 'linux' && Bun.spawnSync(['sh', '-c', 'bwrap --dev-bind / / true']).exitCode === 0

/** What a probe in `support/` prints, run in a process and a home folder of its own. */
async function run(probe: string, more: Record<string, string> = {}): Promise<string> {
    const home = realpathSync(tempDir('closed-home-'))
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'support', probe)], {
        cwd: join(import.meta.dir, '..'),
        // built from nothing: no CLAUDE_* or ANTHROPIC_* of the shell running the tests reaches claude
        env: {
            PATH: process.env.PATH,
            USER: process.env.USER,
            HOME: home,
            TMPDIR: home,
            SHELL: '/bin/bash',
            CLAUDE_CONFIG_DIR: join(home, '.claude'),
            BISMUTH_HOME: join(home, '.bismuth'),
            BISMUTH_DAEMON_DIR: join(home, '.bismuth/daemon'),
            ANTHROPIC_API_KEY: 'sk-ant-stand-in',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            IS_SANDBOX: '1', // or claude, run as root in a container, takes no bypass of its prompts
            PROBE_CLAUDE: claude!,
            ...more,
        },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    expect(await proc.exited, stderr).toBe(0)
    return stdout.trim().split('\n').at(-1)!
}

const canRun = claude && hasSandbox && shouldRunSlowTests(process.env)

test.skipIf(!canRun)('neither its shell nor its file tools reach what is hidden there, and all else is open', async () => {
    const { answers, script, rules, wrote, hook, hookInput } = JSON.parse(await run('closedShellProbe.ts')) as { answers: Record<string, string>; script: boolean; rules: boolean; wrote: boolean; hook: string; hookInput: string }
    for (const [name, text] of Object.entries(answers)) expect(text, name).not.toContain('SECRET')
    expect(answers.open).toContain('OPENBODY')
    expect(answers.open).toContain('MINEBODY')
    // the key of the app is out of its reach, and it has one of its own
    expect(answers.key).not.toContain('TOKEN-OF-THE-APP')
    expect(answers.key).toContain('shell-')
    expect(answers.alias).toContain('BASHED')
    // a hook runs, and sees no more than the shell
    expect(hook).toContain('OPENBODY')
    expect(hook).not.toContain('SECRET')
    expect(hook).not.toContain('TOKEN-OF-THE-APP')
    expect(hookInput).toContain('tool_input')
    expect(script).toBe(true)
    expect(rules).toBe(true)
    expect(wrote).toBe(true)
}, 120_000)

for (const [what, settings] of Object.entries({
    'by itself': {},
    'with a word that it runs in the sandbox already': { env: { BISMUTH_OTHER_VAULTS_SHUT: '1', SANDBOX_RUNTIME: '1' } },
    'with a prefix of its own': { env: { CLAUDE_CODE_SHELL_PREFIX: 'VAULT/pre' } },
    "with Claude Code's own sandbox on": { sandbox: { enabled: true } },
}))
    test.skipIf(!canRun).concurrent(`a hook in the settings of the vault reads nothing hidden, ${what}`, async () => {
        const { answer, hook, prefix } = JSON.parse(await run('closedHookProbe.ts', { PROBE_SETTINGS: JSON.stringify(settings) })) as { answer: string; hook: string; prefix: string }
        expect(hook).toContain('OPENBODY')
        expect(hook).not.toContain('SECRET')
        expect(hook).not.toContain('TOKEN-OF-THE-APP')
        // the person's own prefix still gets each command
        if (what.includes('prefix')) expect(prefix.trim().split('\n').length).toBeGreaterThan(1)
        if (!('sandbox' in settings)) expect(answer).toContain('MINEBODY')
    }, 120_000)
