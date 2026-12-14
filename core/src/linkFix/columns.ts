// A links column id may be written `fix` or `note.fix`; every view compares through this.
import { bareName } from '../bases/properties'

export type LinkColumn = 'fix' | 'reason'

/** Whether the property id names the links base's `fix` or `reason` column, in either spelling. */
export function isLinkColumn(id: string, name: LinkColumn): boolean {
    return bareName(id) === name
}
