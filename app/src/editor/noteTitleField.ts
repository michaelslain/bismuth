// app/src/editor/noteTitleField.ts
// The state half of the inline note title (noteTitleWidget.tsx holds the widget): one block
// decoration at doc start, dropped while the body's first heading repeats the title, so a note
// opening with `# <its title>` shows that heading alone. JSX-free so it runs under `bun test`.
import {
    Decoration,
    EditorView,
    type DecorationSet,
    type WidgetType,
} from '@codemirror/view'
import {
    StateEffect,
    StateField,
    type EditorState,
    type Extension,
} from '@codemirror/state'
import { headingRepeatsTitle } from './titleHeading'

/** Dispatched when the title changes without a doc change (a daemon page's subject arriving
 *  from a poll), so the field asks again whether the heading repeats it. */
export const titleChanged = StateEffect.define<null>()

/** `title` is read on every doc change and on `titleChanged`. */
export function noteTitleField(
    title: () => string,
    widget: () => WidgetType,
): Extension {
    const repeated = (state: EditorState): boolean =>
        headingRepeatsTitle(
            state.doc.sliceString(0, Math.min(state.doc.length, 20_000)),
            title(),
        )
    // `side: -1` keeps it before the first line; position 0 is always valid, so the decoration
    // maps through edits and external-reload reconciles.
    const build = (state: EditorState): DecorationSet =>
        repeated(state)
            ? Decoration.none
            : Decoration.set(
                  Decoration.widget({
                      widget: widget(),
                      block: true,
                      side: -1,
                  }).range(0),
              )
    return StateField.define<DecorationSet>({
        create: build,
        update: (deco, tr) => {
            const recheck = tr.effects.some(e => e.is(titleChanged))
            if (!tr.docChanged && !recheck) return deco
            // Keep the mounted widget (and its edit state) while it stays shown or hidden.
            if (repeated(tr.state) === (deco.size === 0))
                return deco.map(tr.changes)
            return build(tr.state)
        },
        provide: f => EditorView.decorations.from(f),
    })
}
