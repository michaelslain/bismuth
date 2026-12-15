// A pretend desktop for the quick jot stories (dev-only, not a story): the system menu bar with the
// daemon icon in it, a Bismuth window showing the Inbox note, and room for what the icon or the
// shortcut opens. It belongs to the operating system, so its colours are not the app's tokens.
import { createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js'
import { faceFrame, type DaemonMood } from '../daemon/daemonFaceModel'
import { matchesKeybinding } from '../keybindings'
import { DEFAULTS } from '../settings'
import NoteProse from '../ui/NoteProse'

export type DesktopApi = {
    note: string
    file: (text: string) => Promise<void>
    say: (what: string) => void
    close: () => void
}

const START = '# Inbox\n\n- ask Priya about the lab slot\n- the bike needs a new chain\n'

const sys = '-apple-system, "Segoe UI", system-ui, sans-serif'

export function JotDesktop(props: {
    mood?: DaemonMood
    /** Rendered under the icon while the panel is open. */
    surface: (api: DesktopApi) => JSX.Element
}) {
    const [open, setOpen] = createSignal(false)
    const [text, setText] = createSignal(START)
    const [said, setSaid] = createSignal('')
    const api: DesktopApi = {
        note: 'Inbox',
        file: async t => void setText(cur => `${cur}- ${t}\n`),
        say: setSaid,
        close: () => setOpen(false),
    }
    const toggle = () => {
        setSaid('')
        setOpen(o => !o)
    }
    const onKey = (e: KeyboardEvent) => {
        if (matchesKeybinding(e, DEFAULTS.keybindings['quick-jot'])) {
            e.preventDefault()
            toggle()
        }
    }
    onMount(() => window.addEventListener('keydown', onKey, true))
    onCleanup(() => window.removeEventListener('keydown', onKey, true))
    const eyes = () => faceFrame(props.mood ?? 'idle', 0, false).slice(2, 6).join('')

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
                    style={{ all: 'unset', cursor: 'default', padding: '2px 6px', 'border-radius': '5px', background: open() ? 'rgba(255,255,255,.25)' : 'transparent', font: '600 14px "Monaspace Xenon", monospace', 'letter-spacing': '-0.08em' }}
                    onPointerDown={e => {
                        e.stopPropagation()
                        // The press must not take the focus back from the field it opens.
                        e.preventDefault()
                        toggle()
                    }}
                >
                    {eyes()}
                </button>
                <span>Mon 14 Dec 14:32</span>
            </div>
            <div style={{ position: 'absolute', left: '40px', top: '150px', width: 'min(440px, calc(100% - 80px))', height: '330px', background: 'var(--editor)', border: 'var(--rule)', padding: '20px 28px', 'box-sizing': 'border-box', overflow: 'auto' }}>
                <NoteProse text={text()} foldKey="story:jot-inbox" />
            </div>
            <div style={{ position: 'absolute', left: '40px', bottom: '28px', color: '#fff', font: `13px/1.5 ${sys}` }}>
                press Control + Option + J, or click the {eyes()} icon in the menu bar
                <Show when={said()}>
                    <div data-testid="desktop-said">{said()}</div>
                </Show>
            </div>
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
