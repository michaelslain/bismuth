// The recorder's tool wiring: which tools can write, the SDK hooks, the Codex item mapping, and a
// recorder that throws never reaching the run. Real recorder against a scratch git vault where the
// recorded files matter; a fake recorder where the calls themselves do.
import { test, expect, afterEach } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    beginRun,
    codexItemTracker,
    codexTouchOf,
    recorderHooks,
    runFields,
    touchOf,
} from '../src/daemon/runHooks'
import { buildQueryOptions } from '../src/daemon/session'
import { commitVault } from '../../core/src/backup'
import { startRunRecorder, type RunRecorder, type ToolTouch } from '../../core/src/daemonRuns/recorder'
import { readRun } from '../../core/src/daemonRuns/store'
import { vaultPaths, type VaultContext } from '../src/lib/config'

const made: string[] = []
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function vault(files: Record<string, string>): Promise<string> {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-runhooks-'))
    made.push(root)
    for (const [rel, text] of Object.entries(files)) {
        mkdirSync(join(root, rel, '..'), { recursive: true })
        writeFileSync(join(root, rel), text)
    }
    await commitVault(root, 'init')
    return root
}

type Call = [string, string, ToolTouch | undefined]
function fake(): { rec: RunRecorder; calls: Call[] } {
    const calls: Call[] = []
    const rec: RunRecorder = {
        id: 'r1',
        toolStarted: async (k, t) => void calls.push(['start', k, t]),
        toolFinished: async (k, t) => void calls.push(['finish', k, t]),
        finish: async () => ({ run: 'r1', files: 0 }),
    }
    return { rec, calls }
}

/** What the SDK hands a hook. */
const input = (event: string, tool: string, tool_input: unknown, id: string, extra = {}) => ({
    hook_event_name: event,
    tool_name: tool,
    tool_input,
    tool_use_id: id,
    session_id: 's',
    transcript_path: '',
    cwd: '/',
    ...extra,
})
const fire = (h: unknown, i: object) =>
    (h as (i: object, id: string, o: object) => Promise<unknown>)(i, 'x', { signal: new AbortController().signal })

