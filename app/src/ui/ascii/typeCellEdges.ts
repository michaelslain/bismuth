// app/src/ui/ascii/typeCellEdges.ts
// Draws the typed `+ - | =` edges into every mount cellEdgesMount.ts wrote under `host`.
import { render } from 'solid-js/web'
import AsciiCellEdges, { type AsciiEdge } from './AsciiCellEdges'
import { CELL_EDGES_ATTR, CELL_HEAVY_ATTR } from './cellEdgesMount'

const EDGES: AsciiEdge[] = ['top', 'right', 'bottom', 'left']

/** Returns a disposer, which leaves the mounts empty again. */
export function typeCellEdges(host: HTMLElement): () => void {
    const disposers = Array.from(host.querySelectorAll<HTMLElement>(`[${CELL_EDGES_ATTR}]`)).map(mount => {
        const named = mount.getAttribute(CELL_EDGES_ATTR)!.split(' ')
        const heavy = mount.getAttribute(CELL_HEAVY_ATTR) === 'bottom'
        return render(
            // A component is a function of its props: called directly (no JSX), so this stays a
            // plain .ts module.
            () =>
                AsciiCellEdges({
                    edges: EDGES.filter(e => named.includes(e)),
                    edgeWeight: heavy ? { bottom: 'heavy' } : undefined,
                }),
            mount,
        )
    })
    return () => disposers.forEach(d => d())
}
