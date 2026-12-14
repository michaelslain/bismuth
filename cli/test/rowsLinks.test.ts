import { expect } from 'bun:test'
import { makeVault } from '../../core/test/helpers'
import { isolateCliEnv, runCli, test } from './cliHarness'

isolateCliEnv()

const vault = () => makeVault({ 'a.md': '[[old/Moved]] [[Nowhere]]', 'new/Moved.md': '[[a]]', 'lone.md': 'x' })

test('`rows --links` lists the problems and --where filters them', async () => {
    const root = vault()
    const all = await runCli(root, 'rows', '--links')
    expect(all.code).toBe(0)
    expect(all.json.map((r: any) => r.note.problem)).toEqual(['broken link', 'broken link', 'lonely note'])
    // the owner's own hand has no deny list, so the moved note is offered
    expect(all.json[0].note.fix).toBe('link to Moved')
    const lonely = await runCli(root, 'rows', '--links', '--where', 'problem == "lonely note"')
    expect(lonely.json.map((r: any) => r.file.path)).toEqual(['lone.md'])
})

test('`base validate` accepts a links base and the link source reaches `base render`', async () => {
    const root = vault()
    await runCli(root, 'base', 'create', 'Problems.base.jsonl', '--view', 'table', '--source', 'links where !ignored')
    const v = await runCli(root, 'base', 'validate', 'Problems.base.jsonl')
    expect(v.code).toBe(0)
    expect(v.json).toEqual({ ok: true, errors: [] })
    const r = await runCli(root, 'base', 'render', 'Problems.base.jsonl')
    expect(r.code).toBe(0)
    expect(JSON.stringify(r.json)).toContain('Nowhere')
})
