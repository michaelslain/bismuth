// The theme a file has of its own: its `theme` property, which the vault tree carries as it does its
// `icon`, or for a file with no properties its entry in `.settings`' `fileThemes`. Reading it, picking
// it, and keeping it in step with a pick or a move until core's own write is read back.
import { createEffect, createMemo, createRenderEffect, createSignal, onCleanup } from 'solid-js'
import { hasThemeProperty, movedFileThemes, movedThemePaths } from '../../core/src/fileThemes'
import type { TreeEntry } from '../../core/src/graph'
import { isBuiltinTheme } from '../../core/src/theme/tokens'
import { api, cacheScope } from './api'
import { customThemes } from './customThemes'
import { settings, showFileThemes } from './settings'
import { ANNOTATE_PREFIX, isSentinel } from './tabIds'
import { dropTheme, wearTheme } from './themeScope'
import { refreshVaultTree, vaultTree } from './treeStore'
import { pushFailureToast } from './ui/toastStore'
import { readCache, scopedKey, TREE_CACHE_KEY } from './viewCache'

/** The file a pane's content id shows, or null for a page with no file behind it. The export page
 *  is not one of them: it wears the theme of the file it is set to export (ExportView). */
export function fileOfContent(content: string): string | null {
    if (content.startsWith(ANNOTATE_PREFIX)) return content.slice(ANNOTATE_PREFIX.length)
    return content === '' || isSentinel(content) ? null : content
}

/** Path -> its `theme` property (null for none), for every file the tree lists. The last launch's tree
 *  stands in until this one's is there, so a file is in its theme from the first frame. */
let listedFor: TreeEntry[] | undefined
let listed: ReadonlyMap<string, string | null> = new Map()
function inTree(): ReadonlyMap<string, string | null> {
    const now = vaultTree()
    if (now !== listedFor) {
        listedFor = now
        const entries = now.length ? now : (readCache<TreeEntry[]>(scopedKey(TREE_CACHE_KEY, cacheScope())) ?? [])
        listed = new Map(entries.flatMap(e => (e.kind === 'file' ? [[e.path, e.theme ?? null] as const] : [])))
    }
    return listed
}
/** What was picked and is on its way to the tree. */
const [picks, setPicks] = createSignal<ReadonlyMap<string, string | null>>(new Map())
/** What files that moved had, for the paths the tree does not list yet. */
const [moved, setMoved] = createSignal<ReadonlyMap<string, string>>(new Map())

/** The theme the file at `path` was given, whether or not there is one of that name. */
export function pickedTheme(path: string): string | null {
    if (!hasThemeProperty(path)) {
        const name = settings.fileThemes?.[path]
        return typeof name === 'string' && name ? name : null
    }
    const pick = picks().get(path)
    if (pick !== undefined) return pick
    const theme = inTree().get(path)
    return theme === undefined ? (moved().get(path) ?? null) : theme
}

const isTheme = (name: string): boolean => isBuiltinTheme(name) || Object.hasOwn(customThemes(), name)

/** The theme the file at `path` shows in, or null for the app's: none was picked, or the custom theme
 *  that was is gone or broken. */
export function themeOfFile(path: string): string | null {
    const name = pickedTheme(path)
    return name && isTheme(name) ? name : null
}

/** Have `el` show in the theme of the file `path` for as long as the calling component is there. Call
 *  it before the content's own effects are made, so what those measure is already in the theme. */
export function useFileTheme(el: () => HTMLElement, path: () => string | null): void {
    const theme = createMemo(() => {
        const file = path()
        return file === null ? null : themeOfFile(file)
    })
    createEffect(() => {
        const name = theme()
        if (name) wearTheme(el(), name)
        else dropTheme(el())
    })
    onCleanup(() => dropTheme(el()))
}

/** An empty element, always in the page, that wears the theme of the file `path`: where an export reads
 *  its colours, since the view itself is out of the page while its first preview is drawn. */
export function createFileThemeProbe(path: () => string): HTMLElement {
    const probe = document.body.appendChild(document.createElement('div'))
    probe.style.cssText = 'position:fixed;width:0;height:0;visibility:hidden;pointer-events:none'
    probe.setAttribute('aria-hidden', 'true')
    createRenderEffect(() => {
        const name = themeOfFile(path())
        if (name) wearTheme(probe, name, { solid: true })
        else dropTheme(probe)
    })
    onCleanup(() => (dropTheme(probe), probe.remove()))
    return probe
}

/** Give the file at `path` the theme `name`, or put it back on the app's (null). Shown at once, and
 *  taken back with a toast when it cannot be saved. */
export async function pickFileTheme(path: string, name: string | null): Promise<void> {
    try {
        await (hasThemeProperty(path) ? saveProperty(path, name) : saveEntry(path, name))
    } catch (e) {
        pushFailureToast(`Set theme failed: ${(e as Error).message}`, e)
    }
}

async function saveProperty(path: string, name: string | null): Promise<void> {
    // a `theme` that names none of the themes is a word of the person's own
    if (name === null && themeOfFile(path) === null) return
    setPicks(p => new Map(p).set(path, name))
    const mine = picks()
    try {
        await (name === null ? api.deleteProperty(path, 'theme') : api.setProperty(path, 'theme', name))
        // what the file had before a move is out of date
        if (moved().has(path)) setMoved(m => new Map([...m].filter(([at]) => at !== path)))
        // the first may be a tree that was asked for before the write
        for (let i = 0; i < 2 && (inTree().get(path) ?? null) !== name; i++) await refreshVaultTree().catch(() => {})
    } finally {
        // a later pick of the same file is still on its way
        if (picks() === mine || picks().get(path) === name) setPicks(p => new Map([...p].filter(([at]) => at !== path)))
    }
}

async function saveEntry(path: string, name: string | null): Promise<void> {
    const before = pickedTheme(path)
    showFileThemes({ [path]: name ?? undefined })
    try {
        await api.setFileTheme(path, name)
    } catch (e) {
        if (pickedTheme(path) === name) showFileThemes({ [path]: before ?? undefined })
        throw e
    }
}

/** A file or folder is moving: its tabs read the new path at once, so its themes do too. */
export function moveFileThemes(from: string, to: string): void {
    // what the tree does not say yet: an earlier move, then a pick on its way
    const had = new Map<string, string | null>([...moved(), ...inTree(), ...picks()])
    const themes = Object.fromEntries([...had].filter((e): e is [string, string] => e[1] !== null))
    const gone = (path: string) => [from, to].some(at => path === at || path.startsWith(`${at}/`))
    const waiting = [...moved()].filter(([path]) => !inTree().has(path) && !gone(path))
    setMoved(new Map([...waiting, ...movedThemePaths(themes, from, to).map(([old, next]): [string, string] => [next, themes[old]!])]))
    const changes = movedFileThemes({ ...settings.fileThemes }, from, to)
    if (changes) showFileThemes(changes)
}
