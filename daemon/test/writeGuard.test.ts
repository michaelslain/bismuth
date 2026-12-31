import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildQueryOptions } from '../src/daemon/session'
import { writeReach } from '../../core/src/agentWriteReach.ts'
import { guardWrites } from '../../core/src/agentWriteGuard.ts'
import { READ_ONLY_SHELL_NOTE } from '../../core/src/claudeRules.ts'
import { sweepTempDirs, tempDir } from '../../core/test/tempDirs'
import type { HooksForQuery } from '../src/daemon/runHooks'
import type { VaultContext } from '../src/lib/config'
import { useOwnTemp } from '../../core/test/support/ownTemp'
import { useOwnClaudeConfig } from '../../core/test/support/ownClaudeConfig'

useOwnTemp()
useOwnClaudeConfig()

const reach = writeReach('/vault')
const outside = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: '/opt/no-such/a.plist' }, tool_use_id: 't1', cwd: '/vault' }
const inside = { ...outside, tool_input: { file_path: 'a.md' } }

async function before(hooks: HooksForQuery, input: object) {
    expect(hooks.PreToolUse).toHaveLength(1)
    return (await hooks.PreToolUse![0]!.hooks[0]!(input as never, 't1', { signal: new AbortController().signal })) as {
        hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string }
    }
}

test('a write outside is denied before the recorder hears of it, and one inside reaches it', async () => {
    const seen: string[] = []
    const recorder: HooksForQuery = {
        PreToolUse: [{ hooks: [async () => (seen.push('before'), {})], timeout: 300 }],
        PostToolUse: [{ hooks: [async () => ({})] }],
    }
    const hooks = guardWrites(reach, recorder)
    expect((await before(hooks, outside)).hookSpecificOutput?.permissionDecision).toBe('deny')
    expect(seen).toEqual([])
    expect(await before(hooks, inside)).toEqual({})
    expect(seen).toEqual(['before'])
    expect(hooks.PreToolUse![0]!.timeout).toBe(300)
    const agent = { ...inside, tool_name: 'Agent', tool_input: { prompt: 'x', isolation: 'worktree' } }
    expect(await before(hooks, agent)).toEqual({})
    expect(hooks.PostToolUse![0]).toBe(recorder.PostToolUse![0]!)
})

test('where a person answers, a write outside goes to them', async () => {
    const hooks = guardWrites(reach, {}, mode => mode === 'default')
    const decided = async (input: object, permission_mode?: string) => (await before(hooks, { ...input, permission_mode })).hookSpecificOutput?.permissionDecision
    expect(await decided(outside, 'default')).toBe('ask')
    for (const mode of ['bypassPermissions', 'acceptEdits', 'plan', 'dontAsk', undefined]) expect(await decided(outside, mode), mode).toBe('deny')
    expect(await decided(inside, 'default')).toBeUndefined()
    expect(await decided({ ...inside, tool_name: 'Agent', tool_input: { isolation: 'worktree' } }, 'default')).toBeUndefined()
})

test('a worktree is a copy without the hidden notes, and none is made beside a hook of the person\'s own', async () => {
    const root = realpathSync(tempDir('guard-vault-'))
    writeFileSync(join(root, 'open.md'), 'open')
    writeFileSync(join(root, 's.md'), '---\nvisibility: hidden\n---\nx')
    const signal = { signal: new AbortController().signal }
    const hooks = guardWrites(writeReach(root, [{ rel: 's.md', abs: join(root, 's.md') }], { sources: ['project'] }))
    const make = () => hooks.WorktreeCreate![0]!.hooks[0]!({ hook_event_name: 'WorktreeCreate', name: 'agent-1' } as never, undefined, signal)
    const { worktreePath } = ((await make()) as { hookSpecificOutput: { worktreePath: string } }).hookSpecificOutput
    expect([existsSync(join(worktreePath, 'open.md')), existsSync(join(worktreePath, 's.md'))]).toEqual([true, false])
    await hooks.WorktreeRemove![0]!.hooks[0]!({ hook_event_name: 'WorktreeRemove', worktree_path: worktreePath } as never, undefined, signal)
    expect(existsSync(worktreePath)).toBe(false)
    await expect(hooks.WorktreeRemove![0]!.hooks[0]!({ hook_event_name: 'WorktreeRemove', worktree_path: root } as never, undefined, signal)).rejects.toThrow('stays')
    mkdirSync(join(root, '.claude'))
    writeFileSync(join(root, '.claude/settings.json'), JSON.stringify({ hooks: { WorktreeCreate: [{ hooks: [] }] } }))
    await expect(make()).rejects.toThrow('worktree')
})

test('a check that breaks refuses', async () => {
    const out = await before(guardWrites({ ...reach, open: undefined as never }), inside)
    expect(out.hookSpecificOutput?.permissionDecision).toBe('deny')
})

test('a session has the guard where the vault hides something, and only the check of the settings where it does not', async () => {
    const ctx = { root: '/vault', name: 'bot', memoryDir: '/vault/.daemon/memory' } as unknown as VaultContext
    expect(buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, []).hooks?.PreToolUse?.map(m => m.matcher)).toEqual(['Write|Edit|MultiEdit|NotebookEdit'])
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [{ rel: 's.md', abs: '/vault/s.md' }])
    expect((await before(o.hooks!, outside)).hookSpecificOutput?.permissionDecision).toBe('deny')
    expect(await before(o.hooks!, inside)).toEqual({})
})

;(process.platform === 'win32' ? test.skip : test)('on macOS an old Claude Code that has no room for the rules gets a shell that writes nothing in the vault', async () => {
    const real = process.platform
    const bin = join(tempDir('claude-bin-'), 'claude')
    writeFileSync(bin, "#!/bin/sh\necho '2.1.186 (Claude Code)'\n")
    chmodSync(bin, 0o755)
    const ctx = { root: '/vault', name: 'bot', memoryDir: '/vault/.daemon/memory' } as unknown as VaultContext
    const hidden = (n: number) => Array.from({ length: n }, (_, i) => ({ rel: `f${i}/s.md`, abs: `/vault/f${i}/s.md` }))
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
        for (const [n, readOnly] of [[2, false], [600, true]] as const) {
            const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x', claudeBin: bin }, hidden(n))
            expect((o.sandbox as { filesystem: { denyWrite: string[] } }).filesystem.denyWrite.includes('/vault'), String(n)).toBe(readOnly)
            expect((o.systemPrompt as { append: string }).append.includes(READ_ONLY_SHELL_NOTE), String(n)).toBe(readOnly)
            const deny = (o.managedSettings as { permissions: { deny: string[] } }).permissions.deny
            expect(deny.some(r => r.startsWith('Edit(')), String(n)).toBe(!readOnly)
            // the file tools are kept from the hidden notes by the rules or by the check
            const write = await before(o.hooks!, { ...inside, tool_input: { file_path: 'f1/s.md' } })
            expect(write.hookSpecificOutput?.permissionDecision, String(n)).toBe(readOnly ? 'deny' : undefined)
        }
    } finally {
        Object.defineProperty(process, 'platform', { value: real })
    }
})

afterAll(sweepTempDirs)
