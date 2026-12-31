import { describe, expect, it } from 'bun:test'
import { findSettings, settingsIndex, TEXT_SIZE_ID } from '../../src/schema/settingsIndex'
import { SETTINGS_SCHEMA } from '../../src/schema/settingsSchema'

const INDEX = settingsIndex(SETTINGS_SCHEMA)
const ids = (q: string) => findSettings(INDEX, q).map(s => s.id)
const byId = (id: string) => INDEX.find(s => s.id === id)!

describe('settingsIndex', () => {
    it('holds each setting once, and no token another setting sets', () => {
        expect(new Set(INDEX.map(s => s.id)).size).toBe(INDEX.length)
        expect(byId('appearance.tokens.fs-ui')).toBeUndefined()
        expect(byId('appearance.tokens.sp-3')?.default).toBe('6px')
    })
    it('gives every number a step inside its range, whole for whole numbers', () => {
        for (const s of INDEX.filter(s => s.kind === 'number')) {
            expect(s.step, s.id).toBeGreaterThan(0)
            if (s.min !== undefined && s.max !== undefined) expect(s.step, s.id).toBeLessThan(s.max - s.min)
        }
        expect(byId('appearance.sidebarWidth').step).toBe(10)
        expect(byId('appearance.textSize').step).toBe(5)
        expect(byId('appearance.editorFontSize').step).toBe(0.5)
        expect(byId('editor.lineHeight').step).toBe(0.05)
    })
})

describe('findSettings', () => {
    it('finds both amounts of transparent mode by the name of the mode', () => {
        for (const q of ['transparent', 'transparent mode'])
            expect(ids(q)).toEqual(['appearance.transparentMode', 'appearance.transparency', 'appearance.transparencyBlur'])
    })
    it('finds a setting by its name, from any section, the shared size first', () => {
        expect(ids('font').slice(0, 3)).toEqual([TEXT_SIZE_ID, 'appearance.editorFontSize', 'appearance.uiFontSize'])
        expect(ids('sidebar')).toContain('layout.sidebarSide')
    })
    it('finds it by a word for what it does', () => {
        expect(ids('bigger')[0]).toBe(TEXT_SIZE_ID)
    })
    it('needs every word to fit, and takes a dotted path', () => {
        expect(ids('editor line')).toContain('editor.lineHeight')
        expect(ids('appearance.theme')[0]).toBe('appearance.theme')
        expect(ids('font zzzz')).toEqual([])
        expect(ids('  ')).toEqual([])
    })

    it('gives every setting a default its own type takes', () => {
        const index = settingsIndex(SETTINGS_SCHEMA)
        expect(index.filter(s => s.default === undefined).map(s => s.id)).toEqual([])
        expect(index.find(s => s.id === 'folderVisibility')!.default).toEqual({})
    })
})
