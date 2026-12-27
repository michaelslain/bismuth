import { expect, test } from 'bun:test'
import { buildQueryOptions } from '../src/daemon/session'
import { writeReach } from '../../core/src/agentWriteReach.ts'
import { guardWrites } from '../../core/src/agentWriteGuard.ts'
import type { HooksForQuery } from '../src/daemon/runHooks'
import type { VaultContext } from '../src/lib/config'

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
    expect((await before(hooks, agent)).hookSpecificOutput?.permissionDecision).toBe('deny')
    expect(hooks.PostToolUse).toBe(recorder.PostToolUse)
})

test('where a person answers, a write outside goes to them, and a worktree is refused all the same', async () => {
    const hooks = guardWrites(reach, {}, mode => mode === 'default')
    const decided = async (input: object, permission_mode?: string) => (await before(hooks, { ...input, permission_mode })).hookSpecificOutput?.permissionDecision
    expect(await decided(outside, 'default')).toBe('ask')
    for (const mode of ['bypassPermissions', 'acceptEdits', 'plan', 'dontAsk', undefined]) expect(await decided(outside, mode), mode).toBe('deny')
    expect(await decided(inside, 'default')).toBeUndefined()
    expect(await decided({ ...inside, tool_name: 'Agent', tool_input: { isolation: 'worktree' } }, 'default')).toBe('deny')
})

test('no worktree is made, whatever asked for it', async () => {
    const make = guardWrites(reach).WorktreeCreate![0]!.hooks[0]!
    await expect(make({ hook_event_name: 'WorktreeCreate', name: 'agent-1' } as never, undefined, { signal: new AbortController().signal })).rejects.toThrow('worktree')
})

test('a check that breaks refuses', async () => {
    const out = await before(guardWrites({ ...reach, open: undefined as never }), inside)
    expect(out.hookSpecificOutput?.permissionDecision).toBe('deny')
})

test('a session has the guard where the vault hides something, and no hook where it does not', async () => {
    const ctx = { root: '/vault', name: 'bot', memoryDir: '/vault/.daemon/memory' } as unknown as VaultContext
    expect(buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, []).hooks).toBeUndefined()
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [{ rel: 's.md', abs: '/vault/s.md' }])
    expect((await before(o.hooks!, outside)).hookSpecificOutput?.permissionDecision).toBe('deny')
    expect(await before(o.hooks!, inside)).toEqual({})
})
