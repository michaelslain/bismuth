// app/src/mods/modHost.ts: what the running mods publish to the app's surfaces. bootMods (App)
// writes it; PaneContent, Sidebar and the mods page read it. No JSX.
import { createSignal } from 'solid-js'
import {
    EMPTY_CONTRIBUTIONS,
    type ModContributions,
    type ModListEntry,
    type ModViewSource,
} from '../../../core/src/mods/types'

const [contributions, setContributions] = createSignal<ModContributions>(EMPTY_CONTRIBUTIONS)
const [mods, setMods] = createSignal<ModListEntry[]>([])
const [source, setSource] = createSignal<ModViewSource | null>(null)

/** What the `on` mods add: commands, toolbar controls, pages, widgets. */
export const modContributions = contributions
/** Every mod in `.mods/`, as GET /mods last returned it. */
export const modList = mods
/** The running mods, for pages and widgets; null until bootMods has run. */
export const modViewSource = source

export function publishMods(list: ModListEntry[], c: ModContributions): void {
    setMods(list)
    setContributions(c)
}
export function setModViewSource(s: ModViewSource | null): void {
    setSource(() => s)
}
