import { describe, expect, it } from 'bun:test'
import { findSettings, settingsIndex, type Setting } from '../../../core/src/schema/settingsIndex'
import { SETTINGS_SCHEMA } from '../../../core/src/schema/settingsSchema'
import { parseSettingsText, type TextEdit } from '../../../core/src/schema/settingsText'
import { planFind } from './settingsFindPlan'
import { chooseEdit, choicesOf, nudgeEdit, nudgeValue, settingValue, toggleLinkEdit } from './settingsNudge'

const INDEX = settingsIndex(SETTINGS_SCHEMA)
const S = (id: string): Setting => INDEX.find(s => s.id === id)!
const apply = (t: string, e: TextEdit | null) => (e ? t.slice(0, e.from) + e.insert + t.slice(e.to) : t)
const value = (t: string, id: string) => settingValue(parseSettingsText(t)!, S(id))

const FILE = `toolbar:
  - command: create-menu
appearance:
  sidebarWidth: 266
  proseFont: Lora
editor:
  spellcheck: true
`

describe('planFind', () => {
    const plan = planFind(FILE, findSettings(INDEX, 'font'))
    it('marks the lines that hold a match, and draws the others beside them', () => {
        expect(plan.found.map(f => [f.line, f.setting.id])).toEqual([[4, 'appearance.proseFont']])
        expect(FILE.slice(plan.found[0]!.from, plan.found[0]!.to)).toBe('Lora')
        expect(plan.unset[0]).toMatchObject({ line: 4, above: true, heads: [], indent: 2 })
    })
    it('lists them in the order they show', () => {
        const ids = plan.order.map(s => s.id)
        expect(ids[0]).toBe('appearance.textSize')
        expect(ids.indexOf('appearance.editorFontSize')).toBeLessThan(ids.indexOf('appearance.proseFont'))
        expect(ids).toHaveLength(findSettings(INDEX, 'font').length)
    })
    it('fades every line but the matches and the sections holding them', () => {
        expect(plan.rest).toEqual([0, 1, 3, 5, 6, 7])
    })
    it('keeps a matching list whole', () => {
        expect(planFind(FILE, [S('toolbar')]).rest).not.toContain(1)
    })
    it('names the sections an empty file lacks', () => {
        expect(planFind('', [S('editor.lineHeight')]).unset).toEqual([
            { line: -1, above: false, heads: ['editor'], indent: 0, items: [S('editor.lineHeight')] },
        ])
    })
    it('shows a header the file lacks once', () => {
        const hits = ['daemon.recall.chats', 'chat.provider', 'daemon.enabled'].map(S)
        expect(planFind('', hits).unset.map(u => [u.heads, u.indent, u.items.map(s => s.key)])).toEqual([
            [['daemon'], 0, ['enabled']],
            [['recall'], 2, ['chats']],
            [['chat'], 0, ['provider']],
        ])
    })
    it('puts a match below a section written on one line', () => {
        expect(planFind('a: 1\nappearance: { theme: ink }\n', [S('appearance.theme')]).unset[0]).toMatchObject({
            line: 1,
            above: false,
            heads: [],
        })
    })
})

describe('nudging', () => {
    it('steps a number onto its grid, inside its range', () => {
        expect(nudgeValue(S('appearance.sidebarWidth'), 266, 1)).toBe(270)
        expect(nudgeValue(S('appearance.sidebarWidth'), 266, -1)).toBe(260)
        expect(nudgeValue(S('appearance.sidebarWidth'), 600, 1)).toBe(600)
        expect(nudgeValue(S('editor.lineHeight'), 1.25, 1)).toBe(1.3)
    })
    it('leaves a choice to its list', () => {
        expect(nudgeEdit(FILE, S('appearance.proseFont'), 1, INDEX)).toBeNull()
    })
    it('moves every size that follows textSize, whichever one is changed', () => {
        const next = apply(FILE, nudgeEdit(FILE, S('appearance.editorFontSize'), 1, INDEX))
        expect(value(next, 'appearance.editorFontSize')).toBe(14)
        expect(value(next, 'appearance.uiFontSize')).toBe(11.9)
        expect(next).toContain('textSize: 103.7')
        expect(next).not.toContain('FontSize')
    })
    it('does nothing at the end of a range, so the other sizes stay too', () => {
        const big = 'appearance:\n  textSize: 150\n'
        expect(value(big, 'appearance.uiFontSize')).toBe(16)
        expect(nudgeEdit(big, S('appearance.uiFontSize'), 1, INDEX)).toBeNull()
    })
    it('leaves a file that does not parse alone', () => {
        expect(nudgeEdit('a: [', S('appearance.textSize'), 1, INDEX)).toBeNull()
    })
})

describe('choosing', () => {
    it('writes an unset setting where it showed', () => {
        const order = planFind(FILE, findSettings(INDEX, 'font')).order
        expect(apply(FILE, chooseEdit(FILE, S('appearance.uiFont'), 'Monaspace Neon', order))).toContain(
            '  sidebarWidth: 266\n  uiFont: Monaspace Neon\n  proseFont: Lora\n',
        )
    })
    it('writes a switch as true or false, not as words', () => {
        expect(choicesOf(S('editor.spellcheck'))).toEqual([true, false])
        expect(value(apply('', chooseEdit('', S('editor.spellcheck'), 'false')), 'editor.spellcheck')).toBe(false)
    })
    it('writes nothing for the value it has, or for one it cannot take', () => {
        expect(chooseEdit(FILE, S('appearance.proseFont'), 'Lora')).toBeNull()
        expect(chooseEdit(FILE, S('appearance.proseFont'), 'Comic Sans')).toBeNull()
        expect(chooseEdit('a: [', S('appearance.proseFont'), 'Lora')).toBeNull()
    })
})

describe('linking', () => {
    const start = 'appearance:\n  textSize: 120\n'
    it('unlinks a size at the size it has, then moves it alone', () => {
        const own = apply(start, toggleLinkEdit(start, S('appearance.editorFontSize')))
        expect(own).toBe('appearance:\n  textSize: 120\n  editorFontSize: 16.2\n')
        const moved = apply(own, nudgeEdit(own, S('appearance.editorFontSize'), 1, INDEX))
        expect(value(moved, 'appearance.editorFontSize')).toBe(16.5)
        expect(value(moved, 'appearance.uiFontSize')).toBe(13.8)
    })
    it('links it again by taking its line out', () => {
        const own = 'appearance:\n  textSize: 120\n  editorFontSize: 20\n'
        expect(apply(own, toggleLinkEdit(own, S('appearance.editorFontSize')))).toBe(start)
    })
})
