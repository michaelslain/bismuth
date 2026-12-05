// app/src/preview/previewPanes.ts
// Which panes are reading a PDF or an image right now, and a handle to each: the page in view, the
// zoom, the reading mode, and zoom controls. A preview surface registers under its pane leaf id
// (found from its own root's `[data-pane-leaf]`); `bismuth app tabs` / `app zoom` and the chat's
// <editor-context> read it. Plain module state, no framework imports: readers want the freshest
// value at call time, never reactivity.

export type PreviewReadMode = 'scroll' | 'flip' | 'text' | 'side by side'

export type PreviewPaneState = {
    /** Vault-relative file the pane shows. */
    path: string
    kind: 'pdf' | 'image'
    /** 1-based page in view (an image: 1). */
    page: number
    /** An image: 1. */
    pageCount: number
    /** 1 = fit width (the readout's 100%). */
    zoom: number
    mode: PreviewReadMode
}

export type PreviewPaneHandle = {
    state: () => PreviewPaneState
    /** Glide by `factor`, clamped to the surface's own min/max. */
    zoomBy: (factor: number) => void
    /** Jump to `zoom`, clamped. */
    zoomTo: (zoom: number) => void
    fit: () => void
}

const panes = new Map<string, PreviewPaneHandle>()

/** A pane's reader registers itself under its pane leaf id; returns the unregister. A later
 *  registration under the same id replaces the earlier one, and the earlier one's unregister then
 *  leaves the newer handle alone. */
export function registerPreviewPane(
    leafId: string,
    h: PreviewPaneHandle,
): () => void {
    panes.set(leafId, h)
    return () => {
        if (panes.get(leafId) === h) panes.delete(leafId)
    }
}

export function previewPane(leafId: string): PreviewPaneHandle | undefined {
    return panes.get(leafId)
}

/** Every registered pane showing `path` (a file open in two panes has two). */
export function previewPanesFor(path: string): PreviewPaneHandle[] {
    return [...panes.values()].filter(h => h.state().path === path)
}

/** Apply a `bismuth app zoom` op to a pane, every op immediate so the reply reads the zoom after
 *  it: returns an error message instead when the pane has no page zoom (text mode). No op only
 *  reads. */
export function applyZoomOp(
    h: PreviewPaneHandle,
    op: { by: number } | { to: number } | { fit: true } | undefined,
): string | undefined {
    if (!op) return undefined
    if (h.state().mode === 'text') return 'text mode has no page zoom'
    if ('by' in op) h.zoomTo(h.state().zoom * op.by)
    else if ('to' in op) h.zoomTo(op.to)
    else h.zoomTo(1)
    return undefined
}
