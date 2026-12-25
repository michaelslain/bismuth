// app/src/editor/settingsCompleteApply.ts
// What picking a setting's name in the `.settings` completion does to the file (settingsComplete.ts).
// In its own section the name is written where it was typed. From another section the typed word goes
// and the setting's line is written where it belongs. A setting the file already holds is jumped to.
import {
    insertCompletionText,
    pickedCompletion,
    startCompletion,
    type Completion,
} from '@codemirror/autocomplete'
import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SchemaEntry } from '../../../core/src/schema/types'
import type { Setting } from '../../../core/src/schema/settingsIndex'
import {
    locateSetting,
    parseSettingsText,
    setSettingEdit,
    type TextEdit,
} from '../../../core/src/schema/settingsText'

type Apply = (
    view: EditorView,
    completion: Completion,
    from: number,
    to: number,
) => void

/** A key whose value is written on the lines under it: a section, a map or a list. */
function opensBlock(entry: SchemaEntry): boolean {
    const t = entry.type
    return typeof t === 'object' && (t.kind === 'object' || t.kind === 'list')
}

/** Whether the value completion has a row for a setting of this type. */
function offersValues(entry: SchemaEntry): boolean {
    const t = entry.type
    if (typeof t === 'object')
        return t.kind === 'enum' || t.kind === 'token' || t.kind === 'path'
    if (t === 'number') return entry.default !== undefined
    return t === 'boolean' || t === 'keybind' || t === 'icon'
}

/** What a new line for `setting` holds: its default, or an empty value of its type. */
function startValue(setting: Setting): unknown {
    if (setting.default !== undefined) return setting.default
    const t = setting.entry.type
    if (typeof t === 'object') {
        if (t.kind === 'object') return {}
        if (t.kind === 'list') return []
        if (t.kind === 'enum') return t.values[0]
    }
    if (t === 'boolean') return false
    if (t === 'number') return setting.min ?? 0
    return ''
}

/** The edit that takes the typed word `[from, to)` out, and its line when nothing else is on it. */
export function typedRemoval(doc: Text, from: number, to: number): TextEdit {
    const line = doc.lineAt(from)
    const left = doc.sliceString(line.from, from) + doc.sliceString(to, line.to)
    if (left.trim()) return { from, to, insert: '' }
    if (line.to < doc.length)
        return { from: line.from, to: line.to + 1, insert: '' }
    return { from: Math.max(0, line.from - 1), to: line.to, insert: '' }
}

const edited = (text: string, e: TextEdit) =>
    text.slice(0, e.from) + e.insert + text.slice(e.to)

function holds(
    file: Record<string, unknown> | null,
    path: readonly string[],
): boolean {
    let at: unknown = file
    for (const key of path) {
        if (!at || typeof at !== 'object' || !(key in at)) return false
        at = (at as Record<string, unknown>)[key]
    }
    return true
}

/** Write `name` where the typed word is: a block's header and an indented line, or `name: ` with its
 *  values open. */
function writeName(
    view: EditorView,
    completion: Completion,
    from: number,
    to: number,
    name: string,
    entry: SchemaEntry,
): void {
    const indent = view.state.doc.lineAt(from).text.match(/^\s*/)![0]
    const block = opensBlock(entry)
    view.dispatch({
        ...insertCompletionText(
            view.state,
            block ? `${name}:\n${indent}  ` : `${name}: `,
            from,
            to,
        ),
        annotations: pickedCompletion.of(completion),
        scrollIntoView: true,
    })
    if (!block && offersValues(entry)) startCompletion(view)
}

/** Picking a section's header at the level it belongs to: `path` is where that is. One the file already
 *  has is gone to, since a second would break the file. */
export function applyHeader(path: readonly string[], entry: SchemaEntry): Apply {
    return (view, completion, from, to) => {
        const removal = typedRemoval(view.state.doc, from, to)
        const rest = edited(view.state.doc.toString(), removal)
        const spot = holds(parseSettingsText(rest), path) ? locateSetting(rest, path) : null
        if (!spot?.found) return writeName(view, completion, from, to, path[path.length - 1]!, entry)
        view.dispatch(
            { changes: removal, annotations: pickedCompletion.of(completion), userEvent: 'input.complete' },
            { selection: { anchor: spot.valueFrom }, scrollIntoView: true, sequential: true },
        )
    }
}

/** Picking a setting. `here` = the cursor is in the setting's own section. */
export function applySetting(setting: Setting, here: boolean): Apply {
    return (view, completion, from, to) => {
        const removal = typedRemoval(view.state.doc, from, to)
        const rest = edited(view.state.doc.toString(), removal)
        const picked = {
            annotations: pickedCompletion.of(completion),
            userEvent: 'input.complete',
            scrollIntoView: true,
        }

        if (holds(parseSettingsText(rest), setting.path)) {
            const spot = locateSetting(rest, setting.path)
            let selection = { anchor: removal.from, head: removal.from }
            let space: TextEdit | null = null
            if (spot?.found) {
                selection = { anchor: spot.valueFrom, head: spot.valueTo }
                // `key:` with no value yet: what is typed next needs a space before it
                if (
                    !opensBlock(setting.entry) &&
                    rest[spot.valueFrom - 1] === ':'
                ) {
                    space = {
                        from: spot.valueFrom,
                        to: spot.valueFrom,
                        insert: ' ',
                    }
                    selection = {
                        anchor: spot.valueFrom + 1,
                        head: spot.valueTo + 1,
                    }
                }
            }
            view.dispatch(
                { ...picked, changes: removal },
                { changes: space ?? [], selection, sequential: true },
            )
            return
        }

        if (here) {
            writeName(view, completion, from, to, setting.key, setting.entry)
            return
        }

        const write = setSettingEdit(rest, setting.path, startValue(setting))
        if (!write) return // the file does not parse; the source offers no such row then
        const spot = locateSetting(edited(rest, write), setting.path)
        view.dispatch(
            { ...picked, changes: removal },
            {
                changes: write,
                selection: spot?.found
                    ? { anchor: spot.valueFrom, head: spot.valueTo }
                    : { anchor: write.from + write.insert.length },
                sequential: true,
            },
        )
        if (offersValues(setting.entry)) startCompletion(view)
    }
}
