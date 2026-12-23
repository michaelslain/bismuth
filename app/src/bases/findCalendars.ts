// The vault's calendars, by the name a block's `of:` gives them.
import { api } from '../api'
import { isBasePath, readBaseConfigRaw } from '../../../core/src/bases/baseFile'
import { isCalendarBase } from '../../../core/src/calendar'
import { basePickerOptions, type BasePickerOption } from './basePickerOptions'

/** Every calendar base, as `[[name]]` options. A note that is a calendar is found through its
 *  properties; a `.base.jsonl` file has none, so its first line is read. */
export async function findCalendars(): Promise<BasePickerOption[]> {
    const entries = (await api.tree()).filter(e => e.kind === 'file')
    const notes = api
        .resolveRows({ kind: 'notes', where: 'note.type == "base" && note.view == "calendar"' }, 0)
        .then(rows => rows.map(r => r.file.path))
    const bases = Promise.all(
        entries
            .filter(e => isBasePath(e.path))
            .map(async e => {
                const config = readBaseConfigRaw(await api.read(e.path).catch(() => ''))
                return config && isCalendarBase(config) ? e.path : undefined
            }),
    )
    const found = new Set([...(await notes), ...(await bases)])
    return basePickerOptions(entries, undefined, p => found.has(p))
}
