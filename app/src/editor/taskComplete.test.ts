// app/src/editor/taskComplete.test.ts
import { test, expect } from 'bun:test'
import { EditorState } from '@codemirror/state'
import {
    CompletionContext,
    type Completion,
    type CompletionResult,
} from '@codemirror/autocomplete'
import {
    taskDescStart,
    classifyTaskContext,
    relativeDateOptions,
    weekdayOptions,
    matchTaskFields,
    taskSource,
    stepsOverFieldCloser,
} from './taskComplete'

// The sources under test answer synchronously; a promise here would be a test bug.
function sync(
    res: CompletionResult | Promise<CompletionResult | null> | null,
): CompletionResult | null {
    if (res instanceof Promise) throw new Error('source returned a promise')
    return res
}

function complete(doc: string, pos: number, explicit = false) {
    const state = EditorState.create({ doc })
    return sync(taskSource()(new CompletionContext(state, pos, explicit)))
}

// ── taskDescStart ───────────────────────────────────────────────────────────
test('description starts past the checkbox', () => {
    expect(taskDescStart('- [ ] foo')).toBe(6)
})

test('indented task keeps indent in the offset', () => {
    expect(taskDescStart('  - [ ] x')).toBe(8)
})

test('`*` and `+` bullets and done boxes are tasks too', () => {
    expect(taskDescStart('* [x] y')).toBe(6)
    expect(taskDescStart('+ [/] z')).toBe(6)
})

test('non-task lines return null', () => {
    expect(taskDescStart('not a task')).toBeNull()
    expect(taskDescStart('# heading')).toBeNull()
})

// ── classifyTaskContext ─────────────────────────────────────────────────────
test('trailing word is a keyword', () => {
    expect(classifyTaskContext('- [ ] read due')).toEqual({
        kind: 'keyword',
        from: 11,
        query: 'due',
    })
})

test('a keyword typed after an open bracket does not double it', () => {
    const cls = classifyTaskContext('- [ ] pay rent [due')
    expect(cls).toEqual({
        kind: 'keyword',
        from: '- [ ] pay rent '.length,
        query: 'due',
    })
})

test('a keyword inside a wikilink is not a field keyword', () => {
    expect(classifyTaskContext('- [ ] see [[due')).toBeNull()
})

test('a bare keyword still starts at the word', () => {
    const cls = classifyTaskContext('- [ ] pay rent due')
    expect(cls).toEqual({
        kind: 'keyword',
        from: '- [ ] pay rent '.length,
        query: 'due',
    })
})

test('emoji no longer open a value context', () => {
    expect(classifyTaskContext('- [ ] milk 📅 ')).toBeNull()
    expect(classifyTaskContext('- [ ] rent 🔁 ')).toBeNull()
})

test('an open bracket date field is a date context', () => {
    const c = classifyTaskContext('- [ ] x [due ')
    expect(c?.kind).toBe('date')
    expect(c?.query).toBe('')
})

test('an open bracket every field is a recurrence context', () => {
    expect(classifyTaskContext('- [ ] x [every ')?.kind).toBe('recurrence')
})

test('the checkbox itself is never a field context', () => {
    expect(classifyTaskContext('- [ ')?.kind).not.toBe('date')
})

// A word that merely STARTS WITH a keyword must not open a field: `every` is a prefix of
// "everybody" / "everyone" / "everything", and the recurrence query character class allows
// spaces, so without a boundary requirement after the keyword this swallowed the rest of
// the sentence as the recurrence rule.
test('a word starting with `every` but not followed by a boundary is not a recurrence context', () => {
    expect(classifyTaskContext('- [ ] tell [everybody')?.kind).not.toBe('recurrence')
    expect(classifyTaskContext('- [ ] tell [everyone about this')?.kind).not.toBe(
        'recurrence',
    )
    expect(classifyTaskContext('- [ ] tell [everything')?.kind).not.toBe('recurrence')
})

// The boundary fix must not overshoot: a genuinely open `[every ` / `[due ` field (keyword
// followed by a real space) still opens normally.
test('a real open bracket field still opens correctly after the boundary fix', () => {
    expect(classifyTaskContext('- [ ] x [every ')).toMatchObject({
        kind: 'recurrence',
        query: '',
    })
    expect(classifyTaskContext('- [ ] x [due ')).toMatchObject({
        kind: 'date',
        query: '',
    })
})

test('a trailing space (no word) → no context', () => {
    expect(classifyTaskContext('- [ ] ')).toBeNull()
})