test('touchOf: file tools name their path, Bash and MCP tools touch anything, readers touch nothing', () => {
    expect(touchOf('Write', { file_path: '/v/a.md', content: 'x' })).toEqual({ paths: ['/v/a.md'] })
    expect(touchOf('Edit', { file_path: 'a.md' })).toEqual({ paths: ['a.md'] })
    expect(touchOf('MultiEdit', { file_path: 'a.md', edits: [] })).toEqual({ paths: ['a.md'] })
    expect(touchOf('NotebookEdit', { notebook_path: 'n.ipynb' })).toEqual({ paths: ['n.ipynb'] })
    expect(touchOf('Write', {})).toEqual({})
    expect(touchOf('Write', null)).toEqual({})
    expect(touchOf('Bash', { command: 'rm -rf x' })).toEqual({})
    expect(touchOf('mcp__bismuth__remember', {})).toEqual({})
    expect(touchOf('mcp__bismuth__bismuth_cli', { args: [] })).toEqual({})
    expect(touchOf('SomeToolWeNeverHeardOf', {})).toEqual({})
    for (const t of ['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'ToolSearch', 'Agent', 'Task', 'mcp__bismuth__recall'])
        expect(touchOf(t, {})).toBeNull()
})

test('hooks: a writing tool is snapshotted before and after, keyed by its call id', async () => {
    const { rec, calls } = fake()
    const h = recorderHooks(rec)
    await fire(h.PreToolUse![0]!.hooks[0], input('PreToolUse', 'Write', { file_path: 'a.md' }, 't1'))
    await fire(h.PostToolUse![0]!.hooks[0], input('PostToolUse', 'Write', { file_path: 'a.md' }, 't1'))
    expect(calls).toEqual([
        ['start', 't1', { paths: ['a.md'] }],
        ['finish', 't1', { paths: ['a.md'] }],
    ])
})

test('hooks: a tool that cannot write costs no snapshot', async () => {
    const { rec, calls } = fake()
    const h = recorderHooks(rec)
    for (const [ev, hook] of [
        ['PreToolUse', h.PreToolUse],
        ['PostToolUse', h.PostToolUse],
        ['PostToolUseFailure', h.PostToolUseFailure],
    ] as const)
        await fire(hook![0]!.hooks[0], input(ev, 'Read', { file_path: 'a.md' }, 't2'))
    expect(calls).toEqual([])
})

test('hooks: a background Bash stays open until the session ends, a failed launch does not', async () => {
    const { rec, calls } = fake()
    const h = recorderHooks(rec)
    const bg = { command: 'long-job', run_in_background: true }
    await fire(h.PreToolUse![0]!.hooks[0], input('PreToolUse', 'Bash', bg, 'b1'))
    await fire(h.PostToolUse![0]!.hooks[0], input('PostToolUse', 'Bash', bg, 'b1'))
    expect(calls.map(c => c[0])).toEqual(['start'])
    await fire(h.PreToolUse![0]!.hooks[0], input('PreToolUse', 'Bash', bg, 'b2'))
    await fire(h.PostToolUseFailure![0]!.hooks[0], input('PostToolUseFailure', 'Bash', bg, 'b2', { error: 'x' }))
    expect(calls.map(c => `${c[0]}:${c[1]}`)).toEqual(['start:b1', 'start:b2', 'finish:b2'])
    // an ordinary Bash closes at once
    await fire(h.PreToolUse![0]!.hooks[0], input('PreToolUse', 'Bash', { command: 'ls' }, 'b3'))
    await fire(h.PostToolUse![0]!.hooks[0], input('PostToolUse', 'Bash', { command: 'ls' }, 'b3'))
    expect(calls.slice(-1)[0]![0]).toBe('finish')
})

test('hooks: a subagent tool call is covered like the session own', async () => {
    const { rec, calls } = fake()
    const h = recorderHooks(rec)
    const sub = { agent_id: 'sub-1', agent_type: 'general-purpose' }
    await fire(h.PreToolUse![0]!.hooks[0], input('PreToolUse', 'Bash', { command: 'touch x' }, 's1', sub))
    await fire(h.PostToolUse![0]!.hooks[0], input('PostToolUse', 'Bash', { command: 'touch x' }, 's1', sub))
    expect(calls.map(c => `${c[0]}:${c[1]}`)).toEqual(['start:s1', 'finish:s1'])
})

test('hooks: a recorder that throws never reaches the session', async () => {
    const boom = async () => {
        throw new Error('recorder down')
    }
    const h = recorderHooks({ id: 'r', toolStarted: boom, toolFinished: boom, finish: boom })
    const out = [
        await fire(h.PreToolUse![0]!.hooks[0], input('PreToolUse', 'Bash', {}, 't')),
        await fire(h.PostToolUse![0]!.hooks[0], input('PostToolUse', 'Bash', {}, 't')),
        await fire(h.PostToolUseFailure![0]!.hooks[0], input('PostToolUseFailure', 'Bash', {}, 't')),
    ]
    expect(out).toEqual([{}, {}, {}])
})

test('buildQueryOptions hooks the recorder in only for a recorded run', () => {
    const ctx = { root: '/vault', name: 'Atlas', memoryDir: '/vault/.daemon/memory' } as unknown as VaultContext
    const tools = { persona: 'p' }
    // the check of a write of the settings is there for every session, and is all an unrecorded one has
    for (const opts of [undefined, { model: 'haiku' }]) expect(Object.keys(buildQueryOptions(ctx, opts, undefined, tools).hooks ?? {})).toEqual(['PreToolUse'])
    const o = buildQueryOptions(ctx, { recorder: fake().rec }, undefined, tools)
    expect(Object.keys(o.hooks ?? {}).sort()).toEqual(['PostToolUse', 'PostToolUseFailure', 'PreToolUse'])
})

test('hooks against the real recorder: the file a Write made is recorded, a read is not', async () => {
    const root = await vault({ 'a.md': 'one\n' })
    const rec = await startRunRecorder(root, { kind: 'cron', name: 't' })
    const h = recorderHooks(rec)
    await fire(h.PreToolUse![0]!.hooks[0], input('PreToolUse', 'Write', { file_path: join(root, 'a.md') }, 'w1'))
    writeFileSync(join(root, 'a.md'), 'two\n')
    await fire(h.PostToolUse![0]!.hooks[0], input('PostToolUse', 'Write', { file_path: join(root, 'a.md') }, 'w1'))
    await fire(h.PreToolUse![0]!.hooks[0], input('PreToolUse', 'Read', { file_path: 'a.md' }, 'r1'))
    expect(await rec.finish()).toEqual({ run: rec.id, files: 1 })
    const r = await readRun(join(root, '.daemon'), rec.id)
    expect(r!.files.map(f => f.path)).toEqual(['a.md'])
    expect(r!.others).toEqual([])
})

// ── Codex ───────────────────────────────────────────────────────────────────

test('codexTouchOf: commands and tools touch anything, a file change names its paths', () => {
    expect(codexTouchOf({ type: 'command_execution', command: 'ls' })).toEqual({})
    expect(codexTouchOf({ type: 'mcp_tool_call', server: 'bismuth', tool: 'remember' })).toEqual({})
    expect(codexTouchOf({ type: 'mcp_tool_call', server: 'bismuth', tool: 'recall' })).toBeNull()
    expect(
        codexTouchOf({ type: 'file_change', changes: [{ path: '/v/a.md', kind: 'update' }, { path: '/v/b.md', kind: 'add' }] }),
    ).toEqual({ paths: ['/v/a.md', '/v/b.md'] })
    expect(codexTouchOf({ type: 'file_change' })).toEqual({})
    expect(codexTouchOf({ type: 'agent_message', text: 'hi' })).toBeNull()
    expect(codexTouchOf({ type: 'reasoning' })).toBeNull()
})

test('codex: command_execution and mcp_tool_call start and finish, file_change finishes with its paths', async () => {
    const { rec, calls } = fake()
    const t = codexItemTracker(rec)
    await t.handle({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'ls' } })
    await t.handle({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'ls' } })
    await t.handle({ type: 'item.started', item: { id: 'i2', type: 'mcp_tool_call', server: 's', tool: 'x' } })
    await t.handle({ type: 'item.completed', item: { id: 'i2', type: 'mcp_tool_call', server: 's', tool: 'x' } })
    await t.handle({ type: 'item.started', item: { id: 'i3', type: 'file_change', changes: [{ path: 'a.md', kind: 'add' }] } })
    await t.handle({ type: 'item.completed', item: { id: 'i3', type: 'file_change', changes: [{ path: 'a.md', kind: 'add' }] } })
    await t.handle({ type: 'item.completed', item: { id: 'i4', type: 'agent_message', text: 'done' } })
    await t.handle({ type: 'thread.started', thread_id: 'x' })
    expect(calls).toEqual([
        ['start', 'i1', {}],
        ['finish', 'i1', {}],
        ['start', 'i2', {}],
        ['finish', 'i2', {}],
        ['finish', 'i3', { paths: ['a.md'] }],
    ])
})

