// The words of the question about old copies of what was hidden.
import { noteNameFromPath } from '../dnd/noteRef'
import type { CopyPlace, OldCopies, PlaceCopies } from '../../../core/src/oldCopies/types'

const NAMES: Record<CopyPlace, string> = { history: 'vault history', repairs: 'repair backups', errors: 'error log' }
export const placeName = (p: PlaceCopies): string => NAMES[p.place]

const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`
export const amount = (p: PlaceCopies): string => count(p.copies, p.place === 'errors' ? 'line' : 'version')

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
/** `3 nov to 28 dec`. A day of another year than this one is its month and year. */
export function span(p: PlaceCopies, now = new Date()): string {
    if (!p.from || !p.to) return ''
    const day = (iso: string) => {
        const d = new Date(iso)
        return d.getFullYear() === now.getFullYear() ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`
    }
    const [from, to] = [day(p.from), day(p.to)]
    return from === to ? from : `${from} to ${to}`
}

export const askedName = (c: OldCopies): string => (c.paths.length === 1 ? noteNameFromPath(c.paths[0]!) : `${c.paths.length} notes`)

export const deleteLabel = (c: OldCopies): string => `delete ${count(c.total, 'copy', 'copies')}`

/** What a delete does, and what it leaves. */
export function outcome(c: OldCopies): string {
    const stays = c.places.filter(p => p.stays).map(placeName)
    const notes = c.folder || c.paths.length > 1 ? 'The notes stay' : 'The note stays'
    return `Deleted copies are gone for good. ${notes}${stays.length > 0 ? `, and so does the ${stays.join(' and the ')}, which is your own git` : ''}.`
}
