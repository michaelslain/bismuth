// The open modals, bottom to top. Every Modal listens on `window`, so with two open (portaled as
// siblings, not nested) each hears every key: the last one here is the one that owns it. Apart from Modal.tsx so a plain
// module can ask without pulling in JSX.
export const modalStack: symbol[] = []

/** True while a modal is open: the dismiss key is its own. */
export const modalOpen = (): boolean => modalStack.length > 0
