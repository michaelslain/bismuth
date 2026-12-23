// app/src/editor/buttonBlock.ts
//
// The ```button embedded block: a fence of button definitions rendered INLINE as a live row of
// buttons (ButtonBlockView). Structure mirrors graphBlock.ts: the closed fence is replaced by a
// block widget; a double-click on the widget, or the caret moving into the fence, reveals the raw
// source for editing, and it collapses once the caret leaves. livePreview (blockRegions.ts) skips
// `button` fences so they are not ALSO rendered as code blocks. A `send` button opens the quick
// ask for this note at the fence and sends its text as the first message.
import { EditorView, WidgetType } from '@codemirror/view'
import { Facet, type EditorState, type Extension } from '@codemirror/state'
import type { ButtonHost } from '../../../core/src/buttons/buttonTypes'
import { scanButtonFences } from '../../../core/src/buttons/buttonBlock'
import ButtonBlockView from '../buttons/ButtonBlockView'
import { openQuickAsk } from '../quickAsk/quickAskState'
import { outsideColumns } from './columnsDoc'
import { locateBlockIndex } from './blockLocate'
import { blockHeightKey, estimateBlockHeight } from './blockHeights'
import { fencedWidgetBlock } from './fencedWidgetBlock'
import { disposeSolid, mountSolid } from './solidWidget'
import { notePathFacet } from './tableState'
import { inertButtonText } from '../bases/markdown'

export type ButtonRange = { from: number; to: number; body: string }

/** Who a view's button rows run for, when that is not the note at `notePathFacet` — a chat
 *  message: its `send` buttons become the chat's next message (`onSend`), and with no `onSend`
 *  (a message you wrote) the rows stay inert, so a fence you typed never runs. */
export type ButtonBlockHost = { host: ButtonHost; onSend?: (text: string) => void }
export const buttonHostFacet = Facet.define<
    ButtonBlockHost,
    ButtonBlockHost | null
>({ combine: values => values[0] ?? null })

/** All closed ```button fences in the document, in order (exclusive `to`). A fresh array on
 *  every call. */
export function buttonRanges(state: EditorState): ButtonRange[] {
    const text = outsideColumns(state.doc).toString()
    if (text.indexOf('button') === -1) return []
    return scanButtonFences(text)
}

/** Index of the button fence at `pos` (a widget's `posAtDOM`), or -1. */
export function locateButtonBlock(
    ranges: ButtonRange[],
    pos: number,
): number {
    return locateBlockIndex(ranges, pos)
}

const block = fencedWidgetBlock({
    ranges: buttonRanges,
    bodyClass: 'cm-buttonblock-body',
    caretReveals: () => true,
})

class ButtonBlockWidget extends WidgetType {
    private view?: EditorView
    private dom?: HTMLElement

    constructor(
        readonly source: string,
        readonly notePath: string | null,
        readonly chatHost: ButtonBlockHost | null = null,
    ) {
        super()
    }

    private memoKey?: string
    get heightKey(): string {
        return (this.memoKey ??= blockHeightKey('button', this.source))
    }
    get estimatedHeight(): number {
        return estimateBlockHeight(this.heightKey)
    }

    eq(other: ButtonBlockWidget): boolean {
        return (
            other.source === this.source &&
            other.notePath === this.notePath &&
            other.chatHost === this.chatHost
        )
    }

    /** This block's current range and index, located by DOM position (robust to edits above). */
    private locate(): { range: ButtonRange; index: number } | null {
        const view = this.view,
            dom = this.dom
        if (!view || !dom) return null
        let pos: number
        try {
            pos = view.posAtDOM(dom)
        } catch {
            return null
        }
        const ranges = buttonRanges(view.state)
        const index = locateButtonBlock(ranges, pos)
        return index < 0 ? null : { range: ranges[index]!, index }
    }

    private reveal = () => {
        const view = this.view
        const loc = this.locate()
        if (!view || !loc) return
        view.dispatch({
            effects: block.toggle.of(loc.index),
            selection: { anchor: loc.range.from + loc.range.body.length },
        })
        view.focus()
    }

    private send = (text: string) => {
        const view = this.view
        const loc = this.locate()
        if (!view || !loc) return
        openQuickAsk(
            {
                kind: 'caret',
                view,
                pos: loc.range.from,
                notePath: this.notePath,
                key: this.notePath,
            },
            { send: text },
        )
    }

    toDOM(view: EditorView): HTMLElement {
        this.view = view
        const container = document.createElement('div')
        container.className = 'bismuth-button-block'
        container.dataset.buttonBlock = ''
        this.dom = container
        // A double-click on empty space in the row reveals the source; one on a button is a press.
        container.addEventListener('dblclick', e => {
            if ((e.target as HTMLElement).closest('button')) return
            this.reveal()
        })
        const chat = this.chatHost
        const host: ButtonHost = chat?.host ?? {
            kind: 'note',
            path: this.notePath ?? '',
        }
        const body = this.source
        if (chat && !chat.onSend) {
            // Inert: the row's labels, nothing to press (a fence in a message you wrote).
            container.textContent = inertButtonText(body)
            return container
        }
        const onSend = chat ? chat.onSend : this.send
        mountSolid(container, () => ButtonBlockView({ host, body, onSend }))
        return container
    }

    destroy(dom: HTMLElement): void {
        disposeSolid(dom)
    }

    ignoreEvent(): boolean {
        return true
    }
}

// Left inset = CodeMirror's .cm-line padding (6px), so the row starts on the note text column.
const buttonTheme = EditorView.theme({
    '.bismuth-button-block': { padding: '4px 0 4px 6px' },
})

/** The ```button embedded-block extension. */
export function buttonBlock(): Extension {
    return [
        buttonTheme,
        block.extension(
            (r, state) =>
                new ButtonBlockWidget(
                    r.body,
                    state.facet(notePathFacet),
                    state.facet(buttonHostFacet),
                ),
        ),
    ]
}
