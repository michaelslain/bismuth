// app/src/editor/pendingEdit.test.ts
//
// What a reload leaves behind and what opening the note does with it. The scenario tests play both
// halves: the page that goes away (flushForUnload against a fake core that answers PUT /file like
// core does) and the page that opens the note afterwards (planRecovery over the file as it is then).

import { describe, expect, mock, test } from 'bun:test'

mock.module('../api', () => ({
    ownerTokenHeaders: () => ({ 'X-Bismuth-Token': 't' }),
}))

const { flushForUnload } = await import('./unloadFlush')
const {
    STASH_MAX_AGE_MS,
    clearPendingEdit,
    createStashLedger,
    landStash,
    pendingEditKey,
    hasPendingEdit,
    planRecovery,
    readPendingEdit,
    stashPendingEdit,
    sweepPendingEdits,
} = await import('./pendingEdit')
const { keepaliveFits, keepaliveSaveInit, KEEPALIVE_BODY_LIMIT } = await import('./keepaliveSave')

function memoryStore() {
    const m = new Map<string, string>()
    return {
        m,
        get length() {
            return m.size
        },
        key: (i: number) => [...m.keys()][i] ?? null,
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
    }
}

/** core's PUT /file: with `baseText` the write happens only while the file still holds it. */
function fakeCore(files: Record<string, string>, opts: { drop?: boolean } = {}) {
    const sent: { url: string; init: RequestInit }[] = []
    const fetch = async (url: string, init: RequestInit): Promise<unknown> => {
        sent.push({ url, init })
        if (opts.drop) throw new TypeError('the page went away')
        const b = JSON.parse(init.body as string) as { path: string; contents: string; baseText?: string }
        if (b.baseText !== undefined && (files[b.path] ?? '') !== b.baseText) return { status: 409 }
        files[b.path] = b.contents
        return { status: 200 }
    }
    return { sent, fetch }
}

const BASE = '# N\n\nalpha\nbeta\n'
const TYPED = '# N\n\nalpha typed\nbeta\n'
const key = pendingEditKey('http://127.0.0.1:4321', 'n.md')
const edit = { path: 'n.md', text: TYPED, base: BASE, at: 1000 }

