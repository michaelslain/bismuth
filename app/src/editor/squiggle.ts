// app/src/editor/squiggle.ts
// The wavy line under a mark, one drawing for every surface: the editors' lint theme, the rich-text
// field and the plain inputs. The colour says what is wrong, not how badly.

/** Spelling is red, grammar and style blue, a property's value purple. */
export type SquiggleKind = 'spelling' | 'grammar' | 'property'

const INK: Record<SquiggleKind, string> = {
    spelling: '%23ff9ea0',
    grammar: '%238fb4ff',
    property: '%23b89cff',
}

/** How tall the line is, in px. */
export const SQUIGGLE_H = 4
const WAVE_W = 8

const wave = (kind: SquiggleKind) =>
    `<path d="M0 3 Q2 1 4 3 T8 3" fill="none" stroke="${INK[kind]}" stroke-width="1.1"/>`

const image = (width: number, height: number, body: string) =>
    `url('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>')`

/** The `background` of an element that wraps the marked text. */
export const squiggleBackground = (kind: SquiggleKind): string =>
    `${image(WAVE_W, SQUIGGLE_H, wave(kind))} left bottom repeat-x`

/** One stretch of a line: its left end, its top and its length, in px. */
export type SquiggleLine = { x: number; y: number; width: number; kind: SquiggleKind }

/** A picture of the lines alone, `width` by `height` px, for text no element can be put around (an
 *  input's). */
export function squiggleImage(lines: SquiggleLine[], width: number, height: number): string {
    const px = (n: number) => Math.round(n * 100) / 100
    const kinds = [...new Set(lines.map(l => l.kind))]
    const waves = kinds
        .map(k => `<pattern id="${k}" width="${WAVE_W}" height="${SQUIGGLE_H}" patternUnits="userSpaceOnUse">${wave(k)}</pattern>`)
        .join('')
    const drawn = lines
        .map(
            l =>
                `<svg x="${px(l.x)}" y="${px(l.y)}" width="${px(l.width)}" height="${SQUIGGLE_H}"><rect width="${px(l.width)}" height="${SQUIGGLE_H}" fill="url(%23${l.kind})"/></svg>`,
        )
        .join('')
    return image(Math.ceil(width), Math.ceil(height), `<defs>${waves}</defs>${drawn}`)
}
