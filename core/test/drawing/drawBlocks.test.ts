import { describe, expect, test } from 'bun:test'
import {
    drawFenceKind,
    scanDrawBlocks,
    writeDrawBlock,
    insertDrawBlock,
} from '../../src/drawing/drawBlocks'
import { closeDrawings, scanNoteInk } from '../../src/drawing/noteInk'
import { encodeStrokes } from '../../src/drawing/inkCodec'
import type { Stroke } from '../../src/drawing/model'

const strokes: Stroke[] = [{ t: 'pen', c: 'fg', w: 5, pts: [1, 2, 180, 3, 4, 180] }]
const payload = encodeStrokes(strokes)

// A fence's MODE is its info string, never its surroundings: ```draw is attached, ```draw block
// is standalone. The blank line in `standalone` below is now incidental formatting — the marker
// is what decides, and the tests below pin that a blank line changes nothing.
const attached = `Some paragraph.\n\`\`\`draw\n${payload}\n\`\`\`\n\nAfter.\n`
const standalone = `Some paragraph.\n\n\`\`\`draw block\n${payload}\n\`\`\`\n\nAfter.\n`

describe('scanDrawBlocks', () => {
    test('finds a fence and decodes its strokes', () => {
        const [b] = scanDrawBlocks(attached)
        expect(b.strokes).toEqual(strokes)
    })

    test('marks a fence directly under text as attached to that line', () => {
        const [b] = scanDrawBlocks(attached)
        expect(b.attachedToLine).toBe(1)
    })

    test('marks a ```draw block fence standalone', () => {
        const [b] = scanDrawBlocks(standalone)
        expect(b.standalone).toBe(true)
        expect(b.attachedToLine).toBeNull()
    })

    // THE WHOLE POINT OF THE MARKER. A blank line above a fence used to be the only thing that
    // decided its mode, so pressing Enter once at the end of an annotated paragraph detached its
    // annotation and threw it 78px down the page into a newly reserved box. The mode now travels
    // in the fence, and a blank line decides nothing.
    test('a blank line above a ```draw fence does NOT make it standalone', () => {
        const spaced = `Some paragraph.\n\n\`\`\`draw\n${payload}\n\`\`\`\n\nAfter.\n`
        const [b] = scanDrawBlocks(spaced)
        expect(b.standalone).toBe(false)
        // …and it still knows which block it belongs to, across the blank line.
        expect(b.attachedToLine).toBe(1)
    })

    test('attachedToLine skips any number of blank lines above the fence', () => {
        const spaced = `Some paragraph.\n\n\n\n\`\`\`draw\n${payload}\n\`\`\`\n`
        expect(scanDrawBlocks(spaced)[0].attachedToLine).toBe(1)
    })

    test('an attached fence with nothing above it has no block to attach to', () => {
        const doc = `\`\`\`draw\n${payload}\n\`\`\`\n\nAfter.\n`
        const [b] = scanDrawBlocks(doc)
        expect(b.standalone).toBe(false)
        expect(b.attachedToLine).toBeNull()
    })

    test('an unrecognised draw-ish info string is an ordinary code fence', () => {
        expect(drawFenceKind('draw')).toBe('attached')
        expect(drawFenceKind('draw block')).toBe('standalone')
        expect(drawFenceKind('  draw   block ')).toBe('standalone')
        expect(drawFenceKind('drawing')).toBeNull()
        expect(drawFenceKind('draw blocks')).toBeNull()
        expect(
            scanDrawBlocks(`\`\`\`drawing\n${payload}\n\`\`\`\n`),
        ).toEqual([])
    })

    test('ignores a fence that is not a draw fence', () => {
        expect(scanDrawBlocks('```ts\nconst x = 1\n```\n')).toEqual([])
    })

    test('finds several fences in one document', () => {
        expect(scanDrawBlocks(attached + standalone)).toHaveLength(2)
    })

    test('reports fromLine/toLine as the 1-based inclusive fence range', () => {
        const [b] = scanDrawBlocks(attached)
        // line 1: "Some paragraph.", line 2: "```draw", line 3: payload, line 4: "```"
        expect(b.fromLine).toBe(2)
        expect(b.toLine).toBe(4)
    })

    // The plan's own test here only asserted `not.toThrow()`, which would pass even if the
    // function silently swallowed the fence and returned []. Strengthened to assert the fence
    // is actually found and its strokes decoded, since "survives" should mean "recovers usable
    // data", not merely "doesn't crash".
    test('survives an unterminated fence without throwing, and still recovers it', () => {
        const doc = 'Some paragraph.\n```draw\n' + payload + '\n'
        let result: ReturnType<typeof scanDrawBlocks> = []
        expect(() => {
            result = scanDrawBlocks(doc)
        }).not.toThrow()
        expect(result).toHaveLength(1)
        expect(result[0].strokes).toEqual(strokes)
        // the fence runs to the end of the document since it never closes
        expect(result[0].toLine).toBe(doc.split('\n').length)
    })

    // Not in the plan's test list. The plan's implementation notes explicitly require that a
    // corrupt base64 payload yields `strokes: []` for that one block rather than throwing and
    // aborting the whole scan — otherwise one bad blob makes an entire note unreadable. This is
    // load-bearing for user data and was previously untested.
    test('a corrupt payload decodes to an empty stroke list instead of throwing', () => {
        const corrupt = `Some paragraph.\n\`\`\`draw\nnot-valid-base64!!!\n\`\`\`\n\nAfter.\n`
        let result: ReturnType<typeof scanDrawBlocks> = []
        expect(() => {
            result = scanDrawBlocks(corrupt)
        }).not.toThrow()
        expect(result).toHaveLength(1)
        expect(result[0].strokes).toEqual([])
    })

    // A second corruption shape: syntactically valid base64 that decodes to bytes too short /
    // structurally wrong for the codec (decodeStrokes throws "drawing payload too short" or an
    // unknown-version error). Same contract should hold.
    test('a structurally invalid payload also decodes to an empty stroke list', () => {
        const corrupt = `Some paragraph.\n\`\`\`draw\nQQ==\n\`\`\`\n\nAfter.\n`
        const result = scanDrawBlocks(corrupt)
        expect(result).toHaveLength(1)
        expect(result[0].strokes).toEqual([])
    })

    // Fix round, item 1 (BLOCKING). A draw-shaped fence nested inside a WIDER outer fence
    // (opened with 4+ backticks, per CommonMark) is legal markdown that never actually opens a
    // draw fence — it is quoted example text. The naive line-by-line scanner treated every
    // ```draw-looking line as live, which would let the editor rewrite content inside a user's
    // code sample. A note documenting this very feature is the obvious way to hit it.
    test('a draw fence nested inside a wider backtick fence is not detected', () => {
        const doc =
            'Some paragraph.\n\n' +
            '````markdown\n' +
            'Example:\n' +
            '```draw\n' +
            payload +
            '\n```\n' +
            '````\n\n' +
            'After.\n'
        expect(scanDrawBlocks(doc)).toEqual([])
    })

    // Same case with a tilde-delimited outer fence, which CommonMark also allows and which
    // cannot be closed by a backtick run (different fence characters never match).
    test('a draw fence nested inside a tilde-delimited fence is not detected', () => {
        const doc =
            'Some paragraph.\n\n' +
            '~~~markdown\n' +
            'Example:\n' +
            '```draw\n' +
            payload +
            '\n```\n' +
            '~~~\n\n' +
            'After.\n'
        expect(scanDrawBlocks(doc)).toEqual([])
    })

    // Two draw fences back to back. Each carries its own mode, so neither can be flipped by
    // where the other happens to end.
    test('back-to-back fences each keep their own declared mode', () => {
        const doc = `\`\`\`draw block\n${payload}\n\`\`\`\n\`\`\`draw\n${payload}\n\`\`\`\n\nAfter.\n`
        const blocks = scanDrawBlocks(doc)
        expect(blocks).toHaveLength(2)
        expect(blocks.map(b => b.standalone)).toEqual([true, false])
    })
})

