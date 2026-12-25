import { describe, expect, it } from 'bun:test'
import { serializeSettingsFromText } from '../src/settingsSerialize'
import { linkedSize, percentFor } from '../src/theme/textSize'

const sizes = (text: string) => {
    const a = serializeSettingsFromText(text, []).appearance as Record<string, number>
    return [a.editorFontSize, a.uiFontSize]
}

describe('appearance.textSize', () => {
    it('leaves the default sizes alone at 100', () => {
        expect(sizes('')).toEqual([13.5, 11.5])
    })
    it('moves both sizes', () => {
        expect(sizes('appearance:\n  textSize: 120\n')).toEqual([16.2, 13.8])
    })
    it('leaves a size the file holds alone', () => {
        expect(sizes('appearance:\n  textSize: 120\n  editorFontSize: 13.5\n')).toEqual([13.5, 13.8])
    })
    it('follows when the size in the file is not a valid one', () => {
        expect(sizes('appearance:\n  textSize: 120\n  editorFontSize: big\n')).toEqual([16.2, 13.8])
    })
    it('keeps each size in its own range, and ignores a textSize out of range', () => {
        expect(sizes('appearance:\n  textSize: 200\n')).toEqual([27, 16])
        expect(sizes('appearance:\n  textSize: 900\n')).toEqual([13.5, 11.5])
    })
    it('turns a size back into the percent that gives it', () => {
        for (const px of [11, 14, 18.5, 27]) expect(linkedSize('editorFontSize', percentFor('editorFontSize', px))).toBe(px)
    })
})
