import { createUniver, invertColorByMatrix, LifecycleStages, LocaleType, mergeLocales } from '@univerjs/presets'
import {
    ColumnHeaderLayout,
    RowHeaderLayout,
    SheetColumnHeaderExtensionRegistry,
    SheetRowHeaderExtensionRegistry,
    UniverSheetsCorePreset,
} from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreEnUS from '@univerjs/preset-sheets-core/locales/en-US'
import '@univerjs/preset-sheets-core/lib/index.css'
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort'
import UniverPresetSheetsSortEnUS from '@univerjs/preset-sheets-sort/locales/en-US'
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter'
import UniverPresetSheetsFilterEnUS from '@univerjs/preset-sheets-filter/locales/en-US'
import '@univerjs/preset-sheets-sort/lib/index.css'
import '@univerjs/preset-sheets-filter/lib/index.css'
import { copyTheme } from '../themeScope'
import type { WorkbookSnapshot } from './snapshot'

// Univer draws every open sheet's headers with one shared pair of painters, so the last sheet to colour
// its headers would colour them all. Each sheet gets a pair of its own.
const columnPainters = SheetColumnHeaderExtensionRegistry.getData()
SheetColumnHeaderExtensionRegistry.getData = () => columnPainters.map(p => (p instanceof ColumnHeaderLayout ? new ColumnHeaderLayout() : p))
const rowPainters = SheetRowHeaderExtensionRegistry.getData()
SheetRowHeaderExtensionRegistry.getData = () => rowPainters.map(p => (p instanceof RowHeaderLayout ? new RowHeaderLayout() : p))

/** Every open sheet's menu layer, so no two sheets take the same one. */
const menuLayers = new WeakSet<Node>()

/** Every open sheet, dark or not. */
const openSheets = new Map<HTMLElement, boolean>()
/** The sheet the pointer or the focus was last in: a submenu or a tooltip that opens next is its. */
let inUse: HTMLElement | undefined

/** Whether Univer put `n` in the page: it hangs submenus, tooltips and drag ghosts on the body itself. */
const isUniverFloat = (n: Node): n is HTMLElement =>
    n instanceof HTMLElement && (n.getAttributeNames().some(a => /^data-(u|radix)-/.test(a)) || /(^|\s)univer-/.test(n.className))

const markPage = () =>
    document.documentElement.classList.toggle('univer-dark', openSheets.size > 0 && [...openSheets.values()].every(Boolean))

export interface SheetHandle {
    /** Current workbook state as a plain JSON-serializable snapshot. */
    getSnapshot(): WorkbookSnapshot
    /** Put what is being typed in a cell into the workbook. Undefined when no cell is being edited. */
    commitEdit(): Promise<unknown> | undefined
    /** Take the theme now worn: Univer's light or dark mode, and the row and column headers' colours.
     *  No remount needed. */
    retheme(dark: boolean): void
    /** Tear down the Univer instance and free the container. */
    dispose(): void
}

export interface MountOptions {
    container: HTMLElement
    /** Omit or pass {} for a fresh blank workbook. */
    data?: WorkbookSnapshot
    /** Fired on every data-mutating command (caller debounces). */
    onChange: () => void
    /** Start in dark mode to match the app theme. */
    dark?: boolean
}

/** `token` as the browser resolves it at `at`, in the form the sheet's canvas must be given to paint it. Dark
 *  mode inverts every colour the canvas gets, and the inversion undoes itself. */
function canvasInk(at: HTMLElement, token: string, dark: boolean): string {
    const probe = at.appendChild(document.createElement('i'))
    probe.style.color = `var(${token})`
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.fillStyle = getComputedStyle(probe).color
    probe.remove()
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    const ink = dark ? invertColorByMatrix([r!, g!, b!]) : [r!, g!, b!]
    return `rgb(${ink.map(c => Math.round(c)).join(',')})`
}

