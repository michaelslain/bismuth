import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { getFileAccess, setFileAccess } from '../../src/fileAccess'
import { resolveSource } from '../../src/bases/source'
import { linkProblemId } from '../../src/linkFix/problems'
import { acceptLinkFix, linksBase, undoLinkFix } from '../../src/linkFix/service'
import { suggestFor } from '../../src/linkFix/suggestService'
import { LINK_FIXES_FILE, loadLinkFixes, retireUnanswered, saveSuggestions, setIgnored } from '../../src/linkFix/store'
import { aiDenyEntries } from '../../src/linkFix/rows'
import { makeVault } from '../helpers'

const read = (root: string, rel: string) => readFileSync(join(root, rel), 'utf8')
const rows = (root: string) => resolveSource({ kind: 'links' }, { root, aiDeny: () => aiDenyEntries(root) })
/** Marks problems tried the way suggestFor does: the ai answered with nothing usable. */
const markTried = (root: string, ids: string[]) => retireUnanswered(root, new Map(ids.map(id => [id, undefined] as const)))
const code = async (p: Promise<unknown>) => ((await p.then(() => null, e => e)) as { statusCode?: number } | null)?.statusCode

/** Runs `fn` with a FileAccess whose members `over` replaces. */
async function withAccess<T>(over: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
    const real = await getFileAccess()
    setFileAccess({ ...real, ...over } as typeof real)
    try {
        return await fn()
    } finally {
        setFileAccess(real)
    }
}

