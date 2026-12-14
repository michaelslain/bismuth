import { describe, expect, test } from 'bun:test'
import type { Row } from '../../../core/src/bases/types'
import type { LinkFix } from '../../../core/src/linkFix/types'
import { reconcileRows } from './reconcileRows'
import {
    CHANGED_SINCE,
    SUGGEST_BATCH,
    acceptRow,
    acceptedMessage,
    ignoreRow,
    suggestCandidates,
    suggestFixes,
    type LinkFixDeps,
} from './linkFixActions'

function row(
    id: string,
    fix?: LinkFix,
    sentence?: string,
    ignored = false,
): Row {
    return {
        file: { path: `${id}.md`, name: id } as Row['file'],
        note: { fix: sentence },
        formula: {},
        linkFix: { id, problem: 'broken link', target: 'Kant', fix, ignored },
    }
}

function deps(over: Partial<LinkFixDeps> = {}) {
    const log: string[] = []
    const d: LinkFixDeps = {
        flush: async p => void log.push(`flush ${p}`),
        accept: async (id, path) => {
            log.push(`accept ${id} ${path}`)
            return { undo: { path, before: 'a', after: 'b' } }
        },
        ignore: async (id, _p, ignored) => {
            log.push(`ignore ${id} ${ignored}`)
            return {}
        },
        undo: async u => {
            log.push(`undo ${u.path}`)
            return {}
        },
        undoToast: (m, undo) => {
            log.push(`toast ${m}`)
            ;(d as unknown as { run: () => Promise<void> }).run = undo
        },
        fail: m => void log.push(`fail ${m}`),
        ...over,
    }
    return { d, log, undo: () => (d as unknown as { run: () => Promise<void> }).run() }
}

describe('acceptedMessage', () => {
    test('names what the fix did', () => {
        expect(acceptedMessage({ kind: 'retarget', to: 'a/Kant.md' }, 'link to Kant')).toBe('linked to Kant')
        expect(acceptedMessage({ kind: 'create', path: 'Kant.md' }, 'make the note Kant')).toBe('made the note Kant')
        expect(acceptedMessage({ kind: 'unlink' }, 'turn into plain text')).toBe('turned into plain text')
        expect(acceptedMessage({ kind: 'relate', to: 'Kant.md' }, 'relate to Kant')).toBe('related to Kant')
    })
})

describe('acceptRow', () => {
    const fix: LinkFix = { kind: 'retarget', to: 'Kant.md' }
    test('flushes the note first, sends, then offers undo', async () => {
        const { d, log, undo } = deps()
        expect(await acceptRow(row('a', fix, 'link to Kant'), d)).toBe(true)
        expect(log).toEqual(['flush a.md', 'accept a a.md', 'toast linked to Kant'])
        await undo()
        expect(log.at(-1)).toBe('undo a.md')
    })
    test('sends nothing when the flush fails', async () => {
        const { d, log } = deps({
            flush: async () => {
                throw new Error('disk full')
            },
        })
        expect(await acceptRow(row('a', fix, 'link to Kant'), d)).toBe(false)
        expect(log).toHaveLength(1)
        expect(log[0]).toContain('disk full')
    })
    test('a failed accept shows why and offers no undo', async () => {
        const { d, log } = deps({
            accept: async () => {
                throw new Error('the link is gone')
            },
        })
        expect(await acceptRow(row('a', fix, 'link to Kant'), d)).toBe(false)
        expect(log.some(l => l.startsWith('toast'))).toBe(false)
        expect(log.at(-1)).toContain('the link is gone')
    })
    test('an undo after the note changed says so', async () => {
        const { d, log, undo } = deps({
            undo: async () => {
                throw new Error('the note changed')
            },
        })
        await acceptRow(row('a', fix, 'link to Kant'), d)
        await undo()
        expect(log.at(-1)).toBe(`fail ${CHANGED_SINCE}`)
    })
    test('a row with no fix, or a leave fix, sends nothing', async () => {
        const { d, log } = deps()
        expect(await acceptRow(row('a'), d)).toBe(false)
        expect(await acceptRow(row('b', { kind: 'leave' }), d)).toBe(false)
        expect(log).toEqual([])
    })
})