describe('the page reloads with typing that has not been saved yet', () => {
    test('the edit reaches the file, with no second writer', async () => {
        const files = { 'n.md': BASE }
        const core = fakeCore(files)
        const store = memoryStore()
        const r = flushForUnload({ store, key, fetch: core.fetch, url: 'http://x/file' }, edit)
        await Promise.resolve()
        expect(r).toEqual({ stashed: true, sent: true })
        expect(files['n.md']).toBe(TYPED)
        // the next open finds the edit already in the file and drops the stash
        const stash = readPendingEdit(store, key, 2000)!
        expect(planRecovery(stash, files['n.md']).action).toBe('drop')
    })

    test('the request is conditional on the text the buffer was edited from, and carries the token', () => {
        const core = fakeCore({ 'n.md': BASE })
        flushForUnload({ store: memoryStore(), key, fetch: core.fetch, url: 'http://x/file' }, edit)
        const { init } = core.sent[0]!
        expect(init.keepalive).toBe(true)
        expect((init.headers as Record<string, string>)['X-Bismuth-Token']).toBe('t')
        expect(JSON.parse(init.body as string)).toEqual({ path: 'n.md', contents: TYPED, baseText: BASE })
    })

    test('lines written to the file since the last save survive: the request is refused, the next open merges', async () => {
        const files = { 'n.md': `${BASE}dictated line\n` } // landed after the editor's last save
        const core = fakeCore(files)
        const store = memoryStore()
        flushForUnload({ store, key, fetch: core.fetch, url: 'http://x/file' }, edit)
        await Promise.resolve()
        expect(files['n.md']).toBe(`${BASE}dictated line\n`) // not written over
        const plan = planRecovery(readPendingEdit(store, key, 2000)!, files['n.md'])
        expect(plan).toEqual({
            action: 'apply',
            text: '# N\n\nalpha typed\nbeta\ndictated line\n',
            conflict: false,
        })
    })

    test('a request that never goes out leaves the stash, and the next open writes the edit', () => {
        const files = { 'n.md': BASE }
        const store = memoryStore()
        const core = fakeCore(files, { drop: true })
        const r = flushForUnload({ store, key, fetch: core.fetch, url: 'http://x/file' }, edit)
        expect(r.stashed).toBe(true)
        expect(files['n.md']).toBe(BASE)
        expect(planRecovery(readPendingEdit(store, key, 2000)!, files['n.md'])).toEqual({
            action: 'apply',
            text: TYPED,
            conflict: false,
        })
    })

    test('a fetch that throws at once does not stop the stash', () => {
        const store = memoryStore()
        const r = flushForUnload(
            {
                store,
                key,
                fetch: () => {
                    throw new Error('no network stack')
                },
                url: 'http://x/file',
            },
            edit,
        )
        expect(r).toEqual({ stashed: true, sent: false })
        expect(readPendingEdit(store, key, 2000)).toEqual(edit)
    })

    test('a note past the keep-alive size limit is stashed and sent without keepalive', () => {
        const big = { ...edit, text: `${TYPED}${'x'.repeat(KEEPALIVE_BODY_LIMIT)}` }
        const core = fakeCore({ 'n.md': BASE })
        const store = memoryStore()
        flushForUnload({ store, key, fetch: core.fetch, url: 'http://x/file' }, big)
        expect(keepaliveFits(keepaliveSaveInit(big.path, big.text, big.base))).toBe(false)
        expect(core.sent[0]!.init.keepalive).toBe(false)
        expect(readPendingEdit(store, key, 2000)!.text).toBe(big.text)
    })

    test('a store that refuses the write does not stop the request', () => {
        const core = fakeCore({ 'n.md': BASE })
        const store = {
            ...memoryStore(),
            setItem: () => {
                throw new Error('quota')
            },
        }
        const r = flushForUnload({ store, key, fetch: core.fetch, url: 'http://x/file' }, edit)
        expect(r).toEqual({ stashed: false, sent: true })
    })
})

describe('opening a note that has a stash', () => {
    test('an overlapping change keeps the typed text and reports the conflict', () => {
        const replaced = { ...edit, text: '# N\n\nALPHA\nbeta\n' }
        const plan = planRecovery(replaced, '# N\n\n1st\nbeta\n')
        expect(plan).toEqual({ action: 'apply', text: replaced.text, conflict: true })
    })

    // The request landed, then an agent appended a line: applying the stash again would write the
    // buffer over that line.
    test('a file that already holds the typing, plus a later line of its own, drops the stash', () => {
        expect(planRecovery(edit, `${TYPED}agent line\n`).action).toBe('drop')
    })

    test('a deletion that did not land is applied, not mistaken for one that did', () => {
        const deleted = { ...edit, text: '# N\n\nalpha\n' }
        expect(planRecovery(deleted, BASE)).toEqual({ action: 'apply', text: deleted.text, conflict: false })
    })

    // The deleted span reaches the end of the text, so nothing follows it to compare: a file that is
    // the old text plus appended lines still holds the deleted line.
    test('a deletion at the end of the note is applied to a file that only gained lines after it', () => {
        const deleted = { path: 'n.md', text: 'a\n', base: 'a\n- last item', at: 1000 }
        const plan = planRecovery(deleted, 'a\n- last item\n- new')
        expect(plan.action).toBe('apply')
        if (plan.action === 'apply') {
            expect(plan.text).not.toContain('last item')
            expect(plan.text).toContain('- new')
        }
    })

    test('a deletion at the end of the note that did land drops the stash, whatever was appended after it', () => {
        const deleted = { path: 'n.md', text: 'a\n', base: 'a\n- last item', at: 1000 }
        expect(planRecovery(deleted, 'a\n').action).toBe('drop')
        expect(planRecovery(deleted, 'a\n- new').action).toBe('drop')
    })

    test('a file that is empty or malformed is merged as text, never refused', () => {
        expect(planRecovery(edit, '').action).toBe('apply')
        expect(planRecovery(edit, '---\nunclosed: [frontmatter\n').action).toBe('apply')
    })
})