describe('accept and undo', () => {
    test('retarget changes only the links it names, byte for byte, and undo puts the text back', async () => {
        const text = '---\n# kept comment\ntags: [x]\n---\r\nsee [[Kantt]] and [[Kantt#h|the man]] and `[[Kantt]]`\r\n[[Other]] last line'
        const root = makeVault({ 'a.md': text, 'b.md': '[[a]] [[Other]]', 'Other.md': '[[a]]', 'ethics/Kant.md': '[[a]]' })
        const id = linkProblemId('a.md', 'Kantt')
        const { undo } = await acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'retarget', to: 'ethics/Kant.md' } })
        expect(read(root, 'a.md')).toBe(
            '---\n# kept comment\ntags: [x]\n---\r\nsee [[Kant|Kantt]] and [[Kant#h|the man]] and `[[Kantt]]`\r\n[[Other]] last line',
        )
        expect(undo).toEqual({ path: 'a.md', before: text, after: read(root, 'a.md') })
        expect((await rows(root)).some(r => r.note.link === 'Kantt')).toBe(false)
        await undoLinkFix(root, undo)
        expect(read(root, 'a.md')).toBe(text)
        expect((await rows(root)).some(r => r.note.link === 'Kantt')).toBe(true)
        // the file no longer reads what the fix left
        expect(await code(undoLinkFix(root, undo))).toBe(409)
    })

    test('unlink keeps the words, and an undo of a changed note is refused', async () => {
        const root = makeVault({ 'a.md': 'a [[Gone|the gone]] b\n', 'b.md': '[[a]]' })
        const { undo } = await acceptLinkFix(root, { id: linkProblemId('a.md', 'Gone'), path: 'a.md', fix: { kind: 'unlink' } })
        expect(read(root, 'a.md')).toBe('a the gone b\n')
        writeFileSync(join(root, 'a.md'), 'a the gone b, edited\n')
        expect(await code(undoLinkFix(root, undo))).toBe(409)
        expect(read(root, 'a.md')).toBe('a the gone b, edited\n')
    })

    test('relate makes a lonely note not lonely, keeping its frontmatter', async () => {
        const root = makeVault({ 'solo.md': '---\n# why\nrelated: ["[[Old]]"]\ntags: [t]\n---\nbody\n', 'Old.md': '[[solo]]', 'Kant.md': 'k [[Old]]' })
        const id = linkProblemId('solo.md', '')
        const before = await rows(root)
        expect(before.some(r => r.linkFix?.id === id)).toBe(false) // linked from Old
        const lone = makeVault({ 'solo.md': '---\n# why\ntags: [t]\n---\nbody\n', 'Kant.md': 'k' })
        const lid = linkProblemId('solo.md', '')
        expect((await rows(lone)).some(r => r.linkFix?.id === lid)).toBe(true)
        await acceptLinkFix(lone, { id: lid, path: 'solo.md', fix: { kind: 'relate', to: 'Kant.md' } })
        expect(read(lone, 'solo.md')).toBe('---\n# why\ntags: [t]\nrelated:\n  - "[[Kant]]"\n---\nbody\n')
        expect((await rows(lone)).some(r => r.linkFix?.id === lid)).toBe(false)
    })

    test('create makes the note a click would, never overwrites, and undo trashes it only while unchanged', async () => {
        const root = makeVault({ 'a.md': 'see [[New Topic]]\n' })
        const id = linkProblemId('a.md', 'New Topic')
        expect(await code(acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'create', path: 'Other.md' } }))).toBe(409)
        const { undo } = await acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'create', path: 'New Topic.md' } })
        expect(undo).toEqual({ path: 'New Topic.md', before: null, after: '' })
        expect(read(root, 'New Topic.md')).toBe('')
        await undoLinkFix(root, undo)
        expect(existsSync(join(root, 'New Topic.md'))).toBe(false)
        expect(readdirSync(join(root, '.trash')).some(n => n.endsWith('New Topic.md'))).toBe(true)
        // changed since: left alone
        const again = await acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'create', path: 'New Topic.md' } })
        writeFileSync(join(root, 'New Topic.md'), 'written by hand')
        expect(await code(undoLinkFix(root, again.undo))).toBe(409)
        expect(read(root, 'New Topic.md')).toBe('written by hand')
        // an existing note is never overwritten
        expect(await code(acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'create', path: 'New Topic.md' } }))).toBe(409)
    })

    test('a stale id, a gone target or a refused name is a 409 and writes nothing', async () => {
        const text = 'a [[Gone]]\n'
        const root = makeVault({ 'a.md': text, 'b.md': '[[a]]', 'X|Y.md': 'p', 'Real.md': 'r' })
        const id = linkProblemId('a.md', 'Gone')
        const fixes = [
            { id: 'nope', fix: { kind: 'unlink' as const } },
            { id, fix: { kind: 'retarget' as const, to: 'missing/Note.md' } },
            { id, fix: { kind: 'retarget' as const, to: 'X|Y.md' } },
            { id, fix: { kind: 'relate' as const, to: 'Real.md' } },
        ]
        for (const f of fixes) expect(await code(acceptLinkFix(root, { path: 'a.md', ...f }))).toBe(409)
        expect(read(root, 'a.md')).toBe(text)
    })

    test('a fix that would corrupt a quoted property is refused before anything is written', async () => {
        const text = '---\ntitle: "see [[Gone]]"\n---\nbody [[Gone]]\n'
        const root = makeVault({ 'a.md': text, 'b.md': '[[a]]', 'Say "hi".md': 'x' })
        const id = linkProblemId('a.md', 'Gone')
        expect(await code(acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'retarget', to: 'Say "hi".md' } }))).toBe(409)
        expect(read(root, 'a.md')).toBe(text)
        // the same fix to a plain name is fine, frontmatter link included
        await acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'unlink' } })
        expect(read(root, 'a.md')).toBe('---\ntitle: "see Gone"\n---\nbody Gone\n')
    })

    test('a rename that YAML would read as something else is refused in any property style, nothing written', async () => {
        const cases: Array<[string, string, string]> = [
            ['unquoted flow link', '---\nrelated: [[Gone]]\n---\nbody\n', 'Smith, John'],
            ['unquoted list item', '---\nitems:\n  - [[Gone]]\n---\nbody\n', 'a: b'],
            ['quoted property', '---\ntitle: "see [[Gone]]"\n---\nbody\n', 'Say "hi"'],
        ]
        for (const [label, text, name] of cases) {
            const root = makeVault({ 'a.md': text, 'b.md': '[[a]]', [`${name}.md`]: 'x' })
            const id = linkProblemId('a.md', 'Gone')
            expect([label, await code(acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'retarget', to: `${name}.md` } }))]).toEqual([label, 409])
            expect([label, read(root, 'a.md')]).toEqual([label, text])
        }
    })

    test('a write killed halfway leaves the note whole', async () => {
        const text = 'a [[Gone]] b\n'
        const root = makeVault({ 'a.md': text, 'b.md': '[[a]]' })
        const id = linkProblemId('a.md', 'Gone')
        const dying = {
            writeBinary: async (r: string, p: string, bytes: Uint8Array) => {
                writeFileSync(join(r, p + '.part'), bytes.slice(0, 3))
                throw new Error('disk gone')
            },
            writeNote: async () => {
                throw new Error('disk gone')
            },
        }
        await withAccess(dying, async () => {
            expect(await acceptLinkFix(root, { id, path: 'a.md', fix: { kind: 'unlink' } }).then(() => 'ok', () => 'failed')).toBe('failed')
        })
        expect(read(root, 'a.md')).toBe(text)
    })

    test('the base is found, or made once at the root', async () => {
        const root = makeVault({ 'a.md': 'x' })
        const made = await linksBase(root)
        expect(made).toEqual({ path: 'broken and lonely notes.base.jsonl', created: true })
        expect(await linksBase(root)).toEqual({ path: made.path, created: false })
        const cfg = JSON.parse(read(root, made.path).split('\n')[0]!)
        expect(cfg).toMatchObject({ type: 'base', view: 'table', source: 'links where !ignored', columns: ['broken link', 'lonely note'] })
        const other = makeVault({ 'sub/mine.base.jsonl': '{"type":"base","view":"table","source":"links"}\n' })
        expect(await linksBase(other)).toEqual({ path: 'sub/mine.base.jsonl', created: false })
    })
})

