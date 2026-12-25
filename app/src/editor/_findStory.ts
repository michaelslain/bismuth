// Shared by the stories of the lines the settings find draws: real settings, and a file the arrows and the
// link really change. The stories run it without an editor; Editor/Editor's `Find a setting` has one.
import { createSignal } from 'solid-js'
import { SETTINGS_SCHEMA } from '../../../core/src/schema/settingsSchema'
import { settingsIndex, type Setting } from '../../../core/src/schema/settingsIndex'
import { parseSettingsText, type TextEdit } from '../../../core/src/schema/settingsText'
import type { SettingActions } from './settingsFind'
import { chooseEdit, isLinked, nudgeEdit, settingValue, toggleLinkEdit } from './settingsNudge'

const INDEX = settingsIndex(SETTINGS_SCHEMA)
export const storySetting = (id: string): Setting => INDEX.find(s => s.id === id)!

export function storyActions(first: string, start = ''): SettingActions {
    const [text, setText] = createSignal(start)
    const [current, setCurrent] = createSignal<string | null>(first)
    const [choosing, setChoosing] = createSignal<string | null>(null)
    const parsed = () => parseSettingsText(text()) ?? {}
    const edit = (s: Setting, e: TextEdit | null) => {
        setCurrent(s.id)
        if (e) setText(t => t.slice(0, e.from) + e.insert + t.slice(e.to))
    }
    return {
        value: s => settingValue(parsed(), s),
        linked: s => isLinked(parsed(), s),
        current,
        nudge: (s, dir) => edit(s, nudgeEdit(text(), s, dir, INDEX)),
        choose: (s, v) => edit(s, chooseEdit(text(), s, v)),
        choosing,
        setChoosing: (s, open) => setChoosing(open ? s.id : null),
        toggleLink: s => edit(s, toggleLinkEdit(text(), s)),
        open: s => setCurrent(s.id),
    }
}
