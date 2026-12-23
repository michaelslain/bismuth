// app/src/ui/typeCallouts.ts — draws the typed `+ - |` box on every callout in rendered markdown.
// Callouts are HTML strings (editor/callout.ts), which cannot hold a component, so the box
// (AsciiCellEdges) and a foldable callout's triangle (FoldArrow) are mounted after the string lands:
// by the note's callout widget, by typeTables.ts on every other surface, and by exportTables.ts in an
// export. The styles are global.css's "Callouts" section and, in an export, htmlTemplate.ts's.
import { createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import AsciiCellEdges from './ascii/AsciiCellEdges'
import FoldArrow from './FoldArrow'

/** Draw the box of every callout under `host`, a nested one's included. Returns a disposer. */
export function typeCallouts(host: HTMLElement): () => void {
    const disposers: (() => void)[] = []
    for (const title of Array.from(
        host.querySelectorAll<HTMLElement>('.callout > .callout-title'),
    )) {
        if (title.querySelector(':scope > .callout-edges')) continue
        const edges = document.createElement('span')
        edges.className = 'callout-edges'
        // the hook an export's edge painter and the long-run breaker know typed edges by
        edges.setAttribute('data-table-edges', '')
        // In the title row, which a folded callout still shows; first, so the word paints over it.
        title.prepend(edges)
        disposers.push(
            // A component is a function of its props: called directly (no JSX), so this stays a
            // plain .ts module.
            render(
                () =>
                    AsciiCellEdges({
                        edges: ['top', 'right', 'bottom', 'left'],
                    }),
                edges,
            ),
            () => edges.remove(),
        )
        const fold = title.querySelector<HTMLElement>(':scope > .callout-fold')
        const details = title.parentElement
        if (!fold || !(details instanceof HTMLDetailsElement)) continue
        const [open, setOpen] = createSignal(details.open)
        const sync = () => setOpen(details.open)
        details.addEventListener('toggle', sync)
        disposers.push(
            render(
                () =>
                    FoldArrow({
                        get collapsed() {
                            return !open()
                        },
                    }),
                fold,
            ),
            () => details.removeEventListener('toggle', sync),
        )
    }
    return () => disposers.forEach(d => d())
}