describe('writeDrawBlock', () => {
    test('replaces only the payload and leaves surrounding text byte-identical', () => {
        const [b] = scanDrawBlocks(attached)
        const next: Stroke[] = [{ t: 'pen', c: 'fg', w: 9, pts: [7, 8, 200, 9, 10, 200] }]
        const out = writeDrawBlock(attached, b, next)
        expect(out.startsWith('Some paragraph.\n')).toBe(true)
        expect(out.endsWith('\nAfter.\n')).toBe(true)
        expect(scanDrawBlocks(out)[0].strokes).toEqual(next)
    })

    // Fix round, item 3 (fold in). A CRLF document should stay CRLF around the rewritten
    // payload line too — writing a bare "\n"-only payload line into an otherwise-CRLF file
    // would leave one LF-only line the module was never asked to touch.
    test('preserves CRLF line endings around the rewritten payload', () => {
        const crlf = `Some paragraph.\r\n\`\`\`draw\r\n${payload}\r\n\`\`\`\r\n\r\nAfter.\r\n`
        const [b] = scanDrawBlocks(crlf)
        const next: Stroke[] = [{ t: 'pen', c: 'fg', w: 9, pts: [7, 8, 200, 9, 10, 200] }]
        const out = writeDrawBlock(crlf, b, next)
        expect(out).toBe(
            `Some paragraph.\r\n\`\`\`draw\r\n${encodeStrokes(next)}\r\n\`\`\`\r\n\r\nAfter.\r\n`,
        )
    })

    // Fix round, item 3 (fold in). A fence indented inside a list item keeps its payload line
    // indented the same way as the fence markers, rather than losing it on rewrite.
    test('preserves the payload line indentation', () => {
        const indented = `- item\n\t\`\`\`draw\n\t${payload}\n\t\`\`\`\n`
        const [b] = scanDrawBlocks(indented)
        const next: Stroke[] = [{ t: 'pen', c: 'fg', w: 9, pts: [7, 8, 200, 9, 10, 200] }]
        const out = writeDrawBlock(indented, b, next)
        expect(out).toBe(`- item\n\t\`\`\`draw\n\t${encodeStrokes(next)}\n\t\`\`\`\n`)
    })
})

