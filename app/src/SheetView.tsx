import { createEffect, createSignal, on, onCleanup, onMount, Show } from 'solid-js'
import { api } from './api'
import {
    parseSnapshot,
    serializeSnapshot,
    SheetParseError,
    type WorkbookSnapshot,
} from './sheet/snapshot'
import { onServerChange } from './serverVersion'
import { isExternalChange } from './sheet/sync'
import { appearanceAt, createPlaced } from './themeScope'
import { createSheetSaver, type SheetSaver } from './sheet/sheetSaver'
import type { SheetHandle } from './sheet/univerSheet'
import { holdFile, type HeldFile } from './editor/moveTrail'
import { flushSidecarsAtOrUnder, registerSidecarFlush } from './editorRegistry'
import { basename } from './fileIntake'
import { resolveAppearance } from './themes'
import ErrorText from './ui/ErrorText'
import { pushFailureToast } from './ui/ToastHost'
import styles from './SheetView.module.css'
import { recordError } from './recordError'

const SAVE_DELAY = 750

/** One open file: its workbook, and what is on its way to disk. The pane can be given another file while the
 *  last edit of this one is still being written, so each write goes by its own `OpenSheet`, never by the props. */
type OpenSheet = {
    file: HeldFile
    saver: SheetSaver
    handle?: SheetHandle
    /** The file's own text as it was read; null once written over. */
    lastRead: string | null
    /** The pane shows something else now. */
    left: boolean
    /** The workbook as it was when it was freed. */
    final?: string
    unregister: () => void
}

