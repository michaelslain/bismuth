import { test, expect, describe } from 'bun:test'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../../src/server'
import { resolveSource } from '../../src/bases/source'
import { normalizeSource } from '../../src/bases/sourceSpec'
import { buildVaultRows } from '../../src/basesData'
import { linkProblemId } from '../../src/linkFix/problems'
import { fixText, movedFix, aiDenyEntries } from '../../src/linkFix/rows'
import { LINK_FIXES_FILE, loadLinkFixes, retireUnanswered, saveSuggestions, setIgnored } from '../../src/linkFix/store'
import { makeVault, tempDir } from '../helpers'
import { agentFetch, ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-links-run-')

const links = (root: string, where?: string, deny: Awaited<ReturnType<typeof aiDenyEntries>> | null = []) =>
    resolveSource({ kind: 'links', where }, { root, aiDeny: deny ? async () => deny : undefined })

describe('rows', () => {
    const vault = () =>
        makeVault({
            'a.md': '[[old/Moved]] [[Nowhere]] [[b]]',
            'b.md': 'back [[a]]',
            'lonely.md': 'nothing here',
            'new/Moved.md': 'x [[a]]',
        })

    test('a row is the problem on its note, with a free fix when the note moved', async () => {
        const rows = await links(vault())
        expect(rows.map(r => [r.file.path, r.note])).toEqual([
            [
                'a.md',
                {
                    problem: 'broken link',
                    link: 'old/Moved',
                    line: 1,
                    fix: 'link to Moved',
                    reason: 'the note is in new',
                    'suggested by': 'bismuth',
                    ignored: false,
                },
            ],
            ['a.md', { problem: 'broken link', link: 'Nowhere', line: 1, ignored: false }],
            ['lonely.md', { problem: 'lonely note', ignored: false }],
        ])
        expect(rows[0].linkFix).toEqual({
            id: linkProblemId('a.md', 'old/Moved'),
            problem: 'broken link',
            target: 'old/Moved',
            fix: { kind: 'retarget', to: 'new/Moved.md' },
            by: 'bismuth',
            ignored: false,
        })
    })

    test('where reads problem, link, ignored and file.*, and from: scopes like notes', async () => {
        const root = vault()
        expect((await links(root, 'problem == "lonely note"')).map(r => r.file.name)).toEqual(['lonely'])
        expect((await links(root, 'link == "Nowhere"')).length).toBe(1)
        expect((await links(root, '!ignored && file.name == "a"')).length).toBe(2)
        await setIgnored(root, linkProblemId('lonely.md', ''), true)
        expect((await links(root, '!ignored')).length).toBe(2)
        expect((await links(root, 'ignored'))[0].note.ignored).toBe(true)
    })

    test('the source reads as a string, `links where`, or an object', () => {
        expect(normalizeSource('links', {})).toEqual({ kind: 'links' })
        expect(normalizeSource('links where !ignored', {})).toEqual({ kind: 'links', where: '!ignored' })
        expect(normalizeSource({ kind: 'links', from: '[[X]]' }, {})).toEqual({ kind: 'links', from: '[[X]]' })
    })

    test('without a deny list no fix names another note', async () => {
        const rows = await links(vault(), undefined, null)
        expect(rows.every(r => r.note.fix === undefined)).toBe(true)
    })

    test('a row carries noAi when its own note is hidden from ai, or no deny list is known', async () => {
        const root = makeVault({
            'pub.md': '[[Nope]]',
            'hid.md': '---\nvisibility: hidden\n---\n[[Nope2]]',
            'chat.md': '---\nvisibility: chat-only\n---\n[[Nope3]]',
        })
        const deny = await aiDenyEntries(root)
        const flag = async (d: typeof deny | null) =>
            Object.fromEntries((await links(root, undefined, d)).map(r => [r.file.path, r.linkFix?.noAi]))
        expect(await flag(deny)).toEqual({ 'pub.md': undefined, 'hid.md': true, 'chat.md': true })
        expect(await flag(null)).toEqual({ 'pub.md': true, 'hid.md': true, 'chat.md': true })
    })

    test('a create fix is dropped when a file differs only by case, and tried rides on the row', async () => {
        const root = makeVault({ 'Kant.md': 'x [[a]]', 'a.md': '[[kant]] [[zzz]]' })
        const id = linkProblemId('a.md', 'kant')
        await saveSuggestions(root, [{ id, fix: { kind: 'create', path: 'kant.md' }, reason: 'x', by: 'ai' }])
        const row = (await links(root)).find(r => r.linkFix?.id === id)
        expect(row?.note.fix).toBeUndefined()
        expect(row?.linkFix?.tried).toBeUndefined()
        const other = linkProblemId('a.md', 'zzz')
        await retireUnanswered(root, new Map([[other, undefined]]))
        expect((await links(root)).find(r => r.linkFix?.id === other)?.linkFix?.tried).toBe(true)
    })

    test('a stored suggestion is used, and dropped once its target is gone', async () => {
        const root = vault()
        const id = linkProblemId('a.md', 'Nowhere')
        await saveSuggestions(root, [
            { id, fix: { kind: 'retarget', to: 'b.md' }, reason: 'same topic', by: 'ai' },
            { id: linkProblemId('lonely.md', ''), fix: { kind: 'relate', to: 'gone.md' }, reason: 'x', by: 'ai' },
        ])
        const rows = await links(root)
        const r = rows.find(x => x.linkFix?.id === id)!
        expect(r.note).toMatchObject({ fix: 'link to b', reason: 'same topic', 'suggested by': 'ai' })
        expect(rows.find(x => x.note.problem === 'lonely note')!.note.fix).toBeUndefined()
    })
})

describe('fixText + movedFix', () => {
    test('sentences, with the full path when two notes share a name', () => {
        expect(fixText({ kind: 'retarget', to: 'a/Kant.md' }, ['a/Kant', 'b'])).toBe('link to Kant')
        expect(fixText({ kind: 'retarget', to: 'a/Kant.md' }, ['a/Kant.md', 'b/Kant.md'])).toBe('link to a/Kant')
        expect(fixText({ kind: 'create', path: 'New.md' }, [])).toBe('make the note New')
        expect(fixText({ kind: 'unlink' }, [])).toBe('turn into plain text')
        expect(fixText({ kind: 'relate', to: 'x/Y.md' }, [])).toBe('relate to Y')
        expect(fixText({ kind: 'leave' }, [])).toBe('leave as it is')
    })

    test('moved needs exactly one note with that name', () => {
        const p = { id: 'i', kind: 'broken link' as const, path: 'a.md', target: 'old/Moved' }
        expect(movedFix(p, ['x/Moved', 'y'])?.fix).toEqual({ kind: 'retarget', to: 'x/Moved.md' })
        expect(movedFix(p, ['x/Moved', 'y/Moved'])).toBeUndefined()
        expect(movedFix(p, ['y'])).toBeUndefined()
        expect(movedFix(p, ['Moved'])?.reason).toBe('the note is in the vault root')
    })
})

describe('store', () => {
    test('one line per id; a damaged line is skipped on read and kept on rewrite; writers do not lose each other', async () => {
        const root = tempDir('bismuth-links-store-')
        mkdirSync(join(root, '.daemon'))
        writeFileSync(
            join(root, LINK_FIXES_FILE),
            `not json\n{"id":"keep","ignored":true}\n{"id":"bad","fix":{"kind":"nope"},"reason":"","by":"ai"}\n`,
        )
        await Promise.all(
            Array.from({ length: 25 }, (_, i) =>
                saveSuggestions(root, [{ id: `s${i}`, fix: { kind: 'unlink' }, reason: 'r', by: 'bismuth' }]),
            ),
        )
        await setIgnored(root, 's3', true)
        await setIgnored(root, 'keep', true)
        const { suggestions, ignored } = await loadLinkFixes(root)
        expect(suggestions.size).toBe(25)
        expect([...ignored].sort()).toEqual(['keep', 's3'])
        const lines = readFileSync(join(root, LINK_FIXES_FILE), 'utf8').trim().split('\n')
        // a line the parser does not understand is written back as it was
        expect(lines).toContain('not json')
        expect(lines).toContain('{"id":"bad","fix":{"kind":"nope"},"reason":"","by":"ai"}')
        const ids = lines.filter(l => l !== 'not json').map(l => JSON.parse(l).id)
        expect(new Set(ids).size).toBe(ids.length)
        await setIgnored(root, 'keep', false)
        expect((await loadLinkFixes(root)).ignored.has('keep')).toBe(false)
    })
})

describe('POST /rows as an agent', () => {
    test('never returns a row for, or a fix naming, a hidden note', async () => {
        const vault = makeVault({
            'pub.md': '[[gone/Secret]] [[gone/Pub2]] [[Nope]]',
            'pub2.md': '[[pub]]',
            'new/Pub2.md': '[[pub]]',
            'new/Secret.md': '---\nvisibility: hidden\n---\nsecret',
            'hid.md': '---\nvisibility: hidden\n---\n[[Hidden Broken]]',
        })
        const stored = linkProblemId('pub.md', 'Nope')
        await saveSuggestions(vault, [{ id: stored, fix: { kind: 'retarget', to: 'new/Secret.md' }, reason: 'x', by: 'ai' }])
        const server = createServer({ vault, port: 0 })
        try {
            const rowsAs = async (send: typeof ownerFetch) =>
                (await (
                    await send(`http://localhost:${server.port}/rows`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ spec: { kind: 'links' } }),
                    })
                ).json()) as Array<{ file: { path: string }; note: Record<string, unknown> }>
            const agent = await rowsAs(agentFetch)
            const owner = await rowsAs(ownerFetch)
            // the agent sees no row for a hidden note and no word of one
            expect(agent.some(r => r.file.path === 'hid.md' || r.file.path === 'new/Secret.md')).toBe(false)
            expect(JSON.stringify(agent)).not.toContain('new/Secret')
            expect(JSON.stringify(agent)).not.toContain('secret')
            // the owner sees those rows, but no fix names a note hidden from ai
            expect(owner.some(r => r.file.path === 'hid.md')).toBe(true)
            for (const rows of [agent, owner]) {
                expect(rows.find(r => r.note.link === 'gone/Secret')?.note.fix).toBeUndefined()
                expect(rows.find(r => r.note.link === 'Nope')?.note.fix).toBeUndefined()
                expect(rows.find(r => r.note.link === 'gone/Pub2')?.note.fix).toBe('link to Pub2')
                expect(JSON.stringify(rows.map(r => r.note))).not.toContain('Secret.md')
            }
        } finally {
            server.stop(true)
        }
    })
})

