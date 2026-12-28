import { describe, expect, it } from 'bun:test'
import { parse } from 'yaml'
import {
    locateSetting,
    removeSettingEdit,
    setSettingEdit,
    settingLineIds,
    type TextEdit,
} from '../../src/schema/settingsText'

const apply = (text: string, e: TextEdit | null) => (e ? text.slice(0, e.from) + e.insert + text.slice(e.to) : text)
const set = (text: string, id: string, value: unknown, before: string[] = []) =>
    apply(text, setSettingEdit(text, id.split('.'), value, before.map(b => b.split('.'))))
const drop = (text: string, id: string) => apply(text, removeSettingEdit(text, id.split('.')))

const FILE = `# mine
appearance:
  sidebarWidth: 266 # wide
  tokens:
    sp-3: 10px
toolbar:
  - command: create-menu
    icon: "a # b"
homePage: ''
`

describe('setSettingEdit', () => {
    it('replaces only the value, keeping the comment beside it', () => {
        expect(set(FILE, 'appearance.sidebarWidth', 300)).toBe(FILE.replace('266', '300'))
    })
    it('adds a line at the end of its section', () => {
        expect(set(FILE, 'appearance.textSize', 110)).toBe(FILE.replace('    sp-3: 10px\n', '    sp-3: 10px\n  textSize: 110\n'))
    })
    it('adds a line above the sibling it was shown above', () => {
        expect(set(FILE, 'appearance.textSize', 110, ['appearance.sidebarWidth'])).toContain(
            'appearance:\n  textSize: 110\n  sidebarWidth: 266 # wide\n',
        )
    })
    it('adds the section when the file lacks it', () => {
        expect(set(FILE, 'editor.lineHeight', 1.4)).toBe(`${FILE}editor:\n  lineHeight: 1.4\n`.replace(/\n$/, '\n'))
    })
    it('writes a file that is empty, and one that is only a comment', () => {
        expect(set('', 'appearance.textSize', 90)).toBe('appearance:\n  textSize: 90\n')
        expect(parse(set('# hi\n', 'appearance.textSize', 90))).toEqual({ appearance: { textSize: 90 } })
    })
    it('fills in a key with no value yet, and a section with no lines yet', () => {
        expect(set('appearance:\n  theme:\n', 'appearance.theme', 'ink')).toBe('appearance:\n  theme: ink\n')
        expect(set('appearance:\neditor:\n  lineHeight: 1\n', 'appearance.theme', 'ink')).toBe(
            'appearance:\n  theme: ink\neditor:\n  lineHeight: 1\n',
        )
    })
    it('follows the indent the file uses', () => {
        expect(set('appearance:\n    theme: ink\n', 'appearance.textSize', 90)).toBe(
            'appearance:\n    theme: ink\n    textSize: 90\n',
        )
    })
    it('replaces a quoted value holding a # whole', () => {
        expect(set('a:\n  b: "x # y" # c\n', 'a.b', 'z')).toBe('a:\n  b: z # c\n')
    })
    it('edits a section written on one line', () => {
        expect(parse(set('appearance: { theme: ink }\n', 'appearance.textSize', 90))).toEqual({
            appearance: { theme: 'ink', textSize: 90 },
        })
    })
    it('keeps a new line clear of the comment written above a sibling', () => {
        expect(set('appearance:\n  # bigger here\n  uiFontSize: 13\n', 'appearance.textSize', 105, ['appearance.uiFontSize'])).toBe(
            'appearance:\n  textSize: 105\n  # bigger here\n  uiFontSize: 13\n',
        )
    })
    it('writes inside braces without touching the rest', () => {
        expect(set('a: { b: 1, c: 2 } # x\nd:\n    e:   1\n', 'a.b', 5)).toBe('a: { b: 5, c: 2 } # x\nd:\n    e:   1\n')
        expect(set('{ "a": { "b": 1 } }\n', 'd.e', 2)).toBe('{ "a": { "b": 1 }, d: { e: 2 } }\n')
        expect(set('a: null\n', 'a.b', 1)).toBe('a: { b: 1 }\n')
    })
    it('never writes over a word where a section should be, or a value another setting points at', () => {
        expect(setSettingEdit('a: dark\n', ['a', 'b'], 1)).toBeNull()
        expect(setSettingEdit('a:\n  b: &s 14\n  c: *s\n', ['a', 'b'], 1)).toBeNull()
    })
    it('leaves a file that does not parse alone', () => {
        expect(setSettingEdit('a: [', ['a'], 1)).toBeNull()
    })
})