describe('a draw fence in a list item', () => {
    const F = '```'
    test('one the item ends has no lines of the note in it', () => {
        expect(scanDrawBlocks(`- a\n  ${F}draw\n- b\nmore\n${F}js\nx\n${F}\nend`)).toEqual([])
        expect(scanDrawBlocks(`- a\n  ${F}draw\n  ${payload}\n- b\nmore\n${F}\nx\n${F}\nend`)).toMatchObject([{ fromLine: 2, toLine: 3 }])
        expect(scanDrawBlocks(`- a\n  ${F}draw\n- b\n\nOne.\n${F}draw\n${payload}\n${F}`).map(b => b.fromLine)).toEqual([6])
    })

    test('ink left of the item is still read, and goes in under it when written', () => {
        const text = `- a\n  ${F}draw\n${payload}\n  ${F}\n- b`
        const [b] = scanDrawBlocks(text)
        expect(b.strokes).toEqual(strokes)
        expect(writeDrawBlock(text, b, strokes)).toBe(`- a\n  ${F}draw\n  ${payload}\n  ${F}\n- b`)
    })

    test('ink left of the item opens no code over the drawings under it', () => {
        const text = `- a\n  ${F}draw\n${payload}\n  ${F}\nmore\n~~~\ncode\n~~~\n${F}draw\n${payload}\n${F}`
        expect(scanDrawBlocks(text).map(b => [b.fromLine, b.toLine])).toEqual([[2, 4], [9, 11]])
    })

    test('a drawing with nothing left in it is still a drawing', () => {
        expect(scanDrawBlocks(`- a\n  ${F}draw\n${encodeStrokes([])}\n  ${F}\n- b`).length).toBe(1)
    })

    test('ink written over an empty line stands under the item', () => {
        const text = `- a\n  ${F}draw block\n\n  ${F}\n- [ ] t`
        expect(writeDrawBlock(text, scanDrawBlocks(text)[0], strokes)).toBe(
            `- a\n  ${F}draw block\n  ${payload}\n  ${F}\n- [ ] t`,
        )
    })
})