test('a bracket glued to the preceding word still completes', () => {
    // parseFields accepts `pay[due 2026-09-01]`, so the completion must offer it too.
    // Before the fix this returned null while `pay2026[due` completed — the exclusion set
    // was letters and `[`, so a digit before the bracket slipped through and a letter did not.
    expect(classifyTaskContext('- [ ] pay[due')).toEqual({
        kind: 'keyword',
        from: '- [ ] pay'.length,
        query: 'due',
    })
})

test('a digit-glued bracket keeps completing, as it always did', () => {
    expect(classifyTaskContext('- [ ] pay2026[due')).toEqual({
        kind: 'keyword',
        from: '- [ ] pay2026'.length,
        query: 'due',
    })
})

test('a wikilink being typed is STILL not a field keyword', () => {
    // The regression guard for the fix: `[[due` must not match the truncated suffix `ue`.
    expect(classifyTaskContext('- [ ] see [[due')).toBeNull()
    expect(classifyTaskContext('- [ ] see [[d')).toBeNull()
})

// ── relativeDateOptions ─────────────────────────────────────────────────────
test('relative dates resolve to ISO against the given today', () => {
    const opts = relativeDateOptions('2026-06-07')
    expect(opts[0]).toEqual({ label: 'today', date: '2026-06-07' })
    // yesterday resolves to today-1 (negative offset via addDaysISO); opts[0] stays 'today'.
    expect(opts.find(o => o.label === 'yesterday')?.date).toBe('2026-06-06')
    expect(opts.find(o => o.label === 'tomorrow')?.date).toBe('2026-06-08')
    expect(opts.find(o => o.label === 'in a week')?.date).toBe('2026-06-14')
})

// ── weekdayOptions ──────────────────────────────────────────────────────────
test('weekday options list the seven upcoming days by name (2026-06-07 is a Sunday)', () => {
    const opts = weekdayOptions('2026-06-07')
    expect(opts.map(o => o.label)).toEqual([
        'monday',
        'tuesday',
        'wednesday',
        'thursday',
        'friday',
        'saturday',
        'sunday',
    ])
    expect(opts[0]).toEqual({ label: 'monday', date: '2026-06-08' })
    expect(opts.find(o => o.label === 'friday')?.date).toBe('2026-06-12')
    // today's own weekday (Sunday) lands a week out, not today.
    expect(opts.find(o => o.label === 'sunday')?.date).toBe('2026-06-14')
})

test('relativeDateOptions includes the named weekdays so a due date can be set by day-of-week', () => {
    const opts = relativeDateOptions('2026-06-07')
    expect(opts.find(o => o.label === 'friday')?.date).toBe('2026-06-12')
})

// ── matchTaskFields ─────────────────────────────────────────────────────────
test('`due` matches the due-date field', () => {
    expect(matchTaskFields('due').map(f => f.label)).toEqual(['due date'])
})

test('`high` matches both priorities, the exact one first', () => {
    expect(matchTaskFields('high').map(f => f.label)).toEqual([
        'high priority',
        'highest priority',
    ])
})

test('`highest` and `low` put their own field first', () => {
    expect(matchTaskFields('highest').map(f => f.label)).toEqual([
        'highest priority',
    ])
    expect(matchTaskFields('low').map(f => f.label)).toEqual([
        'low priority',
        'lowest priority',
    ])
})

test('a hand-typed `[high` offers high priority first', () => {
    const doc = '- [ ] pay rent [high'
    const res = complete(doc, doc.length)
    expect(res?.options[0]?.label).toBe('high priority')
})

test('`pri` surfaces all five priorities', () => {
    expect(matchTaskFields('pri')).toHaveLength(5)
})

test('an unknown word matches nothing', () => {
    expect(matchTaskFields('xyzzy')).toHaveLength(0)
})

test('empty query returns the full field set', () => {
    expect(matchTaskFields('')).toHaveLength(12)
})

test('no field label carries an emoji', () => {
    for (const f of matchTaskFields('')) {
        expect(f.label).not.toMatch(/\p{Extended_Pictographic}/u)
        expect(f.insert).not.toMatch(/\p{Extended_Pictographic}/u)
    }
})

// ── taskSource (integration) ────────────────────────────────────────────────
test('source expands `due` into the due-date field', () => {
    const doc = '- [ ] read due'
    const res = complete(doc, doc.length)
    expect(res?.options.map(o => o.label)).toEqual(['due date'])
})

test('typing a keyword after a hand-typed open bracket offers the field, replacing the bracket', () => {
    const doc = '- [ ] pay rent [due'
    const res = complete(doc, doc.length)
    expect(res?.options.map(o => o.label)).toEqual(['due date'])
    expect(res?.from).toBe('- [ ] pay rent '.length)
})

test('an emoji signifier no longer offers a value context', () => {
    const doc = '- [ ] x 📅 '
    expect(complete(doc, doc.length)).toBeNull()
})