describe('the stash itself', () => {
    test('is scoped per vault and per note', () => {
        expect(pendingEditKey('/vaults/one', 'n.md')).not.toBe(pendingEditKey('/vaults/two', 'n.md'))
        expect(pendingEditKey('/vaults/one', 'n.md')).not.toBe(pendingEditKey('/vaults/one', 'm.md'))
    })

    test('a malformed stash reads as none and is removed', () => {
        const store = memoryStore()
        for (const bad of ['not json', '{"path":"n.md"}', 'null', '[]', '{"path":1,"text":"","base":"","at":1}']) {
            store.setItem(key, bad)
            expect(readPendingEdit(store, key, 2000)).toBeUndefined()
            expect(store.getItem(key)).toBeNull()
        }
    })

    test('a stash older than the limit is dropped', () => {
        const store = memoryStore()
        stashPendingEdit(store, key, edit)
        expect(readPendingEdit(store, key, edit.at + STASH_MAX_AGE_MS + 1)).toBeUndefined()
        expect(store.getItem(key)).toBeNull()
    })

    test('clear removes it, and a missing store is no error', () => {
        const store = memoryStore()
        stashPendingEdit(store, key, edit)
        clearPendingEdit(store, key)
        expect(readPendingEdit(store, key, 2000)).toBeUndefined()
        expect(stashPendingEdit(undefined, key, edit)).toBe(false)
        expect(readPendingEdit(undefined, key)).toBeUndefined()
        clearPendingEdit(undefined, key)
    })
})

describe('sweeping stashes at startup', () => {
    test('removes the expired and malformed ones of any vault and keeps fresh ones and other keys', () => {
        const store = memoryStore()
        const fresh = pendingEditKey('/vaults/one', 'fresh.md')
        const old = pendingEditKey('/vaults/gone', 'old.md')
        const bad = pendingEditKey('/vaults/one', 'bad.md')
        const now = 10 * STASH_MAX_AGE_MS
        stashPendingEdit(store, fresh, { ...edit, path: 'fresh.md', at: now - 1000 })
        stashPendingEdit(store, old, { ...edit, path: 'old.md', at: now - STASH_MAX_AGE_MS - 1 })
        store.setItem(bad, 'not json')
        store.setItem('some-other-key', 'x')
        sweepPendingEdits(store, now)
        expect([...store.m.keys()].sort()).toEqual([fresh, 'some-other-key'].sort())
    })

    test('a note whose typing is still stashed is known by its path alone', () => {
        const store = memoryStore()
        stashPendingEdit(store, pendingEditKey('/v', 'sub/a.md'), { ...edit, path: 'sub/a.md' })
        expect(hasPendingEdit(store, 'sub/a.md')).toBe(true)
        for (const path of ['a.md', 'other.md']) expect(hasPendingEdit(store, path)).toBe(false)
    })

    test('asking whether a note has one leaves an old stash where it is', () => {
        const store = memoryStore()
        const old = pendingEditKey('/v', 'old.md')
        stashPendingEdit(store, old, { ...edit, path: 'old.md', at: Date.now() - STASH_MAX_AGE_MS * 2 })
        expect(hasPendingEdit(store, 'old.md')).toBe(true)
        expect(store.getItem(old)).not.toBeNull()
    })

    test('a missing store is no error', () => {
        sweepPendingEdits(undefined)
        expect(hasPendingEdit(undefined, 'a.md')).toBe(false)
    })
})

