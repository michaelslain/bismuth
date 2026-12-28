import { createUniver, invertColorByMatrix, LifecycleStages, LocaleType, mergeLocales } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import UniverPresetSheetsCoreEnUS from '@univerjs/preset-sheets-core/locales/en-US'
import '@univerjs/preset-sheets-core/lib/index.css'
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort'
import UniverPresetSheetsSortEnUS from '@univerjs/preset-sheets-sort/locales/en-US'
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter'
import UniverPresetSheetsFilterEnUS from '@univerjs/preset-sheets-filter/locales/en-US'
import '@univerjs/preset-sheets-sort/lib/index.css'
import '@univerjs/preset-sheets-filter/lib/index.css'
import type { WorkbookSnapshot } from './snapshot'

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

/** `token` as the browser resolves it, in the form the sheet's canvas must be given to paint it. Dark
 *  mode inverts every colour the canvas gets, and the inversion undoes itself. */
function canvasInk(token: string, dark: boolean): string {
    const probe = document.body.appendChild(document.createElement('i'))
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
const uiFace = () =>
    getComputedStyle(document.documentElement).getPropertyValue('--ui-font-stack').split(',')[0]!.trim().replace(/^['"]|['"]$/g, '') ||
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
    const face = uiFace()
    for (const ws of univerAPI.getActiveWorkbook()?.getSheets() ?? []) {
        ws.setDefaultStyle({ ff: face })
    }

    // The headers are canvas-drawn too, and no stylesheet reaches them. Their canvas exists once
    // the workbook has been drawn, so a theme taken before that waits for it.
    let dark = !!opts.dark, drawn = false
    const paintHeaders = () => {
        if (!drawn) return
        const headerStyle = {
            fontFamily: uiFace(),
            fontColor: canvasInk('--text-muted', dark),
            backgroundColor: canvasInk('--rail', dark),
            borderColor: canvasInk('--border-soft', dark),
        }
        const book = univerAPI.getActiveWorkbook()
        book?.customizeColumnHeader({ headerStyle })
        book?.customizeRowHeader({ headerStyle })
    }
    const life = univerAPI.addEvent(univerAPI.Event.LifeCycleChanged, ({ stage }) => {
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
            paintHeaders()
        },
        dispose: () => {
            try {
                sub?.dispose?.()
                life?.dispose?.()
            } catch {
                /* already disposed */
            }
            univer.dispose()
            root.remove()
        },
    }
}