test('source offers relative dates right after an open [due bracket', () => {
    const doc = '- [ ] x [due '
    const res = complete(doc, doc.length)
    expect(res?.options.map(o => o.label)).toContain('tomorrow')
})

test('source is quiet for a single typed char (no noise)', () => {
    expect(complete('- [ ] r', 7)).toBeNull()
})

test('source is silent outside a task line', () => {
    expect(complete('plain paragraph due', 19)).toBeNull()
})

test('explicit invoke shows the full menu even with one char', () => {
    const res = complete('- [ ] d', 7, true)
    expect(res?.options.length).toBeGreaterThan(1)
})

test('Ctrl-Space on an EMPTY task line shows the full menu at the caret', () => {
    const doc = '- [ ] '
    const res = complete(doc, doc.length, true) // explicit
    expect(res).not.toBeNull()
    expect(res?.options.length).toBeGreaterThan(1)
    expect(res?.from).toBe(doc.length) // inserts at caret, clobbers nothing
    // auto (non-explicit) stays silent on an empty task — no noise mid-typing
    expect(complete(doc, doc.length, false)).toBeNull()
})

test('Ctrl-Space after a typed word + space offers the menu at the caret', () => {
    const doc = '- [ ] buy milk '
    const res = complete(doc, doc.length, true)
    expect(res?.options.length).toBeGreaterThan(1)
    expect(res?.from).toBe(doc.length) // after the space, doesn't replace "milk"
})

test('Ctrl-Space right after a non-signifier word inserts at the caret, not over the word', () => {
    const doc = '- [ ] read book'
    const res = complete(doc, doc.length, true) // "book" matches no signifier
    expect(res?.options.length).toBeGreaterThan(1)
    expect(res?.from).toBe(doc.length) // caret, so "book" is preserved
    // the inserted signifier gets a leading space so it doesn't fuse onto the word
    const due = res?.options.find(o => o.label.includes('due'))!
    expect(due).toBeTruthy()
})

// ── bracket closing on apply ────────────────────────────────────────────────
function applyAndCapture(opt: Completion, from: number) {
    let tr: { changes?: unknown; selection?: unknown } | null = null
    const fakeView = {
        state: { sliceDoc: () => '', doc: { lineAt: () => ({ from: 0 }) } },
        dispatch: (t: unknown) => {
            tr = t as typeof tr
        },
    }
    ;(opt.apply as (v: unknown, c: unknown, f: number, t: number) => void)(
        fakeView,
        opt,
        from,
        from,
    )
    return tr as unknown as { changes: { insert: string }; selection: { anchor: number } }
}

test('accepting a date inside an open bracket field closes the bracket', () => {
    const doc = '- [ ] x [due '
    const res = complete(doc, doc.length)!
    const today = res.options.find(o => o.label === 'today')!
    const tr = applyAndCapture(today, res.from)
    expect(tr.changes.insert.endsWith(']')).toBe(true)
    expect(tr.selection.anchor).toBe(res.from + tr.changes.insert.length)
})

test('accepting a recurrence inside an open bracket field closes the bracket', () => {
    const doc = '- [ ] x [every '
    const res = complete(doc, doc.length)!
    const rule = res.options.find(o => o.label === 'every week')!
    const tr = applyAndCapture(rule, res.from)
    expect(doc.slice(0, res.from) + tr.changes.insert).toBe('- [ ] x [every week]')
})

// ── due-date order ──────────────────────────────────────────────────────────
test('date options run in date order from today, yesterday last', () => {
    // 2026-06-07 is a Sunday.
    const opts = relativeDateOptions('2026-06-07')
    expect(opts.map(o => o.label)).toEqual([
        'today',
        'tomorrow',
        'monday',
        'in 2 days',
        'tuesday',
        'in 3 days',
        'wednesday',
        'thursday',
        'friday',
        'saturday',
        'in a week',
        'sunday',
        'in two weeks',
        'yesterday',
    ])
    const dates = opts.slice(0, -1).map(o => o.date)
    expect(dates).toEqual([...dates].sort())
})

test('the due-date list keeps date order through CodeMirror ranking', () => {
    const doc = '- [ ] pay rent [due '
    const res = complete(doc, doc.length)
    const boosts = res?.options.map(o => o.boost ?? 0) ?? []
    expect(res?.options[0]?.label).toBe('today')
    expect(res?.options[1]?.label).toBe('tomorrow')
    // Strictly falling, so equal match scores never fall back to label order.
    for (let i = 1; i < boosts.length; i++)
        expect(boosts[i]).toBeLessThan(boosts[i - 1])
})

