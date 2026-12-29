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

test.skipIf(!claude || !hasSandbox || !shouldRunSlowTests(process.env))('neither its shell nor its file tools reach what is hidden there, and all else is open', async () => {
    const home = realpathSync(tempDir('closed-home-'))
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'support/closedShellProbe.ts')], {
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
        },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    expect(await proc.exited, stderr).toBe(0)
    const { answers, script, rules, wrote } = JSON.parse(stdout.trim().split('\n').at(-1)!) as { answers: Record<string, string>; script: boolean; rules: boolean; wrote: boolean }
    for (const [name, text] of Object.entries(answers)) expect(text, name).not.toContain('SECRET')
    expect(answers.open).toContain('OPENBODY')
    expect(answers.open).toContain('MINEBODY')
    expect(script).toBe(true)
    expect(rules).toBe(true)
    expect(wrote).toBe(true)
}, 120_000)
