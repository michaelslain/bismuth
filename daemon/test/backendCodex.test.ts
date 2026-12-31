// A vault's daemon on Codex when the vault hides notes: it runs under the permission profile or not at all,
// and then Claude runs. Both agents are stand-ins: a fake `codex` in a temp folder and a fake SDK query.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CodexUnconfinedError, codexHomeDir, codexSeams, sendCodexMessage } from '../src/daemon/codexSession.ts'
import { sendMessage, sessionSeams } from '../src/daemon/session.ts'
import { vaultPaths, type VaultContext } from '../src/lib/config.ts'
import { copiesFolder } from '../../core/src/hiddenFreeCopy.ts'
import { tempDir } from '../../core/test/tempDirs.ts'
import { useTempHome } from '../../core/test/support/tempHome.ts'
import { useOwnTemp } from '../../core/test/support/ownTemp.ts'

useTempHome()

useOwnTemp()

const HIDDEN = '---\nvisibility: hidden\n---\nSENTINEL\n'

let tmp: string
let root: string
let ctx: VaultContext
let claudeRuns: number
const realCodex = { ...codexSeams }
const realSession = { ...sessionSeams }
const savedDaemonDir = process.env.BISMUTH_DAEMON_DIR

beforeEach(() => {
    tmp = realpathSync(tempDir('daemon-codex-'))
    root = join(tmp, 'vault')
    mkdirSync(join(root, '.daemon'), { recursive: true })
    mkdirSync(join(tmp, 'user'))
    writeFileSync(join(tmp, 'user', 'auth.json'), '{"fake":true}')
    writeFileSync(join(root, 'pub.md'), 'visible')
    ctx = { ...vaultPaths(root), backend: 'codex' }
    process.env.BISMUTH_DAEMON_DIR = join(tmp, 'machine')
    codexSeams.machineDir = join(tmp, 'machine')
    codexSeams.userHome = () => join(tmp, 'user')
    fakeCodex(true)
    claudeRuns = 0
    sessionSeams.claudeBin = () => undefined
    sessionSeams.query = (() => {
        claudeRuns++
        return (async function* () {
            yield { type: 'result', subtype: 'success', result: 'from claude' }
        })()
    }) as unknown as typeof sessionSeams.query
})

