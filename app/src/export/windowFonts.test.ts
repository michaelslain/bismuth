import { expect, test } from 'bun:test'
import { usedFonts } from './windowFonts'

const face = (family: string, over: Partial<FontFace> = {}) =>
    ({ family, style: 'normal', weight: '400', status: 'loaded', ...over }) as FontFace

test('usedFonts names each face the document loaded, once', () => {
    expect(
        usedFonts([
            face('"IBM Plex Serif"'),
            face('IBM Plex Serif'), // the same face in another script's file
            face('IBM Plex Serif', { style: 'italic', weight: '700' }),
            face('Libron', { status: 'unloaded' }),
        ]),
    ).toEqual(['normal 400 16px "IBM Plex Serif"', 'italic 700 16px "IBM Plex Serif"'])
})

test('usedFonts asks a variable face for one weight', () => {
    expect(usedFonts([face('Lora Variable', { weight: '400 700' })])).toEqual(['normal 400 16px "Lora Variable"'])
})
