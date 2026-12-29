// app/src/themeEpoch.ts
//
// A counter that moves each time the theme's CSS variables are applied to `:root`
// (settingsCssVars.ts's setCssVars) or to a file's pane (themeScope.ts). A surface that bakes token values into its output, rather
// than reading `var(--…)` at paint time (a mermaid diagram's SVG), reads it to redraw when the
// theme changes.
import { createSignal } from 'solid-js'

const [themeEpoch, setThemeEpoch] = createSignal(0)

export { themeEpoch }

/** Mark the theme's variables as changed. */
export const bumpThemeEpoch = (): void => {
    setThemeEpoch(n => n + 1)
}