describe('notes that are not plain utf-8 text', () => {
    const raw = (root: string, rel: string) => new Uint8Array(readFileSync(join(root, rel)))
    const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])
    const utf16 = (text: string, be: boolean) => {
        const le = Buffer.from(text, 'utf16le')
        return Buffer.concat([Buffer.from(be ? [0xfe, 0xff] : [0xff, 0xfe]), be ? Buffer.from(le).swap16() : le])
    }
    const cases: Array<[string, Buffer]> = [
        ['latin-1', Buffer.from('caf\xe9 [[Gone]]\n', 'latin1')],
        ['utf-16 le with bom', utf16('a [[Gone]]\n', false)],
        ['utf-16 be with bom', utf16('a [[Gone]]\n', true)],
        ['utf-16 le without bom (ascii, so it decodes as nul-laden utf-8)', Buffer.from('a [[Gone]]\n', 'utf16le')],
    ]
    for (const [label, bytes] of cases) {
        test(`${label}: accept and undo answer 409 and the file is byte for byte unchanged`, async () => {
            const root = makeVault({ 'b.md': '[[a]]' })
            writeFileSync(join(root, 'a.md'), bytes)
            const before = raw(root, 'a.md')
            const id = linkProblemId('a.md', 'Gone')
            for (const fix of [{ kind: 'unlink' as const }, { kind: 'retarget' as const, to: 'b.md' }])
                expect([label, await code(acceptLinkFix(root, { id, path: 'a.md', fix }))]).toEqual([label, 409])
            expect(same(raw(root, 'a.md'), before)).toBe(true)
            const err = (await undoLinkFix(root, { path: 'a.md', before: 'x', after: bytes.toString('utf8') }).then(() => null, e => e)) as Error
            expect(err.message).toContain('not plain UTF-8')
            expect(same(raw(root, 'a.md'), before)).toBe(true)
        })
    }

    const bom = '\uFEFF'
    const variants: Array<[string, string]> = [
        ['bom, no frontmatter', `${bom}see [[Gone]] now\n`],
        ['bom with frontmatter', `${bom}---\n# why\ntags: [x]\n---\nsee [[Gone]] now\n`],
        ['bom, crlf, no final newline', `${bom}---\r\ntags: [x]\r\n---\r\nsee [[Gone]] now\r\nend`],
        ['crlf, no final newline, no bom', 'see [[Gone]]\r\nend'],
    ]
    for (const [label, text] of variants) {
        for (const fix of [{ kind: 'unlink' as const }, { kind: 'retarget' as const, to: 'Real.md' }]) {
            test(`${label}: ${fix.kind} then undo is byte exact and keeps the bom`, async () => {
                const root = makeVault({ 'b.md': '[[a]] [[Real]]', 'Real.md': '[[a]]' })
                writeFileSync(join(root, 'a.md'), text)
                const before = raw(root, 'a.md')
                const { undo } = await acceptLinkFix(root, { id: linkProblemId('a.md', 'Gone'), path: 'a.md', fix })
                const mid = raw(root, 'a.md')
                expect(mid[0] === 0xef && mid[1] === 0xbb && mid[2] === 0xbf).toBe(text.startsWith(bom))
                expect(same(mid, before)).toBe(false)
                await undoLinkFix(root, undo)
                expect(same(raw(root, 'a.md'), before)).toBe(true)
            })
        }
    }
    for (const text of [`${bom}body\n`, `${bom}---\n# c\ntags: [t]\n---\nbody`, `${bom}---\r\ntags: [t]\r\n---\r\nbody\r\n`]) {
        test(`relate on a lonely note with a bom (${JSON.stringify(text.slice(1, 12))}) is byte exact after undo`, async () => {
            const root = makeVault({ 'Kant.md': 'k' })
            writeFileSync(join(root, 'solo.md'), text)
            const before = raw(root, 'solo.md')
            const { undo } = await acceptLinkFix(root, { id: linkProblemId('solo.md', ''), path: 'solo.md', fix: { kind: 'relate', to: 'Kant.md' } })
            const mid = raw(root, 'solo.md')
            expect(mid[0] === 0xef && mid[1] === 0xbb && mid[2] === 0xbf).toBe(true)
            expect(readFileSync(join(root, 'solo.md'), 'utf8')).toContain('[[Kant]]')
            await undoLinkFix(root, undo)
            expect(same(raw(root, 'solo.md'), before)).toBe(true)
        })
    }
})