describe('ignoreRow', () => {
    test('refuse ignores, and its undo restores', async () => {
        const { d, log, undo } = deps()
        await ignoreRow(row('a', { kind: 'unlink' }, 'turn into plain text'), 'refused', d)
        expect(log).toEqual(['ignore a true', 'toast refused turn into plain text'])
        await undo()
        expect(log.at(-1)).toBe('ignore a false')
    })
    test('restore un-ignores, and its undo ignores again', async () => {
        const { d, log, undo } = deps()
        await ignoreRow(row('a', undefined, undefined, true), 'restored', d)
        expect(log[0]).toBe('ignore a false')
        await undo()
        expect(log.at(-1)).toBe('ignore a true')
    })
})

describe('suggest', () => {
    test('candidates are the unignored rows with no fix', () => {
        const rows = [
            row('a'),
            row('b', { kind: 'unlink' }),
            row('c', undefined, undefined, true),
            { ...row('d'), linkFix: undefined },
        ]
        expect(suggestCandidates(rows)).toEqual(['a'])
    })
    test('sends SUGGEST_BATCH at a time and stops on press', async () => {
        const ids = Array.from({ length: SUGGEST_BATCH * 2 + 5 }, (_, i) => `r${i}`)
        const sent: number[] = []
        let stop = false
        const r = await suggestFixes(ids, {
            send: async b => {
                sent.push(b.length)
                stop = true
                return { suggested: b.length, failed: 0 }
            },
            stopped: () => stop,
            onTurn: () => {},
        })
        expect(sent).toEqual([SUGGEST_BATCH])
        expect(r.end).toBe('stopped')
    })
    test('stops after a turn that suggested nothing', async () => {
        const ids = Array.from({ length: SUGGEST_BATCH * 3 }, (_, i) => `r${i}`)
        const turns: number[] = []
        const r = await suggestFixes(ids, {
            send: async () => ({ suggested: turns.length === 0 ? 3 : 0, failed: 1 }),
            stopped: () => false,
            onTurn: t => turns.push(t.done),
        })
        expect(turns).toEqual([SUGGEST_BATCH, SUGGEST_BATCH * 2])
        expect(r).toMatchObject({ end: 'nothing', suggested: 3, failed: 2 })
    })
    test('finishes every batch when each suggests something', async () => {
        const ids = Array.from({ length: 45 }, (_, i) => `r${i}`)
        const r = await suggestFixes(ids, {
            send: async b => ({ suggested: b.length, failed: 0 }),
            stopped: () => false,
            onTurn: () => {},
        })
        expect(r).toMatchObject({ end: 'finished', done: 45, suggested: 45 })
    })
})

describe('suggestCandidates', () => {
    test('untried rows come first, in order, so tried ones never fill the first batch', () => {
        const rows = Array.from({ length: 60 }, (_, i) => {
            const r = row(`r${i}`)
            if (i < 20) r.linkFix!.tried = true
            return r
        })
        const ids = suggestCandidates(rows)
        expect(ids.slice(0, SUGGEST_BATCH)).toEqual(rows.slice(20, 20 + SUGGEST_BATCH).map(r => r.linkFix!.id))
        expect(ids.slice(-20)).toEqual(rows.slice(0, 20).map(r => r.linkFix!.id))
    })

    test('leaves out ignored rows, rows with a fix and rows the ai may not read', () => {
        const noAi = row('hid')
        noAi.linkFix!.noAi = true
        const rows = [row('a'), row('b', { kind: 'unlink' }), row('c', undefined, undefined, true), noAi]
        expect(suggestCandidates(rows)).toEqual(['a'])
    })
})

describe('suggest fixes across revalidations', () => {
    test('rows that became tried go last after reconcileRows', () => {
        const mk = (tried: boolean) =>
            Array.from({ length: 60 }, (_, i) => {
                const r = row(`n${String(i).padStart(2, '0')}`)
                if (tried && i < SUGGEST_BATCH) r.linkFix!.tried = true
                return r
            })
        const first = mk(false)
        const fresh = mk(true)
        const rows = reconcileRows(first, fresh)
        const batch = suggestCandidates(rows).slice(0, SUGGEST_BATCH)
        const triedIds = new Set(fresh.filter(r => r.linkFix!.tried).map(r => r.linkFix!.id))
        expect(triedIds.size).toBe(SUGGEST_BATCH)
        expect(batch.some(id => triedIds.has(id))).toBe(false)
    })
})
