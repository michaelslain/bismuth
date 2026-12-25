// core/src/theme/textSize.ts
// `appearance.textSize` moves every text size together, in percent. A size in LINKED_SIZES follows it
// while the file holds no value for it; one the person wrote keeps its own number. Pure: the settings
// feed, the CLI's export and the settings editor's own readout all resolve sizes here.
import { DEFAULTS, SETTINGS_SCHEMA } from '../schema/settingsSchema'
import type { Schema, SchemaEntry } from '../schema/types'

/** The keys of `appearance` that follow `textSize`. */
export const LINKED_SIZES = ['editorFontSize', 'uiFontSize'] as const
export type LinkedSize = (typeof LINKED_SIZES)[number]

export const isLinkedSize = (key: string): key is LinkedSize =>
    (LINKED_SIZES as readonly string[]).includes(key)

const FIELDS = (SETTINGS_SCHEMA.appearance!.type as { fields: Schema }).fields
const BASE = DEFAULTS.appearance as unknown as Record<string, number>

const inRange = (e: SchemaEntry, v: unknown): v is number =>
    typeof v === 'number' && v >= (e.min ?? -Infinity) && v <= (e.max ?? Infinity)

/** The size `key` has at `percent`, to a tenth of a pixel, inside its own range. */
export function linkedSize(key: LinkedSize, percent: number): number {
    const e = FIELDS[key]!
    const px = Math.round((BASE[key]! * percent) / 10) / 10
    return Math.min(e.max ?? px, Math.max(e.min ?? px, px))
}

/** The `textSize` at which `key` measures `px`, inside `textSize`'s range. */
export function percentFor(key: LinkedSize, px: number): number {
    const e = FIELDS.textSize!
    const pct = Math.round((px / BASE[key]!) * 1000) / 10
    return Math.min(e.max!, Math.max(e.min!, pct))
}

/** The text size percent a file's `appearance` section asks for; 100 when it has no valid one. */
export function textSizeOf(raw: unknown): number {
    const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).textSize : undefined
    return inRange(FIELDS.textSize!, v) ? v : 100
}

/** Write into `merged` the sizes that follow `textSize`: those `raw` (the file's own `appearance`
 *  section) holds no valid value for. */
export function followTextSize(raw: unknown, merged: Record<string, unknown>): void {
    const own = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const percent = textSizeOf(raw)
    for (const key of LINKED_SIZES)
        if (!inRange(FIELDS[key]!, own[key])) merged[key] = linkedSize(key, percent)
}

/** What `percent` multiplies the app's other text by: as much as the interface text can grow, so a
 *  dialog never outgrows the tabs beside it. */
export const textScale = (percent: number): number =>
    linkedSize('uiFontSize', percent) / linkedSize('uiFontSize', 100)

/** The height in px of a row (`--row-h`) at `percent`: a row grows with the text inside it. Whole pixels,
 *  or the hairlines between rows blur. */
export const rowPx = (percent: number): number => Math.round(18 * textScale(percent))