describe('store', () => {
    test('only a missing file reads as empty; any other failure rejects and leaves the file', async () => {
        const root = makeVault({ '.daemon/link-fixes.jsonl': '{"id":"keep","ignored":true}\n' })
        const bytes = read(root, LINK_FIXES_FILE)
        await withAccess(
            {
                readNote: async () => {
                    throw Object.assign(new Error('io'), { code: 'EIO' })
                },
            },
            async () => {
                expect(await setIgnored(root, 'new', true).then(() => 'ok', () => 'failed')).toBe('failed')
                expect(await loadLinkFixes(root).then(() => 'ok', () => 'failed')).toBe('failed')
            },
        )
        expect(read(root, LINK_FIXES_FILE)).toBe(bytes)
        expect((await loadLinkFixes(makeVault({}))).ignored.size).toBe(0)
    })

    test('a line it does not understand survives a rewrite; the rest keeps its bytes', async () => {
        const root = makeVault({
            '.daemon/link-fixes.jsonl': 'not json at all\n{"id":"z","fix":{"kind":"teleport"},"future":1}\n{"id":"i","ignored":true}\n',
        })
        await setIgnored(root, 'q', true)
        const lines = read(root, LINK_FIXES_FILE).trim().split('\n')
        expect(lines).toEqual(['not json at all', '{"id":"z","fix":{"kind":"teleport"},"future":1}', '{"id":"i","ignored":true}', '{"id":"q","ignored":true}'])
        await setIgnored(root, 'z', true)
        expect(read(root, LINK_FIXES_FILE)).toContain('{"fix":{"kind":"teleport"},"future":1,"id":"z","ignored":true}')
    })

    test('tried is remembered, and cleared by a suggestion', async () => {
        const root = makeVault({})
        await markTried(root, ['a', 'b'])
        expect([...(await loadLinkFixes(root)).tried].sort()).toEqual(['a', 'b'])
        await saveSuggestions(root, [{ id: 'a', fix: { kind: 'unlink' }, reason: 'r', by: 'ai' }])
        const s = await loadLinkFixes(root)
        expect([...s.tried]).toEqual(['b'])
        await markTried(root, ['a'])
        expect([...(await loadLinkFixes(root)).tried]).toEqual(['b'])
    })
})