// ── `[` alone ───────────────────────────────────────────────────────────────
const labels = (doc: string, pos = doc.length) => complete(doc, pos)?.options.map(o => o.label)

test('a `[` alone after the task text lists every field, without being asked', () => {
    expect(labels('- [ ] call mom [')).toContain('due date')
    expect(labels('- [ ] call mom [')).toContain('recurrence')
    expect(labels('- [ ] call mom []', 16)).toContain('high priority')
    // the first letter narrows it
    expect(labels('- [ ] call mom [d')).toEqual(['due date', 'done date'])
})

test('a `[` that is not a field opens nothing', () => {
    for (const doc of ['- [ ] arr[', '- [ ] see ![', '- [ ] a \\[', '- [ ] run `x [', '- call mom ['])
        expect(labels(doc)).toBeUndefined()
})

test('`[[` on a task line is left to the notes, asked for or not', () => {
    for (const explicit of [false, true]) {
        expect(complete('- [ ] see [[', 12, explicit)).toBeNull()
        expect(complete('- [ ] see [[due', 15, explicit)).toBeNull()
    }
})

test('a picked field takes the auto-closed `]` with it, a half-written one keeps it for the date', () => {
    const pick = (doc: string, pos: number, label: string) => {
        const state = EditorState.create({ doc })
        const res = sync(taskSource()(new CompletionContext(state, pos, false)))!
        let next = state
        const view = {
            get state() {
                return next
            },
            dispatch: (t: Parameters<EditorState['update']>[0]) => {
                next = next.update(t).state
            },
        }
        const opt = res.options.find(o => o.label === label)!
        ;(opt.apply as (v: unknown, c: unknown, f: number, t: number) => void)(view, opt, res.from, pos)
        return next.doc.toString()
    }
    expect(pick('- [ ] x []', 9, 'high priority')).toBe('- [ ] x [high]')
    expect(pick('- [ ] x [due ]', 13, 'today')).toMatch(/^- \[ \] x \[due \d{4}-\d\d-\d\d\]$/)
    expect(pick('- [ ] x [every ]', 15, 'every week')).toBe('- [ ] x [every week]')
    expect(pick('- [ ] [pay [due ](u)', 16, 'today')).toMatch(/\d\]\]\(u\)$/)
    // the same with the `]` that auto-closing typed: that one is the field's
    expect(pick('- [ ] [pay []](u)', 12, 'high priority')).toBe('- [ ] [pay [high]](u)')
    expect(pick('- [ ] [pay [due ]](u)', 16, 'today')).toMatch(/pay \[due [\d-]+\]\]\(u\)$/)
    // a bare word brings its own `]`, so the date pick leaves the one around it alone
    for (const [doc, pos] of [['- [ ] [pay due]', 14], ['- [ ] [pay due][ref]', 14]] as const) {
        const half = pick(doc, pos, 'due date')
        expect(half).toBe(doc.replace('due]', '[due ]]'))
        expect(pick(half, half.indexOf('due ') + 4, 'today')).toMatch(/\[pay \[due [\d-]+\]\]/)
    }
    // a stray bracket earlier on the line changes nothing
    expect(pick('- [ ] a [ b []', 13, 'high priority')).toBe('- [ ] a [ b [high]')
    expect(pick('- [ ] a] [pay [due ](u)', 19, 'today')).toMatch(/\d\]\]\(u\)$/)
})

test('a stray backtick or `[[` earlier on the line leaves an open field working', () => {
    expect(labels('- [ ] remap the ` key [due ')).toContain('today')
    expect(labels('- [ ] fix [[ parsing [due ')).toContain('today')
})

test('one letter after a glued, image or escaped bracket opens nothing', () => {
    for (const doc of ['- [ ] arr[d', '- [ ] ![h', '- [ ] a \\[d'])
        expect(labels(doc)).toBeUndefined()
})

test('a `]` typed where a field already has one steps over it', () => {
    const steps = (doc: string, at: number) => stepsOverFieldCloser(EditorState.create({ doc }), at)
    expect(steps('- [ ] pay [due 2026-01-01]', 25)).toBe(true)
    expect(steps('- [ ] pay [every week]', 21)).toBe(true)
    expect(steps('- [ ] [pay [due 2026-01-01]](u)', 26)).toBe(true)
    // a link's own `]`, a bracket that is no field, a line that is no task
    expect(steps('- [ ] [pay [due 2026-01-01](u)', 26)).toBe(false)
    expect(steps('- [ ] see [chapter 3]', 20)).toBe(false)
    expect(steps('see [due 2026-01-01]', 19)).toBe(false)
    expect(steps('- [ ] see [[due dates]', 21)).toBe(false)
})