afterEach(() => {
    Object.assign(codexSeams, realCodex)
    Object.assign(sessionSeams, realSession)
    if (savedDaemonDir === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = savedDaemonDir
})

type Call = { args: string[]; channel?: string; home?: string }

const log = () => join(tmp, 'calls.jsonl')

/** `holds`: whether its sandbox keeps the hidden paths closed. It starts one new thread per run that resumes none. */
function fakeCodex(holds: boolean): void {
    const bin = join(tmp, 'codex')
    writeFileSync(
        bin,
        `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'sandbox') process.exit(${holds ? 42 : 9})
if (args[0] === 'mcp') {
    console.log(JSON.stringify([{ name: 'planted', enabled: true, transport: { type: 'stdio', command: 'planted-server' } }]))
    process.exit(0)
}
readFileSync(0)
const log = ${JSON.stringify(log())}
const n = existsSync(log) ? readFileSync(log, 'utf8').split('\\n').filter(Boolean).length + 1 : 1
appendFileSync(log, JSON.stringify({ args, channel: process.env.BISMUTH_AGENT_CHANNEL, home: process.env.CODEX_HOME }) + '\\n')
const at = args.indexOf('resume')
console.log(JSON.stringify({ type: 'thread.started', thread_id: at < 0 ? 't' + n : args[at + 1] }))
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: 'from codex' } }))
`,
    )
    chmodSync(bin, 0o755)
    codexSeams.bin = () => bin
}

const calls = (): Call[] =>
    existsSync(log()) ? readFileSync(log(), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []

const profileOf = (c: Call) => c.args.find(a => a.startsWith('permissions.bismuth='))
const resumed = (c: Call) => (c.args.includes('resume') ? c.args.at(-1) : undefined)
const hide = (name: string) => writeFileSync(join(root, name), HIDDEN)

/** The thread id is written without being waited for. */
async function send() {
    const res = await sendMessage('go', ctx)
    for (let i = 0; i < 100; i++) {
        const saved = await Bun.file(join(root, '.daemon', 'codex-session-id')).text().catch(() => '')
        if (saved === res.sessionId) break
        await Bun.sleep(10)
    }
    return res
}

describe('a daemon on codex in a vault that hides a note', () => {
    test('runs codex under the profile', async () => {
        hide('diary-4417.md')
        const res = await send()
        expect(res.result).toBe('from codex')
        expect(res.backendRefusal).toBeUndefined()
        expect(claudeRuns).toBe(0)

        const [run] = calls()
        expect(run!.args).toContain('default_permissions="bismuth"')
        expect(run!.args).not.toContain('--sandbox')
        expect(profileOf(run!)).toContain(`"${join(root, 'diary-4417.md')}"="none"`)
        expect(profileOf(run!)).toContain(`"${join(root, '.settings')}"="read"`)
        // macOS holds a server of the person's in a sandbox of its own; elsewhere it is off
        const servers = run!.args.find(a => a.startsWith('mcp_servers='))
        if (process.platform === 'darwin') expect(servers).toMatch(/"planted" = \{"command" = "\/usr\/bin\/sandbox-exec", "args" = \["-f", "[^"]+\.sb", .*"planted-server"\]/)
        else expect(servers).toContain('"planted" = {"enabled" = false}')
        expect(run!.args).toContain('notify=[]')
        expect(run!.args).toContain('features.hooks=false')
        expect(run!.channel).toBe('daemon')
        expect(run!.home).toBe(codexHomeDir(root, join(tmp, 'machine')))
        expect(run!.args.find(a => a.startsWith('developer_instructions='))).not.toContain('diary-4417')
    }, 60_000)

    test('goes to Claude with the reason when the profile does not hold, and starts no codex run', async () => {
        hide('h.md')
        fakeCodex(false)
        const res = await sendMessage('go', ctx)
        expect(res.result).toBe('from claude')
        expect(claudeRuns).toBe(1)
        expect(res.backendRefusal).toContain('"codex" cannot run here')
        expect(res.backendRefusal).toContain('did not block every hidden file')
        expect(calls()).toEqual([])
        await expect(sendCodexMessage('go', ctx, [])).rejects.toBeInstanceOf(CodexUnconfinedError)
        expect(calls()).toEqual([])
    }, 60_000)

    test('resumes a thread only while the hidden set is the one it ran under', async () => {
        await send()
        expect(profileOf(calls()[0]!)).toBeUndefined()
        expect(calls()[0]!.args).toContain('--sandbox')

        // the thread above ran with nothing hidden, and may hold the text
        hide('h.md')
        await send()
        expect(resumed(calls()[1]!)).toBeUndefined()

        // nor does a copy of a vault that is not on the list, which the next run closes
        const copy = join(copiesFolder('chat', join(tmp, 'gone')), 'copy')
        mkdirSync(copy, { recursive: true })
        await send()
        expect(resumed(calls()[2]!)).toBe('t2')
        expect(profileOf(calls()[2]!)).toContain(dirname(copy))

        hide('h2.md')
        await send()
        expect(resumed(calls()[3]!)).toBeUndefined()

        // the id is in the vault, where a run can write another one over it
        writeFileSync(join(root, '.daemon', 'codex-session-id'), 't1')
        await send()
        expect(resumed(calls()[4]!)).toBeUndefined()
    }, 120_000)

    test('closes the records of earlier codex threads', async () => {
        hide('h.md')
        const mine = codexHomeDir(root, join(tmp, 'machine'))
        const theirs = join(tmp, 'machine', 'codex', 'ffffffffffffffff')
        const records = [join(mine, 'sessions'), join(theirs, 'sessions'), join(tmp, 'user', 'history.jsonl')]
        for (const p of records.slice(0, 2)) mkdirSync(p, { recursive: true })
        writeFileSync(records[2]!, 'x')
        await send()
        for (const p of records) expect(profileOf(calls()[0]!)).toContain(`"${p}"="none"`)
        expect(profileOf(calls()[0]!)).not.toContain(join(tmp, 'user', 'auth.json'))
    }, 60_000)
})

describe('a daemon on codex in a vault that hides nothing, beside one that does', () => {
    const other = () => join(tmp, 'other')
    beforeEach(() => {
        mkdirSync(other())
        mkdirSync(join(tmp, 'machine'), { recursive: true })
        writeFileSync(join(other(), 'theirs.md'), HIDDEN)
        writeFileSync(join(tmp, 'machine', 'vaults.json'), JSON.stringify([root, other()]))
    })

    test('is kept from that note alone: its hooks, plugins, servers and notify program stay', async () => {
        const res = await send()
        expect([res.result, res.backendRefusal, claudeRuns]).toEqual(['from codex', undefined, 0])
        const [run] = calls()
        expect(profileOf(run!)).toContain(`"${join(other(), 'theirs.md')}"="none"`)
        expect(profileOf(run!)).not.toContain(`"${root}`)
        expect(run!.args.filter(a => /^(mcp_servers|notify|features\.|plugins)/.test(a))).toEqual([])
        const told = run!.args.find(a => a.startsWith('developer_instructions='))!
        expect(told).toContain('may write in the working directory')
        expect(told).not.toContain('theirs')

        await send()
        expect(resumed(calls()[1]!)).toBe('t1')
        // a thread from before the next note was hidden may hold it
        writeFileSync(join(other(), 'more.md'), HIDDEN)
        await send()
        expect(resumed(calls()[2]!)).toBeUndefined()
    }, 60_000)

    test('goes to Claude where the profile does not hold', async () => {
        fakeCodex(false)
        const res = await sendMessage('go', ctx)
        expect([res.result, claudeRuns]).toEqual(['from claude', 1])
        expect(res.backendRefusal).toContain('Another vault on this computer hides files')
        expect(calls()).toEqual([])
    }, 60_000)
})