describe('suggestFor', () => {
    const installed = () => ['claude'] as const
    const vault = () => {
        const files: Record<string, string> = {
            'Kant.md': 'k [[a]]',
            'secret/Hidden.md': '---\nvisibility: hidden\n---\nTOP SECRET WORDS [[Never Sent]]',
            'a.md': 'one [[Kantt]]\ntwo [[Nope]]\n[[Kant]]',
            'b.md': 'three [[Nada]]\n[[a]]',
            'c.md': 'four [[Zilch]]\n[[a]]',
        }
        return makeVault(files)
    }
    const answer = (prompt: string, pick: unknown) =>
        [...prompt.matchAll(/<problem id="([^"]+)"/g)].map(m => JSON.stringify({ id: m[1], pick, reason: 'r' })).join('\n')

    test('one turn per run, no word of a hidden note, answers saved and failures remembered', async () => {
        const root = vault()
        const prompts: string[] = []
        const r = await suggestFor(root, { limit: 2, chatProvider: 'claude' }, {
            installed,
            runTurn: async t => {
                prompts.push(t.text)
                // answers the first problem only
                const first = t.text.match(/<problem id="([^"]+)"/)![1]
                return JSON.stringify({ id: first, pick: 'unlink', reason: 'plain' })
            },
        })
        expect(prompts.length).toBe(1)
        expect(prompts[0]).not.toContain('TOP SECRET')
        expect(prompts[0]).not.toContain('Hidden')
        expect(prompts[0]!.match(/<problem /g)!.length).toBe(2) // --limit counts problems sent
        expect(r).toEqual({ suggested: 1, failed: 1 })
        const st = await loadLinkFixes(root)
        expect(st.suggestions.size).toBe(1)
        expect(st.tried.size).toBe(1)
        // the next run asks about untried problems first, never again about the one with a fix
        const second: string[] = []
        await suggestFor(root, { limit: 2, chatProvider: 'claude' }, {
            installed,
            runTurn: async t => {
                second.push(t.text)
                return answer(t.text, 'unlink')
            },
        })
        const ids = [...second[0]!.matchAll(/<problem id="([^"]+)"/g)].map(m => m[1]!)
        expect(ids.length).toBe(2)
        expect(ids.some(i => st.tried.has(i))).toBe(false)
        expect(ids.some(i => st.suggestions.has(i))).toBe(false)
    })

    test('a suggestion naming a note hidden after it was suggested is dropped from disk; refusals and tries stay', async () => {
        const root = vault()
        const idA = linkProblemId('a.md', 'Kantt')
        const idB = linkProblemId('b.md', 'Nada')
        const idC = linkProblemId('c.md', 'Zilch')
        await saveSuggestions(root, [
            { id: idA, fix: { kind: 'retarget', to: 'secret/Hidden.md' }, reason: 'names Hidden', by: 'ai' },
            { id: idB, fix: { kind: 'create', path: 'secret/Hidden.md' }, reason: 'r', by: 'ai' },
            { id: idC, fix: { kind: 'retarget', to: 'Kant.md' }, reason: 'fine', by: 'ai' },
        ])
        await setIgnored(root, idA, true)
        await suggestFor(root, { limit: 1, chatProvider: 'claude' }, { installed, runTurn: async () => '' })
        const st = await loadLinkFixes(root)
        expect(st.suggestions.has(idA)).toBe(false)
        expect(st.suggestions.has(idB)).toBe(false)
        expect(st.suggestions.get(idC)?.fix).toEqual({ kind: 'retarget', to: 'Kant.md' })
        expect(st.ignored.has(idA)).toBe(true)
        const file = read(root, LINK_FIXES_FILE)
        expect(file).not.toContain('Hidden')
        expect(file).not.toContain('secret/')
        expect(file).toContain('Kant.md')
    })

    test('a hidden note leaves no words behind: its own suggestions go, reasons naming it are emptied', async () => {
        const root = makeVault({
            'd.md': '---\nvisibility: hidden\n---\nmet [[Dr Smith oncology]] and [[Ward 9]]',
            'Secret Plan.md': '---\nvisibility: hidden\n---\nx',
            'a.md': '[[gone]] and [[gone2]] and [[gone3]]',
        })
        const own = linkProblemId('d.md', 'Dr Smith oncology')
        const ownTried = linkProblemId('d.md', 'Ward 9')
        const says = linkProblemId('a.md', 'gone')
        const inside = linkProblemId('a.md', 'gone2')
        await saveSuggestions(root, [
            { id: own, fix: { kind: 'create', path: 'Dr Smith oncology.md' }, reason: 'the doctor in the diary', by: 'ai' },
            { id: says, fix: { kind: 'unlink' }, reason: 'not the secret-plan, I think', by: 'ai' },
            { id: inside, fix: { kind: 'unlink' }, reason: 'secret planning, no note', by: 'ai' },
        ])
        await setIgnored(root, own, true)
        await markTried(root, [ownTried])
        const sent: string[] = []
        await suggestFor(root, { chatProvider: 'claude' }, { installed, runTurn: async t => (sent.push(t.text), '') })
        const st = await loadLinkFixes(root)
        expect(st.suggestions.has(own)).toBe(false)
        expect(st.ignored.has(own)).toBe(true)
        expect(st.tried.has(ownTried)).toBe(true)
        // the fix stays, so the problem is not asked about again
        expect(st.suggestions.get(says)).toEqual({ id: says, fix: { kind: 'unlink' }, reason: '', by: 'ai' })
        expect(st.suggestions.get(inside)?.reason).toBe('secret planning, no note') // `Secret Plan` is not a whole word there
        expect(sent.join()).not.toContain(says)
        expect(read(root, LINK_FIXES_FILE)).not.toMatch(/smith|doctor|secret-plan/i)
    })

    describe('stored words that outlive their problem', () => {
        const setup = async () => {
            const root = makeVault({
                'a.md': 'one [[Nope]]',
                'b.md': '[[a]]',
                'Secret Plan.md': '---\nvisibility: hidden\n---\nx',
            })
            const live = linkProblemId('a.md', 'Nope')
            const gone = linkProblemId('a.md', 'Fixed long ago')
            const goneIgnored = linkProblemId('a.md', 'Also gone')
            await saveSuggestions(root, [
                { id: live, fix: { kind: 'unlink' }, reason: 'not the secret plan', by: 'ai' },
                { id: gone, fix: { kind: 'unlink' }, reason: 'words of a problem that is gone', by: 'ai' },
                { id: goneIgnored, fix: { kind: 'unlink' }, reason: 'more gone words', by: 'ai' },
            ])
            await setIgnored(root, goneIgnored, true)
            return { root, live, gone, goneIgnored }
        }

        test('a stored reason whose problem is gone is emptied, its fix and refusal stay; with no links base too', async () => {
            const { root, live, gone, goneIgnored } = await setup()
            const never = async () => {
                throw new Error('no turn expected')
            }
            // onlyShown with no links base returns early, and still cleans
            expect(await suggestFor(root, { onlyShown: true, chatProvider: 'claude' }, { installed, runTurn: never })).toEqual({ suggested: 0, failed: 0 })
            const st = await loadLinkFixes(root)
            expect(st.suggestions.get(gone)).toEqual({ id: gone, fix: { kind: 'unlink' }, reason: '', by: 'ai' })
            expect(st.suggestions.get(goneIgnored)).toEqual({ id: goneIgnored, fix: { kind: 'unlink' }, reason: '', by: 'ai' })
            expect(st.ignored.has(goneIgnored)).toBe(true)
            // the live problem keeps its fix, and its reason that names a hidden note is emptied
            expect(st.suggestions.get(live)).toEqual({ id: live, fix: { kind: 'unlink' }, reason: '', by: 'ai' })
            const file = read(root, LINK_FIXES_FILE)
            expect(file).not.toMatch(/gone words|problem that is gone|secret plan/i)
        })

        test('a scan that did not read every note wipes nothing', async () => {
            const { root, live, gone } = await setup()
            const real = await getFileAccess()
            await withAccess(
                {
                    statNote: async (r: string, rel: string) => {
                        if (rel === 'b.md') throw new Error('EIO')
                        return real.statNote(r, rel)
                    },
                },
                () => suggestFor(root, { onlyShown: true, chatProvider: 'claude' }, { installed, runTurn: async () => '' }),
            )
            const st = await loadLinkFixes(root)
            expect(st.suggestions.get(gone)?.reason).toBe('words of a problem that is gone')
            expect(st.suggestions.get(live)?.reason).toBe('not the secret plan')
        })

        test('a gone problem whose fix names a hidden note loses the fix too; its refusal stays', async () => {
            const { root, gone, goneIgnored } = await setup()
            await saveSuggestions(root, [
                { id: gone, fix: { kind: 'create', path: 'Secret Plan.md' }, reason: 'r', by: 'ai' },
                { id: goneIgnored, fix: { kind: 'retarget', to: 'Secret Plan.md' }, reason: 'r', by: 'ai' },
            ])
            await suggestFor(root, { onlyShown: true, chatProvider: 'claude' }, { installed, runTurn: async () => '' })
            const st = await loadLinkFixes(root)
            expect(st.suggestions.has(gone)).toBe(false)
            expect(st.suggestions.has(goneIgnored)).toBe(false)
            expect(st.ignored.has(goneIgnored)).toBe(true)
            expect(read(root, LINK_FIXES_FILE)).not.toContain('Secret Plan')
        })

        test('a fix that was accepted and undone is still there, with its reason emptied', async () => {
            const root = makeVault({ 'a.md': 'one [[Kantt]]', 'b.md': '[[a]]', 'Kant.md': 'k [[a]]' })
            const id = linkProblemId('a.md', 'Kantt')
            const fix = { kind: 'retarget', to: 'Kant.md' } as const
            await saveSuggestions(root, [{ id, fix, reason: 'same name', by: 'ai' }])
            const { undo } = await acceptLinkFix(root, { id, path: 'a.md', fix })
            await suggestFor(root, { onlyShown: true, chatProvider: 'claude' }, { installed, runTurn: async () => '' })
            await undoLinkFix(root, undo)
            expect((await loadLinkFixes(root)).suggestions.get(id)).toEqual({ id, fix, reason: '', by: 'ai' })
            const row = (await rows(root)).find(r => r.linkFix?.id === id)
            expect(row?.note.fix).toBe('link to Kant')
        })

        test('a newer suggestion saved between the scan and the cleanup is never touched', async () => {
            const { root, live, gone } = await setup()
            const hidden = linkProblemId('a.md', 'Names hidden')
            await saveSuggestions(root, [{ id: hidden, fix: { kind: 'create', path: 'Secret Plan.md' }, reason: 'r', by: 'ai' }])
            const newer = { kind: 'leave' } as const
            let saved = false
            const real = await getFileAccess()
            await withAccess(
                {
                    // the first note read is the scan: the stored lines were loaded before it
                    readNote: async (r: string, rel: string) => {
                        const text = await real.readNote(r, rel)
                        if (!saved && rel === 'a.md') {
                            saved = true
                            await saveSuggestions(root, [live, gone, hidden].map(id => ({ id, fix: newer, reason: 'newer words', by: 'ai' as const })))
                        }
                        return text
                    },
                },
                () => suggestFor(root, { onlyShown: true, chatProvider: 'claude' }, { installed, runTurn: async () => '' }),
            )
            expect(saved).toBe(true)
            const st = await loadLinkFixes(root)
            for (const id of [live, gone, hidden]) expect(st.suggestions.get(id)).toEqual({ id, fix: newer, reason: 'newer words', by: 'ai' })
        })
    })

    test('a good fix another process saved during the turn is kept, and the problem is not marked tried', async () => {
        const root = makeVault({ 'a.md': 'one [[Nope]]', 'b.md': '[[a]]' })
        const id = linkProblemId('a.md', 'Nope')
        // stored before, but the rows would not show it (nothing by that name): so the problem is asked about
        await saveSuggestions(root, [{ id, fix: { kind: 'retarget', to: 'nothing.md' }, reason: 'old', by: 'ai' }])
        await suggestFor(root, { chatProvider: 'claude' }, {
            installed,
            runTurn: async () => {
                await saveSuggestions(root, [{ id, fix: { kind: 'unlink' }, reason: 'saved midway', by: 'ai' }])
                return ''
            },
        })
        const st = await loadLinkFixes(root)
        expect(st.suggestions.get(id)).toEqual({ id, fix: { kind: 'unlink' }, reason: 'saved midway', by: 'ai' })
        expect(st.tried.has(id)).toBe(false)
    })

    test('an answer the rows would not show is marked tried, so the next run asks about others', async () => {
        const root = makeVault({
            // a note of that name in other case exists; the second path is inside a hidden folder
            'a.md': '[[topic0]] [[secret/new]] [[real one]] [[real two]] [[Kant]]',
            'Topic0.md': 'x [[a]]',
            'Kant.md': 'k [[a]]',
            'shown.base.jsonl': '{"type":"base","view":"table","source":"links"}\n',
        })
        const ids = ['topic0', 'secret/new', 'real one', 'real two'].map(t => linkProblemId('a.md', t))
        // an old answer of the same kind, saved before it was checked, must not keep the problem untried
        await saveSuggestions(root, [{ id: ids[0]!, fix: { kind: 'create', path: 'topic0.md' }, reason: 'r', by: 'ai' }])
        const runs: string[][] = []
        const run = () =>
            suggestFor(root, { onlyShown: true, limit: 2, chatProvider: 'claude' }, {
                installed,
                deny: async () => [{ rel: 'secret', abs: join(root, 'secret') }],
                runTurn: async t => {
                    runs.push([...t.text.matchAll(/<problem id="([^"]+)"/g)].map(m => m[1]!))
                    return answer(t.text, 'create')
                },
            })
        expect(await run()).toEqual({ suggested: 0, failed: 2 })
        const st = await loadLinkFixes(root)
        expect(st.suggestions.size).toBe(0)
        expect([...st.tried].sort()).toEqual([ids[0]!, ids[1]!].sort())
        expect(await run()).toEqual({ suggested: 2, failed: 0 })
        expect(await run()).toEqual({ suggested: 0, failed: 0 })
        expect(runs).toEqual([[ids[0]!, ids[1]!], [ids[2]!, ids[3]!]])
    })

    test('onlyShown with no links base calls no ai; with one, only its rows', async () => {
        const root = vault()
        const never = async () => {
            throw new Error('the ai was called')
        }
        expect(await suggestFor(root, { onlyShown: true, chatProvider: 'claude' }, { installed, runTurn: never })).toEqual({ suggested: 0, failed: 0 })
        mkdirSync(join(root, 'sub'), { recursive: true })
        writeFileSync(join(root, 'sub/shown.base.jsonl'), '{"type":"base","view":"table","source":"links where file.name == \\"b\\""}\n')
        const sent: string[] = []
        const r = await suggestFor(root, { onlyShown: true, chatProvider: 'claude' }, {
            installed,
            runTurn: async t => {
                sent.push(t.text)
                return answer(t.text, 'unlink')
            },
        })
        expect(r.suggested).toBe(1)
        expect(sent[0]).toContain('note="b.md"')
        expect(sent[0]).not.toContain('note="a.md"')
    })

    test('without deny information nothing is sent', async () => {
        const root = vault()
        const code2 = await code(
            suggestFor(root, { chatProvider: 'claude' }, { installed, deny: async () => { throw new Error('no deny') }, runTurn: async () => '' }),
        )
        expect(code2).toBe(503)
    })

    const many = () => {
        const targets = Array.from({ length: 21 }, (_, i) => `[[Missing ${i}]]`).join(' ')
        return makeVault({ 'hub.md': targets, 'Other.md': '[[hub]]', 'solo.md': 'alone here' })
    }
    const brokenIds = (n = 21) => Array.from({ length: n }, (_, i) => linkProblemId('hub.md', `Missing ${i}`))

    test('untried problems of either kind go before tried ones: tried broken links never starve a lonely note', async () => {
        const root = many()
        await markTried(root, brokenIds())
        const sent: string[] = []
        await suggestFor(root, { limit: 5, chatProvider: 'claude' }, {
            installed,
            runTurn: async t => (sent.push(t.text), answer(t.text, 'leave')),
        })
        expect(sent[0]).toContain('note="solo.md"')
    })

    test('onlyShown skips tried problems, so an idle vault runs no turn; a plain run retries them', async () => {
        const root = many()
        writeFileSync(join(root, 'shown.base.jsonl'), '{"type":"base","view":"table","source":"links"}\n')
        await markTried(root, [...brokenIds(), linkProblemId('solo.md', '')])
        let turns = 0
        const runTurn = async (t: { text: string }) => (turns++, answer(t.text, 'leave'))
        await suggestFor(root, { onlyShown: true, chatProvider: 'claude' }, { installed, runTurn })
        expect(turns).toBe(0)
        await suggestFor(root, { chatProvider: 'claude' }, { installed, runTurn })
        expect(turns).toBeGreaterThan(0)
    })

    test('a turn that throws marks nothing tried; an empty reply does', async () => {
        const root = many()
        const down = await suggestFor(root, { limit: 3, chatProvider: 'claude' }, {
            installed,
            runTurn: async () => {
                throw new Error('backend down')
            },
        })
        expect(down.failed).toBe(3)
        expect((await loadLinkFixes(root)).tried.size).toBe(0)
        await suggestFor(root, { limit: 3, chatProvider: 'claude' }, { installed, runTurn: async () => '' })
        expect((await loadLinkFixes(root)).tried.size).toBe(3)
    })
})

describe('what the iOS backend imports', () => {
    test('service.ts reaches neither suggest.ts nor the chat provider drivers, by any import', () => {
        const root = join(import.meta.dir, '../../src')
        const seen = new Set<string>()
        const resolve = (from: string, spec: string): string | null => {
            const base = join(from, '..', spec)
            for (const c of [`${base}.ts`, join(base, 'index.ts')]) if (existsSync(c)) return c
            return null
        }
        const walk = (file: string) => {
            if (seen.has(file)) return
            seen.add(file)
            const text = readFileSync(file, 'utf8')
            for (const m of text.matchAll(/(?:from|import\()\s*['"](\.[^'"]+)['"]/g)) {
                const next = resolve(file, m[1]!)
                if (next) walk(next)
            }
        }
        walk(join(root, 'linkFix/service.ts'))
        const bad = [...seen].map(f => f.slice(root.length + 1)).filter(f => f === 'linkFix/suggest.ts' || f.startsWith('chatProviders/'))
        expect(bad).toEqual([])
    })
})
