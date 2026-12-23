// The codex driver's one-time retry with the other JSON flag spelling, against a stand-in `codex`
// that rejects `--json`: the retry runs the turn, and nothing the rejected first process started is
// left running, checked by the pids the stand-in recorded.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import * as codex from '../../src/chatProviders/codex/driver'
import { pidAlive, waitProcessesGone } from '../support/acpFakeAgentProcess'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { tempDir } from '../tempDirs'
import { useSpawnBudget } from '../spawnBudget'
import { killProcessTree } from '../../src/shell'

useSpawnBudget()

const WINDOWS = process.platform === 'win32'
const MODELS = join(import.meta.dir, '../fixtures/codexDebugModels.json')
let binDir = ''
let vault = ''
let savedPath: string | undefined
let chat = 0
/** Every pid any run recorded, so teardown reaches them whatever a failed assertion left. */
const recorded = new Set<number>()

const file = (name: string) => join(binDir, name)
const pidsIn = (name: string) =>
    existsSync(file(name))
        ? readFileSync(file(name), 'utf8').split('\n').map(Number).filter(n => n > 0)
        : []

/** A `codex exec` that rejects `--json` after starting a helper of its own (`STUB_HELPER`: `quiet`
 *  detaches the helper from the pipes, `loud` leaves it holding stdout open), and answers the
 *  `--experimental-json` spelling with a clean turn. Every start records its pid and argv. */
const STUB = (models: string) => `#!/bin/bash
if [ "$1" = "debug" ]; then cat ${JSON.stringify(models)}; exit 0; fi
if [ "$1" = "exec" ]; then
  echo $$ >> ${JSON.stringify(file('exec.pids'))}
  printf '%s\\n' "$*" >> ${JSON.stringify(file('argv.log'))}
  cat > /dev/null
  case " $* " in
    *" --experimental-json "*)
      echo '{"type":"thread.started","thread_id":"th_fb"}'
      echo '{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"ok"}}'
      echo '{"type":"turn.completed","usage":{"input_tokens":1,"cached_input_tokens":0,"output_tokens":1}}'
      exit 0;;
    *" --json "*)
      case "$STUB_HELPER" in
        quiet) sleep 300 >/dev/null 2>&1 </dev/null & echo $! >> ${JSON.stringify(file('helper.pids'))};;
        loud) sleep 300 & echo $! >> ${JSON.stringify(file('helper.pids'))};;
      esac
      echo "error: unexpected argument '--json' found" >&2
      exit 2;;
  esac
fi
exit 0
`

/** The same stand-in for Windows, which starts no shell script: an npm-shaped `codex.cmd` shim,
 *  which the driver runs under node. It starts no helper (see the helper test's skip). */
const WINDOWS_STUB = (models: string) => `const fs = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'debug') process.stdout.write(fs.readFileSync(${JSON.stringify(models)}))
if (args[0] === 'exec') {
    fs.appendFileSync(${JSON.stringify(file('exec.pids'))}, process.pid + '\\n')
    fs.appendFileSync(${JSON.stringify(file('argv.log'))}, args.join(' ') + '\\n')
    process.stdin.resume()
    process.stdin.on('end', () => {
        if (args.includes('--experimental-json')) {
            console.log('{"type":"thread.started","thread_id":"th_fb"}')
            console.log('{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"ok"}}')
            console.log('{"type":"turn.completed","usage":{"input_tokens":1,"cached_input_tokens":0,"output_tokens":1}}')
        } else {
            console.error("error: unexpected argument '--json' found")
            process.exitCode = 2
        }
    })
}
`

beforeAll(() => {
    binDir = tempDir('bismuth-fake-codex-fallback-')
    vault = tempDir('bismuth-codex-fallback-vault-')
    if (WINDOWS) {
        writeFileSync(file('codex.js'), WINDOWS_STUB(MODELS))
        writeFileSync(file('codex.cmd'), '@node "%~dp0\\codex.js" %*\r\n')
    } else {
        const stub = file('codex')
        writeFileSync(stub, STUB(MODELS))
        chmodSync(stub, 0o755)
    }
    savedPath = process.env.PATH
    process.env.PATH = `${binDir}${delimiter}${process.env.PATH ?? ''}`
})

