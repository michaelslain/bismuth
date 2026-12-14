// app/src/editor/mathComplete.ts
// `\` completion inside math: commands with the glyph they make, and templates (`\frac{}{}`) with
// the caret in their first place. The user's own `editor.mathMacros` are offered too.
import type {
    Completion,
    CompletionContext,
    CompletionResult,
    CompletionSource,
} from '@codemirror/autocomplete'
import { settings } from '../settings'
import { applyCompletion } from './applyCompletion'
import { MATH_COMMANDS, splitInsert, type MathCommand } from './mathCommands'
import { mathInside } from './mathAt'
import { parseMathMacros } from './mathMacros'

/** The `\name` being typed at the end of `before`, or null. A pair of backslashes is a line break,
 *  not the start of a command. */
export function matchMathCommand(before: string): { from: number } | null {
    const m = /(\\*)([A-Za-z]+)$/.exec(before)
    if (!m || m[1].length % 2 === 0) return null
    return { from: before.length - m[2].length - 1 }
}

function userCommands(): MathCommand[] {
    const macros = parseMathMacros((settings.editor?.mathMacros ?? '').trim())
    return Object.entries(macros).map(([key, body]) => {
        const name = key.slice(1)
        const args = Math.max(0, ...[...body.matchAll(/#(\d)/g)].map(m => Number(m[1])))
        return args === 0
            ? { name, glyph: 'yours' }
            : { name, glyph: 'yours', insert: `\\${name}{|}${'{}'.repeat(args - 1)}` }
    })
}

/** `rank` (0 first) only orders names that match equally well: `\al` offers alpha before aleph. */
function toOption(cmd: MathCommand, rank: number): Completion {
    const { text, caret } = splitInsert(cmd)
    return {
        label: `\\${cmd.name}`,
        detail: cmd.glyph,
        type: 'enum', // no row icon: the glyph is the picture
        boost: 1 / (rank + 2),
        apply(view, completion, from, to) {
            // Renaming a command that already has its argument: swap the name alone.
            const filled = cmd.insert && view.state.sliceDoc(to, to + 1) === '{'
            const name = `\\${cmd.name}`
            if (filled) applyCompletion(view, completion, from, to, name, name.length)
            else applyCompletion(view, completion, from, to, text, caret)
        },
    }
}

const BUILTIN = MATH_COMMANDS.map(toOption)

export function mathCommandSource(): CompletionSource {
    return (context: CompletionContext): CompletionResult | null => {
        const line = context.state.doc.lineAt(context.pos)
        const match = matchMathCommand(line.text.slice(0, context.pos - line.from))
        if (!match || !mathInside(context.state, context.pos)) return null
        const own = userCommands()
        const names = new Set(own.map(c => `\\${c.name}`))
        return {
            from: line.from + match.from,
            options: [...own.map(c => toOption(c, 0)), ...BUILTIN.filter(o => !names.has(o.label))],
            validFor: /^\\[A-Za-z]*$/,
        }
    }
}