describe('a draw fence nothing closes', () => {
    const F = '```'
    const write = (text: string) => writeDrawBlock(text, scanDrawBlocks(text)[0], strokes)
    test('gets its closing line, once', () => {
        const want = `x\n${F}draw\n${payload}\n${F}`
        expect(write(`x\n${F}draw`)).toBe(want)
        expect(write(`x\n${F}draw\n`)).toBe(`${want}\n`)
        expect(write(`x\n${F}draw\n${payload}`)).toBe(want)
        expect(write(`- a\n  ${F}draw`)).toBe(`- a\n  ${F}draw\n  ${payload}\n  ${F}`)
    })
    test('keeps the text it held', () => {
        expect(write(`x\n${F}draw\nsome words\nmore`)).toBe(`x\n${F}draw\n${payload}\n${F}\nsome words\nmore`)
        // Words of base64 letters alone read as part of the ink before them.
        const plain = encodeStrokes([{ t: 'pen', c: '#000', w: 2, pts: [1, 2, 3, 4, 5, 6] }])
        expect(plain).not.toEndWith('=')
        for (const nl of ['\n', '\r\n'])
            for (const after of ['Thanks', '\nThe rest', 'Thanks, all.\n', `\n${F}\ncode\n${F}`]) {
                const [text, want] = [plain, `${payload}\n  ${F}`].map(p => `- a\n  ${F}draw\n  ${p}\n${after}`.replaceAll('\n', nl))
                expect(write(text)).toBe(want)
            }
    })
    test('the words under it are not its ink', () => {
        const at = (text: string) => scanDrawBlocks(text).map(b => [b.fromLine, b.toLine, b.strokes.length, b.attachedToLine])
        const n = strokes.length
        expect(at(`x\n${F}draw\n${payload}\nThanks`)).toEqual([[2, 3, n, 1]])
        expect(at(`x\n${F}draw\nwords\nmore`)).toEqual([[2, 2, 0, 1]])
        // The closing line further down is another fence's.
        expect(at(`x\n${F}draw\n${payload}\nThanks\n\n${F}draw\n${payload}\n${F}\nend`)).toEqual([[2, 3, n, 1], [6, 8, n, 4]])
        expect(at(`x\n${F}draw\n${payload}\nThanks\n${F}js\n${F}draw\ncode\n${F}\nend`)).toEqual([[2, 3, n, 1]])
        expect(at(`x\n${F}draw\n${payload}\n${F}draw block\n${payload}`)).toEqual([[2, 3, n, 1], [4, 5, n, null]])
    })
    test('code under it keeps its own fence lines', () => {
        for (const code of [`${F}\ncode\n${F}`, `- item\n  ${F}\n  code\n  ${F}`, `- ${F}js\n  code\n  ${F}`, `~~~\n${F}\n~~~`, `${F}\`\n${F}\nc\n${F}\n${F}\``]) {
            const text = `x\n${F}draw\n${payload}\nThanks\n\n${code}\n\nend\n${F}draw\n${payload}\n${F}`
            const found = scanDrawBlocks(text)
            expect(found.map(b => [b.toLine - b.fromLine, b.strokes.length])).toEqual([[1, strokes.length], [2, strokes.length]])
            expect(writeDrawBlock(text, found[0], strokes)).toBe(text.replace('\nThanks', `\n${F}\nThanks`))
        }
        // Words above its own closing line, and another drawing further down.
        const own = scanDrawBlocks(`x\n${F}draw\n${payload}\nThanks\n${F}\nend\n${F}draw\n${payload}\n${F}`)
        expect(own.map(b => [b.fromLine, b.toLine])).toEqual([[2, 5], [7, 9]])
        const inline = `x\n${F}draw\n${payload}\n- ${F}npm i${F} first\n${F}\nafter`
        expect(scanDrawBlocks(inline)[0].toLine).toBe(5)
        // Code not finished yet, right under it.
        expect(scanDrawBlocks(`x\n${F}draw\n${payload}\nThanks\n${F}\n\n${F}\ncode`)[0].toLine).toBe(5)
        // Or code further down.
        for (const code of [`${F}\ncode\n${F}`, `~~~\n${F}\n~~~`, `${F}\na\n${F}\nb\n${F}\nc\n${F}`, `${F}js\ncode\n${F}`, `${F}\n${F}js\ncode\n${F}`, `~~~\n${F}\n${F}js\n~~~`, `${F}\`\n${F}js\nx\n${F}\n${F}\``])
            for (const tail of ['', `\n${F}draw\n${payload}`]) {
                const text = `x\n${F}draw\n${payload}\nThanks\n${F}\nend\n\n${code}\nafter${tail}`
                const [b] = scanDrawBlocks(text)
                expect([b.fromLine, b.toLine]).toEqual([2, 5])
                expect(writeDrawBlock(text, b, strokes)).toBe(text.replace(`Thanks\n${F}`, `${F}\nThanks`))
            }
    })
    test('ink cut short is not words, and is kept when the fence is closed', () => {
        const cut = payload.slice(0, 20)
        for (const tail of ['', '\nThanks']) {
            const text = `x\n${F}draw\n${cut}${tail}`
            expect(scanDrawBlocks(text)).toMatchObject([{ fromLine: 2, toLine: 3, strokes: [] }])
            expect(closeDrawings(text).text).toBe(`x\n${F}draw\n${cut}\n${F}${tail}`)
        }
    })
    test('ink stored over two lines stays together', () => {
        const half = [payload.slice(0, 32), payload.slice(32).padEnd(32, 'A')].join('\n')
        expect(closeDrawings(`x\n${F}draw\n${half}\nThanks`).text).toBe(`x\n${F}draw\n${half}\n${F}\nThanks`)
        const closed = `${F}draw\n${payload.slice(0, 32)}\n${payload.slice(32)}\n${F}\n\npara\n${F}`
        expect(scanDrawBlocks(closed)).toMatchObject([{ fromLine: 1, toLine: 4, strokes }])
        expect(closeDrawings(closed).text).toBe(closed)
    })
    test('ink whose first line reads on its own is still read whole', () => {
        const pts = Array.from({ length: 36 }, (_, i) => (i * 137) % 500)
        const many = Array.from({ length: 6 }, (_, i): Stroke => ({ t: 'pen', c: '#000', w: 2, pts: pts.map(p => (p * (i + 3)) % 499) }))
        const whole = encodeStrokes(many)
        for (let at = 60; at < whole.length; at += 4) {
            const rows = `${whole.slice(0, at)}\n${whole.slice(at)}`
            const text = `x\n${F}draw\n${rows}\n${F}\nend`
            const [b] = scanDrawBlocks(text)
            expect(b).toMatchObject({ toLine: 5, strokes: many })
            expect(writeDrawBlock(text, b, strokes)).toBe(`x\n${F}draw\n${payload}\n${F}\nend`)
            expect(closeDrawings(`x\n${F}draw\n${rows}\nThe end.`).text).toBe(`x\n${F}draw\n${rows}\n${F}\nThe end.`)
        }
    })
    test('two in one list item are both closed', () => {
        const text = `- a\n  ${F}draw\n  ${payload}\n  b\n  ${F}draw\n  ${payload}\n- c`
        const { text: closed, lineOf } = closeDrawings(text)
        expect(closed).toBe(`- a\n  ${F}draw\n  ${payload}\n  ${F}\n  b\n  ${F}draw\n  ${payload}\n  ${F}\n- c`)
        expect([1, 4, 7].map(lineOf)).toEqual([1, 5, 9])
    })
    test('a write keeps words above the closing line', () => {
        const text = `x\n${F}draw\n${payload}\nThanks\n${F}\nend`
        const [b] = scanDrawBlocks(text)
        expect(b.strokes).toEqual(strokes)
        expect(writeDrawBlock(text, b, strokes)).toBe(`x\n${F}draw\n${payload}\n${F}\nThanks\nend`)
    })
    test('a write keeps what a closed fence holds that is not ink', () => {
        const pts = Array.from({ length: 90 }, (_, i) => (i * 137) % 500)
        const long = encodeStrokes([{ t: 'pen', c: '#000', w: 2, pts }])
        const rows = `${long.slice(0, 40)}\n${long.slice(40)}`
        for (const nl of ['\n', '\r\n'])
            for (const [held, kept, n] of [
                ['some words\n\nmore', 'some words\n\nmore', 0],
                ['Thanks', 'Thanks', 0],
                [`words first\n${payload}`, `words first\n${payload}`, 0],
                [`${payload.slice(0, 12)}\nThanks`, `${payload.slice(0, 12)}\nThanks`, 0],
                [`${rows}\nThanks`, 'Thanks', 1],
                [rows, '', 1],
                [rows.replace('\n', '\n\n'), '', 1],
                ['~~~\nfoo', '~~~\nfoo\n~~~', 0],
                ['', '', 0],
            ] as const) {
                const text = `x\n${F}draw\n${held}\n${F}\nend`.replaceAll('\n', nl)
                const [b] = scanDrawBlocks(text)
                expect(b.strokes.length).toBe(n)
                const out = writeDrawBlock(text, b, strokes)
                expect(out).toBe(`x\n${F}draw\n${payload}\n${F}\n${kept ? `${kept}\n` : ''}end`.replaceAll('\n', nl))
                expect(writeDrawBlock(out, scanDrawBlocks(out)[0], strokes)).toBe(out)
            }
    })
    test('words in a fence nothing closes do not take the backticks of code under them', () => {
        const text = `x\n${F}draw\nThanks\n\n${F}\ncode\n${F}\n\nend\n${F}draw\n${payload}\n${F}`
        const [b] = scanDrawBlocks(text)
        expect([b.fromLine, b.toLine]).toEqual([2, 2])
        expect(writeDrawBlock(text, b, strokes)).toBe(text.replace('Thanks', `${payload}\n${F}\nThanks`))
    })
    test('words in a closed fence say nothing of code the note ends in', () => {
        const text = `x\n${F}draw\nwords\n${F}\n\ntext\n\n${F}\ncode`
        expect(scanDrawBlocks(text)).toMatchObject([{ fromLine: 2, toLine: 4 }])
        expect(closeDrawings(text).text).toBe(text)
    })
    test('takes nothing of the note around its column', () => {
        const plain = encodeStrokes([{ t: 'pen', c: '#000', w: 2, pts: [1, 2, 3, 4, 5, 6] }])
        for (const held of [plain, 'words']) {
            const text = `<!-- columns -->\nleft\n${F}draw\n${held}\n<!-- column -->\nright\n<!-- /columns -->\n\nafter`
            const [b] = scanNoteInk(text)
            expect(writeDrawBlock(text, b, strokes)).toBe(
                text.replace(`draw\n${held}`, `draw\n${payload}\n${F}${held === plain ? '' : `\n${held}`}`),
            )
        }
    })
    test('keeps the line endings of the note', () => {
        expect(write(`x\r\n${F}draw`)).toBe(`x\r\n${F}draw\r\n${payload}\r\n${F}`)
        expect(write(`x\r\n${F}draw\r\n${payload}`)).toBe(`x\r\n${F}draw\r\n${payload}\r\n${F}`)
    })
})

