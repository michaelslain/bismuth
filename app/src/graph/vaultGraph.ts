// app/src/graph/vaultGraph.ts
// The vault's graph as the app holds it, for any surface that draws it outside the graph page.
import { createSignal } from 'solid-js'
import type { GraphData } from '../../../core/src/graph'

export type VaultGraphSource = {
    graph: GraphData
    /** The vault has answered, so an empty graph is an empty vault. */
    loaded: boolean
    /** Ask for the per-brain layouts, which are computed on first need. */
    needViews: () => void
    /** Open a node by its graph id. */
    open: (id: string) => void
}

/** Null until the app has published one. */
export const [vaultGraph, setVaultGraph] = createSignal<VaultGraphSource | null>(null)
