import { onMount, onCleanup } from 'solid-js'
import type { BootGate } from '../bootGate'

/** Lifts the boot splash on the shell's first painted frame and kicks off the initial graph fetch. */
export function useBootSplash(
    bootGate: BootGate,
    refreshGraph: () => Promise<unknown>,
): void {
    onMount(() => {
        // Dismiss the boot splash (index.html) on the app SHELL's own first painted frame — not the
        // graph's, and not gated on the /graph+/tree fetch below. `dataReady` no longer means "the
        // fetch settled"; it's set true right away so bootGate's real (and only) wait is for
        // `graphPainted`, here repurposed as "the shell painted".
        bootGate.setDataReady(true)
        // Double rAF: the callback given to the FIRST call runs just before the browser's next paint;
        // nesting a second rAF inside it means THAT callback only runs once that paint has actually
        // landed — the standard "wait for a real frame" idiom. By then the tree/tabs (rendered from
        // local/cached state, no network wait) are genuinely on screen.
        requestAnimationFrame(() => {
            requestAnimationFrame(() => bootGate.setGraphPainted(true))
        })
        // A backgrounded launch may never get a rAF callback at all — nothing is visible to strand,
        // so let data-ready (already true) alone dismiss instead of waiting on the hard timeout below.
        const onVisibilityChange = () =>
            bootGate.setHidden(document.visibilityState === 'hidden')
        onVisibilityChange()
        document.addEventListener('visibilitychange', onVisibilityChange)
        onCleanup(() =>
            document.removeEventListener(
                'visibilitychange',
                onVisibilityChange,
            ),
        )
        // Hard backstop: bootGate's `timedOut` overrides every other signal, so a stalled rAF (or any
        // other gap) never keeps the splash up past 1.5s — the graph keeps rasterizing regardless of
        // whether it's done by the time the splash lifts.
        const hardTimeout = window.setTimeout(
            () => bootGate.setTimedOut(true),
            1500,
        )
        onCleanup(() => window.clearTimeout(hardTimeout))

        // The initial graph fetch itself — unrelated to the splash now, just kicked off here as
        // before. Caught (never throws) so a slow/backend-down fetch doesn't throw on boot; the
        // tree fetch that used to run alongside it is gone — fileIcons now derives from
        // treeStore.ts's own pre-warmed vaultTree(), which needs no fetch of its own here. The
        // daemon-inbox cold-launch check also moved: the poll effect below already fires once at
        // setup when the daemon is enabled, so a separate mount-time call would just be a second
        // request for the same data.
        void refreshGraph().catch(() => {})
    })
}
