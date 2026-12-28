// app/src/settingsOfFile.ts
// A parsed `.settings` file as the settings the app runs on, where there is no server to resolve it: the
// settings editor's own readouts and the command line's export.
import { SETTINGS_SCHEMA } from '../../core/src/schema/settingsSchema'
import { legacyTokens, parseTokenMap } from '../../core/src/theme/designTokens'
import { followTextSize } from '../../core/src/theme/textSize'
import { mergeServerSettings, type Settings } from './settings'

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
export function settingsOf(file: Section): Settings {
    const own = inRange(file, 'appearance')
    const appearance: Section = { ...own, tokens: { ...legacyTokens(file), ...parseTokenMap(own.tokens).tokens } }
    followTextSize(own, appearance)
    return mergeServerSettings({ ...file, editor: inRange(file, 'editor'), appearance })
}