describe('3,000 notes', () => {
    const root = tempDir('bismuth-links-perf-')
    test('the resolve adds under a second to source: notes', async () => {
        for (let i = 0; i < 3000; i++) {
            const dir = join(root, `d${i % 30}`)
            mkdirSync(dir, { recursive: true })
            writeFileSync(
                join(dir, `n${i}.md`),
                `---\ntags: [t${i % 7}]\n---\nSee [[n${(i + 1) % 3000}]], [[d3/n${(i * 7) % 3000}]], [[Missing ${i % 40}]] and \`[[code]]\`.\n`,
            )
        }
        const vaultRows = () => buildVaultRows(root)
        const rowsOnce = await vaultRows()
        // This process's own CPU time (ms), so a busy machine does not fail the bound.
        const cpu = () => {
            const u = process.cpuUsage()
            return (u.user + u.system) / 1000
        }
        const t0 = cpu()
        const notes = await resolveSource({ kind: 'notes' }, { root, vaultRows: async () => rowsOnce })
        const t1 = cpu()
        const found = await resolveSource({ kind: 'links' }, { root, vaultRows: async () => rowsOnce, aiDeny: async () => [] })
        const t2 = cpu()
        console.log(`notes ${(t1 - t0).toFixed(0)} ms cpu, links ${(t2 - t1).toFixed(0)} ms cpu, ${notes.length} notes, ${found.length} problems`)
        expect(notes.length).toBe(3000)
        expect(found.length).toBeGreaterThan(0)
        // CPU time counts every thread (about 1 s for ~0.4 s of wall clock), so the bound is 3x that.
        expect(t2 - t1 - (t1 - t0)).toBeLessThan(3000)
    })
})

