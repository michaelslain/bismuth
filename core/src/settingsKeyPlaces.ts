// core/src/settingsKeyPlaces.ts
// Where `.settings` can name a key, and for which address. Pure, and without the settings' schema, which the daemon does not
// take in: a test holds the two to the same places (settingsKeys.test.ts).
import { normalizeUrl } from './agentBackends/localModel'

/** Stands for a key that is set, in `.settings` and in what an AI session is told. */
export const SECRET_SET = '(set and kept on this computer)'

/** A text that has a part of {@link SECRET_SET} is that one, edited or merged with what was being typed: no key has such words. */
const STAND_IN = /\(set and|and kept on|on this comp|computer\)/

/** The entries that hold an `apiKey` beside their `url`. */
export const KEYED_ENTRIES: readonly { path: readonly string[]; isList: boolean; url: string }[] = [
    { path: ['localModel'], isList: false, url: 'http://localhost:1234' },
    { path: ['chat', 'opencodeServers'], isList: true, url: '' },
]
const KEY = 'apiKey'

/** A key named in the settings: where it stands, what says so there, and the address it is for. `slot` is its path without
 *  the numbers of a list. */
export type NamedSecret = { path: (string | number)[]; value: unknown; slot: string; url: string; id: unknown }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Each key named in `data`, the settings as they are written. */
export function secretsIn(data: unknown): NamedSecret[] {
    return KEYED_ENTRIES.flatMap(({ path, isList, url }) => {
        const at = path.reduce<unknown>((v, key) => (isRecord(v) ? v[key] : undefined), data)
        const entries: [(string | number)[], unknown][] = isList ? (Array.isArray(at) ? at.map((e, i) => [[...path, i], e]) : []) : [[[...path], at]]
        return entries.flatMap(([where, entry]) => {
            if (!isRecord(entry) || !Object.hasOwn(entry, KEY)) return []
            const to = entry.url ?? url
            const value = entry[KEY]
            return [{ path: [...where, KEY], value: typeof value === 'string' && STAND_IN.test(value) ? SECRET_SET : value, slot: path.join('.'), url: typeof to === 'string' ? normalizeUrl(to) : '', id: entry.id }]
        })
    })
}

/** The key as it was typed: digits alone are a number to YAML. '' for one that is not typed out. */
export const typedKey = (value: unknown): string => (value === SECRET_SET ? '' : typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')

/** Every single value in `data`, by its path. */
function valuesIn(data: unknown, path: (string | number)[] = []): [string, string][] {
    if (Array.isArray(data)) return data.flatMap((v, i) => valuesIn(v, [...path, i]))
    if (isRecord(data)) return Object.entries(data).flatMap(([key, v]) => valuesIn(v, [...path, key]))
    return typeof data === 'string' || typeof data === 'number' ? [[JSON.stringify(path), String(data)]] : []
}

/** Whether `after` has a key that `before` had typed out somewhere else: for another address, or in another setting, which
 *  can be sent as well. */
export function leadsKeyElsewhere(before: unknown, after: unknown): boolean {
    const typedIn = (data: unknown) => secretsIn(data).flatMap(s => (typedKey(s.value) ? [{ at: JSON.stringify(s.path), url: s.url, key: typedKey(s.value) }] : []))
    const was = typedIn(before)
    if (was.length === 0) return false
    const own = new Map(typedIn(after).map(s => [s.at, s]))
    const had = new Set(valuesIn(before).map(v => v.join()))
    return valuesIn(after).some(([at, value]) =>
        was.some(({ key }) => {
            // a short one can be a part of any text
            if (key.length < 16 ? value.trim() !== key : !value.includes(key)) return false
            const now = own.get(at)
            return now?.key === key ? !was.some(w => w.key === key && w.url === now.url) : !had.has([at, value].join())
        }),
    )
}
