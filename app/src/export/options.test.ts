// app/src/export/options.test.ts
import { test, expect, describe } from 'bun:test'
import {
    defaultExportOptions,
    defaultModeForView,
    DEFAULT_PDF_FONT_SIZE,
    PDF_FONT_SIZES,
} from './options'

describe('defaultExportOptions', () => {
    test('PDF body font size defaults to 12pt', () => {
        expect(DEFAULT_PDF_FONT_SIZE).toBe(12)
        expect(defaultExportOptions().pdfFontSize).toBe(12)
    })

    test('markdown syntax markers are off by default (clean formatting)', () => {
        expect(defaultExportOptions().showMarkdownSyntax).toBe(false)
    })
})

describe('PDF_FONT_SIZES', () => {
    test('includes the 12pt default and is sorted ascending', () => {
        expect(PDF_FONT_SIZES).toContain(DEFAULT_PDF_FONT_SIZE)
        const sorted = [...PDF_FONT_SIZES].sort((a, b) => a - b)
        expect([...PDF_FONT_SIZES]).toEqual(sorted)
    })
})

// Sanity that the existing helpers still behave (kept colocated with the option defaults).
describe('view-mode helpers', () => {
    test('visual kinds default to visual, others to data', () => {
        expect(defaultModeForView('calendar')).toBe('visual')
        expect(defaultModeForView('table')).toBe('data')
    })
})