afterAll(() => {
    process.env.PATH = savedPath
    // Whatever a failed assertion left behind, by recorded pid only.
    for (const pid of recorded) {
        try {
            process.kill(pid, 'SIGKILL')
        } catch {
            /* already gone */
        }
    }
    rmSync(binDir, { recursive: true, force: true })
    rmSync(vault, { recursive: true, force: true })
})

async function run(helper: 'none' | 'quiet' | 'loud') {
    for (const name of ['exec.pids', 'helper.pids', 'argv.log']) rmSync(file(name), { force: true })
    process.env.STUB_HELPER = helper
    const id = `codex-fallback-${++chat}`
    const c = makeChatFrameCollector(15_000)
    try {
        codex.openSession(id, vault, c.sink)
        await c.waitFor(f => f.type === 'models')
        codex.sendMessage(id, 'hello', vault, c.sink)
        await c.waitFor(f => f.type === 'done', 15_000)
        return c
    } finally {
        delete process.env.STUB_HELPER
        codex.closeChat(id)
        for (const pid of [...pidsIn('exec.pids'), ...pidsIn('helper.pids')]) recorded.add(pid)
    }
}

describe('codex retries a rejected --json with --experimental-json', () => {
    test('the retry answers the turn and the first attempt leaves no process', async () => {
        const c = await run('none')
        expect(c.frames.some(f => f.type === 'error')).toBe(false)
        expect(c.frames.some(f => f.type === 'assistant-text')).toBe(true)
        const argv = readFileSync(file('argv.log'), 'utf8').trim().split('\n')
        expect(argv).toHaveLength(2)
        expect(argv[0]).toContain(' --json ')
        expect(argv[1]).toContain(' --experimental-json ')
        expect(await waitProcessesGone(pidsIn('exec.pids'))).toEqual([])
    })

    // skipped on Windows: the codex driver cannot stop the helpers of a run that has exited there
    test.skipIf(WINDOWS).each(['quiet', 'loud'] as const)(
        'a helper the rejected first process started (%s) is stopped before the retry answers',
        async helper => {
            const started = Date.now()
            const c = await run(helper)
            const took = Date.now() - started
            expect(c.frames.some(f => f.type === 'error')).toBe(false)
            expect(c.frames.some(f => f.type === 'assistant-text')).toBe(true)
            const helpers = pidsIn('helper.pids')
            expect(helpers).toHaveLength(1)
            expect(pidsIn('exec.pids')).toHaveLength(2)
            expect(took).toBeLessThan(10_000)
            expect(await waitProcessesGone([...pidsIn('exec.pids'), ...helpers])).toEqual([])
            expect(helpers.some(p => pidAlive(p))).toBe(false)
        },
    )
})

describe('the tree kill the driver stops helpers with', () => {
    test('reaches the helper of a run that is still alive', async () => {
        // Detached on Windows so that only walking the tree reaches the helper: an attached child
        // of bun dies with its parent anyway. Attached elsewhere, to stay in the run's group.
        const run = `const h = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: process.platform === 'win32' })
            console.log(h.pid)
            setInterval(() => {}, 1000)`
        const proc = Bun.spawn([process.execPath, '-e', run], {
            stdout: 'pipe',
            // its own process group off Windows, as the driver starts a run
            ...(WINDOWS ? {} : { detached: true }),
        })
        recorded.add(proc.pid)
        const { value } = await proc.stdout.getReader().read()
        const helper = Number(new TextDecoder().decode(value).trim())
        expect(helper).toBeGreaterThan(0)
        recorded.add(helper)
        expect(pidAlive(helper)).toBe(true)
        killProcessTree(proc.pid)
        expect(await waitProcessesGone([proc.pid, helper])).toEqual([])
    })
})

describe('stopsTreeBeforeExit', () => {
    test('only Windows, with nothing parsed and the run still alive, stops the tree before the exit', () => {
        expect(codex.stopsTreeBeforeExit('win32', false, false)).toBe(true)
        expect(codex.stopsTreeBeforeExit('win32', true, false)).toBe(false)
        expect(codex.stopsTreeBeforeExit('win32', false, true)).toBe(false)
        expect(codex.stopsTreeBeforeExit('darwin', false, false)).toBe(false)
        expect(codex.stopsTreeBeforeExit('linux', false, false)).toBe(false)
    })
})
