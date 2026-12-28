// app/src/mods/ModFrame.tsx: shows a mod's HTML in a sandboxed iframe. The frame holds only the
// app's own boot script (frameBoot.ts); the mod's markup is inert there. Interactions come back as
// postMessage and are accepted only from this frame's own window.
import { type Component, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js'
import bootScript from './frameBoot?worker&url'
import type { FrameToHost, HostToFrame, ModViewContent } from '../../../core/src/mods/types'
import { FRAME_SANDBOX, frameSrcdoc } from './frameDoc'
import { themeEpoch } from '../themeEpoch'
import { fontFaces, themeVars, uiFontStack } from './frameTheme'
import styles from './ModFrame.module.css'
import { isModOpenPath } from './modOpenPath'

export type ModFrameProps = {
    content: ModViewContent | null
    /** Adds https: to the frame's img-src; otherwise images are data: only. */
    network: boolean
    onAction: (action: string, data: Record<string, string>) => void
    onOpen: (path: string) => void
    /** The frame has drawn a content message. */
    onDrawn?: () => void
    class?: string
}

// Vite's dev server compiles a worker file as a module that imports its own client, which the
// frame's CSP (the boot script's URL alone) would block. In dev the boot script is the plain
// compiled module instead: it has no imports, so a classic script tag runs it. Built, `?worker&url`
// is a single bundled file.
const BOOT_URL = new URL(
    import.meta.env.DEV ? new URL('./frameBoot.ts', import.meta.url).href : bootScript,
    location.href,
).href

const ModFrame: Component<ModFrameProps> = props => {
    let frame: HTMLIFrameElement | undefined
    const [booted, setBooted] = createSignal(false)
    // The script's URL is absolute: the frame's opaque origin cannot resolve a relative one
    // against the app's, and the CSP names this exact string.
    // Secret to this frame: a message without it came from a document the frame navigated to.
    const key = crypto.randomUUID()
    const srcdoc = createMemo(() => frameSrcdoc({ bootUrl: BOOT_URL, network: props.network, key }))
    // Whether the frame has loaded its srcdoc. A later load means it navigated away from it.
    let loaded = false
    const post = (m: HostToFrame): void => frame?.contentWindow?.postMessage(m, '*')

    onMount(() => {
        const onMessage = (e: MessageEvent): void => {
            if (!frame || e.source !== frame.contentWindow) return
            if ((e.data as { k?: unknown })?.k !== key) return
            const m = e.data as FrameToHost
            if (m?.t === 'booted') setBooted(true)
            else if (m?.t === 'action') props.onAction(m.action, m.data)
            else if (m?.t === 'open' && isModOpenPath(m.path)) props.onOpen(m.path)
            else if (m?.t === 'drawn') props.onDrawn?.()
        }
        window.addEventListener('message', onMessage)
        onCleanup(() => window.removeEventListener('message', onMessage))

        // The app's theme is custom properties on <html>; repaint the frame when they change.
        let queued = false
        const mo = new MutationObserver(() => {
            if (queued) return
            queued = true
            requestAnimationFrame(() => {
                queued = false
                if (booted()) post({ t: 'theme', vars: themeVars(document.documentElement) })
            })
        })
        mo.observe(document.documentElement, { attributes: true })
        onCleanup(() => mo.disconnect())
    })

    // A new srcdoc reloads the frame, which boots again.
    createEffect(
        on(
            srcdoc,
            () => {
                loaded = false
                setBooted(false)
            },
            { defer: true },
        ),
    )

    // Any load after the srcdoc's own is the frame leaving it: stop talking to that document and
    // put the mod's back.
    const onLoad = (): void => {
        if (!loaded) {
            loaded = true
            return
        }
        loaded = false
        setBooted(false)
        if (frame) frame.srcdoc = srcdoc()
    }

    // The font files of each UI font, once per boot: a theme may bring another font while the frame is open.
    let sent = new Set<string>()
    createEffect(() => {
        if (!booted()) return
        sent = new Set()
        post({ t: 'theme', vars: themeVars(document.documentElement) })
    })
    createEffect(() => {
        themeEpoch()
        if (!booted()) return
        const boot = sent
        const stack = uiFontStack()
        if (boot.has(stack)) return
        boot.add(stack)
        void fontFaces(stack).then(faces => {
            if (faces.length && boot === sent) post({ t: 'fonts', faces })
        })
    })

    createEffect(() => {
        if (!booted()) return
        const c = props.content
        post({ t: 'content', html: c?.html ?? '', css: c?.css ?? '' })
    })

    return (
        <iframe
            ref={frame}
            class={props.class ? `${styles['mod-frame']} ${props.class}` : styles['mod-frame']}
            sandbox={FRAME_SANDBOX}
            srcdoc={srcdoc()}
            onLoad={onLoad}
            title="mod view"
            data-booted={booted() ? 'true' : 'false'}
            data-testid="mod-frame"
        />
    )
}

export default ModFrame