describe('a stored reason that names a note hidden after it was saved', () => {
    const hide = (root: string) =>
        writeFileSync(join(root, 'Divorce Lawyer.md'), '---\nvisibility: hidden\n---\nsecret')
    const setup = async () => {
        const root = makeVault({
            'a.md': 'see [[Nowhere]]',
            'b.md': '[[a]]',
            'Divorce Lawyer.md': 'a note',
        })
        const id = linkProblemId('a.md', 'Nowhere')
        await saveSuggestions(root, [{ id, fix: { kind: 'unlink' }, reason: 'it is already covered by Divorce Lawyer', by: 'ai' }])
        return { root, id }
    }
    const reasonOf = (rows: Awaited<ReturnType<typeof links>>, id: string) => rows.find(r => r.linkFix?.id === id)!.note

    test('is shown while the note is visible', async () => {
        const { root, id } = await setup()
        const note = reasonOf(await links(root, undefined, await aiDenyEntries(root)), id)
        expect(note).toMatchObject({ fix: 'turn into plain text', reason: 'it is already covered by Divorce Lawyer' })
    })

    test('is not shown once the note is hidden, though no suggestFor ran; the fix stays', async () => {
        const { root, id } = await setup()
        hide(root)
        const note = reasonOf(await links(root, undefined, await aiDenyEntries(root)), id)
        expect(note.fix).toBe('turn into plain text')
        expect(note.reason).toBe('')
        expect(JSON.stringify(note)).not.toContain('Divorce')
    })

    test('is not shown to a caller for whom hidden notes read as missing', async () => {
        const { root, id } = await setup()
        hide(root)
        const deny = await aiDenyEntries(root)
        const rows = await resolveSource({ kind: 'links' }, { root, aiDeny: async () => deny, hidden: p => p === 'Divorce Lawyer.md' })
        expect(reasonOf(rows, id).reason).toBe('')
    })

    test('an ai reason is withheld when the deny list is not known; a bismuth one is not', async () => {
        const { root, id } = await setup()
        expect(reasonOf(await links(root, undefined, null), id).reason).toBe('')
        await saveSuggestions(root, [{ id: linkProblemId('a.md', 'Nowhere'), fix: { kind: 'unlink' }, reason: 'plain words', by: 'bismuth' }])
        expect(reasonOf(await links(root, undefined, null), id).reason).toBe('plain words')
    })

    test('POST /rows as an agent carries no such reason', async () => {
        const { root } = await setup()
        hide(root)
        const server = createServer({ vault: root, port: 0 })
        try {
            const res = await agentFetch(`http://localhost:${server.port}/rows`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ spec: { kind: 'links' } }),
            })
            const text = await res.text()
            expect(res.status).toBe(200)
            expect(text).toContain('turn into plain text')
            expect(text).not.toContain('Divorce')
        } finally {
            server.stop(true)
        }
    })
})