test('codex: a start that arrives with its completion is late: only the finish is made, so the previous snapshot is the before', async () => {
    const { rec, calls } = fake()
    const t = codexItemTracker(rec)
    const item = { id: 'i1', type: 'command_execution', command: 'echo hi > a.md' }
    await t.handle({ type: 'item.started', item }, new Set(['i1']))
    await t.handle({ type: 'item.completed', item }, new Set(['i1']))
    expect(calls).toEqual([['finish', 'i1', {}]])
})

test('codex: late command is claimed against the real recorder (the file it wrote is the daemon\'s)', async () => {
    const root = await vault({ 'a.md': 'one\n' })
    const rec = await startRunRecorder(root, { kind: 'cron', name: 't' })
    const t = codexItemTracker(rec)
    const item = { id: 'i1', type: 'command_execution', command: 'echo two > a.md' }
    writeFileSync(join(root, 'a.md'), 'two\n') // already written when its start is read
    await t.handle({ type: 'item.started', item }, new Set(['i1']))
    await t.handle({ type: 'item.completed', item }, new Set(['i1']))
    await rec.finish()
    const r = await readRun(join(root, '.daemon'), rec.id)
    expect(r!.files.map(f => f.path)).toEqual(['a.md'])
    expect(r!.others).toEqual([])
})

test('codex: a tracker over a recorder that throws never rejects', async () => {
    const boom = async () => {
        throw new Error('down')
    }
    const t = codexItemTracker({ id: 'r', toolStarted: boom, toolFinished: boom, finish: boom })
    await t.handle({ type: 'item.started', item: { id: 'i', type: 'command_execution' } })
    await t.handle({ type: 'item.completed', item: { id: 'i', type: 'command_execution' } })
})

// ── beginRun ────────────────────────────────────────────────────────────────

test('beginRun: a start that throws gives a run with no recorder and no id', async () => {
    const run = await beginRun(vaultPaths('/nowhere'), { kind: 'cron', name: 'x' }, async () => {
        throw new Error('no')
    })
    expect(run.id).toBeUndefined()
    expect(run.recorder).toBeUndefined()
    expect(await run.finish()).toBeUndefined()
})

test('beginRun: every call of a recorder that throws is swallowed', async () => {
    const boom = async () => {
        throw new Error('down')
    }
    const run = await beginRun(vaultPaths('/nowhere'), { kind: 'cron', name: 'x' }, async () => ({
        id: 'r',
        toolStarted: boom,
        toolFinished: boom,
        finish: boom,
    }))
    await run.recorder!.toolStarted('k', {})
    await run.recorder!.toolFinished('k')
    expect(await run.finish()).toBeUndefined()
    expect(await run.recorder!.finish()).toBeUndefined()
})

test('runFields: files only when above 0', () => {
    expect(runFields(undefined)).toEqual({})
    expect(runFields({ run: 'r', files: 0 })).toEqual({ run: 'r' })
    expect(runFields({ run: 'r', files: 3 })).toEqual({ run: 'r', files: 3 })
})
