import { test, expect, describe } from 'bun:test'
import { renderAnkiCard } from '../../src/ankiImport/render'
import type { AnkiNotetype } from '../../src/ankiImport/types'

const basic: AnkiNotetype = {
    id: 1,
    name: 'Basic',
    kind: 'standard',
    fields: ['Front', 'Back'],
    templates: [
        {
            name: 'Card 1',
            front: '{{Front}}',
            back: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}',
        },
    ],
}
const reversed: AnkiNotetype = {
    ...basic,
    name: 'Basic (and reversed card)',
    templates: [
        basic.templates[0],
        {
            name: 'Card 2',
            front: '{{Back}}',
            back: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}',
        },
    ],
}
const cloze: AnkiNotetype = {
    id: 2,
    name: 'Cloze',
    kind: 'cloze',
    fields: ['Text', 'Back Extra'],
    templates: [
        {
            name: 'Cloze',
            front: '{{cloze:Text}}',
            back: '{{cloze:Text}}<br>\n{{Back Extra}}',
        },
    ],
}
const note = (fields: string[], tags: string[] = []) => ({
    id: 1,
    notetypeId: 1,
    fields,
    tags,
})
const render = (
    notetype: AnkiNotetype,
    fields: string[],
    ord = 0,
    deck = 'D',
    tags: string[] = [],
) =>
    renderAnkiCard({ notetype, note: note(fields, tags), ord, deck }) as {
        front?: string
        back?: string
        skip?: string
    }

describe('standard cards (shapes taken from Anki 26.11 renders)', () => {
    test('the answer does not repeat the question', () => {
        expect(render(basic, ['hola <b>amigo</b>', 'hello<br>friend'])).toEqual(
            {
                front: 'hola <b>amigo</b>',
                back: 'hello<br>friend',
            },
        )
    })
    test('reversed card uses its own template', () => {
        expect(render(reversed, ['house', 'casa'], 1)).toEqual({
            front: 'casa',
            back: 'house',
        })
    })
    test('a question repeated by fields before the rule goes too', () => {
        const nt: AnkiNotetype = {
            ...basic,
            templates: [
                {
                    name: 'c',
                    front: '<b>{{Front}}</b>',
                    back: '<b>{{Front}}</b><hr id="answer">{{Back}}',
                },
            ],
        }
        expect(render(nt, ['q', 'a'])).toEqual({ front: '<b>q</b>', back: 'a' })
    })
    test('extra content before the rule stays', () => {
        const nt: AnkiNotetype = {
            ...basic,
            templates: [
                {
                    name: 'c',
                    front: '{{Front}}',
                    back: '{{FrontSide}}<br>hint<hr id=answer>{{Back}}',
                },
            ],
        }
        expect(render(nt, ['q', 'a']).back).toBe('<br>hint<hr id=answer>a')
    })
    test('type-in renders nothing on the question side', () => {
        const nt: AnkiNotetype = {
            ...basic,
            templates: [
                {
                    name: 'c',
                    front: '{{Front}}\n\n{{type:Back}}',
                    back: '{{Front}}\n\n<hr id=answer>\n\n{{type:Back}}',
                },
            ],
        }
        expect(render(nt, ['perro', 'dog']).front).toBe('perro')
    })
    test('type-in shows the field on the answer side', () => {
        const nt = (back: string): AnkiNotetype => ({
            ...basic,
            templates: [{ name: 'c', front: '{{Front}}{{type:Back}}', back }],
        })
        expect(
            render(nt('{{Front}}<hr id=answer>{{type:Back}}'), ['perro', 'dog']),
        ).toEqual({ front: 'perro', back: 'dog' })
        expect(
            render(nt('{{FrontSide}}<hr id=answer>{{type:nc:Back}}'), [
                'perro',
                'dog',
            ]).back,
        ).toBe('dog')
        expect(render(nt('{{FrontSide}}'), ['perro', 'dog']).back).toBe('')
    })
})

describe('sections and special fields', () => {
    const t = (front: string): AnkiNotetype => ({
        ...basic,
        templates: [{ name: 'Card 1', front, back: '' }],
    })
    test('conditionals, nested, empty means markup only', () => {
        const nt = t(
            '{{#Front}}F{{#Back}}B{{/Back}}{{^Back}}noB{{/Back}}{{/Front}}{{^Front}}noF{{/Front}}',
        )
        expect(render(nt, ['x', 'y']).front).toBe('FB')
        expect(render(nt, ['x', ' <br> &nbsp;<div></div>']).front).toBe('FnoB')
        expect(
            render(t('{{^Front}}empty{{/Front}}.'), ['<img src=a.png>', ''])
                .front,
        ).toBe('.')
        expect(
            render(t('{{^Front}}empty{{/Front}}.'), ['[sound:a.mp3]', ''])
                .front,
        ).toBe('.')
    })
    test('special fields', () => {
        const nt = t(
            '{{Tags}}|{{Deck}}|{{Subdeck}}|{{Card}}|{{Type}}|{{Front}}',
        )
        expect(
            render(nt, ['f', 'b'], 0, 'Spanish::Verbs', ['a', 'lesson::1'])
                .front,
        ).toBe('a lesson::1|Spanish::Verbs|Verbs|Card 1|Basic|f')
    })
    test('filters chain right to left, unknown pass through, tts is empty', () => {
        expect(
            render(t('{{text:Front}}'), ['<b>a &amp; b</b><br>c', '']).front,
        ).toBe('a &amp; b c')
        expect(render(t('{{weird:Front}}'), ['v', '']).front).toBe('v')
        expect(
            render(t('x{{tts en_US:Front}}y{{Front}}'), ['v', '']).front,
        ).toBe('xyv')
        expect(
            render(t('{{hint:Back}}{{type:Front}}z'), ['v', 'h']).front,
        ).toBe('<i>h</i>z')
        expect(
            render(t('{{text:furigana:Front}}'), ['漢字[かんじ]', '']).front,
        ).toBe('漢字かんじ')
    })
    test('furigana, kanji, kana', () => {
        expect(
            render(t('{{furigana:Front}}'), ['漢字[かんじ]です', '']).front,
        ).toBe('<ruby>漢字<rt>かんじ</rt></ruby>です')
        expect(
            render(t('{{kanji:Front}}|{{kana:Front}}'), ['漢字[かんじ]', ''])
                .front,
        ).toBe('漢字|かんじ')
    })
})

