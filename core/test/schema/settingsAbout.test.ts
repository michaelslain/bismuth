import { describe, expect, test } from 'bun:test'
import { SETTING_ABOUT, SETTING_ALSO } from '../../src/schema/settingsAbout'
import { settingsIndex } from '../../src/schema/settingsIndex'
import { SETTINGS_SCHEMA } from '../../src/schema/settingsSchema'

const ids = settingsIndex(SETTINGS_SCHEMA).map(s => s.id)
/** Tokens and keybindings have short docs of their own. */
const worded = ids.filter(
    id => !id.startsWith('appearance.tokens.') && !id.startsWith('keybindings.'),
)
/** Words that may open a line with a capital. */
const PROPER = /^(AI|Bismuth|Claude|Codex|Google|Monday|PDF)\b/

const lines = Object.entries(SETTING_ABOUT)
const failing = (bad: (line: string) => boolean) =>
    lines.filter(([, line]) => bad(line)).map(([id]) => id)

describe('settings about lines', () => {
    test('every setting has one', () => {
        expect(worded.length).toBeGreaterThan(100)
        expect(worded.filter(id => !SETTING_ABOUT[id]?.trim())).toEqual([])
    })

    test('none is over 60 characters', () => {
        expect(failing(l => l.length > 60)).toEqual([])
    })

    test('none ends in a full stop', () => {
        expect(failing(l => l.endsWith('.'))).toEqual([])
    })

    test('none starts with a capital, proper nouns aside', () => {
        expect(failing(l => /^\p{Lu}/u.test(l) && !PROPER.test(l))).toEqual([])
    })

    test('none holds an em-dash', () => {
        expect(failing(l => l.includes('\u2014'))).toEqual([])
    })

    test.each([
        ['SETTING_ABOUT', SETTING_ABOUT],
        ['SETTING_ALSO', SETTING_ALSO],
    ])('%s names only settings that exist', (_, map) => {
        const known = new Set(ids)
        expect(Object.keys(map).filter(id => !known.has(id))).toEqual([])
    })
})
