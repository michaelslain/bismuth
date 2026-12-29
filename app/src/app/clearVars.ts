// What a see-through window lays over a theme's variables, for the app's theme on the root and for the
// theme of a file's own pane (themeScope.ts) alike.
import { settings } from '../settings'
import { seeThroughVars } from '../../../core/src/theme/seeThrough'
import { windowClear } from './useTransparentWindow'

/** Whether a box can blur what lies under it. An older macOS knows only the prefixed property, which takes
 *  no `var()`. */
const CAN_BLUR = typeof CSS !== 'undefined' && CSS.supports('backdrop-filter', 'blur(1px)')

/** The see-through variables over the theme's own `vars`, or null while the window is solid. */
export const clearVars = (vars: Record<string, string>): Record<string, string> | null =>
    windowClear() ? seeThroughVars(vars, settings.appearance.transparency, CAN_BLUR) : null
