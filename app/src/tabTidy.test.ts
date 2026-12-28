import { describe, expect, test } from 'bun:test'
import { deserializeTabs, makeTab, serializeTabs, splitLeaf, type Tab } from './panes'
import { createTabSeen, tabsToClose, tidiedMessage } from './tabTidy'

const DAY = 24 * 60 * 60 * 1000
const NOW = 100 * DAY
const names = (tabs: Tab[]) => tabs.map(t => (t.root.kind === 'leaf' ? t.root.content : 'split'))

const run = (tabs: Tab[], ages: number[], o: { active?: number; days?: number; holds?: (c: string) => boolean } = {}) =>
    tabsToClose(tabs, {
        activeId: o.active === undefined ? null : tabs[o.active].id,
        seen: new Map(tabs.map((t, i) => [t.id, NOW - ages[i] * DAY])),
        days: o.days ?? 3,
        now: NOW,
        holds: o.holds ?? (() => false),
    })

describe('which tabs close', () => {
    const tabs = ['a.md', 'b.md', 'c.md'].map(makeTab)

    test('the ones not looked at for the days set, the day itself included', () => {
        expect(names(run(tabs, [1, 3, 9]).close)).toEqual(['b.md', 'c.md'])
        expect(names(run(tabs, [1, 2.9, 9]).close)).toEqual(['c.md'])
        expect(names(run(tabs, [0.2, 0.6, 9], { days: 0.5 }).close)).toEqual(['b.md', 'c.md'])
    })

    test('none while the setting is off or holds no number of days', () => {
        for (const days of [0, -1, NaN]) expect(run(tabs, [9, 9, 9], { days }).close).toEqual([])
    })

    test('never the tab on screen, a pinned one or one that holds work', () => {
        const pinned = { ...makeTab('p.md'), pinned: true }
        const out = run([pinned, ...tabs], [9, 9, 9, 9], { active: 1, holds: c => c === 'b.md' })
        expect(names(out.close)).toEqual(['c.md'])
        expect(names(out.held)).toEqual(['p.md', 'b.md'])
    })

    test('one that stays is named before it is old, so its time can start over', () => {
        const out = run(tabs, [1, 1, 1], { holds: c => c === 'b.md' })
        expect(names(out.held)).toEqual(['b.md'])
        expect(out.close).toEqual([])
    })

    test('a split stays when any of its panes holds work', () => {
        const t = makeTab('a.md')
        const split = { ...t, root: splitLeaf(t.root, t.root.id, 'row', '::term:1').root }
        expect(run([split], [9], { holds: c => c.startsWith('::term:') }).close).toEqual([])
        expect(run([split], [9]).close).toHaveLength(1)
    })

    test('a tab nothing is known about yet, or a clock set back, closes nothing', () => {
        const o = { activeId: null, days: 1, now: NOW, holds: () => false }
        expect(tabsToClose(tabs, { ...o, seen: new Map() }).close).toEqual([])
        expect(run(tabs, [-5, -5, -5]).close).toEqual([])
    })
})

describe('when a tab was last looked at', () => {
    const [a, b, c] = ['a.md', 'b.md', 'c.md'].map(makeTab)

    test('is when another tab took the screen, however long it was on it', () => {
        const seen = createTabSeen()
        seen.look([a, b, c], a.id, 0)
        seen.look([a, b, c], b.id, 5 * DAY)
        expect(seen.at.get(a.id)).toBe(5 * DAY)
        expect(seen.at.get(c.id)).toBe(0)
        seen.look([a, b, c], b.id, 6 * DAY)
        expect(seen.at.get(a.id)).toBe(5 * DAY)
    })

    test('forgets a closed tab and counts a new one from now', () => {
        const seen = createTabSeen()
        seen.look([a, b], a.id, 0)
        seen.look([a, c], a.id, DAY)
        expect(seen.at.has(b.id)).toBe(false)
        expect(seen.at.get(c.id)).toBe(DAY)
    })

    test('comes back with the layout under the fresh ids', () => {
        const seen = createTabSeen()
        seen.look([a, b], a.id, 0)
        seen.look([a, b], b.id, DAY)
        const back = deserializeTabs(serializeTabs([a, b], b.id, DAY, '/v', seen.at), () => true)
        expect(back.tabs.map(t => back.seen.get(t.id))).toEqual([DAY, DAY])
        // Kept beside the live tabs, never on them.
        expect(back.tabs.some(t => 'seenAt' in t)).toBe(false)
        // A layout stored without it (an older build's) says nothing, so its tabs count from the launch.
        const old = deserializeTabs(serializeTabs([a, b], b.id), () => true)
        expect(old.seen.size).toBe(0)
        const next = createTabSeen(old.seen)
        next.look(old.tabs, old.activeTabId, NOW)
        expect(next.at.get(old.tabs[0].id)).toBe(NOW)
    })
})

test('the message names one tab and counts more', () => {
    expect(tidiedMessage(['Housing'], 1)).toBe('Closed Housing, not looked at for 1 day')
    expect(tidiedMessage(['a', 'b'], 14)).toBe('Closed 2 tabs, not looked at for 14 days')
})
