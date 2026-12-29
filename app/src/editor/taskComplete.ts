// app/src/editor/taskComplete.ts
// Task-line inline metadata completion. While typing a checkbox task line (`- [ ] …`),
// typing a keyword (due, scheduled, start, priority, high, every, …) offers the matching
// bracket field; picking it inserts `[due `, `[every `, `[high]`, … (see
// core/src/taskFields.ts) and, for the dated / recurring ones, re-opens the popup with
// relative-date / recurrence choices that resolve to the ISO format the parser expects,
// then closes the bracket. Bismuth's design system rule is "no emoji, ever" — no emoji is
// ever inserted or shown in the menu.
//
// core/src/tasks.ts no longer reads the old emoji signifiers (📅 ⏳ 🛫 ✅ ➕ ❌ for dates,
// 🔺⏫🔼🔽⏬ for priority, 🔁 for recurrence) — core/src/taskLegacy.ts holds that reader now,
// for migration only. So there is nothing left to complete inside one: a signifier still
// sitting in an un-migrated note is inert description text to the parser, and this module
// offers no value context for it.
//
// Pure, unit-tested helpers (taskDescStart, classifyTaskContext, relativeDateOptions) do
// the matching; the source is thin wiring, mirroring wikilink.ts/tag.ts/queryComplete.ts.
import {
    type Completion,
    type CompletionContext,
    type CompletionResult,
    type CompletionSource,
} from '@codemirror/autocomplete'
import { todayISO, addDaysISO, weekdayName } from '../../../core/src/dates'
import { applyCompletion } from './applyCompletion'
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

/** Column where a task's description begins (just past `- [ ] `), or null if the line is
 *  not a checkbox task. Mirrors the TASK_LINE shape in core/src/tasks.ts. */
export function taskDescStart(lineText: string): number | null {
    const m = lineText.match(/^(\s*[-*+] \[.\] )/)
    return m ? m[1].length : null
}

export type TaskContext =
    | { kind: 'date'; from: number; query: string }
    | { kind: 'recurrence'; from: number; query: string }
    | { kind: 'keyword'; from: number; query: string }
    | null

// The date keys are spelled out rather than reusing DATE_KEYS from core/src/taskFields.ts
// to keep this regex self-contained and readable at the call site.
const DATE_KEY_WORDS = 'due|scheduled|start|done|created|cancelled'

/** Classify the text before the caret within a task description. An open bracket field
 *  (`[due `, `[every `) immediately before the caret means we're filling that value;
 *  otherwise the trailing word is a keyword to expand into a field. */
