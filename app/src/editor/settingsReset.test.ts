import { describe, expect, it } from 'bun:test'
import { settingsIndex } from '../../../core/src/schema/settingsIndex'
import { SETTINGS_SCHEMA } from '../../../core/src/schema/settingsSchema'
import { lineReset, settingReset } from './settingsReset'

const BY_ID = new Map(settingsIndex(SETTINGS_SCHEMA).map(s => [s.id, s]))
const at = (text: string, line: number) => lineReset(text, line, BY_ID)
/** `text` after the button on `line` is pressed. */
const press = (text: string, line: number) => {
    const { edit } = at(text, line)!
    return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}
const label = (text: string, line: number) => at(text, line)?.label

describe('lineReset', () => {
    it('takes a section header along with its only setting', () => {
        expect(press('editor:\n  lineHeight: 2\nhomePage: x\n', 1)).toBe('homePage: x\n')
        expect(press('editor:\n\n  lineHeight: 2\n', 2)).toBe('')
    })
    it('takes one line of several', () => {
        expect(press('editor:\n  lineHeight: 2\n  spellcheck: false\n', 1)).toBe('editor:\n  spellcheck: false\n')
    })
    it('takes a trailing comment with its line, and leaves the others', () => {
        const text = 'editor:\n  lineHeight: 2 # mine\n  # about spelling\n  spellcheck: false # keep\n'
        expect(press(text, 1)).toBe('editor:\n  # about spelling\n  spellcheck: false # keep\n')
    })
    it('keeps CRLF line ends', () => {
        const text = 'editor:\r\n  lineHeight: 2\r\n  spellcheck: false\r\n'
        expect(press(text, 1)).toBe('editor:\r\n  spellcheck: false\r\n')
        expect(press('editor:\r\n  lineHeight: 2\r\nhomePage: x\r\n', 1)).toBe('homePage: x\r\n')
    })
    it('takes every line of a list, from the line of its key', () => {
        const text = 'toolbar:\n  - command: create-menu\n\n  # a note inside\n  - command: search\n\n# about home\nhomePage: x\n'
        expect(press(text, 0)).toBe('\n# about home\nhomePage: x\n')
        expect(at(text, 1)).toBeNull()
        expect(press('toolbar:\n- command: search\nhomePage: x\n', 0)).toBe('homePage: x\n')
        expect(label(text, 0)).toBe('back to the default')
    })
    it('offers nothing for an unknown key, a section header, a comment or a blank', () => {
        const text = 'editor:\n  nope: 1\n# c\n\nzzz: 2\n'
        for (let line = 0; line < 6; line++) expect(at(text, line)).toBeNull()
    })
    it('offers nothing for a map of the person’s own keys', () => {
        const text = 'folderIcons:\n  notes: star\nfolderVisibility:\n  private: hidden\n'
        for (let line = 0; line < 4; line++) expect(at(text, line)).toBeNull()
    })
    it('offers nothing in a file that does not parse', () => {
        expect(at('editor:\n  lineHeight: 2\nedi\n', 1)).toBeNull()
    })
    it('says the default as the file writes it, even when the line holds it already', () => {
        expect(label('editor:\n  spellcheck: false\n', 1)).toBe('back to the default, true')
        expect(label('editor:\n  spellcheck: true\n', 1)).toBe('back to the default, true')
    })
    it('says the size textSize gives a size that follows it', () => {
        const text = 'appearance:\n  textSize: 100\n  editorFontSize: 30\n'
        const size = BY_ID.get('appearance.editorFontSize')!
        expect(label(text, 2)).toBe(`back to the default, ${size.default}`)
    })
})

describe('settingReset', () => {
    it('gives a token the value the theme has', () => {
        const token = [...BY_ID.values()].find(s => s.path[1] === 'tokens')!
        const text = `appearance:\n  tokens:\n    ${token.key}: 9px\n`
        expect(settingReset(text, token, () => '4px')?.label).toBe('back to the default, 4px')
    })
    it('is null for a setting the file does not set', () => {
        expect(settingReset('homePage: x\n', BY_ID.get('editor.lineHeight')!)).toBeNull()
    })
})