describe('which stash a finished save clears', () => {
    // T1 is asked for, then the buffer is stashed again as T2 while T1 is still writing: T1 landing
    // must not clear the stash that holds T2.
    test('a save asked for before a newer stash leaves that stash', () => {
        const store = memoryStore()
        const ledger = createStashLedger()
        ledger.stamp(key)
        stashPendingEdit(store, key, { ...edit, text: 'T1' })
        const markT1 = ledger.mark()
        ledger.stamp(key)
        stashPendingEdit(store, key, { ...edit, text: 'T2' })
        ledger.clearCovered(store, key, markT1)
        expect(readPendingEdit(store, key, 2000)?.text).toBe('T2')
        ledger.clearCovered(store, key, ledger.mark())
        expect(readPendingEdit(store, key, 2000)).toBeUndefined()
    })

    test('a save asked for after the stash clears it', () => {
        const store = memoryStore()
        const ledger = createStashLedger()
        ledger.stamp(key)
        stashPendingEdit(store, key, edit)
        const mark = ledger.mark()
        ledger.clearCovered(store, key, mark)
        expect(store.getItem(key)).toBeNull()
    })

    test('a stash this page never made is left to the open that finds it', () => {
        const store = memoryStore()
        stashPendingEdit(store, key, edit)
        createStashLedger().clearCovered(store, key, 5)
        expect(store.getItem(key)).not.toBeNull()
    })
})

describe('the stash of a note renamed outside the app', () => {
    const stash = { path: 'a.md', text: 'one typed\n\ntwo\n', base: 'one\n\ntwo\n', at: 0 }
    const disk = (files: Record<string, string>) => ({
        files,
        read: async (p: string) => files[p]!,
        write: async (p: string, text: string, base: string) => {
            if (files[p] !== base) return { conflict: true }
            files[p] = text
            return { conflict: false }
        },
    })

    test('is merged into the note at its new name', async () => {
        const d = disk({ 'a.md': 'another\n', 'b.md': 'one\n\ntwo more\n' })
        expect(await landStash(stash, 'b.md', d)).toEqual({ path: 'b.md', conflict: false })
        expect(d.files).toEqual({ 'a.md': 'another\n', 'b.md': 'one typed\n\ntwo more\n' })
    })

    test('keeps what another writer adds between the read and the write', async () => {
        const d = disk({ 'b.md': stash.base })
        const { read } = d
        let reads = 0
        d.read = async p => {
            const text = await read(p)
            if (reads++ === 0) d.files[p] += 'three\n'
            return text
        }
        expect(await landStash(stash, 'b.md', d)).toEqual({ path: 'b.md', conflict: false })
        expect(d.files['b.md']).toBe('one typed\n\ntwo\nthree\n')
    })

    test('says so when the write fails', async () => {
        const d = disk({ 'b.md': stash.base })
        d.write = async () => Promise.reject(new Error('gone'))
        expect(await landStash(stash, 'b.md', d)).toBeNull()
        expect(d.files['b.md']).toBe(stash.base)
    })
})

test('typing kept from a deleted note goes back into that note alone', () => {
    const edit = { path: 'a.md', text: 'text and more', base: 'text', at: Date.now(), deleted: true }
    const store = memoryStore()
    stashPendingEdit(store, 'k', edit)
    expect(readPendingEdit(store, 'k')).toEqual(edit)
    expect(planRecovery(edit, 'text')).toEqual({ action: 'apply', text: 'text and more', conflict: false })
    expect(planRecovery(edit, '')).toEqual({ action: 'drop' })
    expect(planRecovery(edit, 'a new note')).toEqual({ action: 'drop' })
    const known = { ...edit, file: 'f1' }
    expect(planRecovery(known, 'above\ntext', 'f1').action).toBe('apply')
    expect(planRecovery(known, 'above\ntext', 'f2')).toEqual({ action: 'drop' })
})
