// app/src/graph/themeKey.ts
// What a graph is drawn from, as one string, so a host pushes the renderer a new config when a theme
// changes it. themeEpoch moves after the variables are on :root, on every projection of the settings;
// the memo only passes on a change to one of these.
import { createMemo, type Accessor } from 'solid-js'
import { themeEpoch } from '../themeEpoch'

const VARS = [
    '--graph-0',
    '--graph-1',
    '--graph-2',
    '--graph-3',
    '--graph-4',
    '--fg',
    '--text-muted',
    '--faint',
    '--accent',
    '--graph-edge',
    '--graph-bg',
    '--bg',
    '--ui-font-stack',
    '--cell-w',
    '--cell-h',
]

/** `at`: the element the graph is drawn in, whose file may have a theme of its own (themeScope.ts). */
export function createThemeKey(at?: () => Element | undefined): Accessor<string> {
    return createMemo(() => {
        themeEpoch()
        if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return ''
        const cs = getComputedStyle(at?.() ?? document.documentElement)
        return VARS.map(v => cs.getPropertyValue(v).trim()).join('|')
    })
}