describe('insertDrawBlock', () => {
    test('inserts a fence after the named line and round-trips', () => {
        const out = insertDrawBlock('One.\n\nTwo.\n', 1, strokes)
        const [b] = scanDrawBlocks(out)
        expect(b.strokes).toEqual(strokes)
        expect(b.attachedToLine).toBe(1)
    })

    // writeDrawBlock already matches the document's line ending when it replaces a payload;
    // inserting has the same obligation. A bare-LF fence dropped into a CRLF note leaves three
    // mixed-ending lines mid-file — invisible until something normalizes the file and the whole
    // note shows up as a diff.
    test('matches a CRLF document line ending', () => {
        const out = insertDrawBlock('One.\r\n\r\nTwo.\r\n', 1, strokes)
        expect(out.split('\n').every(l => l === '' || l.endsWith('\r'))).toBe(
            true,
        )
        expect(out).not.toMatch(/[^\r]\n/)
        const [b] = scanDrawBlocks(out)
        expect(b.strokes).toEqual(strokes)
        expect(b.attachedToLine).toBe(1)
    })

    test('writes the standalone marker only when asked', () => {
        const attachedOut = insertDrawBlock('One.\n\nTwo.\n', 1, strokes)
        expect(attachedOut).toContain('```draw\n')
        expect(scanDrawBlocks(attachedOut)[0].standalone).toBe(false)
        const standaloneOut = insertDrawBlock('One.\n\nTwo.\n', 1, strokes, true)
        expect(standaloneOut).toContain('```draw block\n')
        expect(scanDrawBlocks(standaloneOut)[0].standalone).toBe(true)
    })

    test('leaves an LF document on LF', () => {
        const out = insertDrawBlock('One.\n\nTwo.\n', 1, strokes)
        expect(out).not.toContain('\r')
    })
})
