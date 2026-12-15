// A chat's edit while a daemon run has a shell command open is the person's, not the run's: undoing
// the run must never put it back. The chat's tool frames go through the shared emit.
import { expect, test } from 'bun:test'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { commitVault } from '../src/backup'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { readRun } from '../src/daemonRuns/store'
import { emit, type SessionSink } from '../src/chatProviders/sessionSink'
import type { ChatFrame } from '../src/chat'
import { endChatToolWrites } from '../src/chat/chatToolWrites'

function put(root: string, rel: string, data: string): void {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), data)
}

function chatIn(vault: string): SessionSink & { cwd: string } {
    return { cwd: vault, sink: () => {}, detached: false, buffer: [], turnActive: true }
}

async function recordDuring(vault: string, work: () => void): Promise<string[]> {
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('sh', {})
    work()
    await run.toolFinished('sh')
    await run.finish()
    const r = await readRun(join(vault, '.daemon'), run.id)
    return (r?.files ?? []).map(f => f.path).sort()
}

test('a file the chat edits during a run s shell command is not the run s', async () => {
    const vault = tempDir('bismuth-chatwrites-')
    put(vault, 'plan.md', 'v0')
    put(vault, 'cron.md', 'c0')
    await commitVault(vault, 'init')
    const chat = chatIn(vault)
    const files = await recordDuring(vault, () => {
        emit(chat, { type: 'tool-use', id: 't1', name: 'Edit', input: { file_path: join(vault, 'plan.md') } } as ChatFrame)
        put(vault, 'plan.md', 'v1')
        emit(chat, { type: 'tool-result', id: 't1', content: '', isError: false } as ChatFrame)
        put(vault, 'cron.md', 'c1')
    })
    expect(files).toEqual(['cron.md'])
})

test('a chat shell command covers anything; a read covers nothing', async () => {
    const vault = tempDir('bismuth-chatwrites-')
    put(vault, 'a.md', 'a0')
    put(vault, 'b.md', 'b0')
    await commitVault(vault, 'init')
    const chat = chatIn(vault)
    const read = await recordDuring(vault, () => {
        emit(chat, { type: 'tool-use', id: 'r', name: 'Read', input: { file_path: 'a.md' } } as ChatFrame)
        put(vault, 'a.md', 'a1')
        emit(chat, { type: 'tool-result', id: 'r', content: '', isError: false } as ChatFrame)
    })
    expect(read).toEqual(['a.md'])
    const shell = await recordDuring(vault, () => {
        emit(chat, { type: 'tool-use', id: 's', name: 'Bash', input: { command: 'x' } } as ChatFrame)
        put(vault, 'b.md', 'b1')
        emit(chat, { type: 'done' } as ChatFrame)
    })
    expect(shell).toEqual([])
})

test('closing the chat mid-call ends its note; so does a turn that errors', async () => {
    const vault = tempDir('bismuth-chatwrites-')
    put(vault, 'a.md', 'a0')
    put(vault, 'b.md', 'b0')
    await commitVault(vault, 'init')
    const chat = chatIn(vault)
    emit(chat, { type: 'tool-use', id: 's', name: 'Bash', input: { command: 'sleep 600' } } as ChatFrame)
    endChatToolWrites(chat)
    expect(await recordDuring(vault, () => put(vault, 'a.md', 'a1'))).toEqual(['a.md'])
    emit(chat, { type: 'tool-use', id: 's2', name: 'Bash', input: { command: 'x' } } as ChatFrame)
    emit(chat, { type: 'error', message: 'exit' } as unknown as ChatFrame)
    expect(await recordDuring(vault, () => put(vault, 'b.md', 'b1'))).toEqual(['b.md'])
})

test('a file named through a link to the vault is still the chat s', async () => {
    const vault = tempDir('bismuth-chatwrites-')
    put(vault, 'plan.md', 'v0')
    await commitVault(vault, 'init')
    const link = join(tempDir('bismuth-chatwrites-link-'), 'v')
    symlinkSync(vault, link)
    const chat = chatIn(link)
    const files = await recordDuring(vault, () => {
        emit(chat, { type: 'tool-use', id: 't', name: 'Write', input: { file_path: join(realpathSync(vault), 'plan.md') } } as ChatFrame)
        put(vault, 'plan.md', 'v1')
        emit(chat, { type: 'tool-result', id: 't', content: '', isError: false } as ChatFrame)
    })
    expect(files).toEqual([])
})