export function SheetView(props: { path: string; onSaved?: () => void }) {
    let container!: HTMLDivElement
    const [error, setError] = createSignal<string | null>(null)
    let sheet: OpenSheet | undefined

    /** Everything typed is on disk once this settles, a cell still being edited included. */
    const flush = async (s: OpenSheet): Promise<void> => {
        await s.handle?.commitEdit()
        await s.saver.flush()
    }
    // A move or a delete of the sheet, or of a folder it is in, waits for the last edit, and one that cannot be
    // saved stops it (editorRegistry.ts): written after it, the edit would bring the old path back.
    const register = (s: OpenSheet) => registerSidecarFlush(s.file.at(), () => flush(s))

    // Mount (or remount) Univer with `data`, then baseline the saver to Univer's own serialization, so the
    // selection/render commands it fires during mount compare equal and an unedited sheet is never written.
    async function mount(s: OpenSheet, raw: string, data: WorkbookSnapshot) {
        const { mountSheet } = await import('./sheet/univerSheet') // lazy: Univer chunk loads here
        if (s.left || s.saver.unsaved()) return // typed into while this loaded: that is newer
        s.handle?.dispose()
        s.handle = mountSheet({
            container,
            data,
            onChange: () => {
                if (s.final === undefined) s.saver.changed()
            },
            dark: !resolveAppearance(appearanceAt(container)).isLight,
        })
        s.saver.baseline(serializeSnapshot(s.handle.getSnapshot()))
        s.lastRead = raw
    }

    async function open(path: string) {
        const s: OpenSheet = {
            file: holdFile(path),
            saver: createSheetSaver({
                text: () => s.final ?? serializeSnapshot(s.handle!.getSnapshot()),
                write: text => {
                    s.lastRead = null
                    return api.write(s.file.path, text, s.file.mark)
                },
                saved: () => props.onSaved?.(),
                failed: e => pushFailureToast(`Couldn't save ${basename(s.file.at())}`, e),
                delay: SAVE_DELAY,
            }),
            lastRead: null,
            left: false,
            unregister: () => {},
        }
        s.unregister = register(s)
        sheet = s
        setError(null)
        // the tab that showed it before, or another pane, may still be saving it
        await flushSidecarsAtOrUnder(path).catch(() => {})
        if (s.left) return
        let raw: string
        try {
            raw = await api.read(path)
        } catch (e) {
            recordError(`sheet: read ${path}`, e)
            if (!s.left) setError(String(e))
            return
        }
        try {
            if (s.left) return
            await mount(s, raw, parseSnapshot(raw))
        } catch (e) {
            recordError(`sheet: open ${path}`, e)
            if (!s.left) setError(e instanceof SheetParseError ? e.message : String(e))
        }
    }

    /** The pane shows something else now: free the workbook and save the last edit. */
    function close(s: OpenSheet) {
        s.left = true
        const last = async () => {
            // later than the event that closed the tab, so a delete has been told to everyone
            await s.handle?.commitEdit()
            if (!s.handle) return
            s.final = serializeSnapshot(s.handle.getSnapshot())
            s.handle.dispose()
            if (s.file.deleted()) s.saver.drop()
            else await s.saver.flush()
        }
        const saving = last()
        // whoever asks from here on waits for that save, and tries once more when it failed
        const over = registerSidecarFlush(s.file.at(), () => saving.catch(() => s.saver.flush()))
        s.unregister()
        void saving
            .catch(e => pushFailureToast(`Couldn't save ${basename(s.file.at())}`, e))
            .finally(over)
    }

    onMount(() => void open(props.path))
    createEffect(
        on(
            () => props.path,
            path => {
                const s = sheet
                // one still being read is read again: its read may have found nothing at the old name
                if (s?.handle && s.file.isAt(path)) {
                    // The same file, moved: the workbook stays as it is, and its edits go to the new path.
                    const before = s.unregister
                    s.unregister = register(s)
                    before()
                    return
                }
                if (s) close(s)
                void open(path)
            },
            { defer: true },
        ),
    )

    // Keep Univer in the theme without remounting. The file may have one of its own (themeScope.ts).
    const placed = createPlaced(() => container)
    createEffect(() => {
        // asked at the container there is now: an error takes the first one away
        const dark = !resolveAppearance(appearanceAt(placed() && container)).isLight
        sheet?.handle?.retheme(dark)
    })

    // Reload from disk when an EXTERNAL writer changes our file while we're clean.
    // Our own saves echo back over SSE; isExternalChange filters those out by comparing
    // on-disk text to what we last wrote. We never reload while an edit is unsaved: that
    // would clobber it. Registered synchronously, so its cleanup is owned by this component.
    const unsub = onServerChange(async change => {
        const s = sheet
        if (!s?.handle || s.saver.unsaved()) return
        const path = s.file.at()
        // no paths: any file may have changed
        if (change.paths.length > 0 && !change.paths.includes(path)) return
        let diskText: string
        try {
            diskText = await api.read(path)
        } catch {
            return // file vanished mid-session; keep the current view
        }
        // blank is what a file that is gone reads as
        if (s.left || s.file.at() !== path || !diskText.trim()) return
        if (
            !isExternalChange({
                path,
                changedPaths: change.paths,
                isDirty: s.saver.unsaved(),
                diskText,
                lastWrittenText: s.saver.written(),
                lastReadText: s.lastRead,
            })
        )
            return
        try {
            await mount(s, diskText, parseSnapshot(diskText))
        } catch {
            // external write left invalid JSON; keep showing the last good workbook
        }
    })

    // The app closing or reloading runs no cleanup: send the last edit as the page goes away.
    const onHide = () => {
        const s = sheet
        if (s?.handle) void s.saver.flush().catch(() => {})
    }
    window.addEventListener('pagehide', onHide)

    onCleanup(() => {
        unsub()
        window.removeEventListener('pagehide', onHide)
        if (sheet) close(sheet)
    })

    return (
        <Show
            when={!error()}
            fallback={
                <ErrorText class={styles['sheet-error']}>{error()}</ErrorText>
            }
        >
            <div
                ref={container}
                class={styles['sheet-container']}
                data-tab-home
                tabindex={-1}
                onFocus={e => {
                    if (e.target !== e.currentTarget) return
                    container
                        ?.querySelector<HTMLElement>('[data-u-comp="workbench-layout"]')
                        ?.focus()
                }}
            />
        </Show>
    )
}