/** The interface font in force, its first family alone: a cell's style holds one name. */
const uiFace = (at: HTMLElement) =>
    getComputedStyle(at).getPropertyValue('--ui-font-stack').split(',')[0]!.trim().replace(/^['"]|['"]$/g, '') ||
    'monospace'

export function mountSheet(opts: MountOptions): SheetHandle {
    // Univer mounts into — and disposes by detaching from — its container. Disposing
    // then re-creating into the SAME node renders blank, so give each instance a
    // fresh child element and remove it on dispose. This makes remounting (external
    // reload) reliable while keeping the caller's container stable.
    const root = document.createElement('div')
    root.className = 'bismuth-sheet' // scope hook for univer-theme.css
    root.style.width = '100%'
    root.style.height = '100%'
    opts.container.appendChild(root)

    // The layer Univer puts this sheet's menus in: the next nameless <div> it adds to the body, and leaves
    // there, once it has filled `root`.
    let menus: HTMLElement | undefined, filled = false
    let dark = !!opts.dark
    const watch = new MutationObserver(records => {
        for (const r of records) {
            if (r.target === root) filled = true
            if (!filled || r.target !== document.body) continue
            for (const n of r.addedNodes) {
                if (!(n instanceof HTMLDivElement) || !n.isConnected || n.id || n.className || menuLayers.has(n)) continue
                menus = n
                menuLayers.add(n)
                watch.disconnect()
                followUse(n)
                ownDark()
                return
            }
        }
    })
    watch.observe(root, { childList: true })
    watch.observe(document.body, { childList: true })

    const use = () => void (inUse = root)
    const followUse = (el: HTMLElement) => {
        el.addEventListener('pointerover', use, true)
        el.addEventListener('focusin', use, true)
    }
    followUse(root)
    const floats = new Set<HTMLElement>()
    const dress = (el: HTMLElement) => {
        el.classList.toggle('univer-dark', dark)
        copyTheme(root, el)
    }
    const watchFloats = new MutationObserver(records => {
        for (const n of records.flatMap(r => [...r.addedNodes])) {
            if (!isUniverFloat(n) || (inUse !== root && openSheets.size > 1)) continue
            floats.add(n)
            followUse(n)
            dress(n)
        }
        for (const n of floats) if (!n.isConnected) floats.delete(n)
    })
    watchFloats.observe(document.body, { childList: true })

    const { univer, univerAPI } = createUniver({
        // NOTE: the enum member is EN_US ("enUS"). Using `En_US` is undefined and
        // silently registers the locale under the wrong key → raw `ui.ribbon.*` keys.
        locale: LocaleType.EN_US,
        darkMode: !!opts.dark,
        locales: {
            [LocaleType.EN_US]: mergeLocales(
                UniverPresetSheetsCoreEnUS,
                UniverPresetSheetsSortEnUS,
                UniverPresetSheetsFilterEnUS,
            ),
        },
        presets: [
            UniverSheetsCorePreset({ container: root }),
            UniverSheetsSortPreset(),
            UniverSheetsFilterPreset(),
        ],
    })

    univerAPI.createWorkbook((opts.data ?? {}) as Record<string, unknown>)

    // Default unstyled cells to the interface font in force so the sheet DATA matches the
    // chrome. Done before wiring onChange so it isn't counted as an edit — it becomes
    // part of the post-mount baseline the caller captures, so opening writes nothing.
    const face = uiFace(root)
    for (const ws of univerAPI.getActiveWorkbook()?.getSheets() ?? []) {
        ws.setDefaultStyle({ ff: face })
    }

    // The headers are canvas-drawn too, and no stylesheet reaches them. Their canvas exists once
    // the workbook has been drawn, so a theme taken before that waits for it.
    let drawn = false
    // Univer marks dark mode on <html>, for every sheet at once. It stays there only while every open sheet
    // is dark. Each sheet has its own mark, and so has what it opens on the body, so one in a theme of its
    // own can be dark beside a light one.
    const ownDark = () => {
        openSheets.set(root, dark)
        markPage()
        root.classList.toggle('univer-dark', dark)
        for (const el of menus ? [menus, ...floats] : floats) dress(el)
    }
    const paintHeaders = () => {
        if (!drawn) return
        const headerStyle = {
            fontFamily: uiFace(root),
            fontColor: canvasInk(root, '--text-muted', dark),
            backgroundColor: canvasInk(root, '--rail', dark),
            borderColor: canvasInk(root, '--border-soft', dark),
        }
        const book = univerAPI.getActiveWorkbook()
        book?.customizeColumnHeader({ headerStyle })
        book?.customizeRowHeader({ headerStyle })
    }
    const life = univerAPI.addEvent(univerAPI.Event.LifeCycleChanged, ({ stage }) => {
        ownDark()
        if (drawn || stage < LifecycleStages.Rendered) return
        drawn = true
        paintHeaders()
    })

    const sub = univerAPI.addEvent(univerAPI.Event.CommandExecuted, () =>
        opts.onChange(),
    )

    return {
        getSnapshot: () =>
            univerAPI
                .getActiveWorkbook()!
                .save() as unknown as WorkbookSnapshot,
        commitEdit: () => {
            const book = univerAPI.getActiveWorkbook()
            return book?.isCellEditing() ? book.endEditingAsync(true) : undefined
        },
        retheme: next => {
            dark = next
            univerAPI.toggleDarkMode(dark)
            ownDark()
            paintHeaders()
        },
        dispose: () => {
            try {
                sub?.dispose?.()
                life?.dispose?.()
            } catch {
                /* already disposed */
            }
            watch.disconnect()
            watchFloats.disconnect()
            univer.dispose()
            root.remove()
            openSheets.delete(root)
            if (inUse === root) inUse = undefined
            markPage()
        },
    }
}
