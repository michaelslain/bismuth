// app/src/jot/JotWindow.tsx
// The root of the small window the menu bar icon and the jot shortcut open (`/?panel=jot`, built by
// app/src-tauri/src/menu_bar.rs). The shell hides and shows the one window; the page stays loaded,
// so whatever it shows is fetched again each time the window takes focus.
// Every root index.tsx mounts imports the global layer (tokens, element reset, @font-face) itself
// (rootsImportGlobalCss.test.ts), and this window never loads App: without it every --sp-*/--row-h
// and font is undefined, so the panel renders unpadded in the browser's default serif and measures
// too short for its window.
import '../global.css'
import { Show, createEffect, createSignal, on, onCleanup, onMount, type Component } from 'solid-js'
import { api } from '../api'
import { registerContextMenuEvents, type EditorMenuState } from '../app/registerContextMenuEvents'
import { useSettingsCssVars } from '../app/useSettingsCssVars'
import { ambientMood } from '../daemon/ambientMood'
import { refreshDaemonPages } from '../daemon/daemonInboxApi'
import { refreshDaemonSnapshot } from '../daemon/daemonSnapshotStore'
import { endJotSaved, hideJotPanel, resizeJotPanel, roomForJotMenu, showJotSaved } from '../menuBar/shell'
import { isMacPlatform, isTauri } from '../platform'
import { settings } from '../settings'
import { ContextMenu } from '../ui/ContextMenu'
import { ghostsGone } from '../ui/leaveGhost'
import DaemonPanel from './DaemonPanel'
import JotSaved from './JotSaved'
import { menuRoom } from './menuRoom'
import { SAVED_FADE_MS, SAVED_MS, SAVED_WITH_KEYS_MS, endOfNote, notesAround, pressRoom, type SavedJot } from './savedJot'

/** A vault slower than this to read back shows the stamp alone. */
const READ_MS = 500

/** What a saved jot looks like where it went, or nothing when that cannot be read in time. */
function readBack(path: string): Promise<SavedJot['shows']> {
    const read = async (): Promise<SavedJot['shows']> => {
        if (settings.jot.separateNotes) return { kind: 'folder', path, notes: notesAround(await api.tree(), path) }
        const end = endOfNote(await api.read(path))
        return end && { kind: 'note', ...end }
    }
    const late = new Promise<undefined>(done => setTimeout(done, READ_MS))
    return Promise.race([read().catch(() => undefined), late])
}

/** What is on the page now has been drawn. */
const painted = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))