describe('removeSettingEdit', () => {
    it('takes one line out', () => {
        expect(drop(FILE, 'appearance.sidebarWidth')).toBe(FILE.replace('  sidebarWidth: 266 # wide\n', ''))
    })
    it('takes the section too when that was its last line', () => {
        expect(drop('editor:\n  lineHeight: 1\nhomePage: x\n', 'editor.lineHeight')).toBe('homePage: x\n')
        expect(drop('editor:\n  lineHeight: 1\n', 'editor.lineHeight')).toBe('')
    })
    it('keeps the header while a comment is left with it', () => {
        const kept = 'appearance:\n  # uiFontSize: 12\n\nhomePage: x\n'
        expect(drop(kept.replace('\n  #', '\n  editorFontSize: 15\n  #'), 'appearance.editorFontSize')).toBe(kept)
        expect(drop('# looks\nappearance:\n  editorFontSize: 15\n', 'appearance.editorFontSize')).toBe('# looks\nappearance:\n')
    })
    it('keeps the comments written between braces', () => {
        expect(drop('a: {\n  b: 1,\n  # about c\n  c: 2\n}\n', 'a.b')).toBe('a: {\n  # about c\n  c: 2\n}\n')
        expect(set('a: {\n  # b: 1\n}\n', 'a.c', 2)).toBe('a: {\n  # b: 1\n  c: 2\n}\n')
    })
    it('takes out a value written on the next line, and one inside braces', () => {
        expect(drop('a:\n  b:\n    14\n  c: 1\n', 'a.b')).toBe('a:\n  c: 1\n')
        expect(drop('a: { b: 1, c: 2 }\n', 'a.b')).toBe('a: { c: 2 }\n')
        expect(drop('a: { b: 1, c: 2 }\n', 'a.c')).toBe('a: { b: 1 }\n')
    })
    it('does nothing for a setting the file does not hold', () => {
        expect(removeSettingEdit(FILE, ['editor', 'lineHeight'])).toBeNull()
    })
})

describe('settingLineIds', () => {
    it('names each line, and none of a list or a comment', () => {
        expect(settingLineIds(FILE)).toEqual([
            null,
            'appearance',
            'appearance.sidebarWidth',
            'appearance.tokens',
            'appearance.tokens.sp-3',
            'toolbar',
            null,
            null,
            'homePage',
            null,
        ])
    })
    it('picks up again after a list flush with its key', () => {
        expect(settingLineIds('toolbar:\n- command: a\n  icon: b\nhomePage: x')).toEqual(['toolbar', null, null, 'homePage'])
    })
})

it('locateSetting has no spot inside a one-line section', () => {
    expect(locateSetting('appearance: { theme: ink }', ['appearance', 'theme'])).toBeNull()
})

