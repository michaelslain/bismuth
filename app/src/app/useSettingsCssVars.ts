import { createEffect } from 'solid-js'
import { writeCache } from '../viewCache'
import { customThemesLoaded } from '../customThemes'
import { settings, settingsHydrated } from '../settings'
import { setCssVars, setCssVarsClear, settingsToCssVars } from '../settingsCssVars'
import { THEME_VARS_KEY } from '../storageKeys'
import { clearVars } from './clearVars'

/**
 * Apply settings to the document as CSS custom properties (theme, accent, fonts, and all
 * appearance/ui sizing/spacing). The mapping lives in settingsCssVars so adding a CSS-driven
 * setting is one line there + one var() in the stylesheet.
 */
export function useSettingsCssVars(): void {
    createEffect(() => {
        // Wait for the real settings + custom themes: projecting DEFAULTS first would strip the
        // first-paint script's cached vars and flip the theme twice.
        if (!settingsHydrated() || !customThemesLoaded()) return
        const vars = settingsToCssVars(settings)
        const clear = clearVars(vars)
        if (clear) setCssVarsClear(vars, clear)
        else setCssVars(vars)
        // color-scheme (light/dark, for native controls + scrollbars) rides in the map as
        // --color-scheme and setCssVars applies it.
        // Cache the computed vars so index.html's inline script can paint the theme before
        // the bundle even loads next launch (no flash of the default fallback theme). Never the
        // see-through ones: a window is solid until the shell has cleared it.
        writeCache(THEME_VARS_KEY, vars)
    })
}