const JotWindow: Component = () => {
    useSettingsCssVars()
    // The jot just saved, shown in the panel's place until its moment is over or the panel is asked
    // for again.
    const [saved, setSaved] = createSignal<SavedJot | null>(null)
    /** The window is clear around the saved jot (macOS), so the sheet can come down from larger. */
    const [clear, setClear] = createSignal(false)
    /** The sheet waits, unseen, until the window has its size. */
    const [held, setHeld] = createSignal(true)
    // The field's right-click menu for a misspelled word. App shows it in the main window.
    const [menu, setMenu] = createSignal<EditorMenuState | null>(null)
    /** The window is clear under the panel (macOS), so an open menu can hang below it. */
    const [clearBelow, setClearBelow] = createSignal(false)
    /** How far the panel stands from the window's top while the window has grown upwards for a menu. */
    const [over, setOver] = createSignal(0)
    createEffect(() => {
        document.body.style.background = (clear() && saved()) || clearBelow() ? 'transparent' : ''
    })
    onCleanup(() => {
        document.body.style.background = ''
    })
    let last: { path: string; place: string; at: Date } | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    /** Counts the moments shown and ended, so one that is still being read back knows it is over. */
    let turn = 0
    /** Words have come in since the last save. */
    let typed = false
    const onInput = () => {
        typed = true
    }
    window.addEventListener('input', onInput)
    onCleanup(() => window.removeEventListener('input', onInput))
    const endSaved = () => {
        turn++
        clearTimeout(timer)
        setSaved(null)
    }
    const showSaved = async () => {
        if (!last) return
        setMenu(null)
        const { path, place, at } = last
        const mine = ++turn
        typed = false
        // The keys go back at once, not when the note is read, so no word typed on is lost.
        const keysBack = showJotSaved()
        const shows = await readBack(path)
        const free = await keysBack
        // Where the panel keeps the keys, the next jot can be under way: the field stays with its words.
        if (turn !== mine || (typed && free !== true)) return
        setClear(free === true)
        setHeld(true)
        setSaved({ place, at, shows })
        timer = setTimeout(async () => {
            const still = matchMedia('(prefers-reduced-motion: reduce)').matches
            // Hidden first, so the empty panel is not seen coming back.
            await endJotSaved(still ? 0 : SAVED_FADE_MS)
            if (turn === mine) endSaved()
        }, free ?? true ? SAVED_MS : SAVED_WITH_KEYS_MS)
    }
    onCleanup(endSaved)

    let panelHeight = 0
    // The window is exactly as large as what it shows: the panel, which grows when a jot could not be
    // saved, or the jot just saved. An open menu adds its own room below.
    const observer = new ResizeObserver(async ([entry]) => {
        // The size as laid out: the sheet is drawn larger while it comes down.
        const { inlineSize, blockSize } = entry!.borderBoxSize[0]!
        // Gone from the page: what took its place reports next.
        if (inlineSize === 0) return
        const [width, height] = [Math.ceil(inlineSize), Math.ceil(blockSize)]
        if (!saved()) {
            panelHeight = height
            return void resizeJotPanel(width, height)
        }
        const mine = turn
        // The panel is off the window's picture before the window moves under it.
        await painted()
        if (turn !== mine) return
        await (clear() ? resizeJotPanel(width, height, pressRoom(width), pressRoom(height)) : resizeJotPanel(width, height))
        await painted()
        if (turn === mine) setHeld(false)
    })
    const sizesWindow = (el: HTMLDivElement) => {
        observer.disconnect()
        observer.observe(el)
    }
    onCleanup(() => observer.disconnect())
    let menuBox: HTMLDivElement | undefined
    /** Counts the menus opened and closed, so one still waiting for its room knows it is over. */
    let menuTurn = 0
    const openMenu = async ({ y }: EditorMenuState) => {
        const mine = ++menuTurn
        const box = menuBox!
        // Unseen, its fade not begun, until the window has room for it.
        box.style.visibility = 'hidden'
        box.style.animationPlayState = 'paused'
        // The menu is on the page once this update is over.
        await Promise.resolve()
        const height = box.scrollHeight + box.offsetHeight - box.clientHeight
        const room = menuRoom({ y, height, panelHeight })
        const { below } = room
        if (below > 0 || clearBelow()) {
            setClearBelow(below > 0 && isTauri() && isMacPlatform())
            await painted()
            if (menuTurn !== mine) return
            const up = await roomForJotMenu(room)
            if (menuTurn !== mine) return
            setOver(up === true ? room.over : 0)
            await painted()
            if (menuTurn !== mine) return
        }
        box.style.visibility = ''
        box.style.animationPlayState = ''
    }
    const closeMenu = async () => {
        const mine = ++menuTurn
        // It fades out where it was before its room goes.
        await ghostsGone()
        if (menuTurn !== mine) return
        await roomForJotMenu({ below: 0, over: 0 })
        if (menuTurn !== mine) return
        setOver(0)
        setClearBelow(false)
    }
    createEffect(
        on(menu, (now, before) => {
            if (now) void openMenu(now)
            else if (before) void closeMenu()
        }),
    )
    onMount(() => registerContextMenuEvents({
            // Kept from the panel's top, wherever that is in the window.
            setEditorMenu: m => setMenu(m && { ...m, y: m.y - over() }),
            runEmojiLibrary: async () => {},
        }))
    onMount(() => {
        // The window hides when it loses the focus, and opens next time ready to type.
        const close = () => setMenu(null)
        window.addEventListener('blur', close)
        onCleanup(() => window.removeEventListener('blur', close))
    })

    // What the daemon was doing the last time the panel opened is old news, and DaemonCrystal holds a
    // change back for a moment. Until both reads are in it counts as loading, so the first state it
    // shows after that is the current one, at once.
    const [current, setCurrent] = createSignal(false)
    let reads = 0
    const refresh = async () => {
        if (!settings.daemon.enabled) return
        const mine = ++reads
        setCurrent(false)
        await Promise.all([refreshDaemonSnapshot(), refreshDaemonPages()])
        if (mine === reads) setCurrent(true)
    }

    onMount(() => {
        ;(window as unknown as { __bismuthBootReady?: () => void }).__bismuthBootReady?.()
        window.addEventListener('focus', refresh)
        // Asked for while the saved jot shows: the panel is back, ready for the next one.
        window.addEventListener('focus', endSaved)
        onCleanup(() => {
            window.removeEventListener('focus', refresh)
            window.removeEventListener('focus', endSaved)
        })
        void refresh()
    })

    return (
        <>
            <Show
                when={saved()}
                fallback={
                    <div style={{ 'padding-top': `${over()}px` }}>
                        <DaemonPanel
                            ref={sizesWindow}
                            mood={ambientMood()}
                            loading={settings.daemon.enabled && !current()}
                            onFile={async text => {
                                last = { ...(await api.jot(text)), at: new Date() }
                            }}
                            onFiled={() => void showSaved()}
                            onClose={() => void hideJotPanel()}
                        />
                    </div>
                }
            >
                {s => (
                    <div style={clear() ? { position: 'fixed', inset: 0, display: 'grid', 'place-content': 'center' } : {}}>
                        <JotSaved ref={sizesWindow} saved={s()} held={held()} />
                    </div>
                )}
            </Show>
            <Show when={menu()}>
                {m => <ContextMenu x={m().x} y={m().y + over()} items={m().items} ref={el => (menuBox = el)} onClose={() => setMenu(null)} />}
            </Show>
        </>
    )
}

export default JotWindow
