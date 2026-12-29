import { isRecord } from '../isRecord'
import { digitsOf } from './exactNumbers'

/** What a write says when the row it means is gone or reads otherwise. */
export const ROW_CHANGED = 'the row was changed since it was read, so nothing was saved'

/** A row's or a field's content as one string, whatever order its keys are in: equal keys, equal
 *  content as JSON has it. A number held as its digits counts as the number it reads as. */
export function rowKey(value: unknown): string {
    return (
        JSON.stringify(value, (_k, v) => {
            if (!isRecord(v)) return v
            const digits = digitsOf(v)
            if (digits !== undefined) return Number(digits)
            return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        }) ?? 'null'
    )
}
