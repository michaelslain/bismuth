// The patch on @codemirror/view (patches/@codemirror%2Fview@6.43.15.patch) holds two behaviours a
// headless DOM cannot show, because it lays nothing out. This pins that the installed copy carries
// both; the story app-chatview--linked-reply shows the first one working.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const dist = dirname(Bun.resolveSync('@codemirror/view', import.meta.dir))
for (const file of ['index.js', 'index.cjs']) {
    const src = readFileSync(join(dist, file), 'utf8')
    test(`${file} skips the sizeless rectangle of hidden text`, () => {
        expect(src).toContain('if (rect.width == 0 && rect.height == 0 && !this.allSizeless) {')
    })
    test(`${file} still places the caret on a line of nothing but hidden text`, () => {
        expect(src).toContain('this.allSizeless = true;')
    })
    test(`${file} leaves a selection inside a read-only editor's widget`, () => {
        expect(src).toContain('if (selectionNotFocus && !fromPointer) {')
    })
}
