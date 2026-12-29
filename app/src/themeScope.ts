// A part of the window in a theme of its own: the pane of a file that has one (PaneLeaf).
//
// A scope is one element with `data-file-theme="<name>"`. It holds the whole variable map the root
// holds for the app's theme, the switches, the paper and the typed grid's tiles, so everything inside
// it is drawn as if the app were on that theme; global.css declares its derived tokens on it again.
// What reads a colour in script asks for it at the element it draws in (`cssToken`,
// `getComputedStyle(el)`) or for the theme itself with `themeAt`/`appearanceAt`, and draws again on
// `themeEpoch`. What floats over the window (menus, dialogs) is outside it and wears the app's theme.
import { createSignal, onCleanup, onMount, type Accessor } from 'solid-js'
import { clearVars } from './app/clearVars'
import { settings, type Settings } from './settings'
import { setThemeSwitches, settingsToCssVars } from './settingsCssVars'
import { sleep } from './debounce'
import { bumpThemeEpoch, themeEpoch } from './themeEpoch'
import { lookOf } from './themes'
import { refreshAsciiGlyphTiles, wearAsciiTiles } from './ui/ascii/asciiGlyphTiles'
import { dropPaperOn, wearPaperOn } from './ui/paperTiles'

type Worn = { theme: string; vars: Record<string, string>; dropTiles: () => void }
const worn = new WeakMap<HTMLElement, Worn>()

/** The settings with the app on `theme`: the person's own fonts, sizes and token picks stay. */
export const settingsIn = (theme: string): Settings => ({
    ...settings,
    appearance: { ...settings.appearance, theme },
})

/** A pane's bar stays as tall as the window's own, so the line under it meets the lines beside it. */
function keepBand(vars: Record<string, string>): void {
    const app = settingsToCssVars(settings)['--h-band']
    if (app === undefined) delete vars['--h-band']
    else vars['--h-band'] = app
}

const sameVars = (a: Record<string, string>, b: Record<string, string>): boolean =>
    Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => a[key] === b[key])

/** In a see-through window the scope is as clear as the page, with a veil and inks made for its own theme.
 *  The root's terminal is not passed on: `initial` puts a part back on its solid half. */
function layClear(vars: Record<string, string>): void {
    const clear = clearVars(vars)
    if (clear) Object.assign(vars, { '--clear-term': 'initial', '--clear-term-worst': 'initial' }, clear)
}

/** Have `el` and all in it show in `theme`. Call it again when the settings, the theme or the window's
 *  see-through change. `solid`: keep the theme's own colours in a see-through window too. */
export function wearTheme(el: HTMLElement, theme: string, { solid = false } = {}): void {
    const vars = settingsToCssVars(settingsIn(theme))
    if (!solid) layClear(vars)
    keepBand(vars)
    const before = worn.get(el)
    // a change of a setting that is not in a theme draws nothing again
    if (before?.theme === theme && sameVars(before.vars, vars)) return
    for (const key of Object.keys(before?.vars ?? {})) if (!(key in vars)) el.style.removeProperty(key)
    for (const [key, value] of Object.entries(vars)) el.style.setProperty(key, value)
    el.dataset.fileTheme = theme
    setThemeSwitches(el, vars)
    wearPaperOn(el, lookOf(theme).paper)
    worn.set(el, { theme, vars, dropTiles: before?.dropTiles ?? wearAsciiTiles(el) })
    refreshAsciiGlyphTiles()
    bumpThemeEpoch()
}

/** Put `el` back on the app's theme. */
export function dropTheme(el: HTMLElement): void {
    const was = worn.get(el)
    if (!was) return
    worn.delete(el)
    for (const key of Object.keys(was.vars)) el.style.removeProperty(key)
    was.dropTiles()
    dropPaperOn(el)
    el.style.removeProperty('color-scheme')
    for (const name of SWITCHES) el.removeAttribute(name)
    bumpThemeEpoch()
}

/** The element whose theme `el` is drawn in: its file's pane, or the root. */
export const scopeOf = (el: Element | null | undefined): HTMLElement =>
    el?.closest<HTMLElement>('[data-file-theme]') ?? document.documentElement

/** Resolves once `el` is in the page, where it can tell which theme it is drawn in: a view is built
 *  before its pane's loading ends, and a block before the editor puts it in its note. */
async function whenPlaced(el: () => Element | undefined, gone: () => boolean): Promise<void> {
    await Promise.resolve()
    while (!gone() && !el()?.isConnected) await sleep(16)
}

/** The element once it is in the page, for `themeAt` and `appearanceAt` in a component. */
export function createPlaced<T extends Element>(el: () => T | undefined): Accessor<T | undefined> {
    const [placed, setPlaced] = createSignal<T>()
    let gone = false
    onCleanup(() => (gone = true))
    onMount(() => {
        if (el()?.isConnected) setPlaced(() => el())
        else void whenPlaced(el, () => gone).then(() => !gone && setPlaced(() => el()))
    })
    return placed
}

/** The name of the theme `el` is drawn in. Follows a change of either theme. */
export function themeAt(el: Element | null | undefined): string {
    themeEpoch()
    return el?.closest<HTMLElement>('[data-file-theme]')?.dataset.fileTheme ?? settings.appearance.theme
}

/** The `appearance` settings as they stand where `el` is drawn. */
export const appearanceAt = (el: Element | null | undefined): Settings['appearance'] => ({
    ...settings.appearance,
    theme: themeAt(el),
})

const SWITCHES = ['data-file-theme', 'data-math', 'data-headings']

/** Dress `to`, a piece of `from`'s file drawn outside its pane (a dragged card's ghost, a page laid out
 *  off screen), as `from` is dressed now. Call it again when the theme changes. */
export function copyTheme(from: Element | null | undefined, to: HTMLElement): void {
    const scope = from?.closest<HTMLElement>('[data-file-theme]')
    const ofTheme = (name: string) => name.startsWith('--') || name === 'color-scheme'
    for (const name of [...to.style]) if (ofTheme(name)) to.style.removeProperty(name)
    for (const name of scope?.style ?? []) if (ofTheme(name)) to.style.setProperty(name, scope!.style.getPropertyValue(name))
    for (const name of SWITCHES) {
        const value = scope?.getAttribute(name) ?? null
        if (value === null) to.removeAttribute(name)
        else to.setAttribute(name, value)
    }
}