describe('cloze (shapes taken from Anki 26.11 renders)', () => {
    const text = 'The {{c1::mitochondria}} makes {{c2::ATP::molecule}}'
    test('front hides the asked one, back marks it, others show their text', () => {
        expect(render(cloze, [text, 'extra'], 0)).toEqual({
            front: 'The [...] makes ATP',
            back: 'The <b>mitochondria</b> makes ATP<br>\nextra',
        })
        expect(render(cloze, [text, 'extra'], 1)).toEqual({
            front: 'The mitochondria makes [molecule]',
            back: 'The mitochondria makes <b>ATP</b><br>\nextra',
        })
    })
    test('comma ordinals and nesting', () => {
        expect(render(cloze, ['{{c1,2::a}} b', ''], 1).front).toBe('[...] b')
        expect(render(cloze, ['{{c1::a {{c2::b}} c}}', ''], 1).front).toBe(
            'a [...] c',
        )
        expect(render(cloze, ['{{c1::a {{c2::b}} c}}', ''], 0).front).toBe(
            '[...]',
        )
        expect(render(cloze, ['{{c1::a {{c2::b}} c}}', ''], 0).back).toBe(
            '<b>a b c</b><br>',
        )
    })
    test('braces inside math do not close the cloze', () => {
        expect(render(cloze, ['{{c1::\\(x^{2}}\\)}} y', ''], 0)).toEqual({
            front: '[...] y',
            back: '<b>\\(x^{2}}\\)</b> y<br>',
        })
    })
    test('a cloze inside math keeps the math valid', () => {
        expect(render(cloze, ['\\(a = {{c1::b}} + c\\)', ''], 0)).toEqual({
            front: '\\(a = \\text{[...]} + c\\)',
            back: '\\(a = b + c\\)<br>',
        })
        expect(render(cloze, ['\\(a = {{c1::b::hint}}\\)', ''], 0).front).toBe(
            '\\(a = \\text{[hint]}\\)',
        )
    })
    test('no deletion for this number is an empty front', () => {
        expect(render(cloze, [text, ''], 4)).toEqual({ skip: 'empty front' })
    })
})

describe('skips', () => {
    test('image occlusion', () => {
        expect(
            render(cloze, ['{{c1::image-occlusion:rect:left=1:top=2}}', '']),
        ).toEqual({
            skip: 'image occlusion',
        })
        expect(render({ ...cloze, name: 'Image Occlusion' }, ['', ''])).toEqual(
            { skip: 'image occlusion' },
        )
    })
    test('empty front and missing template', () => {
        expect(render(basic, ['<br>', 'b'])).toEqual({ skip: 'empty front' })
        expect(render(basic, ['a', 'b'], 3)).toEqual({
            skip: 'missing template',
        })
    })
    test('an unclosed tag with 100000 spaces finishes', () => {
        const nt: AnkiNotetype = {
            ...basic,
            templates: [
                {
                    name: 'Card 1',
                    front: '{{Front}}{{' + ' '.repeat(100000),
                    back: '{{Back}}',
                },
            ],
        }
        const t = performance.now()
        const out = render(nt, ['a', 'b'])
        expect(performance.now() - t).toBeLessThan(2000)
        expect('front' in out).toBe(true)
    })
    test('furigana on 50000 unclosed brackets finishes', () => {
        const nt: AnkiNotetype = {
            ...basic,
            templates: [
                { name: 'Card 1', front: '{{furigana:Front}}', back: '{{Back}}' },
            ],
        }
        const t = performance.now()
        render(nt, ['a['.repeat(50000), 'b'])
        expect(performance.now() - t).toBeLessThan(2000)
    })
    test('section and variable tags still parse with inner spaces', () => {
        const nt: AnkiNotetype = {
            ...basic,
            templates: [
                {
                    name: 'Card 1',
                    front: '{{# Front }}[{{ Front }}]{{/ Front }}',
                    back: '{{Back}}',
                },
            ],
        }
        expect(render(nt, ['a', 'b'])).toEqual({ front: '[a]', back: 'b' })
    })
})
