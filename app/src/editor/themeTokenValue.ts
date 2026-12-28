// app/src/editor/themeTokenValue.ts
// What a design token `.settings` has no line for paints with: the value the theme and the other settings
// give it. A line that starts from it changes nothing until it is edited.
import { unwrap } from 'solid-js/store'
import { parseSettingsText } from '../../../core/src/schema/settingsText'
import { checkTokenValue, legacyTokens, tokenDef, type TokenMap } from '../../../core/src/theme/designTokens'
import { plainMix } from '../color/plainMix'
import { customThemeOverrides, customThemes } from '../customThemes'
import { tokenOverride } from '../effectiveTokens'
import { settings, type Settings } from '../settings'
import { settingsOf } from '../settingsOfFile'
import { settingsToCssVars } from '../settingsCssVars'
import { lookOf } from '../themes'
import { fontsOf } from '../../../core/src/theme/fontFamilies'

type Painted = { text: string; themes: unknown; overrides: unknown; from: Settings; aliased: TokenMap; vars: Record<string, string> }
let last: Painted | null = null
/** The settings `text` gives and what they paint; while it does not parse, the ones the app runs on. One
 *  search asks about every token of one text. */
function painted(text: string): Painted {
    const themes = customThemes()
    const overrides = customThemeOverrides()
    if (last?.text === text && last.themes === themes && last.overrides === overrides) return last
    const file = parseSettingsText(text)
    const from = file ? settingsOf(file) : structuredClone(unwrap(settings))
    const aliased = file ? legacyTokens(file) : {}
    return (last = { text, themes, overrides, from, aliased, vars: settingsToCssVars(from) })
}

/** `css` with each `var(--x)` the theme projects replaced by its value. Two tokens that name each other
 *  stay as they are written. */
function withoutVars(css: string, vars: Record<string, string>, inside: readonly string[] = []): string {
    return css.replace(/var\((--[\w-]+)\)/g, (whole, name: string) =>
        vars[name] === undefined || inside.includes(name) ? whole : withoutVars(vars[name], vars, [...inside, name]),
    )
}

/** The value of token `key` with its own line, if any, taken out of `text`. */
export function themeTokenValue(text: string, key: string): string {
    const def = tokenDef(key)
    if (!def) return ''
    const { aliased, ...now } = painted(text)
    let { from, vars } = now
    if (Object.hasOwn(from.appearance.tokens, key)) {
        const { [key]: _own, ...tokens } = from.appearance.tokens
        // the setting that sets the same token (`proseFont`) still does
        if (Object.hasOwn(aliased, key)) tokens[key] = aliased[key]!
        from = { ...from, appearance: { ...from.appearance, tokens } }
        vars = settingsToCssVars(from)
    }
    // painted as a stack, written as the family's name
    if (def.kind === 'font-mono' || def.kind === 'font-prose' || def.kind === 'font-heading') {
        const fonts = fontsOf(from.appearance, lookOf(from.appearance.theme))
        const set = { 'ui-font-stack': fonts.ui, 'prose-font': fonts.prose, 'heading-font': fonts.heading }[key]
        const family = checkTokenValue(def, tokenOverride(from, customThemeOverrides(), key) ?? set)
        return family.ok ? family.value : def.default
    }
    // painted quoted, written as the family's name
    if (def.kind === 'font-math') {
        const name = checkTokenValue(def, vars[`--${key}`]?.replace(/'/g, ''))
        return name.ok ? name.value : def.default
    }
    const css = vars[`--${key}`] === undefined ? undefined : withoutVars(vars[`--${key}`]!, vars)
    const asPainted = checkTokenValue(def, css)
    // a theme that leaves a color out gets a mix, which a token JS reads does not take
    const value = asPainted.ok || css === undefined ? asPainted : checkTokenValue(def, plainMix(css))
    // most tokens are not projected: `:root` paints the registry default whatever the theme
    if (value.ok) return value.value
    const plain = checkTokenValue(def, plainMix(withoutVars(def.default, vars)))
    return plain.ok ? plain.value : def.default
}
