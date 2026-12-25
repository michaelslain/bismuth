// app/src/editor/settingsNudge.ts
// What a setting is worth in a `.settings` text, and the edit a nudge, a link or an unlink makes to it.
// Pure: text in, one edit out.
import { isLinkedSetting, TEXT_SIZE_ID, type Setting } from '../../../core/src/schema/settingsIndex'
import {
    parseSettingsText,
    removeSettingEdit,
    setSettingEdit,
    type TextEdit,
} from '../../../core/src/schema/settingsText'
import { linkedSize, percentFor, textSizeOf, type LinkedSize } from '../../../core/src/theme/textSize'

type Parsed = Record<string, unknown>
/** `path` read out of a parsed file; undefined when it holds none. */
export const settingAt = (parsed: Parsed, path: readonly string[]): unknown =>
    path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Parsed)[k] : undefined), parsed)

/** The file has a line of its own for `s`. */
export const isOwn = (parsed: Parsed, s: Setting): boolean => settingAt(parsed, s.path) !== undefined
/** A size that follows `textSize`: it can, and the file has no line for it. */
export const isLinked = (parsed: Parsed, s: Setting): boolean => isLinkedSetting(s) && !isOwn(parsed, s)

/** What `s` is set to: the file's own value, the size `textSize` gives it, or its default. */
export function settingValue(parsed: Parsed, s: Setting): unknown {
    if (isOwn(parsed, s)) return settingAt(parsed, s.path)
    return isLinkedSetting(s) ? linkedSize(s.key as LinkedSize, textSizeOf(parsed.appearance)) : s.default
}

/** A value picked from a list: a switch's two, or one of its words. */
export const isChoice = (s: Setting): boolean => s.kind === 'boolean' || s.kind === 'enum'
/** The values a choice can take, in order. */
export const choicesOf = (s: Setting): readonly (string | boolean)[] => (s.kind === 'boolean' ? [true, false] : s.values)

/** A number one step on: the next multiple of its step, inside its range. A value that is no number starts
 *  again from the default. Any other setting keeps its value. */
export function nudgeValue(s: Setting, value: unknown, dir: 1 | -1): unknown {
    if (s.kind !== 'number') return value
    const v = typeof value === 'number' ? value : Number(s.default)
    const steps = v / s.step
    const n = dir > 0 ? Math.floor(steps + 1e-6) + 1 : Math.ceil(steps - 1e-6) - 1
    // toPrecision: 3 * 0.1 is 0.30000000000000004
    const next = Number((n * s.step).toPrecision(10))
    return Math.min(s.max ?? next, Math.max(s.min ?? next, next))
}

/** The edit that sets a choice to `picked`, one of `choicesOf` as text; null when it is that already. */
export function chooseEdit(text: string, s: Setting, picked: string, shown: readonly Setting[] = []): TextEdit | null {
    const parsed = parseSettingsText(text)
    const value = choicesOf(s).find(v => String(v) === picked)
    if (!parsed || value === undefined || settingValue(parsed, s) === value) return null
    return writeEdit(text, s, value, shown)
}

/** The edit that moves `s` one step in `text`, or null when it has nowhere to go or the text does not
 *  parse. A size that follows `textSize` moves `textSize`, so every size that follows it moves too.
 *  `shown`: the settings in the order they show, so a new line lands where it was shown. */
export function nudgeEdit(
    text: string,
    s: Setting,
    dir: 1 | -1,
    index: readonly Setting[],
    shown: readonly Setting[] = [],
): TextEdit | null {
    const parsed = parseSettingsText(text)
    if (!parsed) return null
    const now = settingValue(parsed, s)
    const next = nudgeValue(s, now, dir)
    if (next === now) return null
    if (isLinked(parsed, s) && typeof next === 'number') {
        const all = index.find(x => x.id === TEXT_SIZE_ID)
        return all ? writeEdit(text, all, percentFor(s.key as LinkedSize, next), shown) : null
    }
    return writeEdit(text, s, next, shown)
}

/** The edit that writes `value` for `s`, above the siblings `shown` puts after it. */
export function writeEdit(text: string, s: Setting, value: unknown, shown: readonly Setting[] = []): TextEdit | null {
    const section = (x: Setting) => x.path.slice(0, -1).join('.')
    const siblings = shown.filter(x => section(x) === section(s))
    const i = siblings.findIndex(x => x.id === s.id)
    return setSettingEdit(text, s.path, value, i < 0 ? [] : siblings.slice(i + 1).map(x => x.path))
}

/** Link a size to `textSize` (its own line goes) or unlink it (it gets a line holding the size it has). */
export function toggleLinkEdit(text: string, s: Setting, shown: readonly Setting[] = []): TextEdit | null {
    const parsed = parseSettingsText(text)
    if (!parsed) return null
    return isOwn(parsed, s) ? removeSettingEdit(text, s.path) : writeEdit(text, s, settingValue(parsed, s), shown)
}