export function classifyTaskContext(textBefore: string): TaskContext {
    // The `+` (not `*`) after the keyword is load-bearing: it requires a real separator
    // between the keyword and whatever follows, so a word that merely STARTS with a keyword
    // (`[everybody`, `[everyone`) does not get treated as `[every` plus a query — the `every`
    // alternative would otherwise match its first five letters and swallow the rest of the
    // word (and, for `[every `, the rest of the sentence) as the recurrence query. This does
    // NOT and cannot distinguish `[due diligence` from a real in-progress date entry — that
    // is unrecoverable lexically, and is already harmless: see the `filter: false` note below.
    // TASK_FIELDS' own inserts (`[due `, `[every `) always carry the trailing space, so the
    // caret lands past it and both keywords still open normally when picked from the menu.
    let m = textBefore.match(
        new RegExp(`\\[(?:${DATE_KEY_WORDS})[ \\t]+([\\w-]*)$`),
    )
    if (m)
        return {
            kind: 'date',
            from: textBefore.length - m[1].length,
            query: m[1],
        }

    m = textBefore.match(/\[every[ \t]+([\w ]*)$/)
    if (m)
        return {
            kind: 'recurrence',
            from: textBefore.length - m[1].length,
            query: m[1],
        }

    // A keyword typed by hand after an open bracket (`[due`) is the SAME keyword — but the
    // insert already carries its own `[`, so `from` has to point at the bracket for the
    // completion to replace it rather than sit after it.
    //
    // TWO matches, not one alternation with an optional `[`. They need DIFFERENT preceding
    // guards, and collapsing them is what made the two disagree with the parser:
    //
    //   - The bracket arm only has to keep a wikilink out, so `(?<!\[)` is the whole guard.
    //     Anything else may precede the bracket — including a letter. `parseFields` accepts
    //     `pay[due 2026-09-01]`, so refusing to complete `pay[due` made the completion
    //     stricter than the parser it exists to serve. (And inconsistently so: a DIGIT before
    //     the bracket always completed, because the old exclusion set was letters and `[`.)
    //
    //   - The bare arm must also exclude a preceding LETTER. `(?<!\[)` alone only blocks the
    //     match from STARTING right after a bracket; it does not stop the engine retrying one
    //     position later and matching a truncated suffix of the word instead, so `[[due` would
    //     match `ue`. Requiring a real word/bracket boundary is what keeps a wikilink out.
    m = textBefore.match(/(?<!\[)\[([\p{L}]+)$/u)
    // A `[` with nothing after it yet asks which fields there are. It has to stand alone:
    // `arr[`, `![` and `\[` are something else.
    m ??= textBefore.match(/(?<![^\s])\[()$/)
    if (m)
        return {
            kind: 'keyword',
            from: textBefore.length - m[0].length,
            query: m[1],
        }

    m = textBefore.match(/(?<![\p{L}\[])([\p{L}]+)$/u)
    if (m)
        return {
            kind: 'keyword',
            from: textBefore.length - m[0].length,
            query: m[1],
        }

    return null
}

interface TaskField {
    label: string
    keywords: string[]
    insert: string
    follow: 'date' | 'recurrence' | null
}

// Keyword → bracket field. `follow` re-opens the popup with the value list (dates /
// recurrence). Labels carry no emoji — Bismuth's design system rule is "no emoji, ever",
// and that includes menus.
const TASK_FIELDS: TaskField[] = [
    { label: 'due date', keywords: ['due'], insert: '[due ', follow: 'date' },
    {
        label: 'scheduled date',
        keywords: ['scheduled'],
        insert: '[scheduled ',
        follow: 'date',
    },
    {
        label: 'start date',
        keywords: ['start', 'starts'],
        insert: '[start ',
        follow: 'date',
    },
    {
        label: 'recurrence',
        keywords: ['repeat', 'recurring', 'recur', 'every'],
        insert: '[every ',
        follow: 'recurrence',
    },
    {
        label: 'highest priority',
        keywords: ['priority', 'highest', 'urgent'],
        insert: '[highest]',
        follow: null,
    },
    {
        label: 'high priority',
        keywords: ['priority', 'high'],
        insert: '[high]',
        follow: null,
    },
    {
        label: 'medium priority',
        keywords: ['priority', 'medium'],
        insert: '[medium]',
        follow: null,
    },
    {
        label: 'low priority',
        keywords: ['priority', 'low'],
        insert: '[low]',
        follow: null,
    },
    {
        label: 'lowest priority',
        keywords: ['priority', 'lowest'],
        insert: '[lowest]',
        follow: null,
    },
    {
        label: 'done date',
        keywords: ['done', 'completed'],
        insert: '[done ',
        follow: 'date',
    },
    {
        label: 'created date',
        keywords: ['created'],
        insert: '[created ',
        follow: 'date',
    },
    {
        label: 'cancelled date',
        keywords: ['cancelled', 'canceled'],
        insert: '[cancelled ',
        follow: 'date',
    },
]

const RECUR_RULES = [
    'every day',
    'every week',
    'every weekday',
    'every month',
    'every year',
    'every 2 weeks',
]

const DATE_OFFSETS: Array<{ label: string; days: number }> = [
    { label: 'today', days: 0 },
    { label: 'tomorrow', days: 1 },
    { label: 'in 2 days', days: 2 },
    { label: 'in 3 days', days: 3 },
    { label: 'in a week', days: 7 },
    { label: 'in two weeks', days: 14 },
]

/** The seven upcoming weekdays by name (`monday`…`sunday`), each resolved to its next
 *  occurrence 1–7 days out — so typing `friday` picks the coming Friday. Today's own
 *  weekday lands at +7 (today itself is the separate "today" choice). */
export function weekdayOptions(
    today: string = todayISO(),
): Array<{ label: string; date: string }> {
    return Array.from({ length: 7 }, (_, i) => {
        const date = addDaysISO(today, i + 1)
        return { label: weekdayName(date), date }
    })
}

/** Relative-date choices resolved to ISO against `today` (pure; `today` injectable for tests),
 *  in date order starting with today: a relative label comes before the weekday that names the
 *  same date ("in 2 days" before "saturday"), and "yesterday" goes last, the one look back.
 *  Includes the named weekdays so a due date can be set by day-of-week ("friday"). */
export function relativeDateOptions(
    today: string = todayISO(),
): Array<{ label: string; date: string }> {
    const forward = [
        ...DATE_OFFSETS.map(o => ({
            label: o.label,
            date: o.days === 0 ? today : addDaysISO(today, o.days),
        })),
        ...weekdayOptions(today),
    ]
    // Array.prototype.sort is stable, so equal dates keep relative labels first.
    forward.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    return [...forward, { label: 'yesterday', date: addDaysISO(today, -1) }]
}

/** TASK_FIELDS whose any keyword starts with `query` (case-insensitive). Empty query → all.
 *  A field with a keyword equal to the query comes first, so `high` puts "high priority" above
 *  "highest priority" and Enter writes what was typed. */
export function matchTaskFields(query: string): TaskField[] {
    const q = query.toLowerCase()
    if (!q) return TASK_FIELDS
    const matched = TASK_FIELDS.filter(f =>
        f.keywords.some(k => k.startsWith(q)),
    )
    const exact = (f: TaskField) => f.keywords.includes(q)
    return [...matched.filter(exact), ...matched.filter(f => !exact(f))]
}

/** Whether the `]` at `at` ends a link's text around the field (`[pay [due |](url)`): a `(` follows
 *  it and a `[` before the field's own is still open. A stray `]` earlier on the line closes nothing. */
function closesLink(state: EditorState, at: number): boolean {
    if (state.sliceDoc(at + 1, at + 2) !== '(') return false
    const before = state.sliceDoc(state.doc.lineAt(at).from, at)
    let open = 0
    for (const ch of before.slice(0, before.lastIndexOf('['))) {
        if (ch === '[') open++
        else if (ch === ']' && open > 0) open--
    }
    return open > 0
}

/** Puts `insert` over the typed text. A whole field (`[high]`, a date) also takes the `]` that
 *  bracket auto-closing left after the caret. A field with a value still to come (`[due `) always has a
 *  `]` of its own behind the caret, so the value's pick never takes one around the field. */
function fieldApply(insert: string, reopen: boolean, ownsBracket: boolean) {
    return (view: EditorView, completion: Completion, from: number, to: number) => {
        const next = view.state.sliceDoc(to, to + 1) === ']' && !closesLink(view.state, to)
        const closer = reopen && !(next && view.state.sliceDoc(from, from + 1) === '[') ? ']' : ''
        const end = ownsBracket && next ? to + 1 : to
        applyCompletion(view, completion, from, end, insert + closer, insert.length, reopen)
    }
}

/** Whether a `]` typed at `at` only steps over the one already there: the `]` of a task's open
 *  `[due …` or `[every …`. closeBrackets steps over the ones it typed itself, not the one a picked
 *  field brought. */
export function stepsOverFieldCloser(state: EditorState, at: number): boolean {
    const line = state.doc.lineAt(at)
    const before = line.text.slice(0, at - line.from)
    return (
        taskDescStart(line.text) !== null &&
        new RegExp(`(?<!\\[)\\[(?:${DATE_KEY_WORDS}|every)[ \\t][^\\[\\]]*$`).test(before) &&
        state.sliceDoc(at, at + 1) === ']' &&
        !closesLink(state, at)
    )
}

export const taskFieldCloser = EditorView.inputHandler.of((view, from, to, text) => {
    if (text !== ']' || from !== to || view.composing || !stepsOverFieldCloser(view.state, from)) return false
    view.dispatch({ selection: { anchor: from + 1 }, scrollIntoView: true, userEvent: 'input.type' })
    return true
})

export function taskSource(): CompletionSource {
    return (context: CompletionContext): CompletionResult | null => {
        const line = context.state.doc.lineAt(context.pos)
        const descStart = taskDescStart(line.text)
        const col = context.pos - line.from
        if (descStart == null || col < descStart) return null // not in a task description

        const textBefore = line.text.slice(0, col)
        // classifyTaskContext only matches an open bracket field directly under the caret,
        // so on an empty or just-spaced task description it returns null. For an explicit
        // invoke (Ctrl-Space) treat that as an empty keyword query at the caret → the full
        // field menu, inserted at the caret (nothing to clobber). Auto-typing stays quiet.
        // Inside `[[…` a bracket or a word is the note's name, not a task field.
        if (/\[\[[^[\]]*$/.test(textBefore)) return null
        const cls =
            classifyTaskContext(textBefore) ??
            (context.explicit
                ? { kind: 'keyword' as const, from: col, query: '' }
                : null)
        if (!cls) return null
        const from = line.from + cls.from

        if (cls.kind === 'date') {
            // The value always closes the bracket field (`[due 2026-09-14]`) — there is no
            // non-bracket variant left now that the legacy emoji contexts are gone (see
            // core/src/taskLegacy.ts). Caret lands past the closing bracket.
            //
            // Deliberately no `filter: false` here (unlike the two keyword branches below).
            // classifyTaskContext cannot tell a real in-progress date from prose that merely
            // follows the same keyword (`[due diligence`) — see the comment above it. Leaving
            // CodeMirror's default filtering ON is what makes that harmless: it narrows
            // `options` against the typed query, a nonsense query like "diligence" matches
            // none of the relative-date labels, and the popup shows nothing and closes
            // itself. Adding `filter: false` for consistency with the keyword branches would
            // silently resurrect the swallowed-prose bug this fix round closed.
            // Filtering ranks equal scores by label, which listed an empty query alphabetically
            // ("friday" first, today at the bottom). A falling boost keeps the date order.
            const options: Completion[] = relativeDateOptions().map((d, i) => {
                const insert = `${d.date}]`
                return {
                    label: d.label,
                    detail: d.date,
                    type: 'enum',
                    boost: -i,
                    apply: fieldApply(insert, false, true),
                }
            })
            return { from, options, validFor: /^[\w-]*$/ }
        }
        if (cls.kind === 'recurrence') {
            // Same reasoning as the date branch above: no `filter: false`, on purpose.
            const options: Completion[] = RECUR_RULES.map(r => {
                // `[every ` is already typed: the rule's own `every` is not written again.
                const insert = `${r.replace(/^every /, '')}]`
                return {
                    label: r,
                    type: 'enum',
                    apply: fieldApply(insert, false, true),
                }
            })
            return { from, options, validFor: /^[\w ]*$/ }
        }
        // keyword: expand the trailing word into a bracket field. Quiet unless explicitly
        // invoked or ≥2 chars typed.
        // An open bracket asks at any length; a bare word only from two letters.
        const bracketed = textBefore[cls.from] === '['
        // A shorter bracket has to stand alone, outside code: `arr[d`, `![h` and `\[d` are not asking.
        const alone =
            bracketed &&
            /(?<![^\s])\[\p{L}?$/u.test(textBefore) &&
            textBefore.split('`').length % 2 === 1
        if (!context.explicit && !alone && cls.query.length < 2) return null
        const matched = matchTaskFields(cls.query)
        if (matched.length > 0) {
            const options: Completion[] = matched.map(f => ({
                label: f.label,
                type: 'enum',
                apply: fieldApply(f.insert, f.follow != null, bracketed && f.follow == null),
            }))
            // No `validFor`: CodeMirror would reuse the result built at `[hi` for `[high`,
            // and the exact-keyword-first order from matchTaskFields would never run.
            return { from, options, filter: false }
        }
        // No field starts with the trailing word (e.g. "book"). On an explicit invoke,
        // offer the whole menu inserted at the caret rather than replacing the word — with a
        // leading space when the caret isn't already preceded by whitespace.
        if (!context.explicit) return null
        const lead =
            col > descStart && !/\s/.test(textBefore[col - 1]) ? ' ' : ''
        const options: Completion[] = TASK_FIELDS.map(f => ({
            label: f.label,
            type: 'enum',
            apply: fieldApply(lead + f.insert, f.follow != null, false),
        }))
        return {
            from: context.pos,
            options,
            filter: false,
            validFor: /^[\p{L}]*$/u,
        }
    }
}
