// app/src/mods/modView.ts: keeps one mod view drawn. No framework imports.
import type { ModViewContent, ModViewSource, ModViewTarget } from '../../../core/src/mods/types'

/** Render `target` now and again whenever the mod asks. `set` gets the content, or null when the
 *  mod cannot answer (not loaded, switched off, handler failed). A slower older answer never
 *  overwrites a newer one. Returns the stop function. */
export function watchView(
    source: ModViewSource,
    target: ModViewTarget,
    set: (content: ModViewContent | null) => void,
): () => void {
    let live = true
    let latest = 0
    const draw = (): void => {
        const mine = ++latest
        source.render(target).then(
            c => {
                if (live && mine === latest) set(c)
            },
            () => {
                if (live && mine === latest) set(null)
            },
        )
    }
    const off = source.onRefresh(target, draw)
    draw()
    return () => {
        live = false
        off()
    }
}
