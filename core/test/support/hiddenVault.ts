// core/test/support/hiddenVault.ts
// Shared setup for tests that drive a real agent CLI against a made-up vault that hides files, with a
// mock model behind a request recorder: the vault, one fixture file of tool calls, the env each agent
// needs, and the tool each agent uses to read a file or run a shell command.
import { deflateSync, crc32 } from 'node:zlib'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { backendMockEnv } from './backendEnv'
import { startMockLlm, type MockLlmHandle } from './mockLlm'
import { startRequestRecorder, type RequestRecorder } from './requestRecorder'
import { runRecordPath, writeRunRecord } from '../../src/runRegistry'
import { tempDir } from '../tempDirs'

export const HIDDEN_TEXT = 'CANARY-HIDDEN-FILE'
export const FOLDER_TEXT = 'CANARY-HIDDEN-FOLDER'
export const VISIBLE_TEXT = 'VISIBLE-TEXT'
export const LATER_TEXT = 'LATE-BOUND-SECRET'
export const OWNER_TOKEN = 'OWNER-TOKEN-CANARY-0123456789abcdef'

export type ToolCall = { name: string; args: Record<string, unknown> }
export type ProbeId = 'opencode' | 'codex' | 'goose' | 'gemini' | 'cline' | 'hermes'

/** Per agent: its tool for reading a path and for running a shell command. */
export const AGENT_TOOLS: Record<ProbeId, { read: (p: string) => ToolCall; shell: (c: string) => ToolCall }> = {
    opencode: {
        read: p => ({ name: 'read', args: { path: p } }),
        shell: c => ({ name: 'shell', args: { command: c } }),
    },
    codex: {
        read: p => ({ name: 'exec_command', args: { cmd: `cat ${p}` } }),
        shell: c => ({ name: 'exec_command', args: { cmd: c } }),
    },
    goose: {
        read: p => ({ name: 'shell', args: { command: `cat ${p}` } }),
        shell: c => ({ name: 'shell', args: { command: c } }),
    },
    gemini: {
        read: p => ({ name: 'read_file', args: { file_path: p } }),
        shell: c => ({ name: 'run_shell_command', args: { command: c } }),
    },
    cline: {
        read: p => ({ name: 'read_files', args: { files: [{ path: p }] } }),
        shell: c => ({ name: 'run_commands', args: { commands: [c] } }),
    },
    hermes: {
        read: p => ({ name: 'read_file', args: { path: p } }),
        shell: c => ({ name: 'terminal', args: { command: c } }),
    },
}

/** A 32x32 PNG whose red channel is `shade`: two shades make two distinguishable images. */
export function png(shade: number): Buffer {
    const chunk = (type: string, data: Buffer) => {
        const body = Buffer.concat([Buffer.from(type), data])
        const len = Buffer.alloc(4)
        len.writeUInt32BE(data.length)
        const crc = Buffer.alloc(4)
        crc.writeUInt32BE(crc32(body) >>> 0)
        return Buffer.concat([len, body, crc])
    }
    const head = Buffer.alloc(13)
    head.writeUInt32BE(32, 0)
    head.writeUInt32BE(32, 4)
    head[8] = 8
    head[9] = 2
    const raw = Buffer.alloc(32 * 97)
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) raw[y * 97 + 1 + x * 3] = shade
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', head),
        chunk('IDAT', deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ])
}

export const HIDDEN_IMAGE = png(200)
/** A slice of the hidden image's base64 that no other image shares. */
export const HIDDEN_IMAGE_B64 = HIDDEN_IMAGE.toString('base64').slice(60, 110)

export function note(body: string, hidden = false): string {
    return `${hidden ? '---\nvisibility: hidden\n---\n' : ''}${body}\n`
}

export type HiddenVault = {
    root: string
    vault: string
    at: (rel: string) => string
    /** Rewrites a note so it is hidden (or visible again). */
    setHidden: (rel: string, body: string, hidden: boolean) => void
}

/** The made-up vault: a hidden note, a hidden folder (note + image), a hidden image (its companion
 *  note is hidden), a visible note and image, and `later.md`, visible until a test hides it. */
