// core/src/settingsSecrets.ts
// The settings that hold a key (`secret` in the schema). `.settings` says only that one is set, in the words of SECRET_SET;
// the key itself is in the machine folder (settingsKeys.ts). An AI session is told no more of one that was just typed into
// the file, and leaves it as it was when it writes back what it was told. Pure.
import { AppError } from './error'
import { SETTINGS_SCHEMA } from './schema/settingsSchema'
import type { PropertyType, SchemaEntry } from './schema/types'
import { SECRET_SET } from './settingsKeyPlaces'

export { SECRET_SET }

const ROOT: PropertyType = { kind: 'object', fields: SETTINGS_SCHEMA }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The entry of `had` that `item` is: the one with its `id`, and with its `url` where more have that id. */
function sameEntry(had: unknown, item: unknown): unknown {
    if (!Array.isArray(had) || !isRecord(item) || item.id === undefined) return undefined
    const byId = had.filter(isRecord).filter(h => h.id === item.id)
    const found = byId.length > 1 ? byId.filter(h => h.url === item.url) : byId
    return found.length === 1 ? found[0] : undefined
}

/** `value`, of the type `type`, with `swap` of each key in it. `was` is what stands in its place now: an entry with
 *  another `id` is not that one. */
function mapSecrets(type: PropertyType | undefined, value: unknown, was: unknown, swap: (value: unknown, was: unknown) => unknown): unknown {
    if (!type || typeof type !== 'object') return value
    if (type.kind === 'list' && Array.isArray(value)) {
        return value.map(item => mapSecrets(type.item, item, sameEntry(was, item), swap))
    }
    if (type.kind !== 'object' || !isRecord(value)) return value
    const isOther = isRecord(was) && value.id !== undefined && value.id !== was.id
    return Object.fromEntries(
        Object.entries(value).map(([key, v]) => {
            const entry: SchemaEntry | undefined = Object.hasOwn(type.fields, key) ? type.fields[key] : undefined
            const had = isRecord(was) && !isOther ? was[key] : undefined
            return [key, entry?.secret ? swap(v, had) : mapSecrets(entry?.type, v, had, swap)]
        }),
    )
}

/** The settings feed as an AI session is given it. */
export const withoutSecrets = (feed: Record<string, unknown>): Record<string, unknown> =>
    mapSecrets(ROOT, feed, undefined, v => (v === '' || v === undefined || v === null ? v : SECRET_SET)) as Record<string, unknown>

/** `value`, which is set at `path` of the settings `current`, with the key that is there in place of each
 *  {@link SECRET_SET}. Where there is none it throws for an AI session; the person's stands for one that is kept (settingsKeys.ts). */
export function keepSecrets(path: readonly string[], value: unknown, current: unknown, isAgent = true): unknown {
    let type: PropertyType | undefined = ROOT
    let was = current
    let isSecret = false
    for (const key of path) {
        const entry: SchemaEntry | undefined = typeof type === 'object' && type.kind === 'object' && Object.hasOwn(type.fields, key) ? type.fields[key] : undefined
        type = typeof type === 'object' && type.kind === 'list' ? type.item : entry?.type
        isSecret = entry?.secret === true
        was = was && typeof was === 'object' ? (was as Record<string, unknown>)[key] : undefined
    }
    const swap = (v: unknown, had: unknown): unknown => {
        if (v !== SECRET_SET) return v
        if ((typeof had === 'string' && had !== '') || (!isAgent && typeof had === 'number')) return had
        if (!isAgent) return v
        throw new AppError('EINVAL', `nothing was saved: "${SECRET_SET}" stands for a key that is set, and none is set here`, 400)
    }
    return isSecret ? swap(value, was) : mapSecrets(type, value, was, swap)
}