// Every way a person writes a file by hand: an edit changes its own setting and nothing else, or is refused.
describe('hand-written files', () => {
    const SHAPES: Record<string, string> = {
        empty: '',
        comment: '# only a comment\n',
        'four spaces': '# top\n\nappearance:\n    # the size\n    editorFontSize: 14\n\n\n    uiFontSize: 12\n\neditor:\n    lineHeight:   1.3 # keep\n',
        'tab before the value': 'appearance:\n  editorFontSize:\t14\n  uiFontSize:\t12\neditor:\n  lineHeight:\t1.3\n',
        'tab before the comment': 'appearance:\n  theme: ink\n  uiFontSize: 14\t# laptop\n',
        'a section in braces': '# c1\nappearance: { theme: ink, editorFontSize: 14 } # c2\n\n\neditor:\n    lineHeight:   1.3\n',
        'braces over lines': 'appearance: {\n  theme: ink, # c1\n  editorFontSize: 14\n}\neditor:\n  lineHeight: 1.3\n',
        'a comment line in braces': 'appearance: {\n  editorFontSize: 14,\n  # about the ui size\n  uiFontSize: 12 # end\n}\n',
        'only a comment in braces': 'appearance: {\n  # theme: ink\n}\neditor: { # mine\n}\n',
        'the file in braces': '{ "appearance": { "editorFontSize": 14 }, "editor": { "lineHeight": 1.3 } }\n',
        'quoted keys': '"appearance":\n  "editorFontSize": 14\n\'editor\':\n  \'lineHeight\': 1.3\n',
        'null sections': 'appearance: null\neditor: ~\n',
        'empty sections': 'appearance:\neditor:\n  # nothing yet\n',
        'a word for a section': 'appearance: dark\n',
        'an anchor': 'appearance:\n  editorFontSize: &s 14\n  uiFontSize: *s\n',
        'an anchored section': 'appearance: &a\n  editorFontSize: 14\neditor:\n  lineHeight: 1.3\n',
        'document marks': '---\nappearance:\n  editorFontSize: 14\n...\n',
        'a block of text at the end': 'appearance:\n  editorFontSize: 14\nstatusBar:\n  - run: |\n      date\n      # utc\n',
        'a block of text in a section': 'appearance:\n  uiFont: |\n    one\n    # two\neditor:\n  lineHeight: 1.3\n',
        indented: '  appearance:\n    editorFontSize: 14\n  editor:\n    lineHeight: 1.3\n',
        'no last line break': 'appearance:\n  editorFontSize: 14',
        'a value on the next line': 'appearance:\n  editorFontSize:\n    14\n',
        'a space before the colon': 'appearance :\n  editorFontSize : 14\n',
        'a quote over two lines': 'appearance:\n  uiFont: "Li\n    bron"\n  editorFontSize: 14\n',
        'does not parse': 'appearance:\n  editorFontSize: 14\nedi\n',
        'a section twice': 'appearance:\n  a: 1\nappearance:\n  b: 2\n',
    }
    const SETTINGS: [string, unknown][] = [
        ['appearance.editorFontSize', 15.5],
        ['appearance.textSize', 105],
        ['appearance.tokens.sp-3', '10px'],
        ['editor.lineHeight', 1.4],
        ['editor.spellcheck', false],
        ['daemon.recall.chats', false],
        ['folderIcons', {}],
        ['homePage', 'a: b # c'],
    ]
    const at = (o: unknown, path: string[]) =>
        path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o)
    const others = (text: string, path: string[]) => {
        const file = (parse(text) ?? {}) as Record<string, unknown>
        const all: string[] = []
        const walk = (v: unknown, p: string[]) => {
            if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, [...p, k])
            else if (v !== null && p.join('.') !== path.join('.')) all.push(`${p.join('.')}=${JSON.stringify(v)}`)
        }
        walk(file, [])
        return all.sort()
    }
    const comments = (text: string) => text.match(/(?<=^|\s)#.*/gm) ?? []

    for (const [name, text] of Object.entries(SHAPES))
        it(name, () => {
            for (const [id, value] of SETTINGS) {
                const path = id.split('.')
                const written = setSettingEdit(text, path, value)
                if (written) {
                    const out = apply(text, written)
                    expect(at(parse(out), path)).toEqual(value)
                    expect(others(out, path)).toEqual(others(text, path))
                    for (const c of comments(text)) expect(out).toContain(c)
                }
                const removed = removeSettingEdit(text, path)
                if (removed) {
                    const out = apply(text, removed)
                    expect(at(parse(out), path)).toBeUndefined()
                    expect(others(out, path)).toEqual(others(text, path))
                }
            }
        })
    it('refuses only what it cannot write', () => {
        const refused = Object.entries(SHAPES).filter(([, t]) => !setSettingEdit(t, ['appearance', 'editorFontSize'], 15.5))
        expect(refused.map(([name]) => name)).toEqual(['a word for a section', 'an anchor', 'does not parse', 'a section twice'])
    })
})

describe('removeSettingEdit on a value of several lines', () => {
    it('takes a list written under its key, and leaves what follows', () => {
        expect(drop('a:\n  - x\n  - y: 1\n    z: 2\nb: 1\n', 'a')).toBe('b: 1\n')
        expect(drop('a:\n- x\n# about b\nb: 1\n', 'a')).toBe('# about b\nb: 1\n')
        expect(drop('s:\n  a:\n    - |\n      t\n\n      # u\n  b: 1\n', 's.a')).toBe('s:\n  b: 1\n')
    })
    it('takes the header over blank lines', () => {
        expect(drop('s:\n\n  a: 1\nb: 1\n', 's.a')).toBe('b: 1\n')
    })
})
