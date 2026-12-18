// app/src/editor/skillMarks.ts
// A known slash command in markdown (`/bust`, `fix this /code-review`) drawn as a skill: the accent
// voice in the text's own font. The chat composer marks the draft with it and NoteProse marks a sent
// message with it, so a command reads the same while typed and once sent. The names come in through
// `setSkillNames`; an unknown `/word` or a pasted `/Users/me/x` path stays plain text. A sent message
// whose command names no real one is drawn in the danger voice instead: its names come in through
// `setUnknownSkillNames`, and a path is never one of them (chat/chatSlashCommands.ts decides).
import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'

export const setSkillNames = StateEffect.define<readonly string[]>()

export const skillNamesField = StateField.define<ReadonlySet<string>>({
    create: () => new Set(),
    update(value, tr) {
        for (const e of tr.effects)
            if (e.is(setSkillNames)) value = new Set(e.value)
        return value
    },
})

export const setUnknownSkillNames = StateEffect.define<readonly string[]>()

export const unknownSkillNamesField = StateField.define<ReadonlySet<string>>({
    create: () => new Set(),
    update(value, tr) {
        for (const e of tr.effects)
            if (e.is(setUnknownSkillNames)) value = new Set(e.value)
        return value
    },
})

/** Every `/name` at the start or after whitespace whose name is in `names`, as [from, to) ranges
 *  covering the `/` and the name. Pure. */
export function skillRanges(
    text: string,
    names: ReadonlySet<string>,
): [number, number][] {
    if (!names.size) return []
    const out: [number, number][] = []
    for (const m of text.matchAll(/(^|\s)\/(\S+)/g)) {
        if (!names.has(m[2])) continue
        const from = m.index + m[1].length
        out.push([from, from + 1 + m[2].length])
    }
    return out
}

/** Which face a skill is drawn in: the text's own (`prose`) or the interface font (`ui`). */
export type SkillFace = 'prose' | 'ui'

const skillMark = (face: SkillFace) =>
    Decoration.mark({
        class: face === 'ui' ? 'cm-skill cm-skill-ui' : 'cm-skill',
        attributes: { 'data-skill': '' },
    })

const unknownSkillMark = (face: SkillFace) =>
    Decoration.mark({
        class:
            face === 'ui'
                ? 'cm-skill-unknown cm-skill-ui'
                : 'cm-skill-unknown',
        attributes: { 'data-skill-unknown': '' },
    })

const skillDecorations = (face: SkillFace) => {
    const mark = skillMark(face)
    const unknown = unknownSkillMark(face)
    return EditorView.decorations.compute(
        ['doc', skillNamesField, unknownSkillNamesField],
        state => {
            const text = state.doc.toString()
            const ranges = [
                ...skillRanges(text, state.field(skillNamesField)).map(
                    ([from, to]) => mark.range(from, to),
                ),
                ...skillRanges(text, state.field(unknownSkillNamesField)).map(
                    ([from, to]) => unknown.range(from, to),
                ),
            ]
            return Decoration.set(ranges, true)
        },
    )
}

const skillTheme = EditorView.baseTheme({
    '.cm-skill': { color: 'var(--accent)' },
    '.cm-skill-unknown': { color: 'var(--danger)' },
    '.cm-skill-ui': { fontFamily: 'var(--ui-font-stack)' },
    // A just-sent command's part of its send wave (chat/ChatSkillEmanate.tsx): a quick swell in
    // paper ink that marks it as the wave's source.
    '.cm-skill[data-skill-kick]': {
        display: 'inline-block',
        animation: 'cm-skill-kick var(--dur-emanate) var(--ease) both',
    },
    '@keyframes cm-skill-kick': {
        from: { transform: 'scale(1)', color: 'var(--accent)' },
        '25%': { transform: 'scale(1.12)', color: 'var(--fg)' },
        to: { transform: 'scale(1)', color: 'var(--accent)' },
    },
})

/** The marks, with the names to mark set to `initial` (and the unknown ones to `unknown`) until a
 *  `setSkillNames` or `setUnknownSkillNames` effect changes them. */
export function skillMarks(
    initial: readonly string[] = [],
    face: SkillFace = 'prose',
    unknown: readonly string[] = [],
) {
    return [
        skillNamesField.init(() => new Set(initial)),
        unknownSkillNamesField.init(() => new Set(unknown)),
        skillDecorations(face),
        skillTheme,
    ]
}
