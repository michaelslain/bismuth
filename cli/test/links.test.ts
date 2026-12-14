// `bismuth links`: list, accept, ignore, restore and base; the ai turns are covered by
// core/test/linkFix/service.test.ts.
import { describe, expect } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { saveSuggestions } from '../../core/src/linkFix/store'
import { linkProblemId } from '../../core/src/linkFix/problems'
import { isolateCliEnv, runCli, test } from './cliHarness'

isolateCliEnv()


const vault = () =>
    makeVault({
        'a.md': 'a [[old/Moved]] and [[Nowhere]]\n',
        'b.md': '[[a]]',
        'new/Moved.md': '[[a]]',
    })

describe('bismuth links', () => {
    test('list prints one line per problem, with its id and the fix on offer', async () => {
        const v = vault()
        const r = await runCli(v, 'links', 'list', '--json')
        expect(r.code).toBe(0)
        const rows = r.json as Array<{ id: string; link?: string; fix?: string; path: string }>
        expect(rows.map(x => x.link)).toEqual(['old/Moved', 'Nowhere'])
        expect(rows[0]).toMatchObject({ id: linkProblemId('a.md', 'old/Moved'), fix: 'link to Moved' })
        expect((await runCli(v, 'links', 'list')).code).toBe(0)
    })

    test('accept applies the fix on offer; a problem with none says so', async () => {
        const v = vault()
        const r = await runCli(v, 'links', 'accept', linkProblemId('a.md', 'old/Moved'))
        expect(r.code).toBe(0)
        expect(readFileSync(join(v, 'a.md'), 'utf8')).toBe('a [[Moved]] and [[Nowhere]]\n')
        const none = await runCli(v, 'links', 'accept', linkProblemId('a.md', 'Nowhere'))
        expect(none.code).not.toBe(0)
        expect(none.err).toContain('no suggested fix')
        expect((await runCli(v, 'links', 'accept', 'nope')).code).not.toBe(0)
    })

    test('ignore and restore move a problem out of and back into the list', async () => {
        const v = vault()
        const id = linkProblemId('a.md', 'Nowhere')
        await runCli(v, 'links', 'ignore', id)
        expect(((await runCli(v, 'links', 'list', '--json')).json as unknown[]).length).toBe(1)
        expect(((await runCli(v, 'links', 'list', '--ignored', '--json')).json as unknown[]).length).toBe(2)
        await runCli(v, 'links', 'restore', id)
        expect(((await runCli(v, 'links', 'list', '--json')).json as unknown[]).length).toBe(2)
    })

    test('a stored ai fix is accepted the same way', async () => {
        const v = vault()
        const id = linkProblemId('a.md', 'Nowhere')
        await saveSuggestions(v, [{ id, fix: { kind: 'unlink' }, reason: 'r', by: 'ai' }])
        expect((await runCli(v, 'links', 'accept', id)).code).toBe(0)
        expect(readFileSync(join(v, 'a.md'), 'utf8')).toContain('and Nowhere')
    })

    test('list shows no reason that names a note hidden after the reason was saved', async () => {
        const v = makeVault({ 'a.md': 'a [[Nowhere]]\n', 'b.md': '[[a]]', 'Divorce Lawyer.md': 'x' })
        const id = linkProblemId('a.md', 'Nowhere')
        await saveSuggestions(v, [{ id, fix: { kind: 'unlink' }, reason: 'it is already covered by Divorce Lawyer', by: 'ai' }])
        writeFileSync(join(v, 'Divorce Lawyer.md'), '---\nvisibility: hidden\n---\nx')
        const was = process.env.BISMUTH_AGENT_CHANNEL
        process.env.BISMUTH_AGENT_CHANNEL = 'chat' // as an agent
        const r = await runCli(v, 'links', 'list', '--json').finally(() => {
            if (was === undefined) delete process.env.BISMUTH_AGENT_CHANNEL
            else process.env.BISMUTH_AGENT_CHANNEL = was
        })
        expect(r.code).toBe(0)
        expect(JSON.stringify(r.json)).not.toContain('Divorce')
        expect((r.json as Array<{ id: string; fix?: string }>).find(x => x.id === id)?.fix).toBe('turn into plain text')
    })

    test('base makes the base once', async () => {
        const v = vault()
        const first = await runCli(v, 'links', 'base', '--json')
        expect(first.err).toBe('')
        expect(first.json).toEqual({ path: 'broken and lonely notes.base.jsonl', created: true })
        expect((await runCli(v, 'links', 'base', '--json')).json).toEqual({ path: 'broken and lonely notes.base.jsonl', created: false })
    })

    test('suggest --if-shown with no links base calls no ai', async () => {
        const r = await runCli(vault(), 'links', 'suggest', '--if-shown', '--fast', '--limit', '20', '--json')
        expect(r.code).toBe(0)
        expect(r.json).toEqual({ suggested: 0, failed: 0 })
    })
})
