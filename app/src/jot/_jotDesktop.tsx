// A pretend desktop for the Bismuth Jots stories (dev-only, not a story): the system menu bar with the
// daemon icon in it, a Bismuth window showing the Inbox note, and room for what the icon or the
// shortcut opens. It belongs to the operating system, so its colours are not the app's tokens.
import { createEffect, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'
import type { DaemonMood } from '../daemon/daemonCrystalModel'
import { drawCrystalIcon } from '../menuBar/crystalIcon'
import { jotBullet } from '../../../core/src/jotText'
import { matchesKeybinding } from '../keybindings'
import { DEFAULTS } from '../settings'
import NoteProse from '../ui/NoteProse'

export type DesktopApi = {
    file: (text: string) => Promise<void>
    say: (what: string) => void
    close: () => void
}

const START = '# Inbox\n\n- ask Priya about the lab slot\n- the bike needs a new chain\n'

const sys = '-apple-system, "Segoe UI", system-ui, sans-serif'

/** The real menu bar image, at the size and in the ink macOS gives it. */
function MenuBarIcon(props: { mood: DaemonMood }) {
    let el!: HTMLCanvasElement
    createEffect(() => {
        const image = drawCrystalIcon(props.mood, { color: '#fff', square: false })
        if (!image) return
        el.width = image.width
        el.height = image.height
        el.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0)
    })
    return <canvas ref={el} style={{ display: 'block', height: '18px' }} />
}

export function JotDesktop(props: {
    mood?: DaemonMood
    /** Rendered under the icon while the panel is open. */
    surface: (api: DesktopApi) => JSX.Element
    /** Shown where the panel was, while the panel is closed. */
    after?: JSX.Element
    /** In place of the Inbox note in the window on the desktop. */
    window?: JSX.Element
    /** A line under the hint: a control of the story's own. */
    controls?: JSX.Element
    onOpen?: () => void
}) {
    const [open, setOpen] = createSignal(false)
    const [text, setText] = createSignal(START)
    const [said, setSaid] = createSignal('')
    const api: DesktopApi = {
        file: async t => {
            setText(cur => `${cur}${jotBullet(t, new Date())}`)
        },
        say: setSaid,
        close: () => setOpen(false),
    }
    const toggle = () => {
        setSaid('')
        setOpen(o => !o)
        if (open()) props.onOpen?.()
    }
    const onKey = (e: KeyboardEvent) => {
        if (matchesKeybinding(e, DEFAULTS.keybindings['quick-jot'])) {
            e.preventDefault()
            toggle()
        }
    }
    onMount(() => window.addEventListener('keydown', onKey, true))
    onCleanup(() => window.removeEventListener('keydown', onKey, true))

    return (
        <div style={{ height: '100vh', background: '#3d4f5c', position: 'relative', overflow: 'hidden' }} onPointerDown={() => api.close()}>
            <div style={{ height: '28px', background: 'rgba(20,24,28,.72)', color: '#fff', display: 'flex', 'align-items': 'center', gap: '18px', padding: '0 14px', font: `13px ${sys}` }}>
                <b>Safari</b>
                <span>File</span>
                <span>Edit</span>
                <span style={{ flex: 1 }} />
                <button
                    type="button"
                    aria-label="Daemon"
                    data-testid="daemon-icon"
                    style={{ all: 'unset', cursor: 'default', padding: '0 6px', 'border-radius': '5px', background: open() ? 'rgba(255,255,255,.25)' : 'transparent' }}
                    onPointerDown={e => {
                        e.stopPropagation()
                        // The press must not take the focus back from the field it opens.
                        e.preventDefault()
                        toggle()
                    }}
                >
                    <MenuBarIcon mood={props.mood ?? 'idle'} />
                </button>
                <span>Mon 14 Dec 14:32</span>
            </div>
            <div style={{ position: 'absolute', left: '40px', top: '150px', width: 'min(440px, calc(100% - 80px))', height: 'min(330px, calc(100% - 245px))', background: 'var(--editor)', border: 'var(--rule)', padding: '20px 28px', 'box-sizing': 'border-box', overflow: 'auto' }}>
                {props.window ?? <NoteProse text={text()} foldKey="story:jot-inbox" />}
            </div>
            <div style={{ position: 'absolute', left: '40px', bottom: '28px', color: '#fff', font: `13px/1.5 ${sys}` }}>
                press Control + Option + J, or click the crystal in the menu bar
                <Show when={said()}>
                    <div data-testid="desktop-said">{said()}</div>
                </Show>
                {props.controls}
            </div>
            <Show when={!open() && props.after}>
                <div style={{ position: 'absolute', right: '14px', top: '34px' }}>{props.after}</div>
            </Show>
            <Show when={open()}>
                <div
                    onPointerDown={e => e.stopPropagation()}
                    style={{ position: 'absolute', right: '14px', top: '34px' }}
                >
                    {props.surface(api)}
                </div>
            </Show>
        </div>
    )
}
