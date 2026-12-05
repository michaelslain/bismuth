// app/src/preview/createPaneLeafId.ts
// The id of the pane leaf an element sits in, as a signal. The pane tree reuses one leaf element
// when a leaf is replaced (another file, another split), rewriting its `data-pane-leaf` in place,
// so a view that reads the id once keeps the old one: this watches the attribute instead.
import { createSignal, onCleanup, type Accessor } from 'solid-js'

/** Call inside a component's owner (onMount); `el` outside any pane (a story) reads undefined. */
export default function createPaneLeafId(el: HTMLElement | undefined): Accessor<string | undefined> {
    const leafEl = el?.closest<HTMLElement>('[data-pane-leaf]') ?? undefined
    const read = () => leafEl?.getAttribute('data-pane-leaf') ?? undefined
    const [id, setId] = createSignal(read())
    if (leafEl) {
        const mo = new MutationObserver(() => setId(read()))
        mo.observe(leafEl, { attributes: true, attributeFilter: ['data-pane-leaf'] })
        onCleanup(() => mo.disconnect())
    }
    return id
}
