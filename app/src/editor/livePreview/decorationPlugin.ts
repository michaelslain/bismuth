// app/src/editor/livePreview/decorationPlugin.ts
import {
    type DecorationSet,
    type EditorView,
    ViewPlugin,
    type ViewUpdate,
} from '@codemirror/view'
import { activeTableField } from '../tableState'
import { computeBlockRegions, type BlockRegions } from '../blockRegions'
import { columnHostFacet } from '../columnHost'
import { linkTreeChangedIn, watchLinkTree } from '../linkTreeRefresh'
import { activeCodeField } from './codeBlocks'
import { activeCalloutField } from './callouts'
import { buildDecorations } from './buildDecorations'

export const decorationPlugin = ViewPlugin.fromClass(
    class {
        decorations: DecorationSet
        /** Cached block-region sets — recomputed only when the document changes. */
        private blockRegions: BlockRegions
        /** A link's look follows the file tree, not only the text. */
        private stopWatching: () => void

        constructor(view: EditorView) {
            this.blockRegions = computeBlockRegions(view.state.doc, !!view.state.facet(columnHostFacet))
            this.decorations = buildDecorations(view, this.blockRegions)
            this.stopWatching = watchLinkTree(view)
        }

        destroy() {
            this.stopWatching()
        }

        update(u: ViewUpdate) {
            const activeChanged =
                u.startState.field(activeCodeField, false) !==
                    u.state.field(activeCodeField, false) ||
                u.startState.field(activeTableField, false) !==
                    u.state.field(activeTableField, false) ||
                u.startState.field(activeCalloutField, false) !==
                    u.state.field(activeCalloutField, false)
            if (
                u.docChanged ||
                u.viewportChanged ||
                u.selectionSet ||
                u.focusChanged ||
                activeChanged ||
                linkTreeChangedIn(u)
            ) {
                // Refresh the block-region cache only when document content changes.
                // On selectionSet / viewportChanged alone, reuse the cached sets —
                // the per-line decoration pass (which handles cursor-line reveal) still runs every time.
                if (u.docChanged) {
                    this.blockRegions = computeBlockRegions(u.state.doc, !!u.state.facet(columnHostFacet))
                }
                this.decorations = buildDecorations(u.view, this.blockRegions)
            }
        }
    },
    { decorations: v => v.decorations },
)
