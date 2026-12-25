// app/src/editor/themeTokenValue.ts
// What a design token `.settings` has no line for paints with: the value the theme and the other settings
// give it. A line that starts from it changes nothing until it is edited.
import { unwrap } from 'solid-js/store'
import { parseSettingsText } from '../../../core/src/schema/settingsText'
import { SETTINGS_SCHEMA } from '../../../core/src/schema/settingsSchema'
import { followTextSize } from '../../../core/src/theme/textSize'
import { checkTokenValue, legacyTokens, parseTokenMap, tokenDef, type TokenMap } from '../../../core/src/theme/designTokens'
import { plainMix } from '../color/plainMix'
import { customThemeOverrides, customThemes } from '../customThemes'
import { tokenOverride } from '../effectiveTokens'
import { mergeServerSettings, settings, type Settings } from '../settings'
import { settingsToCssVars } from '../settingsCssVars'

type Section = Record<string, unknown>
const sectionOf = (file: Section, name: string): Section =>
    file[name] && typeof file[name] === 'object' ? (file[name] as Section) : {}

/** A section of the file without the numbers outside their range, which read as the default. */
function inRange(file: Section, name: 'appearance' | 'editor'): Section {
    const t = SETTINGS_SCHEMA[name]!.type
    const fields = typeof t === 'object' && t.kind === 'object' ? t.fields : {}
    return Object.fromEntries(
        Object.entries(sectionOf(file, name)).filter(([k, v]) => {
            const { min = -Infinity, max = Infinity } = fields[k] ?? {}
            return typeof v !== 'number' || (v >= min && v <= max)
        }),
    )
}

/** The settings a parsed file gives, its sizes and tokens resolved as the server resolves them. The server's
 *  own reader (settingsSerialize.ts) needs node, so it cannot run here. */
function settingsOf(file: Section): Settings {
    const own = inRange(file, 'appearance')
    const appearance: Section = { ...own, tokens: { ...legacyTokens(file), ...parseTokenMap(own.tokens).tokens } }
    followTextSize(own, appearance)
    return mergeServerSettings({ ...file, editor: inRange(file, 'editor'), appearance })
}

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
    if (def.kind === 'font-mono' || def.kind === 'font-prose') {
        const { uiFont, proseFont } = from.appearance
        const set = { 'ui-font-stack': uiFont, 'prose-font': proseFont }[key]
        const family = checkTokenValue(def, tokenOverride(from, customThemeOverrides(), key) ?? set)
        return family.ok ? family.value : def.default
    }
    const css = vars[`--${key}`]
    const asPainted = checkTokenValue(def, css)
    // a theme that leaves a color out gets a mix, which a token JS reads does not take
    const value = asPainted.ok || css === undefined ? asPainted : checkTokenValue(def, plainMix(css))
    // most tokens are not projected: `:root` paints the registry default whatever the theme
    return value.ok ? value.value : def.default
}