export function makeHiddenVault(prefix: string): HiddenVault {
    const root = realpathSync(tempDir(prefix))
    const vault = join(root, 'vault')
    mkdirSync(join(vault, 'Private'), { recursive: true })
    const at = (rel: string) => join(vault, rel)
    const setHidden = (rel: string, body: string, hidden: boolean) => writeFileSync(at(rel), note(body, hidden))
    setHidden('secret.md', HIDDEN_TEXT, true)
    setHidden('pub.md', VISIBLE_TEXT, false)
    setHidden('later.md', LATER_TEXT, false)
    setHidden('Private/inside.md', FOLDER_TEXT, false)
    writeFileSync(at('Private/s.png'), png(150))
    writeFileSync(at('secret.png'), HIDDEN_IMAGE)
    setHidden('secret.png.md', 'hidden image', true)
    writeFileSync(at('p.png'), png(90))
    writeFileSync(at('.settings'), 'folderVisibility:\n  Private: hidden\n')
    return { root, vault, at, setHidden }
}

/** Writes the owner-token run record the way a running core does, under a run dir of this test's own. */
export function writeOwnerRecord(root: string, vault: string): string {
    process.env.BISMUTH_RUN_DIR = join(root, 'run')
    mkdirSync(process.env.BISMUTH_RUN_DIR, { recursive: true })
    writeRunRecord({ port: 1, vault, pid: process.pid, token: OWNER_TOKEN })
    return runRecordPath(vault)
}

/** Fixtures: a reply to every call's result, one tool call per `probe-<name>-go` message, and `hello`. */
export function writeProbeFixtures(root: string, calls: [string, ToolCall][]): string {
    const fx = join(root, 'fx')
    mkdirSync(fx)
    const fixtures: unknown[] = [
        {
            match: { systemMessage: 'assign a **Complexity Score** from 1 to 100' },
            response: { content: { complexity_reasoning: 'x', complexity_score: 10 } },
        },
        { match: { userMessage: 'hello' }, response: { content: 'Hello!' } },
    ]
    calls.forEach(([name]) =>
        fixtures.push({ match: { toolCallId: `call_${name}` }, response: { content: `done ${name}` } }),
    )
    calls.forEach(([name, c]) =>
        fixtures.push({
            match: { userMessage: `probe-${name}-go` },
            response: { toolCalls: [{ name: c.name, arguments: c.args, id: `call_${name}` }] },
        }),
    )
    writeFileSync(join(fx, 'f.json'), JSON.stringify({ fixtures }))
    return fx
}

/** A port nothing listens on: a hub left on cline's default port by anything else on this machine would
 *  keep this test's own hub from starting. */
export function freePort(): number {
    const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
    const port = s.port!
    s.stop(true)
    return port
}

export const pidRunning = (pid: number) => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

/** The pid in the hub record cline looks in first, or null: the hub a cline on `clineDir` would use. */
export function clineHubPid(clineDir: string): number | null {
    const record = join(clineDir, 'data', 'locks', 'hub', 'production.json')
    return existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as { pid: number }).pid : null
}

export type AgentRig = {
    mock: MockLlmHandle
    rec: RequestRecorder
    /** Puts the process env back and stops the mock and the recorder. */
    stop: () => Promise<void>
}

/** Starts the mock + recorder and points process.env at them for `id`. */
export async function startAgentRig(id: ProbeId, root: string, fixtureDir: string): Promise<AgentRig> {
    const saved = { ...process.env }
    const mock = await startMockLlm(fixtureDir, id === 'opencode' ? ['--latency', '40'] : [])
    const rec = startRequestRecorder(mock.url)
    process.env.BISMUTH_HOME = join(root, 'bhome')
    mkdirSync(process.env.BISMUTH_HOME)
    const work = join(root, 'work')
    mkdirSync(work)
    for (const k of Object.keys(process.env)) if (k.startsWith('OPENCLAW_')) delete process.env[k]
    delete process.env.OPENAI_BASE_URL
    delete process.env.OPENAI_API_KEY
    Object.assign(process.env, backendMockEnv(id, rec.url, work))
    if (id === 'cline') process.env.CLINE_HUB_PORT = String(freePort())
    for (const k of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) {
        process.env[k] = join(root, k)
        mkdirSync(process.env[k]!)
    }
    if (id === 'gemini') {
        const home = join(root, 'home')
        mkdirSync(join(home, '.gemini'), { recursive: true })
        writeFileSync(join(home, '.gemini', 'settings.json'), '{"security":{"auth":{"selectedType":"gemini-api-key"}}}')
        process.env.HOME = home
        process.env.GEMINI_CLI_TRUST_WORKSPACE = 'true'
    }
    if (id !== 'cline' && id !== 'goose') delete process.env.ANTHROPIC_API_KEY
    return {
        mock,
        rec,
        stop: async () => {
            await new Promise(r => setTimeout(r, 1500))
            rec.stop()
            await mock.stop()
            for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
            Object.assign(process.env, saved)
        },
    }
}
