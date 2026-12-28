// The way back to a setting's default: which line of a `.settings` text offers it, the edit that takes the
// setting's lines out, and what the button says. Pure.
import { isToken, type Setting } from '../../../core/src/schema/settingsIndex'
import {
    parseSettingsText,
    removeSettingEdit,
    settingLineIds,
    settingText,
    type TextEdit,
} from '../../../core/src/schema/settingsText'
import { settingValue } from './settingsNudge'

export type SettingReset = { setting: Setting; edit: TextEdit; label: string }

/** What a token with no line is worth: the current theme's value. */
type TokenValue = (text: string, key: string) => unknown

/** The longest value the button's name says. */
const SHORT = 32

/** A map of the person's own keys (`folderIcons`): what is in it is theirs, and has no default to go to. */
const isOwnKeys = (s: Setting): boolean => {
    const t = s.entry.type
    return typeof t === 'object' && t.kind === 'object'
}

function resetLabel(value: unknown): string {
    const said = 'back to the default'
    if (value === undefined || value === null || value === '' || typeof value === 'object') return said
    const written = settingText(value)
    return written.length > SHORT || written.includes('\n') ? said : `${said}, ${written}`
}

/** The way back for `s` in `text`; null when the file does not set it, does not parse, or no edit takes out
 *  this setting alone. */
export function settingReset(text: string, s: Setting, tokenValue?: TokenValue): SettingReset | null {
    if (isOwnKeys(s)) return null
    const edit = removeSettingEdit(text, s.path)
    if (!edit) return null
    const after = text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
    const value = isToken(s) && tokenValue ? tokenValue(after, s.key) : settingValue(parseSettingsText(after)!, s)
    return { setting: s, edit, label: resetLabel(value) }
}

/** The way back offered on `line` (0-based): the one for the setting that line sets. */
export function lineReset(
    text: string,
    line: number,
    byId: ReadonlyMap<string, Setting>,
    tokenValue?: TokenValue,
): SettingReset | null {
    const s = byId.get(settingLineIds(text)[line] ?? '')
    return s ? settingReset(text, s, tokenValue) : null
}
